"""Each job owns a worker process, its native diagnostics and cancellation boundary."""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import psutil

from .config import AgentOptions, SolverOptions
from .resources import ResourceSampler

PROGRESS_PREFIX = "@@SWITCHYARD_PROGRESS@@"


class SolverExecutor:
    def __init__(self, sampler: ResourceSampler, solver_backend: str | AgentOptions = "SCIP", gap_tolerance: float = 0.01):
        self.sampler = sampler
        self.options = solver_backend if isinstance(solver_backend, AgentOptions) else None
        self.defaults = SolverOptions() if self.options else SolverOptions(solver_backend, gap_tolerance)
        if self.options:
            self.options.validate()
        self.defaults.validate()

    async def solve(self, command: dict, resources: dict, progress, log, cancelled: asyncio.Event) -> dict:
        if cancelled.is_set():
            raise asyncio.CancelledError()
        with tempfile.TemporaryDirectory(prefix="switchyard-solve-") as directory:
            result_path = Path(directory) / "result.json"
            environment = os.environ.copy()
            # A worker needs no authentication credentials.
            environment.pop("SWITCHYARD_AGENT_PASSWORD", None)
            environment["PYTHONIOENCODING"] = "utf-8"
            executable = sys.executable
            base_executable = getattr(sys, "_base_executable", executable)
            if sys.platform == "win32" and os.path.normcase(executable) != os.path.normcase(base_executable):
                # Like multiprocessing.popen_spawn_win32, bypass the venv redirector
                # while retaining its environment. Otherwise the worker's parent is
                # the redirector, and our parent-death monitor kills a healthy job.
                # The returned PID must also be the worker for cancellation/sampling.
                environment["__PYVENV_LAUNCHER__"] = executable
                executable = base_executable
            process = await asyncio.create_subprocess_exec(executable, "-u", "-m", "capacity_agent.worker",
                str(result_path), str(os.getpid()), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, env=environment, limit=1024 * 1024)
            self.sampler.add_worker(process.pid)
            tasks = []

            def stop():
                if process.returncode is None:
                    try:
                        for child in psutil.Process(process.pid).children(recursive=True):
                            try:
                                child.kill()
                            except psutil.Error:
                                pass
                    except psutil.Error:
                        pass
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass

            async def read(stream, control: bool):
                try:
                    while line := await stream.readline():
                        text = line.decode("utf-8", errors="replace").rstrip("\r\n")
                        marker = text.find(PROGRESS_PREFIX) if control else -1
                        if marker >= 0:
                            try:
                                update = json.loads(text[marker + len(PROGRESS_PREFIX):])
                            except ValueError:
                                update = None
                            if isinstance(update, dict) and "percent" in update and "message" in update:
                                if marker:
                                    log(text[:marker])
                                log(update["message"])
                                await progress(update["percent"], update["message"])
                                continue
                        log(text)
                except BaseException:
                    stop()
                    raise

            async def cancel_worker():
                await cancelled.wait()
                stop()

            watcher = asyncio.create_task(cancel_worker())
            try:
                tasks = [asyncio.create_task(read(process.stdout, True)), asyncio.create_task(read(process.stderr, False))]
                # The Agent's local configuration owns this choice, even if a command contains the field.
                settings = self.options.get_solver_options(command.get("modelId", "")) if self.options else self.defaults
                payload = {**command, "resources": resources, "solverBackend": settings.solver_backend,
                           "gapTolerance": settings.gap_tolerance}
                process.stdin.write(json.dumps(payload, ensure_ascii=False, allow_nan=False).encode())
                await process.stdin.drain()
                process.stdin.close()
                await process.wait()
                if cancelled.is_set():
                    # A progress RPC may still be waiting for a disconnected server.
                    # Killing the worker must also release those readers promptly.
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise asyncio.CancelledError()
                await asyncio.gather(*tasks)
                if cancelled.is_set():
                    raise asyncio.CancelledError()
                if not result_path.exists():
                    raise RuntimeError(f"求解进程异常退出（{process.returncode}），请查看求解日志。")
                completion = json.loads(result_path.read_text(encoding="utf-8"))
                if not completion.get("success"):
                    raise RuntimeError(completion.get("error") or "求解进程未返回结果。")
                return completion["result"]
            except Exception:
                if cancelled.is_set():
                    raise asyncio.CancelledError() from None
                raise
            finally:
                stop()
                await process.wait()
                watcher.cancel()
                for task in tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(watcher, *tasks, return_exceptions=True)
                self.sampler.remove_worker(process.pid)
