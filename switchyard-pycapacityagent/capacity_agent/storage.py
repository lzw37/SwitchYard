"""Durable delivery queues and bounded history, using the .NET agent's disk format."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
from collections import deque
from datetime import datetime, timedelta, timezone
from pathlib import Path


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def job_key(job_id: str) -> str:
    if not isinstance(job_id, str) or not job_id.strip():
        raise ValueError("任务 ID 不能为空。")
    return digest(job_id.lower())


def atomic_write(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, allow_nan=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


class ScopedStore:
    def __init__(self, root: Path, category: str, server: str, agent_id: str):
        self.directory = root / category / digest(server.rstrip("/") + "\n" + agent_id.lower())
        self.directory.mkdir(parents=True, exist_ok=True)


class ResultStore(ScopedStore):
    def __init__(self, root: Path, server: str, agent_id: str):
        super().__init__(root, "pending-results", server, agent_id)

    def load(self) -> dict[str, dict]:
        return {job_id.lower(): self.load_job(job_id) for job_id in self.load_job_ids()}

    @staticmethod
    def _read(path: Path) -> dict:
        with path.open(encoding="utf-8-sig") as stream:
            value = json.load(stream)
        if not isinstance(value, dict) or path.stem != job_key(value.get("jobId")):
            raise ValueError(f"待回传结果的任务标识无效：{path}")
        return value

    def load_job_ids(self) -> list[str]:
        # Inspect one completion at a time and retain IDs only. Large queued results
        # are never accumulated in the agent's long-lived in-memory dictionary.
        return [self._read(path)["jobId"] for path in self.directory.glob("*.json")]

    def load_job(self, job_id: str) -> dict:
        return self._read(self.directory / (job_key(job_id) + ".json"))

    def save(self, completion: dict) -> None:
        atomic_write(self.directory / (job_key(completion["jobId"]) + ".json"), completion)

    def delete(self, job_id: str) -> None:
        (self.directory / (job_key(job_id) + ".json")).unlink(missing_ok=True)


class PendingResult:
    """Keep the task identity after a successful write, or the data until disk recovers."""
    def __init__(self, store: ResultStore, job_id: str, unpersisted: dict | None = None):
        self.store, self.job_id, self.unpersisted = store, job_id, unpersisted

    def read(self) -> dict:
        if self.unpersisted is None:
            return self.store.load_job(self.job_id)
        completion = self.unpersisted
        self.store.save(completion)
        self.unpersisted = None
        return completion

    def __getitem__(self, key):
        if key == "jobId":
            return self.job_id
        return (self.unpersisted if self.unpersisted is not None else self.read())[key]


class JsonHistory(ScopedStore):
    retention_limit = 100

    def __init__(self, root: Path, server: str, agent_id: str):
        super().__init__(root, "json-history", server, agent_id)
        self.last_updated = datetime.min.replace(tzinfo=timezone.utc)
        for _, updated in self.entries():
            self.last_updated = max(self.last_updated, updated)
        self.prune()

    @staticmethod
    def read_entry(path: Path) -> dict:
        try:
            return json.loads((path / "task.json").read_text(encoding="utf-8-sig"))
        except (FileNotFoundError, ValueError):
            return {}

    def entries(self):
        for path in self.directory.iterdir():
            if len(path.name) != 64 or any(c not in "0123456789abcdefABCDEF" for c in path.name):
                continue
            if path.is_symlink():
                raise OSError(f"归档清理路径无效：{path}")
            if path.is_dir():
                value = self.read_entry(path).get("updatedAt")
                try:
                    updated = datetime.fromisoformat(value.replace("Z", "+00:00"))
                except (ValueError, AttributeError):
                    updated = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
                yield path, updated

    def prune(self) -> None:
        entries = sorted(self.entries(), key=lambda item: (-item[1].timestamp(), str(item[0])))
        for path, _ in entries[self.retention_limit:]:
            shutil.rmtree(path)

    def timestamp(self) -> str:
        self.last_updated = max(datetime.now(timezone.utc), self.last_updated + timedelta(microseconds=1))
        return self.last_updated.isoformat()

    @staticmethod
    def entry(command: dict, now: str) -> dict:
        return {"jobId": command["jobId"], "modelId": command.get("modelId", ""),
                "submittedAt": command.get("submittedAt"), "receivedAt": now, "updatedAt": now,
                "completedAt": None, "success": None, "cancelled": None, "error": None}

    def save_input(self, command: dict) -> None:
        path = self.directory / job_key(command["jobId"])
        if (path / "input.json").exists():
            return
        atomic_write(path / "input.json", command.get("input"))
        atomic_write(path / "task.json", self.entry(command, self.timestamp()))
        self.prune()

    def save_output(self, command: dict, completion: dict) -> None:
        path = self.directory / job_key(command["jobId"])
        if (path / "output.json").exists():
            return
        now = self.timestamp()
        entry = self.read_entry(path) or self.entry(command, now)
        if not (path / "input.json").exists():
            atomic_write(path / "input.json", command.get("input"))
        entry.update(updatedAt=now, completedAt=now, success=completion.get("success", False),
                     cancelled=completion.get("cancelled", False), error=completion.get("error"))
        atomic_write(path / "output.json", completion.get("result") if completion.get("result") is not None else completion)
        atomic_write(path / "task.json", entry)
        self.prune()


class LogOutbox(ScopedStore):
    """Keep the journal until both the result and all logs are acknowledged."""
    MAX_BATCH_ENTRIES = 512
    MAX_BATCH_TEXT_LENGTH = 128 * 1024
    def __init__(self, root: Path, server: str, agent_id: str):
        super().__init__(root, "pending-logs", server, agent_id)
        self.jobs: dict[str, dict] = {}
        for path in self.directory.glob("*.jsonl"):
            raw = path.read_bytes()
            lines = raw.splitlines(keepends=True)
            valid = []
            for index, line in enumerate(lines):
                try:
                    record = json.loads(line)
                except (ValueError, UnicodeError):
                    if index != len(lines) - 1:
                        raise ValueError(f"本地求解日志损坏：{path}")
                    break  # Only a torn final append can be discarded.
                job_id = record.get("jobId")
                if path.stem != job_key(job_id):
                    raise ValueError(f"本地求解日志任务标识无效：{path}")
                pending = self.jobs.setdefault(job_id.lower(), {"jobId": job_id, "sequence": 0, "entries": deque()})
                entry = record["entry"]
                if entry["sequence"] != pending["sequence"] + 1:
                    raise ValueError(f"本地求解日志序号不连续：{path}")
                pending["sequence"] = entry["sequence"]
                pending["entries"].append(entry)
                valid.append(line.rstrip(b"\r\n") + b"\n")
            with path.open("wb") as stream:
                stream.write(b"".join(valid))
                stream.flush()
                os.fsync(stream.fileno())

    def append(self, job_id: str, text: str) -> None:
        path = self.directory / (job_key(job_id) + ".jsonl")
        pending = self.jobs.setdefault(job_id.lower(), {"jobId": job_id, "sequence": 0, "entries": deque()})
        with path.open("a", encoding="utf-8") as stream:
            for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
                # Service enforces UTF-16 length; don't split a surrogate pair.
                chunks, chunk, size = [], "", 0
                for char in line:
                    units = 2 if ord(char) > 0xffff else 1
                    if size + units > 768:
                        chunks.append(chunk)
                        chunk, size = "", 0
                    chunk += char
                    size += units
                chunks.append(chunk)
                for chunk in chunks:
                    entry = {"sequence": pending["sequence"] + 1, "timestamp": utc_now(), "text": chunk}
                    stream.write(json.dumps({"jobId": job_id, "entry": entry}, ensure_ascii=False) + "\n")
                    stream.flush()
                    pending["sequence"] = entry["sequence"]
                    pending["entries"].append(entry)
            pending["dirty"] = True

    def sync(self, job_id: str) -> None:
        pending = self.jobs.get(job_id.lower())
        if pending and pending.get("dirty"):
            with (self.directory / (job_key(job_id) + ".jsonl")).open("ab") as stream:
                os.fsync(stream.fileno())
            pending["dirty"] = False

    def last_sequence(self, job_id: str) -> int:
        return self.jobs.get(job_id.lower(), {}).get("sequence", 0)

    def read_batch(self, job_id: str) -> dict:
        self.sync(job_id)
        pending = self.jobs.get(job_id.lower())
        entries, length = [], 0
        for entry in pending["entries"] if pending else []:
            size = len(entry["text"].encode("utf-16-le")) // 2
            if len(entries) >= self.MAX_BATCH_ENTRIES or length + size > self.MAX_BATCH_TEXT_LENGTH:
                break
            entries.append(entry)
            length += size
        return {"jobId": job_id, "entries": entries}

    def acknowledge(self, job_id: str, sequence: int) -> None:
        pending = self.jobs.get(job_id.lower())
        if pending:
            while pending["entries"] and pending["entries"][0]["sequence"] <= sequence:
                pending["entries"].popleft()

    def has_pending(self, job_id: str) -> bool:
        return bool(self.jobs.get(job_id.lower(), {}).get("entries"))

    def forget(self, job_id: str) -> None:
        (self.directory / (job_key(job_id) + ".jsonl")).unlink(missing_ok=True)
        self.jobs.pop(job_id.lower(), None)
