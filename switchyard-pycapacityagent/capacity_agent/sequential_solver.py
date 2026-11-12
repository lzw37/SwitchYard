"""TrainByTrainMIPCapacitySolver parity: retain discrete choices, reoptimize all times."""
from __future__ import annotations

import time
from dataclasses import dataclass, field

from ortools.linear_solver import pywraplp

from .complex_solver import build_model, parse_solution, value
from .config import normalize_solver_backend
from .domain import CapacityProblem, Train
from .process import finite
from .storage import utc_now

MODEL_ID = "station-capacity-train-by-train-v1"


@dataclass
class FixedChoices:
    """A solve-local discrete solution; continuous times are deliberately never stored."""

    trains: set[int] = field(default_factory=set)
    routes: dict = field(default_factory=dict)
    anchors: dict = field(default_factory=dict)
    locations: dict = field(default_factory=dict)
    orders: dict = field(default_factory=dict)

    @staticmethod
    def _selected(options):
        chosen = [key for key, selection in options if value(selection) > 0.5]
        if len(chosen) != 1:
            raise ValueError("逐列加车未获得唯一的离散选择结果。")
        return chosen[0]

    def capture(self, problem: CapacityProblem, trains: list[Train], model) -> None:
        for train in trains:
            index = next(i for i, item in enumerate(problem.trains) if item is train)
            if index in self.trains:
                continue
            for movement in train.movements:
                self.routes[movement.key] = self._selected(
                    (route.id, model.selected[movement.key, route.id])
                    for route in model.routes[movement.key])
            if train.process is not None:
                for anchor in train.process["anchors"]:
                    self.anchors[index, anchor["id"]] = self._selected(
                        (route_id, selected)
                        for (owner, anchor_id, route_id), selected in model.anchor_routes.items()
                        if owner == index and anchor_id == anchor["id"])
                if train.process["anchors"]:
                    for event in train.process["events"]:
                        choices = [(location, selected)
                                   for (owner, event_id, location), selected in model.locations.items()
                                   if owner == index and event_id == event["id"]]
                        if choices:
                            self.locations[index, event["id"]] = self._selected(choices)
            self.trains.add(index)

        # Only occupied cells survive into the next round; never freeze an unused alternative.
        for (first, second, cell), order in model.orders.items():
            if (cell in problem.routes[self.routes[first].lower()].cells and
                    cell in problem.routes[self.routes[second].lower()].cells):
                self.orders[first, second, cell] = value(order) > 0.5

    def build_round(self, problem: CapacityProblem, solver, trains: list[Train]):
        return build_model(problem, solver, trains=trains, fixed_routes=self.routes,
                           fixed_anchors=self.anchors, fixed_locations=self.locations,
                           fixed_orders=self.orders, fixed_trains=self.trains)


def first_event_start(train: Train) -> float:
    process = train.process
    first = next(iter(process["events"]), None) if process is not None else None
    reference = first.get("originalTimeSeconds") if first else None
    if reference is None and first:
        reference = first.get("fixedTimeSeconds")
    if reference is None and first:
        reference = next((movement.input["originalStartSeconds"] for movement in train.movements
                          if movement.input.get("startEventId") == first["id"]), None)
        if reference is None:
            reference = next((movement.input["originalEndSeconds"] for movement in train.movements
                              if movement.input.get("endEventId") == first["id"]), None)
    if reference is None:
        reference = process["originSeconds"] if process is not None else (
            train.movements[0].input["originalStartSeconds"] if train.movements else 0)
    if not finite(reference) or reference < 0:
        raise ValueError(f"列车 {train.input['id']} 的首事件参考时刻无效。")
    return reference


def solve(source: dict | CapacityProblem, resources: dict | None = None,
          progress=lambda *_: None, log=lambda *_: None, *, native_output: bool = True,
          solver_backend: str = "SCIP", gap_tolerance: float = 0.01) -> dict:
    backend = normalize_solver_backend(solver_backend)
    if not finite(gap_tolerance) or not 0 <= gap_tolerance <= 1:
        raise ValueError("gapTolerance 必须为 0 到 1 之间的有限数值。")
    problem = source if isinstance(source, CapacityProblem) else CapacityProblem.build(source)
    # Python's stable sort preserves the input order when first-event times tie.
    trains = sorted(problem.trains, key=first_event_start)
    choices = FixedChoices()
    accepted = []
    warnings = []
    result = None
    started = time.monotonic()
    budget = max(1, min(problem.settings["timeLimitSeconds"], 86400))
    resources = resources or {}
    threads = min(max(1, min(problem.settings["threadCount"], 128)),
                  max(1, min(resources.get("cpuCoreCount", 1), 128)))
    log(f"GapTolerance = {gap_tolerance:g}")
    progress(0, f"按首事件时刻排序完成，已处理 0/{len(trains)} 列车")

    for index in range(max(1, len(trains))):
        solver = pywraplp.Solver.CreateSolver("SAT" if backend == "CP-SAT" else backend)
        if solver is None:
            raise RuntimeError(f"当前 OR-Tools 运行环境不支持 {backend} 求解器。")
        if native_output:
            solver.EnableOutput()
        solver.SetNumThreads(threads)
        parameters = pywraplp.MPSolverParameters()
        parameters.SetDoubleParam(pywraplp.MPSolverParameters.RELATIVE_MIP_GAP, gap_tolerance)
        if backend == "CP-SAT" and not solver.SetSolverSpecificParametersAsString(
                f"relative_gap_limit: {gap_tolerance:.17g}"):
            raise RuntimeError("CP-SAT 未接受 gapTolerance 参数。")
        memory_limit = resources.get("memoryLimitBytes", 0)
        if backend == "SCIP" and memory_limit > 0:
            memory_mb = max(1, memory_limit // (1024 * 1024))
            if not solver.SetSolverSpecificParametersAsString(f"limits/memory = {memory_mb}"):
                log(f"SCIP 未接受每任务内存上限参数：{memory_mb} MB")

        prefix = accepted + trains[index:index + 1]
        label = "空计划" if not trains else f"第 {index + 1}/{len(trains)} 列：{trains[index].input['id']}"
        progress(100 * index // max(1, len(trains)), f"逐列加车，已处理 {index}/{len(trains)} 列车，正在建模，{label}")
        model = choices.build_round(problem, solver, prefix)
        remaining_ms = budget * 1000 - int((time.monotonic() - started) * 1000)
        status = pywraplp.Solver.NOT_SOLVED
        if remaining_ms > 0:
            solver.SetTimeLimit(remaining_ms)
            log(f"逐列加车 {label}，变量 {solver.NumVariables()}，约束 {solver.NumConstraints()}，"
                f"自由顺序 {len(model.orders)}，已定顺序 {len(model.fixed_orders)}")
            status = solver.Solve(parameters)
        if status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
            failure = parse_solution(problem, solver, model, status, time.monotonic() - started, model_id=MODEL_ID)
            if status == pywraplp.Solver.INFEASIBLE and trains:
                warning = f"列车 {trains[index].input['id']} 在保留已加入列车离散选择的条件下不可行，已跳过；返回结果不包含该列车。"
                warnings.append(warning)
                log(warning)
                failure["trainCount"] = len(accepted)
                if result is None:
                    result = failure
                if index + 1 < len(trains):
                    progress(100 * (index + 1) // len(trains), f"{label} 不可行，已跳过，已处理 {index + 1}/{len(trains)} 列车")
            else:
                # A time limit or backend error does not establish infeasibility.
                failure["trainCount"] = len(trains)
                failure["warnings"] = warnings
                log(f"逐列加车停止，{label} 未获得可行解（{failure['status']}），此前已加入 {len(accepted)} 列")
                progress(100, f"逐列加车未完成（{failure['status']}）")
                return failure
        else:
            # Keep a detached snapshot in case the final train is skipped.
            result = parse_solution(problem, solver, model, status, time.monotonic() - started, model_id=MODEL_ID)
            if len(trains) > 1:
                result["status"] = "feasible"
                result["bestBound"] = sum(variable.lb() for variable in model.events.values())
                objective = result["objectiveValue"]
                result["mipGap"] = 0 if abs(objective) < 1e-9 else max(0, (objective - result["bestBound"]) / abs(objective))
            if trains:
                accepted.append(trains[index])
            if index + 1 < len(trains):
                choices.capture(problem, prefix, model)
                progress(100 * (index + 1) // len(trains), f"{label} 加入成功，已处理 {index + 1}/{len(trains)} 列车，已保留选中的候选项和活动顺序")
        # Drop the completed native model before constructing the next round.
        del model, solver, parameters
    if result is None:
        raise RuntimeError("逐列加车未生成结果。")
    result["warnings"] = warnings
    result["solveTimeSeconds"] = time.monotonic() - started
    result["completedAt"] = utc_now()
    summary = (f"逐列加车完成，已加入 {result['trainCount']}/{len(trains)} 列车" if result["hasSolution"]
               else f"逐列加车未完成（{result['status']}）")
    if warnings:
        summary += f"，已跳过 {len(warnings)} 列不可行列车，详见结果提示"
    progress(100, summary)
    return result
