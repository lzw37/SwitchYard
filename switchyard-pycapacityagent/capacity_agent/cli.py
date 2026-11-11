"""Interactive agent startup and offline solving for reproducible diagnostics."""
from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import logging
import os
import signal
import sys
from datetime import datetime
from importlib.resources import files
from logging.handlers import BaseRotatingHandler
from pathlib import Path

from . import __version__, MODEL_ID
from .config import AgentOptions, create_agent_id, normalize_server_url


class AgentLogHandler(BaseRotatingHandler):
    """Daily and 50 MiB rotation, retaining the latest 30 files in total."""
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.day = ""
        self.index = 0
        self._select_file()
        super().__init__(str(self.path), "a", encoding="utf-8", delay=True)
        self.path.touch(exist_ok=True)
        self._prune()

    def _select_file(self):
        self.day = datetime.now().strftime("%Y%m%d")
        self.index = 0
        while True:
            self.path = self.directory / f"capacity-agent-{self.day}-{self.index:03}.log"
            if not self.path.exists() or self.path.stat().st_size < 50 * 1024 * 1024:
                break
            self.index += 1

    def shouldRollover(self, record):
        return datetime.now().strftime("%Y%m%d") != self.day or (
            self.path.exists() and self.path.stat().st_size + len((self.format(record) + "\n").encode()) >= 50 * 1024 * 1024)

    def doRollover(self):
        if self.stream:
            self.stream.close()
            self.stream = None
        old_day = self.day
        old_index = self.index
        self._select_file()
        if self.day == old_day and self.index <= old_index:
            self.index = old_index + 1
            self.path = self.directory / f"capacity-agent-{self.day}-{self.index:03}.log"
        self.baseFilename = str(self.path.resolve())
        # Reserve the new file before pruning so the limit includes it.
        self.path.touch(exist_ok=True)
        self._prune()

    def _prune(self):
        for path in sorted(self.directory.glob("capacity-agent-*.log"), reverse=True)[30:]:
            path.unlink()


def configure_logging(directory: Path) -> None:
    console = logging.StreamHandler()
    console.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", "%H:%M:%S"))
    file = AgentLogHandler(directory)
    file.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] [%(name)s] %(message)s"))
    logging.basicConfig(level=logging.INFO, handlers=[console, file], force=True)


def required(prompt: str) -> str:
    while True:
        value = input(prompt).strip()
        if value:
            return value


async def run_agent(server, username, password, options, transport):
    from .client import CapacityAgentClient
    name = options.agent_name.strip() or getpass.getuser()
    agent_id = create_agent_id(name, username)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    previous = {}
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            previous[sig] = signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))
    try:
        logging.info("Agent 名称：%s (%s)，并发上限 %d，每任务 CPU %d 核、内存 %d MB",
                     name, agent_id, options.max_concurrent_jobs,
                     options.cpu_cores_per_job, options.memory_limit_mb_per_job)
        from .registry import descriptors
        for model in descriptors():
            settings = options.get_solver_options(model["id"])
            logging.info("模型 %s (%s)：后端 %s，GapTolerance %.2f%%", model["id"], model["version"],
                         settings.solver_backend, settings.gap_tolerance * 100)
        await CapacityAgentClient(server, username, password, agent_id, name, options, transport=transport).run(stop)
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM):
            if sig in previous:
                signal.signal(sig, previous[sig])
            else:
                loop.remove_signal_handler(sig)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="SwitchYard Python CapacityAgent")
    parser.add_argument("--version", action="version", version=__version__)
    parser.add_argument("--config", type=Path, help="JSON 配置路径（支持注释及尾随逗号）")
    parser.add_argument("--server", default=os.getenv("SWITCHYARD_SERVER_URL"), help="SwitchYard Web 服务器基础 URL")
    parser.add_argument("--username", default=os.getenv("SWITCHYARD_USERNAME"), help="登录用户名")
    parser.add_argument("--transport", choices=("auto", "websockets", "long-polling"), default="auto")
    parser.add_argument("--check-config", action="store_true", help="校验配置后退出")
    parser.add_argument("--solve-input", type=Path, help="离线求解原始 input.json，无需连接服务端")
    parser.add_argument("--model", default=MODEL_ID, help="离线求解使用的模型 ID，默认 station-capacity-v1")
    parser.add_argument("--output", type=Path, help="离线求解结果路径，默认 output.json")
    args = parser.parse_args(argv)
    try:
        config = args.config or (Path.cwd() / "capacity-agent.json")
        if args.config is None and not config.exists():
            config = Path(str(files("capacity_agent").joinpath("capacity-agent.json")))
        options = AgentOptions.load(config)
        if args.check_config:
            print(f"配置有效：{config.resolve()}")
            return 0
        configure_logging(Path.cwd() / "logs")
        if args.solve_input:
            from .registry import get_solver
            from .storage import atomic_write
            solve = get_solver(args.model)
            settings = options.get_solver_options(args.model)
            result = solve(json.loads(args.solve_input.read_text(encoding="utf-8-sig")), options.task_resources(None),
                           lambda percent, message: logging.info("%d%%：%s", percent, message), logging.info,
                           solver_backend=settings.solver_backend, gap_tolerance=settings.gap_tolerance)
            output = args.output or Path.cwd() / "output.json"
            atomic_write(output, result)
            logging.info("求解结果：%s (%s)", output.resolve(), result["status"])
            return 0
        if args.output:
            parser.error("--output 需要同时指定 --solve-input")
        print("SwitchYard Python CapacityAgent\n==============================")
        if args.server:
            server = normalize_server_url(args.server)
        else:
            while True:
                try:
                    server = normalize_server_url(required("Web 服务器 URL（例如 https://localhost:7297）："))
                    break
                except ValueError as exc:
                    print(exc)
        username = (args.username or required("用户名：")).strip()
        if not username:
            raise ValueError("用户名不能为空。")
        password = os.environ.pop("SWITCHYARD_AGENT_PASSWORD", "")
        while not password:
            password = getpass.getpass("密码：")
        asyncio.run(run_agent(server, username, password, options, args.transport))
        return 0
    except (KeyboardInterrupt, EOFError):
        return 0
    except Exception:
        logging.exception("CapacityAgent 因异常退出")
        return 1
    finally:
        logging.shutdown()


if __name__ == "__main__":
    sys.exit(main())
