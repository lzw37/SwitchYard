"""The same public model IDs and dispatch as CapacitySolverRegistry, loaded per worker."""
from __future__ import annotations

from importlib import import_module

from . import MODEL_DESCRIPTORS

_MODULES = dict(zip((item["id"] for item in MODEL_DESCRIPTORS),
                    ("solver", "fast_solver", "complex_solver", "sequential_solver")))


def descriptors() -> list[dict]:
    return [dict(item) for item in MODEL_DESCRIPTORS]


def get_solver(model_id: str):
    module = _MODULES.get(model_id.lower()) if isinstance(model_id, str) else None
    if module is None:
        raise ValueError(f"不支持求解器 {model_id}。")
    return import_module("." + module, __package__).solve


def solve(model_id: str, source, resources=None, progress=lambda *_: None, log=lambda *_: None, **options) -> dict:
    return get_solver(model_id)(source, resources, progress, log, **options)
