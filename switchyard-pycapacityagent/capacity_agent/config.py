"""Configuration and identity compatible with CapacityAgentOptions / Program.cs."""
from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from . import MODEL_DESCRIPTORS, MODEL_ID

MIB = 1024 * 1024


def normalize_solver_backend(value: str) -> str:
    if isinstance(value, str):
        name = value.strip().upper().replace("_", "-")
        if name in ("SAT", "CPSAT"):
            name = "CP-SAT"
        if name in ("SCIP", "CBC", "CP-SAT"):
            return name
    raise ValueError("solverBackend 必须为 SCIP、CBC 或 CP-SAT。")


def normalize_server_url(value: str) -> str:
    parts = urlsplit(value.strip())
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ValueError("请输入有效的 HTTP 或 HTTPS URL。")
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("服务器 URL 不应包含账号、密码、查询参数或片段。")
    port = parts.port
    host = parts.hostname.lower()
    host = f"[{host}]" if ":" in host else host
    if port and (parts.scheme.lower(), port) not in (("http", 80), ("https", 443)):
        host += f":{port}"
    return urlunsplit((parts.scheme.lower(), host, parts.path.rstrip("/") + "/", "", ""))


def create_agent_id(name: str, username: str) -> str:
    return "agent-" + hashlib.sha256(f"{name}\n{username}".encode()).hexdigest()[:16]


def loads_jsonc(text: str):
    # Tokenize strings first so URLs, escaped quotes and comment-like passwords survive.
    tokens = r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/'
    text = re.sub(tokens, lambda m: m[0] if m[0].startswith('"') else " ", text)
    text = re.sub(r'"(?:\\.|[^"\\])*"|,\s*(?=[}\]])',
                  lambda m: m[0] if m[0].startswith('"') else "", text)
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"JSON 配置重复字段：{key}")
            result[key] = value
        return result
    return json.loads(text, object_pairs_hook=unique_object)


@dataclass
class SolverOptions:
    solver_backend: str = "SCIP"
    gap_tolerance: float = 0.01

    @classmethod
    def load(cls, value, location: str = "solvers") -> SolverOptions:
        if not isinstance(value, dict):
            raise ValueError(f"{location} 的参数必须为对象。")
        fields = {"solverbackend": "solver_backend", "gaptolerance": "gap_tolerance"}
        normalized = {}
        for key, item in value.items():
            name = fields.get(key.lower())
            if name is None:
                raise ValueError(f"{location}.{key} 不是支持的求解参数。")
            if name in normalized:
                raise ValueError(f"{location}.{key} 重复配置了同一参数。")
            normalized[name] = item
        result = cls(**normalized)
        result.validate(location)
        return result

    def validate(self, location: str = "solvers") -> None:
        try:
            self.solver_backend = normalize_solver_backend(self.solver_backend)
        except ValueError as exc:
            raise ValueError(f"{location}.{exc}") from exc
        if type(self.gap_tolerance) not in (int, float) or not math.isfinite(self.gap_tolerance) or not 0 <= self.gap_tolerance <= 1:
            raise ValueError(f"{location}.gapTolerance 必须为 0 到 1 之间的有限数值，例如 0.01 表示 1%。")


@dataclass
class AgentOptions:
    agent_name: str = ""
    state_directory: str = ""
    solvers: dict[str, SolverOptions] = field(default_factory=dict)
    max_concurrent_jobs: int = 2
    cpu_cores_per_job: int = 2
    memory_limit_mb_per_job: int = 2048
    status_report_interval_seconds: int = 2
    connection_timeout_seconds: int = 30
    hub_invocation_timeout_seconds: int = 30
    reconnect_interval_seconds: int = 5
    allow_all_users: bool = False
    allowed_users: list[str] = field(default_factory=list)

    @property
    def memory_limit_bytes_per_job(self) -> int:
        return self.memory_limit_mb_per_job * MIB

    @classmethod
    def load(cls, path: str | Path) -> AgentOptions:
        data = loads_jsonc(Path(path).read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError(f"CapacityAgent 配置必须为 JSON 对象：{path}")
        for key in data:
            if key.lower() in ("solverbackend", "gaptolerance"):
                raise ValueError(f'{path} 中 {key} 已改为按模型配置，请移入 solvers[模型ID]，例如 solvers["{MODEL_ID}"].{key}。')
        names = {key.replace("_", "").lower(): key for key in cls.__dataclass_fields__}
        options = cls(**{names[key.lower()]: val for key, val in data.items() if key.lower() in names})
        options.validate()
        return options

    def validate(self) -> None:
        if not isinstance(self.solvers, dict):
            raise ValueError("solvers 必须为按模型 ID 索引的对象。")
        known = {model["id"] for model in MODEL_DESCRIPTORS}
        normalized = {}
        for model_id, settings in self.solvers.items():
            if not isinstance(model_id, str) or model_id.lower() not in known:
                raise ValueError(f"solvers[{model_id}] 不是已注册的求解模型 ID。")
            key = model_id.lower()
            if key in normalized:
                raise ValueError(f"solvers[{model_id}] 重复配置了同一求解器。")
            if not isinstance(settings, SolverOptions):
                settings = SolverOptions.load(settings, f"solvers[{model_id}]")
            settings.validate(f"solvers[{model_id}]")
            normalized[key] = settings
        self.solvers = normalized
        for name, low, high in (("max_concurrent_jobs", 1, 128), ("cpu_cores_per_job", 1, 128),
                                ("memory_limit_mb_per_job", 256, 1_048_576),
                                ("status_report_interval_seconds", 1, 60),
                                ("connection_timeout_seconds", 1, 300),
                                ("hub_invocation_timeout_seconds", 1, 300),
                                ("reconnect_interval_seconds", 1, 60)):
            value = getattr(self, name)
            if type(value) is not int or not low <= value <= high:
                raise ValueError(f"{name} 必须为 {low} 到 {high} 之间的整数。")
        if not isinstance(self.agent_name, str) or not isinstance(self.state_directory, str):
            raise ValueError("agentName/stateDirectory 必须为字符串。")
        if type(self.allow_all_users) is not bool:
            raise ValueError("allowAllUsers 必须为布尔值。")
        if self.allowed_users is None:
            self.allowed_users = []
        if not isinstance(self.allowed_users, list):
            raise ValueError("allowedUsers 必须为数组。")
        users = {}
        for user in self.allowed_users:
            if user is None:
                continue
            if not isinstance(user, str):
                raise ValueError("allowedUsers 必须包含字符串。")
            if user.strip():
                users.setdefault(user.strip().lower(), user.strip())
        self.allowed_users = list(users.values())
        if len(users) > 500 or any(len(user.encode("utf-16-le")) // 2 > 100 for user in users.values()):
            raise ValueError("allowedUsers 最多包含 500 个用户名，且每项不能超过 100 个字符。")

    def get_solver_options(self, model_id: str) -> SolverOptions:
        # Each omitted model uses independent defaults, never another model's configuration.
        return next((value for key, value in self.solvers.items() if key.lower() == model_id.lower()), SolverOptions())

    def task_resources(self, requested: dict | None) -> dict:
        requested = requested or {}
        def limit(name: str, maximum: int, minimum: int) -> int:
            value = requested.get(name, 0)
            if type(value) is not int:
                raise ValueError(f"{name} 必须为整数。")
            return max(minimum, min(value, maximum) if value > 0 else maximum)
        return {"cpuCoreCount": limit("cpuCoreCount", self.cpu_cores_per_job, 1),
                "memoryLimitBytes": limit("memoryLimitBytes", self.memory_limit_bytes_per_job, 256 * MIB)}
