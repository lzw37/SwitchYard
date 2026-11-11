"""Event-based complex MIP, matching ComplexMIPCapacitySolver.

The event objective, anchored endpoints, per-variable big-M bounds and mutual
exclusion between activities of the same train are intentional model semantics.
The builder is also used by the train-by-train solver with fixed discrete choices.
"""
from __future__ import annotations

import math
import time
from collections import defaultdict
from dataclasses import dataclass, field
from itertools import combinations

from ortools.linear_solver import pywraplp

from .config import normalize_solver_backend
from .domain import CapacityProblem
from .process import location_key, location_parts
from .solver import format_time
from .storage import utc_now

MODEL_ID = "station-capacity-complex-v1"


@dataclass
class Model:
    trains: list
    horizon: float
    events: dict = field(default_factory=dict)
    selected: dict = field(default_factory=dict)
    anchor_routes: dict = field(default_factory=dict)
    locations: dict = field(default_factory=dict)
    occupation_starts: dict = field(default_factory=dict)
    occupation_ends: dict = field(default_factory=dict)
    orders: dict = field(default_factory=dict)
    fixed_orders: dict = field(default_factory=dict)
    routes: dict = field(default_factory=dict)
    cells: dict = field(default_factory=dict)
    cell_usages: dict = field(default_factory=dict)


def value(variable_or_constant):
    return variable_or_constant.solution_value() if hasattr(variable_or_constant, "solution_value") else variable_or_constant


def read_time(variable):
    result = variable.solution_value()
    if not math.isfinite(result):
        raise ValueError(f"决策变量 {variable.name()} 返回了无效的时刻。")
    return round(max(variable.lb(), min(result, variable.ub())), 7)


def time_horizon(problem):
    reference = 0
    for train in problem.trains:
        if train.process is None:
            continue
        times = [train.process["originSeconds"]]
        times.extend(m.input[key] for m in train.movements for key in ("originalStartSeconds", "originalEndSeconds"))
        times.extend(event[key] for event in train.process["events"]
                     for key in ("originalTimeSeconds", "fixedTimeSeconds") if event.get(key) is not None)
        if any(not math.isfinite(item) or item < 0 for item in times):
            raise ValueError(f"列车 {train.input['id']} 的参考时刻无效。")
        reference = max(reference, *times)
    horizon = max(problem.input["horizonSeconds"], reference + problem.settings["rightShiftToleranceSeconds"])
    if not math.isfinite(horizon) or horizon <= 0:
        raise ValueError("求解时域必须是正的有限秒数。")
    return horizon


def _make_time(solver, lower, upper, name):
    lower = max(0, lower)
    if lower > upper:
        solver.RowConstraint(1, 1, "empty_window_" + name)
    return solver.NumVar(lower, max(lower, upper), name)


def _big_m(difference):
    if not math.isfinite(difference):
        raise ValueError("无法从时刻变量边界计算有限的 big-M。")
    return max(0, difference)


def build_model(problem, solver, *, trains=None, fixed_routes=None, fixed_anchors=None,
                fixed_locations=None, fixed_orders=None, fixed_trains=None):
    """Build a full model or a prefix with previously accepted discrete decisions.

    Keys use original train/movement indices, so they remain stable across rounds.
    Fixed routes eliminate unused route/cell variables without fixing event times.
    """
    fixed_routes, fixed_anchors = fixed_routes or {}, fixed_anchors or {}
    fixed_locations, fixed_orders = fixed_locations or {}, fixed_orders or {}
    train_indices = {id(train): index for index, train in enumerate(problem.trains)}
    indexed_trains = [(train_indices[id(train)], train) for train in (problem.trains if trains is None else trains)]
    model = Model(indexed_trains, time_horizon(problem))
    settings = problem.settings
    if settings["leftShiftToleranceSeconds"] < 0 or settings["rightShiftToleranceSeconds"] < 0:
        raise ValueError("时间移位容差不能为负数。")
    by_cell = defaultdict(list)
    for train_index, train in indexed_trains:
        process = train.process
        if process is None:
            if train.movements:
                raise ValueError(f"列车 {train.input['id']} 的活动缺少可用于建模的起止事件时刻。")
            continue
        bounds = {event["id"]: (0, model.horizon) for event in process["events"]}

        def window(event_id, original=None, fixed=None):
            lower, upper = bounds[event_id]
            if original is not None:
                lower = max(lower, original - settings["leftShiftToleranceSeconds"])
                upper = min(upper, original + settings["rightShiftToleranceSeconds"])
            if fixed is not None:
                lower, upper = max(lower, fixed), min(upper, fixed)
            bounds[event_id] = lower, upper

        for event in process["events"]:
            window(event["id"], event.get("originalTimeSeconds"), event.get("fixedTimeSeconds"))
        for movement in train.movements:
            for side in ("start", "end"):
                event_id = movement.input.get(side + "EventId")
                if event_id not in bounds:
                    raise ValueError(f"列车 {train.input['id']} 的活动 {movement.input['id']} 缺少可用于建模的起止事件时刻。")
                window(event_id, movement.input["original" + side.title() + "Seconds"])
        for index, event in enumerate(process["events"]):
            key = train_index, event["id"]
            model.events[key] = _make_time(solver, *bounds[event["id"]], f"t_{train_index}_{index}")
            if process["anchors"]:
                fixed = fixed_locations.get(key)
                for location_index, location in enumerate(event["locationIds"]):
                    if fixed is not None and location != fixed:
                        continue
                    model.locations[*key, location] = (1.0 if fixed is not None else
                        solver.BoolVar(f"event_location_{train_index}_{index}_{location_index}"))
        for anchor_index, anchor in enumerate(process["anchors"]):
            fixed = fixed_anchors.get((train_index, anchor["id"]))
            for route_index, route_id in enumerate(anchor["routeIds"]):
                route_id = problem.routes[route_id.lower()].id
                if fixed is not None and route_id != fixed:
                    continue
                model.anchor_routes[train_index, anchor["id"], route_id] = (1.0 if fixed is not None else
                    solver.BoolVar(f"anchor_route_{train_index}_{anchor_index}_{route_index}"))
        for movement in train.movements:
            fixed = fixed_routes.get(movement.key)
            routes = [route for route in movement.routes if fixed is None or route.id == fixed]
            if not routes:
                raise ValueError(f"列车 {train.input['id']} 的活动 {movement.input['id']} 没有可用候选进路。")
            model.routes[movement.key] = routes
            cells = model.cells[movement.key] = list(dict.fromkeys(cell for route in routes for cell in route.cells))
            for route_index, route in enumerate(routes):
                model.selected[movement.key, route.id] = (1.0 if fixed is not None else
                    solver.BoolVar(f"x_{train_index}_{movement.index}_{route_index}"))
            for cell_index, cell in enumerate(cells):
                shifts = [shift for route in routes if cell in route.cells for shift in movement.windows[route.id, cell]]
                lower, upper = min(0, min(shifts)), model.horizon + max(0, max(shifts))
                if not all(math.isfinite(shift) for shift in shifts) or not math.isfinite(upper):
                    raise ValueError(f"列车 {train.input['id']} 的活动 {movement.input['id']}、轨道电路 {cell} 缺少有效的占用偏移。")
                key = movement.key, cell
                name = f"{train_index}_{movement.index}_{cell_index}"
                model.occupation_starts[key] = solver.NumVar(lower, upper, "preoccu_" + name)
                model.occupation_ends[key] = solver.NumVar(lower, upper, "rel_" + name)
                by_cell[cell].append(movement)
    for cell_index, (cell, activities) in enumerate(by_cell.items()):
        for first, second in combinations(sorted(activities, key=lambda item: item.key), 2):
            key = first.key, second.key, cell
            if key in fixed_orders:
                model.fixed_orders[key] = fixed_orders[key]
            else:
                model.orders[key] = solver.BoolVar(f"y_{first.train_index}_{first.index}_{second.train_index}_{second.index}_{cell_index}")

    solver.Minimize(solver.Sum(model.events.values()))
    for train_index, train in indexed_trains:
        for movement in train.movements:
            start = model.events[train_index, movement.input["startEventId"]]
            end = model.events[train_index, movement.input["endEventId"]]
            solver.Add(end - start >= movement.input["minDurationSeconds"])
            solver.Add(end - start <= movement.input["maxDurationSeconds"])
            if movement.key not in fixed_routes:
                solver.Add(solver.Sum(model.selected[movement.key, route.id] for route in model.routes[movement.key]) == 1)
        if train.process is not None:
            for precedence in train.process["precedences"]:
                elapsed = model.events[train_index, precedence["followingEventId"]] - model.events[train_index, precedence["leadingEventId"]]
                interval = precedence["intervalSeconds"]
                solver.Add(elapsed == interval if precedence["isExact"] else elapsed >= interval)
            # Already accepted trains have fixed, jointly feasible discrete choices.
            fully_fixed = train_index in fixed_trains if fixed_trains is not None else (
                bool(train.movements) and all(movement.key in fixed_routes for movement in train.movements))
            if not fully_fixed:
                _anchor_constraints(problem, solver, model, train_index, train)
    for train_index, train in indexed_trains:
        for movement in train.movements:
            start = model.events[train_index, movement.input["startEventId"]]
            end = model.events[train_index, movement.input["endEventId"]]
            for cell in model.cells[movement.key]:
                key = movement.key, cell
                usage = solver.Sum(model.selected[movement.key, route.id] for route in model.routes[movement.key] if cell in route.cells)
                model.cell_usages[key] = usage
                occ_start, occ_end = model.occupation_starts[key], model.occupation_ends[key]
                solver.Add(occ_end >= occ_start - _big_m(occ_start.ub() - occ_end.lb()) * (1 - usage))
            for route in model.routes[movement.key]:
                chosen = model.selected[movement.key, route.id]
                for cell in dict.fromkeys(route.cells):
                    start_shift, end_shift = movement.windows[route.id, cell]
                    for occupation, event, shift in ((model.occupation_starts[movement.key, cell], start, start_shift),
                                                      (model.occupation_ends[movement.key, cell], end, end_shift)):
                        if movement.key in fixed_routes:
                            solver.Add(occupation == event + shift)
                        else:
                            solver.Add(occupation >= event + shift - _big_m(event.ub() + shift - occupation.lb()) * (1 - chosen))
                            solver.Add(occupation <= event + shift + _big_m(occupation.ub() - event.lb() - shift) * (1 - chosen))
    for key, order in {**model.orders, **model.fixed_orders}.items():
        first, second, cell = key
        first_start, first_end = model.occupation_starts[first, cell], model.occupation_ends[first, cell]
        second_start, second_end = model.occupation_starts[second, cell], model.occupation_ends[second, cell]
        if key in model.fixed_orders:
            solver.Add(second_start >= first_end if order else first_start >= second_end)
        else:
            unused = 2 - model.cell_usages[first, cell] - model.cell_usages[second, cell]
            solver.Add(second_start >= first_end - _big_m(first_end.ub() - second_start.lb()) * (1 - order + unused))
            solver.Add(first_start >= second_end - _big_m(second_end.ub() - first_start.lb()) * (order + unused))
    return model


def _anchor_constraints(problem, solver, model, train_index, train):
    process = train.process
    if not process["anchors"]:
        return
    template = next((item for item in problem.input["operationProcesses"] if item["id"] == train.input.get("operationProcessId")), {})
    template_events = {event["id"]: event for event in template.get("events", [])}
    bindings = {binding["routeId"].lower(): binding for binding in template.get("routeAnchors", []) if binding.get("routeId")}
    movements = {movement.input["id"]: movement for movement in train.movements}
    for anchor in process["anchors"]:
        choices = []
        for route in anchor["routeIds"]:
            route = problem.routes[route.lower()].id
            selected = model.anchor_routes[train_index, anchor["id"], route]
            choices.append(selected)
            owner = movements.get(anchor.get("movementId"))
            if owner is not None:
                solver.Add(selected == model.selected.get((owner.key, route), 0))
        solver.Add(solver.Sum(choices) == 1)
    for event in process["events"]:
        template_event = template_events.get(event["id"], {})
        fixed_anchor = template_event.get("selectedAnchor")
        allowed = set(template_event.get("anchorList") or [])
        choices = []
        for location in event["locationIds"]:
            selected = model.locations[train_index, event["id"], location]
            choices.append(selected)
            _, anchor, route = location_parts(location)
            choice = event["anchorChoicesByLocation"].get(location)
            if choice is not None:
                anchor, route = choice["anchorId"], choice["routeId"]
            if (fixed_anchor is not None and anchor != fixed_anchor) or (fixed_anchor is None and allowed and anchor not in allowed):
                solver.Add(selected == 0)
            if anchor is not None:
                route = problem.routes[route.lower()].id if route is not None and route.lower() in problem.routes else route
                solver.Add(selected <= model.anchor_routes.get((train_index, anchor, route), 0))
        if choices or fixed_anchor is not None or allowed:
            solver.Add(solver.Sum(choices) == 1)
    events = {event["id"]: event for event in process["events"]}
    for movement in train.movements:
        for side in ("start", "end"):
            event = events[movement.input[side + "EventId"]]
            choices = {route.lower(): places for route, places in movement.input[side + "LocationsByRoute"].items()}
            for route in model.routes[movement.key]:
                bound = bindings.get(route.id.lower(), {}).get(side + "Anchor")
                if not event["locationIds"] and bound is None:
                    continue
                permitted = []
                for location in dict.fromkeys(location_key(place) for place in choices.get(route.id.lower(), [])):
                    if location not in event["locationIds"]:
                        continue
                    _, anchor, _ = location_parts(location)
                    choice = event["anchorChoicesByLocation"].get(location)
                    if choice is not None:
                        anchor = choice["anchorId"]
                    if bound is None or anchor == bound:
                        permitted.append(model.locations[train_index, event["id"], location])
                solver.Add(model.selected[movement.key, route.id] <= solver.Sum(permitted))


def configure_solver(solver, backend, settings, resources, gap_tolerance, native_output=True, log=lambda *_: None):
    if type(gap_tolerance) not in (float, int) or not math.isfinite(gap_tolerance) or not 0 <= gap_tolerance <= 1:
        raise ValueError("gapTolerance 必须为 0 到 1 之间的有限数值。")
    if native_output:
        solver.EnableOutput()
    solver.SetTimeLimit(max(1, min(settings["timeLimitSeconds"], 86400)) * 1000)
    solver.SetNumThreads(min(max(1, min(settings["threadCount"], 128)), max(1, min(resources.get("cpuCoreCount", 1), 128))))
    if backend == "CP-SAT" and not solver.SetSolverSpecificParametersAsString(f"relative_gap_limit: {gap_tolerance!r}"):
        raise ValueError("CP-SAT 未接受 gapTolerance 参数。")
    if backend == "SCIP" and resources.get("memoryLimitBytes", 0) > 0:
        memory = max(1, resources["memoryLimitBytes"] // (1024 * 1024))
        if not solver.SetSolverSpecificParametersAsString(f"limits/memory = {memory}"):
            log(f"SCIP 未接受每任务内存上限参数：{memory} MB")
    parameters = pywraplp.MPSolverParameters()
    parameters.SetDoubleParam(pywraplp.MPSolverParameters.RELATIVE_MIP_GAP, gap_tolerance)
    return parameters


def parse_solution(problem, solver, model, status, elapsed, model_id=MODEL_ID):
    status_name = {solver.OPTIMAL: "optimal", solver.FEASIBLE: "feasible", solver.INFEASIBLE: "infeasible",
                   solver.UNBOUNDED: "unbounded", solver.ABNORMAL: "abnormal", solver.MODEL_INVALID: "model-invalid"}.get(status, "not-solved")
    result = {"modelId": model_id, "solver": solver.SolverVersion(), "status": status_name,
              "hasSolution": status in (solver.OPTIMAL, solver.FEASIBLE), "objectiveValue": 0,
              "bestBound": 0, "mipGap": 0, "solveTimeSeconds": elapsed, "trainCount": len(model.trains),
              "totalOccupationTimeSeconds": 0, "capacityValue": 0, "completedAt": utc_now(), "warnings": [], "trains": []}
    if not result["hasSolution"]:
        return result
    objective, bound = solver.Objective().Value(), solver.Objective().BestBound()
    result["objectiveValue"] = objective if math.isfinite(objective) else 0
    result["bestBound"] = bound if math.isfinite(bound) else 0
    result["mipGap"] = 0 if abs(result["objectiveValue"]) < 1e-9 else max(0, (result["objectiveValue"] - result["bestBound"]) / abs(result["objectiveValue"]))
    last_end = 0
    for train_index, train in sorted(model.trains, key=lambda item: item[0]):
        output = {"id": train.input["id"], "trainType": train.input["trainType"],
                  "calculationParameterSetId": train.input["calculationParameterSetId"], "movements": [],
                  "eventTimes": {event["id"]: read_time(model.events[train_index, event["id"]])
                                 for event in train.process["events"]} if train.process is not None else {}}
        for movement in train.movements:
            routes = [route for route in model.routes[movement.key] if value(model.selected[movement.key, route.id]) > .5]
            if len(routes) != 1:
                raise ValueError(f"列车 {train.input['id']} 的活动 {movement.input['id']} 未获得唯一的进路选择结果。")
            route = routes[0]
            start, end = output["eventTimes"][movement.input["startEventId"]], output["eventTimes"][movement.input["endEventId"]]
            item = {"id": movement.input["id"], "name": movement.input["name"], "routeId": route.id,
                    "startSeconds": start, "endSeconds": end, "startTime": format_time(start), "endTime": format_time(end), "cellOccupations": []}
            for cell in dict.fromkeys(route.cells):
                start, end = read_time(model.occupation_starts[movement.key, cell]), read_time(model.occupation_ends[movement.key, cell])
                last_end = max(last_end, end)
                item["cellOccupations"].append({"cellId": cell, "startSeconds": start, "endSeconds": end,
                                                "startTime": format_time(start), "endTime": format_time(end)})
            output["movements"].append(item)
        result["trains"].append(output)
    result["totalOccupationTimeSeconds"] = last_end
    result["capacityValue"] = len(model.trains) * 64800 / last_end if last_end > 0 else 0
    return result


def solve(source: dict | CapacityProblem, resources=None, progress=lambda *_: None,
          log=lambda *_: None, *, native_output=True, solver_backend="SCIP", gap_tolerance=0.01):
    backend = normalize_solver_backend(solver_backend)
    problem = source if isinstance(source, CapacityProblem) else CapacityProblem.build(source)
    solver = pywraplp.Solver.CreateSolver("SAT" if backend == "CP-SAT" else backend)
    if solver is None:
        raise RuntimeError(f"当前 OR-Tools 运行环境不支持 {backend} 求解器。")
    parameters = configure_solver(solver, backend, problem.settings, resources or {}, gap_tolerance, native_output, log)
    model = build_model(problem, solver)
    progress(55, "模型创建完成，开始调用 OR-Tools 求解")
    log(f"OR-Tools 求解开始：后端 {backend}，GapTolerance = {gap_tolerance!r}，变量 {solver.NumVariables()}，约束 {solver.NumConstraints()}")
    began = time.monotonic()
    status = solver.Solve(parameters)
    elapsed = time.monotonic() - began
    progress(96, "求解已结束，正在准备结果")
    result = parse_solution(problem, solver, model, status, elapsed)
    progress(100, "求解结果已生成" if result["hasSolution"] else "未获得有效解")
    return result
