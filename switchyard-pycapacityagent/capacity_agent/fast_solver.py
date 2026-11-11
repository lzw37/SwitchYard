"""Fixed-route/event-network solver matching C# FastCapacitySolver.

Only explicit exact event intervals are contracted. Activity maxima remain
advisory, while minimum intervals, time windows and every resource conflict
(including different activities of the same train) are enforced.
"""
from __future__ import annotations

import math
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

from .domain import CapacityProblem, Movement, Route
from .process import MAX_HORIZON, finite, location_key, location_parts, valid_time
from .storage import utc_now

MODEL_ID = "station-capacity-fast-v1"
EPSILON = 1e-7


@dataclass
class _Node:
    label: str
    lower: float
    upper: float


@dataclass
class _Constraint:
    source: int
    target: int
    minimum: float
    maximum: float | None
    label: str
    exact: bool = False


@dataclass
class _Activity:
    source: Movement
    route: Route
    start: int
    end: int
    index: int


@dataclass
class _Occupation:
    activity: _Activity
    start_shift: float
    end_shift: float
    original_start: float


@dataclass
class _Network:
    nodes: list[_Node] = field(default_factory=list)
    constraints: list[_Constraint] = field(default_factory=list)
    events: dict[tuple[int, str], int] = field(default_factory=dict)
    activities: list[_Activity] = field(default_factory=list)
    occupations: dict[str, list[_Occupation]] = field(default_factory=dict)

    def node(self, label: str, upper: float) -> int:
        self.nodes.append(_Node(label, 0, upper))
        return len(self.nodes) - 1

    def constraint(self, source, target, minimum, maximum, label, exact=False):
        self.constraints.append(_Constraint(source, target, minimum, maximum, label, exact))


class _Failure(Exception):
    def __init__(self, status: str, message: str):
        super().__init__(message)
        self.status = status


class _TimeComponents:
    def __init__(self, count):
        self.parents = list(range(count))
        self.sizes = [1] * count
        self.offsets = [0.0] * count

    def find(self, node):
        if self.parents[node] == node:
            return node, 0.0
        root, offset = self.find(self.parents[node])
        self.offsets[node] += offset
        self.parents[node] = root
        return root, self.offsets[node]

    def join(self, source, target, difference):
        a, offset_a = self.find(source)
        b, offset_b = self.find(target)
        if a == b:
            return abs(offset_b - offset_a - difference) <= EPSILON
        delta = offset_a + difference - offset_b
        if self.sizes[a] >= self.sizes[b]:
            self.parents[b], self.offsets[b] = a, delta
            self.sizes[a] += self.sizes[b]
        else:
            self.parents[a], self.offsets[a] = b, -delta
            self.sizes[b] += self.sizes[a]
        return True


def _apply_window(node, original, fixed, settings):
    if original is not None:
        node.lower = max(node.lower, original - settings["leftShiftToleranceSeconds"])
        node.upper = min(node.upper, original + settings["rightShiftToleranceSeconds"])
    if fixed is not None:
        node.lower, node.upper = max(node.lower, fixed), min(node.upper, fixed)


def _validate_routes(problem, choices, check):
    for train_index, train in enumerate(problem.trains):
        check()
        if train.process is None:
            for previous, current in zip(train.movements, train.movements[1:]):
                previous_cells, current_cells = choices[previous.key].cells, choices[current.key].cells
                if not previous_cells or not current_cells or previous_cells[-1] != current_cells[0]:
                    return False
            continue
        process = train.process
        movements = {m.input["id"]: m for m in train.movements}
        domains = {}
        for anchor in process["anchors"]:
            domain = {problem.routes[route_id.lower()].id for route_id in anchor["routeIds"]}
            if anchor.get("movementId") is not None:
                domain.intersection_update([choices[movements[anchor["movementId"]].key].id])
            if not domain:
                return False
            domains[anchor["id"]] = domain
        events = {ev["id"]: ev for ev in process["events"]}
        locations = {event_id: set(ev["locationIds"]) for event_id, ev in events.items() if ev["locationIds"]}
        for movement in train.movements:
            route = choices[movement.key]
            for side in ("start", "end"):
                event_id = movement.input[side + "EventId"]
                if event_id in locations:
                    by_route = {key.lower(): values for key, values in movement.input[side + "LocationsByRoute"].items()}
                    locations[event_id].intersection_update(location_key(loc) for loc in by_route.get(route.id.lower(), []))
        clauses = []
        for event_id, possible in locations.items():
            check()
            if not possible:
                return False
            clause = []
            for key in possible:
                _, anchor, route = location_parts(key)
                choice = events[event_id]["anchorChoicesByLocation"].get(key)
                if choice is not None:
                    anchor, route = choice["anchorId"], choice["routeId"]
                if anchor is None or route is None:
                    break
                route = problem.routes[route.lower()].id
                if route in domains.get(anchor, set()):
                    clause.append((anchor, route))
            else:
                if not clause:
                    return False
                clauses.append(clause)
        selected = {anchor: next(iter(routes)) for anchor, routes in domains.items() if len(routes) == 1}

        def search():
            check()
            branch = None
            for clause in clauses:
                if any(selected.get(anchor) == route for anchor, route in clause):
                    continue
                available = [(anchor, route) for anchor, route in clause if anchor not in selected]
                if not available:
                    return False
                if branch is None or len(available) < len(branch):
                    branch = available
            if branch is None:
                return True
            for anchor, route in branch:
                selected[anchor] = route
                if search():
                    return True
                del selected[anchor]
            return False

        if not search():
            return False
    return True


def _build_network(problem, check):
    network, choices = _Network(), {}
    for train_index, train in enumerate(problem.trains):
        check()
        train_id, process = train.input["id"], train.process
        events = {ev["id"]: ev for ev in process["events"]} if process is not None else {}
        for event_id, ev in events.items():
            node = network.node(f"{train_id}/{event_id}", problem.horizon)
            network.events[train_index, event_id] = node
            _apply_window(network.nodes[node], ev.get("originalTimeSeconds"), ev.get("fixedTimeSeconds"), problem.settings)
        previous = None
        for movement in train.movements:
            check()
            source = movement.input
            route_id = source.get("originalRouteId")
            if route_id is None or not route_id.strip():
                if len(movement.routes) != 1:
                    raise ValueError(f"列车 {train_id} 的作业 {source['id']} 缺少初始进路 OriginalRouteId，无法固定多个候选进路的选择。")
                route_id = movement.routes[0].id
            route = next((route for route in movement.routes if route.id.lower() == route_id.lower()), None)
            if route is None:
                raise ValueError(f"列车 {train_id} 的作业 {source['id']} 初始进路 {route_id} 不在可行候选中。")
            choices[movement.key] = route
            if process is None:
                upper = min(problem.horizon, 86400)
                start = network.node(f"{train_id}/{source['id']}/start", upper)
                end = network.node(f"{train_id}/{source['id']}/end", upper)
            else:
                start, end = (network.events[train_index, source[side + "EventId"]] for side in ("start", "end"))
            _apply_window(network.nodes[start], source["originalStartSeconds"], None, problem.settings)
            _apply_window(network.nodes[end], source["originalEndSeconds"], None, problem.settings)
            current = _Activity(movement, route, start, end, len(network.activities))
            network.activities.append(current)
            train_number = train.input.get("trainNumber")
            network.constraint(start, end, source["minDurationSeconds"], source["maxDurationSeconds"],
                f"列车 {train_number if train_number is not None else train_id} 的活动 {source['name']}（{source['id']}）持续时间")
            if process is None and previous is not None:
                network.constraint(previous.end, start, 0, 0, f"{train_id} 相邻作业衔接", True)
            previous = current
            original_start = events.get(source.get("startEventId"), {}).get("originalTimeSeconds")
            if original_start is None:
                original_start = source["originalStartSeconds"]
            for cell in dict.fromkeys(route.cells):
                start_shift, end_shift = movement.windows[route.id, cell]
                if not finite(start_shift) or not finite(end_shift):
                    raise ValueError(f"{train_id}/{source['id']}/{cell} 占用偏移无效。")
                network.occupations.setdefault(cell, []).append(_Occupation(current, start_shift, end_shift, original_start + start_shift))
                network.constraint(start, end, start_shift - end_shift, None, f"{train_id}/{source['id']}/{cell} 占用区间")
        if process is not None:
            for precedence in process["precedences"]:
                first, second, interval = (precedence[key] for key in ("leadingEventId", "followingEventId", "intervalSeconds"))
                exact = precedence["isExact"]
                network.constraint(network.events[train_index, first], network.events[train_index, second], interval,
                    interval if exact else None, f"{train_id}/{first}/{second} 事件间隔", exact)
    if not _validate_routes(problem, choices, check):
        raise _Failure("infeasible", "初始进路与事件地点、锚或相邻作业衔接约束不一致。")
    for cell, occupations in network.occupations.items():
        check()
        occupations.sort(key=lambda occupation: (occupation.original_start, occupation.activity.index))
        for first, second in zip(occupations, occupations[1:]):
            check()
            network.constraint(first.activity.end, second.activity.start, first.end_shift - second.start_shift,
                None, f"{cell} 资源占用先后")
    return network


def _longest_paths(network, check):
    union = _TimeComponents(len(network.nodes))
    for constraint in network.constraints:
        check()
        if constraint.exact and not union.join(constraint.source, constraint.target, constraint.minimum):
            raise _Failure("infeasible", f"严格时间间隔矛盾：{constraint.label}。")
    roots, components, offsets, lower, upper, labels = {}, [], [], [], [], []
    for index, node in enumerate(network.nodes):
        check()
        root, offset = union.find(index)
        if root not in roots:
            roots[root] = len(roots)
            lower.append(-math.inf)
            upper.append(math.inf)
            labels.append(node.label)
        component = roots[root]
        components.append(component)
        offsets.append(offset)
        lower[component] = max(lower[component], node.lower - offset)
        if node.upper - offset < upper[component]:
            upper[component], labels[component] = node.upper - offset, node.label
    edges = [{} for _ in roots]
    for constraint in network.constraints:
        check()
        source, target = components[constraint.source], components[constraint.target]
        weight = constraint.minimum + offsets[constraint.source] - offsets[constraint.target]
        if source == target:
            if weight > EPSILON:
                raise _Failure("infeasible", f"时间关系与严格间隔矛盾：{constraint.label}。")
        else:
            edges[source][target] = max(edges[source].get(target, -math.inf), weight)
    degrees = [0] * len(roots)
    for outgoing in edges:
        for target in outgoing:
            degrees[target] += 1
    queue = deque(index for index, degree in enumerate(degrees) if degree == 0)
    order = []
    while queue:
        check()
        source = queue.popleft()
        order.append(source)
        for target in edges[source]:
            degrees[target] -= 1
            if degrees[target] == 0:
                queue.append(target)
    if len(order) != len(roots):
        blocked = "、".join(labels[index] for index in [i for i, degree in enumerate(degrees) if degree > 0][:5])
        raise _Failure("not-solved", f"固定资源顺序的事件网络含环，无法进行 DAG 拓扑求解；相关节点：{blocked}。")
    times = list(lower)

    def check_upper(index):
        if times[index] > upper[index] + EPSILON:
            raise _Failure("infeasible", f"事件 {labels[index]} 超出允许时间窗或固定时刻。")

    for index in range(len(times)):
        check_upper(index)
    for source in order:
        check()
        for target, weight in edges[source].items():
            candidate = times[source] + weight
            if candidate > times[target] + EPSILON:
                times[target] = candidate
                check_upper(target)
    return [times[component] + offset for component, offset in zip(components, offsets)]


def _number(value):
    return f"{value:.7f}".rstrip("0").rstrip(".")


def _validate_solution(network, times, problem, check):
    warnings = []
    for node, value in zip(network.nodes, times):
        check()
        if not math.isfinite(value) or value < node.lower - EPSILON or value > node.upper + EPSILON:
            raise _Failure("abnormal", f"结果时间窗校验失败：{node.label}。")
    for constraint in network.constraints:
        check()
        elapsed = times[constraint.target] - times[constraint.source]
        if constraint.exact and abs(elapsed - constraint.minimum) > 2 * EPSILON:
            raise _Failure("abnormal", f"结果严格时间间隔校验失败：{constraint.label}。")
        if elapsed < constraint.minimum - 2 * EPSILON:
            raise _Failure("abnormal", f"结果时间约束校验失败：{constraint.label}。")
        if not constraint.exact and constraint.maximum is not None and elapsed > constraint.maximum + 2 * EPSILON:
            warnings.append(f"{constraint.label}：实际 {_number(elapsed)} 秒，超过原上限 {_number(constraint.maximum)} 秒，超出 {_number(elapsed - constraint.maximum)} 秒；已保留求解结果。")
    for cell, occupations in network.occupations.items():
        prior_end = -math.inf
        for occupation in occupations:
            check()
            activity = occupation.activity
            start = round(times[activity.start] + occupation.start_shift, 7)
            end = round(times[activity.end] + occupation.end_shift, 7)
            if not math.isfinite(start) or not math.isfinite(end) or end < start - 2 * EPSILON or start < prior_end - 2 * EPSILON:
                train = problem.trains[activity.source.train_index]
                raise _Failure("abnormal", f"轨道电路 {cell} 的结果存在占用冲突或顺序改变：{train.input['id']}/{activity.source.input['id']}。")
            prior_end = max(prior_end, end)
    return warnings


def _format_time(seconds):
    # Keep Fast independent of the OR-Tools-backed module, including at import time.
    ticks = round(abs(seconds) * 10_000_000)
    whole, fraction = divmod(ticks, 10_000_000)
    days, whole = divmod(whole, 86400)
    hours, whole = divmod(whole, 3600)
    minutes, whole = divmod(whole, 60)
    clock = f"{hours:02}:{minutes:02}:{whole:02}"
    if fraction:
        clock += "." + f"{fraction:07}".rstrip("0")
    return ("-" if seconds < 0 else "") + (f"D+{days} " if days else "") + clock


def _build_result(problem, network, times, result):
    by_train = {}
    for activity in network.activities:
        by_train.setdefault(activity.source.train_index, []).append(activity)
    objective = problem.settings["objective"].strip().lower()
    for train_index, train in enumerate(problem.trains):
        output = {"id": train.input["id"], "trainType": train.input["trainType"],
            "calculationParameterSetId": train.input["calculationParameterSetId"], "movements": [],
            "eventTimes": {ev["id"]: times[network.events[train_index, ev["id"]]] for ev in train.process["events"]} if train.process is not None else {}}
        for activity in by_train.get(train_index, []):
            start, end = times[activity.start], times[activity.end]
            source = activity.source.input
            movement = {"id": source["id"], "name": source["name"], "routeId": activity.route.id,
                "startSeconds": start, "endSeconds": end, "startTime": _format_time(start), "endTime": _format_time(end), "cellOccupations": []}
            for cell in activity.route.cells:
                start_shift, end_shift = activity.source.windows[activity.route.id, cell]
                a, b = round(start + start_shift, 7), round(end + end_shift, 7)
                movement["cellOccupations"].append({"cellId": cell, "startSeconds": a, "endSeconds": b,
                    "startTime": _format_time(a), "endTime": _format_time(b)})
                result["totalOccupationTimeSeconds"] = max(result["totalOccupationTimeSeconds"], b)
            output["movements"].append(movement)
            result["objectiveValue"] += end - start if objective == "min-duration" else start + end if objective == "min-start-and-end" else end
            result["bestBound"] += source["minDurationSeconds"] if objective == "min-duration" else network.nodes[activity.start].lower + network.nodes[activity.end].lower if objective == "min-start-and-end" else network.nodes[activity.end].lower
        result["trains"].append(output)
    value = result["objectiveValue"]
    result["bestBound"] = min(result["bestBound"], value)
    result["mipGap"] = 0 if abs(value) < EPSILON else max(0, (value - result["bestBound"]) / abs(value))
    last_end = result["totalOccupationTimeSeconds"]
    result["capacityValue"] = result["trainCount"] * 64800 / last_end if last_end > 0 else 0


def solve(source: dict | CapacityProblem, resources: dict | None = None,
          progress: Callable[[int, str], None] = lambda *_: None,
          log: Callable[[str], None] = lambda *_: None, *, native_output: bool = True,
          solver_backend: str = "SCIP", gap_tolerance: float = 0.01) -> dict:
    problem = source if isinstance(source, CapacityProblem) else CapacityProblem.build(source)
    if not finite(problem.input["horizonSeconds"]) or not 0 < problem.input["horizonSeconds"] <= MAX_HORIZON:
        raise ValueError("求解时间范围无效，最长支持七天。")
    if problem.settings["leftShiftToleranceSeconds"] < 0 or problem.settings["rightShiftToleranceSeconds"] < 0:
        raise ValueError("时间移位容差不能为负数。")
    for train in problem.trains:
        if not isinstance(train.input["id"], str) or not train.input["id"].strip():
            raise ValueError("列车 ID 不能为空。")
        for movement in train.movements:
            item = movement.input
            if (not all(valid_time(item[key]) for key in ("originalStartSeconds", "originalEndSeconds"))
                or not finite(item["minDurationSeconds"]) or not finite(item["maxDurationSeconds"])
                or item["minDurationSeconds"] < 0 or item["maxDurationSeconds"] < item["minDurationSeconds"]):
                raise ValueError(f"列车 {train.input['id']} 的作业 {movement.input['id']} 时刻或持续时间无效。")
        if train.process is not None:
            if not valid_time(train.process["originSeconds"]) or any(not valid_time(ev[key]) for ev in train.process["events"] for key in ("originalTimeSeconds", "fixedTimeSeconds") if ev.get(key) is not None):
                raise ValueError(f"列车 {train.input['id']} 过程事件时刻无效。")
            if any(not finite(p["intervalSeconds"]) or p["intervalSeconds"] < 0 for p in train.process["precedences"]):
                raise ValueError(f"列车 {train.input['id']} 的事件间隔无效。")
    progress(10, "输入数据校验完成")
    began, budget = time.monotonic(), max(1, min(problem.settings["timeLimitSeconds"], 86400))

    def check():
        if time.monotonic() - began >= budget:
            raise _Failure("not-solved", "快速求解已达到时间上限。")

    def report(percent, message):
        check()
        progress(percent, message)
        check()

    result = {"modelId": MODEL_ID, "solver": "FastCapacitySolver DAG longest path", "status": "not-solved", "hasSolution": False,
        "objectiveValue": 0, "bestBound": 0, "mipGap": 0, "solveTimeSeconds": 0, "trainCount": len(problem.trains),
        "totalOccupationTimeSeconds": 0, "capacityValue": 0, "completedAt": "", "warnings": [], "trains": []}
    try:
        network = _build_network(problem, check)
        report(35, f"已固定 {len(network.activities)} 项作业的初始进路和资源占用顺序")
        times = _longest_paths(network, check)
        report(75, f"事件活动网络求解完成：{len(network.nodes)} 个节点、{len(network.constraints)} 项时间约束")
        times = [round(value, 7) for value in times]
        warnings = _validate_solution(network, times, problem, check)
        _build_result(problem, network, times, result)
        result["warnings"] = warnings
        for warning in warnings:
            check()
            log(warning)
        report(95, f"事件、严格间隔、最小间隔及资源冲突校验通过，{len(warnings)} 项原时长上限未满足，详见结果提示" if warnings else "事件、严格间隔、最小间隔、固定顺序及轨道电路冲突校验通过")
        result["hasSolution"], result["status"] = True, "feasible"
    except _Failure as failure:
        result.update(status=failure.status, hasSolution=False, trains=[], warnings=[], objectiveValue=0,
            bestBound=0, mipGap=0, totalOccupationTimeSeconds=0, capacityValue=0)
        log(str(failure))
    result["solveTimeSeconds"], result["completedAt"] = time.monotonic() - began, utc_now()
    log(f"FastCapacitySolver: {result['status']}, {result['solveTimeSeconds']:.3f}s")
    progress(100, (f"标准求解结果已生成，含 {len(result['warnings'])} 项时长上限提示" if result["warnings"] else "冲突校验通过，标准求解结果已生成") if result["hasSolution"] else f"求解结束：{result['status']}")
    return result
