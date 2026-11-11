"""Python port of MIPCapacitySolver (model 2.5.0), using the same OR-Tools release."""
from __future__ import annotations

import math
import time
from collections.abc import Callable
from itertools import combinations

from ortools.linear_solver import pywraplp

from . import MODEL_ID
from .config import normalize_solver_backend
from .domain import CapacityProblem, validate_mip_problem
from .process import location_key, location_parts
from .storage import utc_now


def format_time(seconds: float) -> str:
    ticks = round(abs(seconds) * 10_000_000)
    whole, fraction = divmod(ticks, 10_000_000)
    days, whole = divmod(whole, 86400)
    hours, whole = divmod(whole, 3600)
    minutes, whole = divmod(whole, 60)
    clock = f"{hours:02}:{minutes:02}:{whole:02}"
    if fraction:
        clock += "." + f"{fraction:07}".rstrip("0")
    return ("-" if seconds < 0 else "") + (f"D+{days} " if days else "") + clock


def clean(value: float, lower: float, upper: float) -> float:
    return round(max(lower, min(value, upper)), 7)


def time_variable(solver, lower, upper, original, fixed, settings, name):
    """Intersect the shift window, process horizon and fixed time as variable bounds."""
    lower = max(0, lower)
    if original is not None:
        lower = max(lower, original - settings["leftShiftToleranceSeconds"])
        upper = min(upper, original + settings["rightShiftToleranceSeconds"])
    if fixed is not None:
        lower, upper = max(lower, fixed), min(upper, fixed)
    if lower > upper:
        # An empty window is infeasible, not a malformed variable with reversed bounds.
        solver.RowConstraint(1, 1, "empty_window_" + name)
    return solver.NumVar(lower, max(lower, upper), name)


def configure_gap(solver, backend: str, gap_tolerance: float):
    """Mirror CapacitySolverGapTolerance, including the CP-SAT-specific parameter."""
    if type(gap_tolerance) not in (int, float) or not math.isfinite(gap_tolerance) or not 0 <= gap_tolerance <= 1:
        raise ValueError("gapTolerance 必须为 0 到 1 之间的有限数值。")
    if backend == "CP-SAT" and not solver.SetSolverSpecificParametersAsString(f"relative_gap_limit: {gap_tolerance!r}"):
        raise RuntimeError("CP-SAT 未接受 gapTolerance 参数。")
    parameters = pywraplp.MPSolverParameters()
    parameters.SetDoubleParam(pywraplp.MPSolverParameters.RELATIVE_MIP_GAP, gap_tolerance)
    return parameters


def solve(source: dict | CapacityProblem, resources: dict | None = None,
          progress: Callable[[int, str], None] = lambda *_: None,
          log: Callable[[str], None] = lambda *_: None, *, native_output: bool = True,
          solver_backend: str = "SCIP", gap_tolerance: float = 0.01) -> dict:
    backend = normalize_solver_backend(solver_backend)
    problem = source if isinstance(source, CapacityProblem) else CapacityProblem.build(source)
    validate_mip_problem(problem)
    progress(10, "输入数据校验完成")
    solver = pywraplp.Solver.CreateSolver(backend)
    if solver is None:
        raise RuntimeError(f"配置的求解器 {backend} 在当前 OR-Tools 运行环境中不可用，请检查 solverBackend 配置及安装包。")
    if native_output:
        solver.EnableOutput()
    settings, horizon = problem.settings, problem.horizon
    resources = resources or {"cpuCoreCount": 1, "memoryLimitBytes": 0}
    time_limit = max(1, min(settings["timeLimitSeconds"], 86400))
    threads = min(max(1, min(settings["threadCount"], 128)), max(1, min(resources.get("cpuCoreCount", 1), 128)))
    solver.SetTimeLimit(time_limit * 1000)
    solver.SetNumThreads(threads)
    parameters = configure_gap(solver, backend, gap_tolerance)
    if backend == "SCIP" and resources.get("memoryLimitBytes", 0) > 0:
        memory = max(1, resources["memoryLimitBytes"] // (1024 * 1024))
        if not solver.SetSolverSpecificParametersAsString(f"limits/memory = {memory}"):
            log(f"SCIP 未接受每任务内存上限参数：{memory} MB")

    movements = [movement for train in problem.trains for movement in train.movements]
    occupations = [o for o in problem.input["routeOccupations"] if o is not None] + [o for m in movements for o in m.input["cellOccupationOverrides"]]
    shifts = [o.get(key, 0) for o in occupations for key in ("startOccupationShiftSeconds", "endOccupationShiftSeconds")]
    if any(not isinstance(value, (float, int)) or not math.isfinite(value) for value in shifts):
        raise ValueError("轨道电路占用时间参数必须为有限数值。")
    lower = min(-horizon, min(shifts, default=0))
    upper = max(2 * horizon, horizon + max(shifts, default=0))
    big_m = max(300000, 2 * (upper - lower) + horizon)
    starts, ends, selected, occupation_starts, occupation_ends = {}, {}, {}, {}, {}
    for m in movements:
        process = problem.trains[m.train_index].process
        limit = horizon if process is not None else min(86400, horizon)
        # Saved event times may already precede the unchanged process origin.
        name = f"{m.train_index}_{m.index}"
        starts[m.key] = time_variable(solver, 0, limit, m.input["originalStartSeconds"], None, settings, "a_" + name)
        ends[m.key] = time_variable(solver, 0, limit, m.input["originalEndSeconds"], None, settings, "d_" + name)
        for index, route in enumerate(m.routes):
            selected[m.key, route.id] = solver.BoolVar(f"x_{name}_{index}")
        for index, cell in enumerate(m.cells):
            occupation_starts[m.key, cell] = solver.NumVar(lower, upper, f"s_{name}_{index}")
            occupation_ends[m.key, cell] = solver.NumVar(lower, upper, f"e_{name}_{index}")
    progress(30, "决策变量创建完成")
    for m in movements:
        start, end = starts[m.key], ends[m.key]
        item = m.input
        solver.Add(end - start >= item["minDurationSeconds"])
        solver.Add(end - start <= item["maxDurationSeconds"])
        solver.Add(solver.Sum(selected[m.key, route.id] for route in m.routes) == 1)

    event_vars = {}
    for train_index, train in enumerate(problem.trains):
        if train.process is None:
            for previous, current in zip(train.movements, train.movements[1:]):
                solver.Add(ends[previous.key] == starts[current.key])
                for first in previous.routes:
                    for second in current.routes:
                        if first.cells[-1] != second.cells[0]:
                            solver.Add(selected[previous.key, first.id] + selected[current.key, second.id] <= 1)
            continue
        process = train.process
        locations, anchor_routes = {}, {}
        by_movement = {m.input["id"]: m for m in train.movements}
        for anchor_index, anchor in enumerate(process["anchors"]):
            variables = []
            for route_index, route_id in enumerate(anchor["routeIds"]):
                route_id = problem.routes[route_id.lower()].id
                var = solver.BoolVar(f"anchor_{train_index}_{anchor_index}_{route_index}")
                anchor_routes[anchor["id"], route_id] = var
                variables.append(var)
                if anchor.get("movementId") is not None:
                    movement = by_movement[anchor["movementId"]]
                    solver.Add(var == selected.get((movement.key, route_id), 0))
            solver.Add(solver.Sum(variables) == 1)
        endpoint_bounds = {event["id"]: (0, horizon) for event in process["events"]}
        for m in train.movements:
            for side, variables in (("start", starts), ("end", ends)):
                event_id = m.input[side + "EventId"]
                lo, hi = endpoint_bounds[event_id]
                endpoint_bounds[event_id] = (max(lo, variables[m.key].lb()), min(hi, variables[m.key].ub()))
        for event_index, event in enumerate(process["events"]):
            event_id = event["id"]
            lo, hi = endpoint_bounds[event_id]
            var = time_variable(solver, lo, hi, event.get("originalTimeSeconds"), event.get("fixedTimeSeconds"),
                                settings, f"event_{train_index}_{event_index}")
            event_vars[train_index, event_id] = var
            if not event["locationIds"]:
                continue
            for index, key in enumerate(event["locationIds"]):
                locations[event_id, key] = solver.BoolVar(f"location_{train_index}_{event_index}_{index}")
                _, anchor_id, route_id = location_parts(key)
                choice = event["anchorChoicesByLocation"].get(key)
                if choice is not None:
                    anchor_id, route_id = choice["anchorId"], choice["routeId"]
                if anchor_id is not None and route_id is not None:
                    route_id = problem.routes[route_id.lower()].id
                    solver.Add(locations[event_id, key] <= anchor_routes[anchor_id, route_id])
            solver.Add(solver.Sum(locations[event_id, key] for key in event["locationIds"]) == 1)
        events = {ev["id"]: ev for ev in process["events"]}
        for m in train.movements:
            for side, variables in (("start", starts), ("end", ends)):
                event_id = m.input[side + "EventId"]
                solver.Add(variables[m.key] == event_vars[train_index, event_id])
                if not events[event_id]["locationIds"]:
                    continue
                choices = {key.lower(): values for key, values in m.input[side + "LocationsByRoute"].items()}
                for route in m.routes:
                    permitted = list(dict.fromkeys(location_key(loc) for loc in choices.get(route.id.lower(), [])
                                                    if location_key(loc) in events[event_id]["locationIds"]))
                    solver.Add(selected[m.key, route.id] <= solver.Sum(locations[event_id, key] for key in permitted))
        for precedence in process["precedences"]:
            elapsed = event_vars[train_index, precedence["followingEventId"]] - event_vars[train_index, precedence["leadingEventId"]]
            solver.Add(elapsed >= precedence["intervalSeconds"])
            if precedence["isExact"]:
                solver.Add(elapsed <= precedence["intervalSeconds"])

    for m in movements:
        for route in m.routes:
            chosen = selected[m.key, route.id]
            for cell in route.cells:
                start_shift, end_shift = m.windows[route.id, cell]
                for occupation, variable, shift in ((occupation_starts[m.key, cell], starts[m.key], start_shift),
                                                     (occupation_ends[m.key, cell], ends[m.key], end_shift)):
                    solver.Add(occupation + big_m * (1 - chosen) >= variable + shift)
                    solver.Add(occupation <= variable + shift + big_m * (1 - chosen))
    for first, second in combinations(movements, 2):
        if first.train_index == second.train_index:
            continue
        for cell in first.cells:
            if cell not in second.cells:
                continue
            uses_first = solver.Sum(selected[first.key, route.id] for route in first.routes if cell in route.cells)
            uses_second = solver.Sum(selected[second.key, route.id] for route in second.routes if cell in route.cells)
            before = solver.BoolVar(f"y_{first.key}_{second.key}_{cell}")
            relaxation = big_m * (2 - uses_first - uses_second)
            solver.Add(occupation_starts[second.key, cell] >= occupation_ends[first.key, cell] - big_m * (1 - before) - relaxation)
            solver.Add(occupation_starts[first.key, cell] >= occupation_ends[second.key, cell] - big_m * before - relaxation)
    objective = settings["objective"].strip().lower()
    solver.Minimize(solver.Sum(ends[m.key] - starts[m.key] if objective == "min-duration" else
                               ends[m.key] + starts[m.key] if objective == "min-start-and-end" else ends[m.key]
                               for m in movements))
    progress(55, "模型创建完成，开始调用 OR-Tools 求解")
    log(f"OR-Tools 求解开始：后端 {backend}，版本 {solver.SolverVersion()}，变量 {solver.NumVariables()}，约束 {solver.NumConstraints()}，时限 {time_limit} 秒，线程 {threads}，相对间隙 {gap_tolerance}")
    began = time.monotonic()
    status = solver.Solve(parameters)
    elapsed = time.monotonic() - began
    status_name = {solver.OPTIMAL: "optimal", solver.FEASIBLE: "feasible", solver.INFEASIBLE: "infeasible",
                   solver.UNBOUNDED: "unbounded", solver.ABNORMAL: "abnormal", solver.MODEL_INVALID: "model-invalid"}.get(status, "not-solved")
    log(f"OR-Tools 求解结束：状态 {status_name}，耗时 {elapsed:.3f} 秒，迭代 {solver.iterations()}，分支 {solver.nodes()}")
    result = {"modelId": MODEL_ID, "solver": solver.SolverVersion(), "status": status_name,
              "hasSolution": status in (solver.OPTIMAL, solver.FEASIBLE), "objectiveValue": 0,
              "bestBound": 0, "mipGap": 0, "solveTimeSeconds": elapsed, "trainCount": len(problem.trains),
              "totalOccupationTimeSeconds": 0, "capacityValue": 0, "completedAt": utc_now(), "warnings": [], "trains": []}
    if result["hasSolution"]:
        value, bound = solver.Objective().Value(), solver.Objective().BestBound()
        result["objectiveValue"] = value if math.isfinite(value) else 0
        result["bestBound"] = bound if math.isfinite(bound) else 0
        result["mipGap"] = 0 if abs(result["objectiveValue"]) < 1e-9 else max(0, (result["objectiveValue"] - result["bestBound"]) / abs(result["objectiveValue"]))
        last_end = 0
        for train_index, train in enumerate(problem.trains):
            output = {"id": train.input["id"], "trainType": train.input["trainType"],
                      "calculationParameterSetId": train.input["calculationParameterSetId"], "movements": [],
                      "eventTimes": {event["id"]: clean(event_vars[train_index, event["id"]].solution_value(), 0, horizon)
                                     for event in train.process["events"]} if train.process else {}}
            for m in train.movements:
                route = next(route for route in sorted(m.routes, key=lambda r: r.id.lower()) if selected[m.key, route.id].solution_value() > 0.5)
                start, end = clean(starts[m.key].solution_value(), 0, horizon), clean(ends[m.key].solution_value(), 0, horizon)
                movement = {"id": m.input["id"], "name": m.input["name"], "routeId": route.id,
                            "startSeconds": start, "endSeconds": end, "startTime": format_time(start),
                            "endTime": format_time(end), "cellOccupations": []}
                for cell in route.cells:
                    start = clean(occupation_starts[m.key, cell].solution_value(), lower, upper)
                    end = clean(occupation_ends[m.key, cell].solution_value(), lower, upper)
                    last_end = max(last_end, end)
                    movement["cellOccupations"].append({"cellId": cell, "startSeconds": start, "endSeconds": end,
                                                         "startTime": format_time(start), "endTime": format_time(end)})
                output["movements"].append(movement)
            result["trains"].append(output)
        result["totalOccupationTimeSeconds"] = last_end
        result["capacityValue"] = len(problem.trains) * 64800 / last_end if last_end > 0 else 0
        progress(90, "求解完成，正在解析结果")
    progress(100, "求解结果已生成")
    return result
