"""Private worker entry point. Receives exactly one command on standard input."""
from __future__ import annotations

import ctypes
import json
import os
import sys
import threading
import traceback
from pathlib import Path

import psutil

from . import MODEL_ID
from .executor import PROGRESS_PREFIX
from .storage import atomic_write


def main() -> int:
    path, parent_id = Path(sys.argv[1]), int(sys.argv[2])
    parent = psutil.Process(parent_id)
    finished = threading.Event()
    try:
        library = ctypes.CDLL("ucrtbase.dll") if os.name == "nt" else ctypes.CDLL(None)
        flush = library.fflush
        flush.argtypes = [ctypes.c_void_p]
    except (OSError, AttributeError):
        flush = lambda _: None

    def monitor():
        while not finished.wait(0.1):
            flush(None)
            # Parent death must not leave an expensive native solve orphaned.
            if os.getppid() != parent_id or not parent.is_running():
                try:
                    print(f"求解进程退出：父进程状态异常（预期 {parent_id}，实际 {os.getppid()}）。",
                          file=sys.stderr, flush=True)
                finally:
                    # The agent may already have closed our stderr pipe.
                    os._exit(1)

    watcher = threading.Thread(target=monitor, daemon=True)
    watcher.start()
    completion = {"jobId": "", "success": False, "cancelled": False, "error": None, "result": None}
    try:
        command = json.load(sys.stdin)
        completion["jobId"] = command["jobId"]
        if command.get("modelId", "").lower() != MODEL_ID:
            raise ValueError(f"不支持求解器 {command.get('modelId')}。")
        from .solver import solve
        def report(percent, message):
            print(PROGRESS_PREFIX + json.dumps({"percent": percent, "message": message}, ensure_ascii=False), flush=True)
        completion["result"] = solve(command["input"], command.get("resources"), report, lambda line: print(line, flush=True),
                                     solver_backend=command["solverBackend"])
        completion["success"] = True
    except Exception as exc:
        completion["error"] = str(exc)
        traceback.print_exc()
    finally:
        finished.set()
        watcher.join()
        flush(None)
    atomic_write(path, completion)
    return 0 if completion["success"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
