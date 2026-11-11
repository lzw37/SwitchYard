"""SignalR JSON Hub protocol with WebSockets and Long Polling fallback.

Only the non-streaming RPC used by CapacityAgentHub is exposed. Receiving remains
independent from invocation callbacks, so callbacks may safely invoke the Hub.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable

import aiohttp
from yarl import URL

LOGGER = logging.getLogger(__name__)
SEPARATOR = "\x1e"


class HubError(RuntimeError):
    """The server explicitly rejected an invocation (as opposed to a lost receipt)."""


def describe_error(error: Exception) -> str:
    # aiohttp's default exception text can include the connectionToken query string.
    if isinstance(error, aiohttp.ClientResponseError):
        detail = f"HTTP {error.status}: {error.message}"
    elif isinstance(error, asyncio.TimeoutError):
        detail = "请求或响应超时"
    else:
        detail = str(error) or "无附加错误信息"
    return f"{type(error).__name__}: {detail}"


class SignalRConnection:
    def __init__(self, session: aiohttp.ClientSession, url: str,
                 token_provider: Callable[[], Awaitable[str]],
                 handler: Callable[[str, list], Awaitable[None]], *, transport: str = "auto",
                 connection_timeout: float = 30, invocation_timeout: float = 30):
        self.session, self.url = session, url
        self.token_provider, self.handler = token_provider, handler
        self.transport = transport
        self.connection_timeout = connection_timeout
        self.invocation_timeout = invocation_timeout
        self.closed = asyncio.Event()
        self.closed.set()
        self._pending: dict[str, asyncio.Future] = {}
        self._handlers: set[asyncio.Task] = set()
        self._tasks: list[asyncio.Task] = []
        self._send_lock = asyncio.Lock()
        self._websocket = None
        self._poll_url = None
        self._headers = {}
        self._buffer = ""
        self._counter = 0
        self.connection_id = None
        self.disconnect_reason: Exception | None = None
        self._transport_name = "negotiating"
        self._closing = False

    @property
    def connected(self) -> bool:
        return not self.closed.is_set()

    async def _negotiate(self) -> dict:
        self._headers = {"Authorization": "Bearer " + await self.token_provider()}
        async with self.session.post(self.url.rstrip("/") + "/negotiate", params={"negotiateVersion": "1"}, headers=self._headers) as response:
            response.raise_for_status()
            result = await response.json()
        if result.get("error"):
            raise HubError(result["error"])
        if result.get("url"):
            raise HubError("此 Agent 需要直接连接 SwitchYard Hub；不支持 Azure SignalR 重定向。")
        self.connection_id = result.get("connectionId")
        return result

    async def connect(self) -> None:
        async with asyncio.timeout(self.connection_timeout):
            await self._connect()

    async def _connect(self) -> None:
        self._handshake = asyncio.get_running_loop().create_future()
        self._buffer = ""
        self._websocket = None
        self._poll_url = None
        self.disconnect_reason = None
        self._closing = False
        self.closed.clear()
        try:
            negotiation = await self._negotiate()
            available = {item["transport"] for item in negotiation["availableTransports"] if "Text" in item["transferFormats"]}
            token = negotiation.get("connectionToken") or negotiation["connectionId"]
            endpoint = URL(self.url).update_query(id=token)
            if self.transport != "long-polling" and "WebSockets" in available:
                try:
                    self._websocket = await self.session.ws_connect(endpoint.with_scheme("wss" if endpoint.scheme == "https" else "ws"),
                        headers=self._headers, max_msg_size=128 * 1024 * 1024)
                    self._transport_name = "WebSockets"
                except (aiohttp.ClientError, OSError, asyncio.TimeoutError):
                    if "LongPolling" not in available or self.transport == "websockets":
                        raise
                    LOGGER.info("WebSocket 不可用，改用 SignalR Long Polling")
                    negotiation = await self._negotiate()
                    token = negotiation.get("connectionToken") or negotiation["connectionId"]
                    endpoint = URL(self.url).update_query(id=token)
            if self._websocket is None:
                if "LongPolling" not in available or self.transport == "websockets":
                    raise HubError("服务端不支持可用的 SignalR 传输。")
                self._poll_url = endpoint
                self._transport_name = "LongPolling"
                # The initial empty GET establishes the transport before the handshake POST.
                async with self.session.get(endpoint, headers=self._headers) as response:
                    response.raise_for_status()
                    await self._receive(await response.text())
            self._last_received = time.monotonic()
            self._tasks = [asyncio.create_task(self._reader())]
            await self._send({"protocol": "json", "version": 1})
            await self._handshake
            self._tasks.append(asyncio.create_task(self._keepalive()))
        except BaseException:
            await self.close()
            raise

    async def _send(self, message: dict) -> None:
        payload = json.dumps(message, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + SEPARATOR
        async with self._send_lock:
            if not self.connected:
                raise ConnectionError("SignalR 连接已关闭。")
            if self._websocket is not None:
                await self._websocket.send_str(payload)
            else:
                async with self.session.post(self._poll_url, headers={**self._headers, "Content-Type": "text/plain;charset=UTF-8"},
                                             data=payload.encode(), timeout=aiohttp.ClientTimeout(total=self.invocation_timeout)) as response:
                    response.raise_for_status()

    async def invoke(self, target: str, *arguments, timeout: float | None = None):
        self._counter += 1
        invocation_id = str(self._counter)
        future = asyncio.get_running_loop().create_future()
        self._pending[invocation_id] = future
        try:
            async with asyncio.timeout(self.invocation_timeout if timeout is None else timeout):
                await self._send({"type": 1, "invocationId": invocation_id, "target": target, "arguments": list(arguments)})
                return await future
        finally:
            self._pending.pop(invocation_id, None)
            if not future.done():
                future.cancel()
            elif not future.cancelled():
                future.exception()  # Also consume failures when sending itself raised.

    async def _receive(self, payload: str) -> None:
        self._last_received = time.monotonic()
        self._buffer += payload
        while SEPARATOR in self._buffer:
            record, self._buffer = self._buffer.split(SEPARATOR, 1)
            message = json.loads(record)
            if not self._handshake.done():
                if message.get("error"):
                    self._handshake.set_exception(HubError(message["error"]))
                else:
                    self._handshake.set_result(None)
                continue
            kind = message.get("type")
            if kind == 3:
                pending = self._pending.get(message.get("invocationId"))
                if pending is not None and not pending.done():
                    if "error" in message:
                        pending.set_exception(HubError(message["error"]))
                    else:
                        pending.set_result(message.get("result"))
            elif kind == 1:
                task = asyncio.create_task(self._dispatch(message))
                self._handlers.add(task)
                task.add_done_callback(self._handlers.discard)
            elif kind == 7:
                raise ConnectionError(message.get("error") or "服务端关闭 SignalR 连接。")
            elif kind != 6:
                raise HubError(f"不支持的 SignalR 消息类型：{kind}")

    async def _dispatch(self, message: dict) -> None:
        error = None
        try:
            await self.handler(message["target"], message.get("arguments", []))
        except Exception as exc:
            error = str(exc)
            LOGGER.exception("处理服务端指令 %s 失败", message.get("target"))
        if message.get("invocationId") is not None and self.connected:
            response = {"type": 3, "invocationId": message["invocationId"]}
            if error:
                response["error"] = error
            try:
                await self._send(response)
            except Exception:
                LOGGER.debug("指令确认发送失败", exc_info=True)

    def _disconnect(self, error: Exception) -> None:
        first_disconnect = not self.closed.is_set()
        if first_disconnect:
            self.disconnect_reason = error
            if not self._closing:
                LOGGER.warning("SignalR 连接断开：%s，传输 %s，连接 ID %s；原因：%s",
                               self.url, self._transport_name, self.connection_id, describe_error(error))
        self.closed.set()
        if not self._handshake.done():
            self._handshake.set_exception(error)
        for future in self._pending.values():
            if not future.done():
                future.set_exception(error)

    def invalidate(self, error: Exception) -> None:
        """Wake the Agent's reconnect loop after a Hub call has timed out."""
        self._disconnect(error)

    async def _reader(self) -> None:
        try:
            if self._websocket is not None:
                async for message in self._websocket:
                    if message.type == aiohttp.WSMsgType.TEXT:
                        await self._receive(message.data)
                    elif message.type == aiohttp.WSMsgType.ERROR:
                        raise self._websocket.exception() or ConnectionError("SignalR WebSocket 读取失败。")
                raise self._websocket.exception() or ConnectionError(
                    f"服务端关闭 WebSocket（关闭码 {self._websocket.close_code}）。")
            else:
                while self.connected:
                    async with self.session.get(self._poll_url, headers=self._headers,
                                                timeout=aiohttp.ClientTimeout(total=120)) as response:
                        if response.status == 204:
                            raise ConnectionError("服务端结束 Long Polling 会话（HTTP 204）。")
                        response.raise_for_status()
                        await self._receive(await response.text())
            self._disconnect(ConnectionError("SignalR 连接已断开。"))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._disconnect(exc)

    async def _keepalive(self) -> None:
        try:
            while self.connected:
                await asyncio.sleep(15)
                if not self.connected:
                    return
                if self._websocket is not None and time.monotonic() - self._last_received > 30:
                    raise ConnectionError("SignalR 服务端响应超时。")
                await self._send({"type": 6})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._disconnect(exc)

    async def close(self) -> None:
        self._closing = True
        self._disconnect(ConnectionError("SignalR 连接已关闭。"))
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()
        if self._websocket is not None:
            await self._websocket.close()
        elif self._poll_url is not None:
            try:
                async with self.session.delete(self._poll_url, headers=self._headers, timeout=aiohttp.ClientTimeout(total=5)) as response:
                    await response.read()
            except (aiohttp.ClientError, OSError, asyncio.TimeoutError):
                pass
        await asyncio.gather(*list(self._handlers), return_exceptions=True)
        if self._handshake.done() and not self._handshake.cancelled():
            self._handshake.exception()
