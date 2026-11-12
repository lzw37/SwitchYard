"""Authentication, registration, scheduling and acknowledged delivery to SwitchYard."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from dataclasses import dataclass, field
from pathlib import Path

import aiohttp

from .registry import descriptors
from .config import AgentOptions, normalize_server_url
from .executor import SolverExecutor
from .resources import ResourceSampler
from .signalr import HubError, SignalRConnection, describe_error
from .storage import JsonHistory, LogOutbox, PendingResult, ResultStore, job_key

LOGGER = logging.getLogger(__name__)


@dataclass
class ActiveJob:
    command: dict
    resources: dict
    cancelled: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task | None = None


class CapacityAgentClient:
    def __init__(self, server: str, username: str, password: str, agent_id: str, name: str,
                 options: AgentOptions, *, executor=None, retry_seconds: float | None = None, transport: str = "auto"):
        options.validate()
        self.server = normalize_server_url(server)
        self.username = username
        self.password_hash = hashlib.sha256(password.encode()).hexdigest()
        self.agent_id, self.name, self.options = agent_id, name, options
        self.resources = ResourceSampler()
        self.executor = executor or SolverExecutor(self.resources, options)
        root = Path(options.state_directory).expanduser().resolve() if options.state_directory.strip() else Path.cwd() / "data"
        self.result_store = ResultStore(root, self.server, agent_id)
        self.history = JsonHistory(root, self.server, agent_id)
        self.logs = LogOutbox(root, self.server, agent_id)
        self.pending = {job_id.lower(): PendingResult(self.result_store, job_id)
                        for job_id in self.result_store.load_job_ids()}
        self.active: dict[str, ActiveJob] = {}
        self.connection = None
        self._session = None
        self._stop = asyncio.Event()
        self._token = ""
        self._expires = 0
        self._is_admin = False
        self._policy_logged = False
        self._token_lock = asyncio.Lock()
        self._delivery_lock = asyncio.Lock()
        self.retry_seconds = options.reconnect_interval_seconds if retry_seconds is None else retry_seconds
        self.transport = transport
        LOGGER.info("本地 JSON 目录：%s，保留最近 100 个任务", self.history.directory)
        LOGGER.info("本地结果队列：%s，已恢复 %d 项结果", self.result_store.directory, len(self.pending))

    def status(self) -> dict:
        return self.resources.status(self.options, (job.resources for job in self.active.values()))

    async def ensure_token(self) -> str:
        async with self._token_lock:
            if self._token and self._expires > time.monotonic() + 120:
                return self._token
            async with self._session.post(self.server + "api/capacity-agents/authenticate",
                                         json={"username": self.username, "password": self.password_hash}) as response:
                if response.status >= 400:
                    # Do not include a response body that could echo credentials.
                    raise RuntimeError(f"身份验证失败 ({response.status})，请检查账号和服务器地址。")
                value = await response.json()
            if not isinstance(value.get("token"), str) or not value["token"].strip():
                raise ValueError("身份验证响应缺少访问令牌。")
            self._token = value["token"]
            self._expires = time.monotonic() + max(60, value.get("expiresIn", 0))
            self._is_admin = value.get("isAdministrator") is True
            LOGGER.info("身份验证成功：%s（%s）", value.get("username", self.username), "管理员" if self._is_admin else "普通用户")
            if not self._policy_logged:
                if not self._is_admin and (self.options.allow_all_users or self.options.allowed_users):
                    LOGGER.warning("普通用户不能授权其他用户；allowAllUsers/allowedUsers 已忽略")
                self._policy_logged = True
            return self._token

    def registration(self) -> dict:
        ids = {key: job.command["jobId"] for key, job in self.active.items()}
        ids.update({key: completion["jobId"] for key, completion in self.pending.items()})
        policy = {"allowAllUsers": self.options.allow_all_users, "allowedUsers": self.options.allowed_users} if self._is_admin else {"allowAllUsers": False, "allowedUsers": []}
        return {"agentId": self.agent_id, "name": self.name, "models": descriptors(),
                "activeJobIds": sorted(ids.values()), "resources": self.status(), "accessPolicy": policy}

    def _create_connection(self, session):
        # One closure cell per connection: delayed commands from an old transport
        # must acknowledge on that transport, never on a newer loop iteration.
        connection = SignalRConnection(session, self.server + "hubs/capacity-agent", self.ensure_token,
            lambda method, args: self._handle(method, args, connection), transport=self.transport,
            connection_timeout=self.options.connection_timeout_seconds,
            invocation_timeout=self.options.hub_invocation_timeout_seconds)
        return connection

    async def run(self, stop: asyncio.Event) -> None:
        self._stop = stop
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=self.options.connection_timeout_seconds)) as session:
            self._session = session
            pump = asyncio.create_task(self._pump())
            try:
                while not stop.is_set():
                    connection = self._create_connection(session)
                    try:
                        LOGGER.info("正在连接 %s", self.server)
                        await self._until_stop(connection.connect())
                        await self._invoke(connection, "RegisterAgent", self.registration())
                        self.connection = connection
                        LOGGER.info("CapacityAgent 已注册：%s (%s)", self.name, self.agent_id)
                        while connection.connected and not stop.is_set():
                            await self.flush()
                            await self.report_status()
                            await self._pause(self.options.status_report_interval_seconds, connection.closed)
                    except asyncio.CancelledError:
                        if not stop.is_set():
                            raise
                    except Exception as exc:
                        LOGGER.warning("连接或注册失败：%s；将在 %s 秒后重试", describe_error(exc), self.retry_seconds, exc_info=True)
                    finally:
                        self.connection = None
                        await connection.close()
                    if not stop.is_set():
                        await self._pause(self.retry_seconds)
            finally:
                stop.set()
                self.connection = None
                for job in self.active.values():
                    job.cancelled.set()
                await asyncio.gather(*(job.task for job in list(self.active.values()) if job.task), return_exceptions=True)
                pump.cancel()
                await asyncio.gather(pump, return_exceptions=True)
                self._session = None

    async def _until_stop(self, awaitable):
        operation = asyncio.ensure_future(awaitable)
        waiter = asyncio.create_task(self._stop.wait())
        try:
            done, _ = await asyncio.wait((operation, waiter), return_when=asyncio.FIRST_COMPLETED)
            if waiter in done:
                raise asyncio.CancelledError()
            return await operation
        finally:
            waiter.cancel()
            if not operation.done():
                operation.cancel()
            await asyncio.gather(waiter, operation, return_exceptions=True)

    async def _invoke(self, connection, method: str, argument):
        try:
            async with asyncio.timeout(self.options.hub_invocation_timeout_seconds):
                return await self._until_stop(connection.invoke(method, argument))
        except TimeoutError as exc:
            raise TimeoutError(f"调用 {method} 超过 {self.options.hub_invocation_timeout_seconds} 秒未收到服务端确认。") from exc

    def _request_reconnect(self, connection, error: Exception, operation: str):
        # A delayed failure from an old connection must not invalidate a replacement.
        if connection is None or self._stop.is_set() or self.connection is not connection:
            return
        self.connection = None
        LOGGER.warning("%s失败，准备重新连接：%s", operation, describe_error(error))
        if isinstance(connection, SignalRConnection):
            connection.invalidate(error)

    async def _pause(self, seconds: float, disconnected: asyncio.Event | None = None):
        waits = [asyncio.create_task(self._stop.wait())]
        if disconnected:
            waits.append(asyncio.create_task(disconnected.wait()))
        try:
            await asyncio.wait(waits, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in waits:
                task.cancel()
            await asyncio.gather(*waits, return_exceptions=True)

    async def _handle(self, method: str, arguments: list, connection):
        if method.lower() == "solve":
            await self.start_job(arguments[0], connection)
        elif method.lower() == "canceljob":
            job = self.active.get(arguments[0].lower())
            if job:
                job.cancelled.set()
        else:
            raise HubError(f"不支持服务端指令：{method}")

    def _archive(self, operation, *args):
        try:
            operation(*args)
        except Exception:
            LOGGER.warning("JSON 归档失败，请检查 %s", self.history.directory, exc_info=True)

    def queue_completion(self, command: dict, completion: dict) -> None:
        try:
            self.logs.sync(completion["jobId"])
        except OSError:
            LOGGER.warning("任务 %s 日志同步落盘失败，仍保留结果并重试日志", completion["jobId"], exc_info=True)
        completion.setdefault("finalLogSequence", self.logs.last_sequence(completion["jobId"]))
        unpersisted = None
        try:
            self.result_store.save(completion)
        except Exception:
            unpersisted = completion
            LOGGER.error("结果落盘失败，暂保留内存并重试；请检查 %s", self.result_store.directory, exc_info=True)
        self.pending[completion["jobId"].lower()] = PendingResult(self.result_store, completion["jobId"], unpersisted)
        self._archive(self.history.save_output, command, completion)

    async def start_job(self, command: dict, connection) -> None:
        if self._stop.is_set():
            return
        job_key(command.get("jobId"))
        key = command["jobId"].lower()
        duplicate = key in self.active or key in self.pending
        job = None
        if not duplicate:
            self._archive(self.history.save_input, command)
            if len(self.active) >= self.options.max_concurrent_jobs:
                self.queue_completion(command, {"jobId": command["jobId"], "success": False, "cancelled": False,
                    "result": None, "error": f"CapacityAgent 并发任务已达上限 {self.options.max_concurrent_jobs}。"})
            else:
                job = ActiveJob(command, self.options.task_resources(command.get("resources")))
                self.active[key] = job  # Reserve before the first await, including receipt confirmation.
        if command.get("requiresAcknowledgement"):
            try:
                if not await self._invoke(connection, "AcknowledgeJob", command["jobId"]) and job:
                    job.cancelled.set()
            except HubError:
                if job:
                    job.cancelled.set()
                LOGGER.warning("任务 %s 的接收确认被 Service 拒绝", command["jobId"])
            except asyncio.CancelledError:
                if job:
                    job.cancelled.set()
            except Exception:
                LOGGER.warning("任务 %s 接收确认暂未送达，将在重连后核对", command["jobId"])
        if job:
            if self._stop.is_set():
                job.cancelled.set()
            job.task = asyncio.create_task(self.process_job(job))

    def record_log(self, job_id: str, text: str):
        self.logs.append(job_id, text)
        LOGGER.info("任务 %s：%s", job_id, text)

    async def process_job(self, job: ActiveJob) -> None:
        command = job.command
        job_id = command["jobId"]
        completion = {"jobId": job_id, "success": False, "cancelled": False, "error": None, "result": None}
        try:
            if job.cancelled.is_set():
                raise asyncio.CancelledError()
            self.record_log(job_id, f"开始求解：{command.get('modelId')}")
            await self.report_status()
            completion["result"] = await self.executor.solve(command, job.resources,
                lambda percent, message: self.report_progress(job_id, percent, message),
                lambda text: self.record_log(job_id, text), job.cancelled)
            if job.cancelled.is_set():
                raise asyncio.CancelledError()
            completion["success"] = True
        except asyncio.CancelledError:
            completion.update(cancelled=True, error="求解任务已取消。")
        except Exception as exc:
            completion["error"] = str(exc)
            LOGGER.exception("任务 %s 失败", job_id)
        finally:
            try:
                self.record_log(job_id, "求解任务已取消" if completion["cancelled"] else "求解任务已完成" if completion["success"] else "求解任务失败：" + str(completion["error"]))
            except Exception:
                LOGGER.error("任务 %s 日志落盘失败", job_id, exc_info=True)
            # Durable result must precede freeing the active-job identity.
            self.queue_completion(command, completion)
            self.active.pop(job_id.lower(), None)
        # The archived command and persisted result no longer need to remain alive
        # while network delivery waits or retries, matching the .NET worker lifecycle.
        command["input"] = None
        completion = None
        await self.flush()
        await self.report_status()

    async def report_progress(self, job_id: str, percent: int, message: str):
        connection = self.connection
        try:
            if connection is not None and connection.connected:
                await self._invoke(connection, "ReportProgress", {"jobId": job_id, "percent": percent, "message": message})
        except Exception as exc:
            self._request_reconnect(connection, exc, "进度上报")
            LOGGER.debug("任务 %s 进度回传暂时失败，将继续求解", job_id, exc_info=True)

    async def report_status(self):
        connection = self.connection
        try:
            if connection is not None and connection.connected:
                await self._invoke(connection, "ReportStatus", self.status())
        except asyncio.CancelledError:
            if not self._stop.is_set():
                raise
        except Exception as exc:
            self._request_reconnect(connection, exc, "资源状态上报")
            LOGGER.debug("资源状态回传暂时失败", exc_info=True)

    async def _pump(self):
        while not self._stop.is_set():
            try:
                backlog = await self.flush()
            except Exception:
                LOGGER.exception("日志和结果补传失败")
                backlog = False
            await self._pause(0.001 if backlog else 0.05)

    async def flush(self):
        if self._delivery_lock.locked():
            return False
        async with self._delivery_lock:
            connection = self.connection
            if connection is None or not connection.connected:
                return False
            for key, pending in list(self.pending.items()):
                job_id, stage, completion = pending.job_id, "结果落盘", None
                try:
                    completion = pending.read()
                    completion.setdefault("finalLogSequence", self.logs.last_sequence(job_id))
                    stage = "结果回传（CompleteJob）"
                    await self._invoke(connection, "CompleteJob", completion)
                    stage = "已确认结果的本地清理"
                    self.result_store.delete(job_id)
                    self.pending.pop(key, None)
                    self._forget_delivered_logs(job_id)
                    LOGGER.info("任务 %s 的结果已由 Service 确认；日志继续独立补传，剩余 %d 项待回传结果",
                                job_id, len(self.pending))
                except Exception as exc:
                    self._delivery_failed(connection, job_id, stage, exc, completion)
                    break
                finally:
                    completion = None
            # A result failure must not starve log delivery on a healthy connection.
            if self.connection is not connection or not connection.connected:
                return False
            started = time.monotonic()
            for _ in range(32):
                sent = False
                for pending in list(self.logs.jobs.values()):
                    job_id = pending["jobId"]
                    try:
                        batch = self.logs.read_batch(job_id)
                        if not batch["entries"]:
                            self._forget_delivered_logs(job_id)
                            continue
                        acknowledged = await self._invoke(connection, "AppendLogs", batch)
                        if acknowledged is None:
                            self.logs.forget(job_id)
                            continue
                        self.logs.acknowledge(job_id, acknowledged)
                        sent = True
                        self._forget_delivered_logs(job_id)
                    except Exception as exc:
                        self._delivery_failed(connection, job_id, "日志回传", exc)
                        return False
                if not sent or time.monotonic() - started >= 0.2:
                    break
            return any(self.logs.has_pending(item["jobId"]) for item in self.logs.jobs.values())

    def _delivery_failed(self, connection, job_id, stage, exc, completion=None):
        size = ""
        if stage == "结果回传（CompleteJob）":
            # Measure only failed deliveries. Never log the result body.
            envelope = {"type": 1, "invocationId": "0", "target": "CompleteJob", "arguments": [completion]}
            byte_count = 1 + sum(len(part.encode("utf-8")) for part in
                                 json.JSONEncoder(ensure_ascii=False, separators=(",", ":")).iterencode(envelope))
            size = f"，完整消息约 {byte_count} 字节"
        LOGGER.warning("任务 %s %s失败%s；原因：%s；保留待处理记录，将重试。结果目录：%s",
                       job_id, stage, size, describe_error(exc), self.result_store.directory)
        if isinstance(exc, TimeoutError) or not connection.connected:
            self._request_reconnect(connection, exc, stage)

    def _forget_delivered_logs(self, job_id: str):
        key = job_id.lower()
        if key not in self.active and key not in self.pending and not self.logs.has_pending(job_id):
            self.logs.forget(job_id)
