"""Job-local solver objects and protocol validation; never mutate the archived input."""
from __future__ import annotations

from dataclasses import dataclass, field

from .process import MAX_HORIZON, finite, index_by_id, location_key, location_parts, resolve_process_references

# DTO property names are case-insensitive, whereas IDs used as map keys are not.
_FIELDS = """id name description revision instanceId stationSchemeId operationPlanId horizonSeconds
minimumModelVersion settings stationLayout operationProcesses routes routeOccupations trains
leftShiftToleranceSeconds rightShiftToleranceSeconds timeLimitSeconds threadCount objective cellIds tags
calculationParameterSetId routeId trainTypeId cellId startOccupationShiftSeconds endOccupationShiftSeconds
trainNumber trainType operationProcessId processOriginSeconds movements processConstraints originSeconds
events precedences anchors routeIds movementId anchorId fixedTimeSeconds originalTimeSeconds locationIds
anchorChoicesByLocation leadingEventId followingEventId intervalSeconds isExact activityId sequence
candidateRouteIds originalRouteId requiredRouteTags cellOccupationOverrides originalStartSeconds originalEndSeconds
minDurationSeconds maxDurationSeconds startEventId endEventId startLocationsByRoute endLocationsByRoute
startLocationIdsByRoute endLocationIdsByRoute activities routeAnchors type minDuration maxDuration
startEvent endEvent routeList selectedRoute x y time nodeId nodeList anchorList selectedAnchor
automaticAnchorIds leadingEvent followingEvent interval dwellingActivityId startAnchor endAnchor
nodeId dwellingRouteId nodes cells links startNodeId endNodeId calculationParameterSets sets""".split()
_NAMES = {key.lower(): key for key in _FIELDS}
_MAPS = {"startLocationsByRoute", "endLocationsByRoute", "startLocationIdsByRoute", "endLocationIdsByRoute", "anchorChoicesByLocation"}


def normalize(value, map_keys: bool = False):
    if isinstance(value, list):
        return [normalize(item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        name = key if map_keys else _NAMES.get(key.lower(), key)
        result[name] = normalize(item, name in _MAPS)
    return result


def defaults(value: dict, **values) -> dict:
    if not isinstance(value, dict):
        raise ValueError("求解输入包含空对象或无效对象。")
    for key, item in values.items():
        value.setdefault(key, item)
    return value


@dataclass(eq=False)
class Route:
    id: str
    cells: list[str]
    tags: list[str]
    input: dict


@dataclass
class Movement:
    input: dict
    train_index: int
    index: int
    routes: list[Route]
    cells: list[str]
    windows: dict[tuple[str, str], tuple[float, float]] = field(default_factory=dict)

    @property
    def key(self) -> tuple[int, int]:
        return self.train_index, self.index


@dataclass
class Train:
    input: dict
    movements: list[Movement]

    @property
    def process(self):
        return self.input.get("processConstraints")


@dataclass
class CapacityProblem:
    input: dict
    settings: dict
    routes: dict[str, Route]
    trains: list[Train]
    horizon: float

    @classmethod
    def build(cls, source: dict) -> CapacityProblem:
        data = normalize(source)
        defaults(data, horizonSeconds=86400, settings={}, stationLayout={}, operationProcesses=[],
                 routes=[], routeOccupations=[], trains=[])
        settings = data["settings"] = defaults(data["settings"] or {}, leftShiftToleranceSeconds=50400,
            rightShiftToleranceSeconds=50400, timeLimitSeconds=3600, threadCount=12, objective="min-end-time")
        for key in ("leftShiftToleranceSeconds", "rightShiftToleranceSeconds", "timeLimitSeconds", "threadCount"):
            if type(settings[key]) is not int:
                raise ValueError(f"{key} 必须为整数。")
        if settings["leftShiftToleranceSeconds"] < 0 or settings["rightShiftToleranceSeconds"] < 0:
            raise ValueError("时间移位容差不能为负数。")
        if not isinstance(settings["objective"], str):
            raise ValueError("objective 必须为字符串。")
        if not finite(data["horizonSeconds"]) or data["horizonSeconds"] <= 0:
            raise ValueError("求解时间范围必须为正的有限秒数。")
        index_by_id(data["routes"], "进路", ignore_case=True)
        index_by_id(data["trains"], "列车", ignore_case=True)
        for process in data["operationProcesses"]:
            defaults(process, activities=[], events=[], anchors=[], precedences=[])
        for train in data["trains"]:
            defaults(train, trainType="", calculationParameterSetId="", movements=[])
            index_by_id(train["movements"], "移动")
            for movement in train["movements"]:
                # Legacy aliases have the same setter semantics as the C# DTO.
                for side in ("start", "end"):
                    legacy = side + "LocationIdsByRoute"
                    if movement.get(legacy) is not None:
                        movement[side + "LocationsByRoute"] = movement[legacy]
                defaults(movement, name="", sequence=0, candidateRouteIds=[], originalRouteId=None, requiredRouteTags=[],
                         cellOccupationOverrides=[], originalStartSeconds=0, originalEndSeconds=0,
                         minDurationSeconds=0, maxDurationSeconds=86400, startLocationsByRoute={}, endLocationsByRoute={})
                for key in ("originalStartSeconds", "originalEndSeconds", "minDurationSeconds", "maxDurationSeconds"):
                    if not finite(movement[key]) or movement[key] < 0:
                        raise ValueError(f"列车 {train['id']} 的作业 {movement['id']} 持续时间范围无效。")
                if movement["maxDurationSeconds"] < movement["minDurationSeconds"]:
                    raise ValueError("作业最大持续时间不能小于最小持续时间。")
                if type(movement["sequence"]) is not int:
                    raise ValueError("作业 sequence 必须为整数。")
                for side in ("start", "end"):
                    choices = movement[side + "LocationsByRoute"]
                    if not isinstance(choices, dict) or any(not isinstance(values, list) for values in choices.values()):
                        raise ValueError("作业包含无效地点候选。")
                    for values in choices.values():
                        for value in values:
                            location_parts(value)
        resolve_process_references(data)
        for train in data["trains"]:
            if train.get("processConstraints") is not None:
                prepare_process(train)
        reference_times = [event[key] for train in data["trains"] if train.get("processConstraints")
                           for event in train["processConstraints"]["events"]
                           for key in ("originalTimeSeconds", "fixedTimeSeconds") if event.get(key) is not None]
        reference_times.extend(movement[key] for train in data["trains"] if train.get("processConstraints")
                               for movement in train["movements"] for key in ("originalStartSeconds", "originalEndSeconds"))
        reference_times.extend(train["processConstraints"]["originSeconds"] for train in data["trains"] if train.get("processConstraints"))
        if any(not finite(value) for value in reference_times):
            raise ValueError("过程事件时刻无效。")
        horizon = max(data["horizonSeconds"], min(MAX_HORIZON, max(reference_times, default=0) + settings["rightShiftToleranceSeconds"]))

        # Canonical identities prefer layout spelling, matching CapacityInfrastructure.
        layout = data["stationLayout"] or {}
        route_names, cell_names = {}, {}
        for category, target in (("routes", route_names), ("cells", cell_names)):
            for item in layout.get(category, []) or []:
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
                    target.setdefault(item["id"].lower(), item["id"])
        routes = {}
        for item in data["routes"]:
            defaults(item, cellIds=[], tags=[])
            if not isinstance(item["cellIds"], list) or any(not isinstance(cell, str) or not cell.strip() for cell in item["cellIds"]):
                raise ValueError("进路包含无效轨道电路 ID。")
            route_id = route_names.setdefault(item["id"].lower(), item["id"])
            cells = [cell_names.setdefault(cell.lower(), cell) for cell in item["cellIds"]]
            routes[item["id"].lower()] = Route(route_id, cells, item["tags"] or [], item)
        occupations = []
        for occupation in data["routeOccupations"]:
            if occupation is None:
                continue
            defaults(occupation, routeId="", cellId="", calculationParameterSetId="", trainTypeId="",
                     startOccupationShiftSeconds=0, endOccupationShiftSeconds=0)
            occupations.append(occupation)
        trains = []
        for train_index, item in enumerate(data["trains"]):
            validate_process(item, routes, horizon)
            movements = []
            for movement_index, movement in enumerate(sorted(item["movements"], key=lambda m: m["sequence"])):
                if movement["candidateRouteIds"]:
                    candidates = list(dict.fromkeys(routes[r.lower()] for r in movement["candidateRouteIds"] if r.lower() in routes))
                else:
                    candidates = [route for route in routes.values() if all(tag.lower() in [t.lower() for t in route.tags] for tag in movement["requiredRouteTags"])]
                if not candidates:
                    raise ValueError(f"列车 {item['id']} 的作业 {movement['id']} 没有可行进路。")
                context = Movement(movement, train_index, movement_index, candidates,
                                   list(dict.fromkeys(cell for route in candidates for cell in route.cells)))
                for override in movement["cellOccupationOverrides"]:
                    defaults(override, routeId="", cellId="", startOccupationShiftSeconds=0, endOccupationShiftSeconds=0)
                for route in candidates:
                    for cell in route.cells:
                        original_cell = next(c for c in route.input["cellIds"] if c.lower() == cell.lower())
                        local = next((o for o in movement["cellOccupationOverrides"] if o["routeId"] == route.id and o["cellId"] == original_cell), None)
                        matches = [o for o in occupations if o["routeId"].lower() == route.id.lower() and o["cellId"].lower() == cell.lower()
                                   and o["calculationParameterSetId"] == item["calculationParameterSetId"]]
                        chosen = local if local is not None else next((o for o in matches if o["trainTypeId"].lower() == item["trainType"].lower()),
                            next((o for o in matches if not o["trainTypeId"].strip()), None))
                        if chosen is None:
                            raise ValueError(f"参数集 {item['calculationParameterSetId']} 的进路 {route.id}、车种 {item['trainType']}、轨道电路 {cell} 缺少占用时间参数。")
                        shifts = chosen["startOccupationShiftSeconds"], chosen["endOccupationShiftSeconds"]
                        if not all(finite(value) for value in shifts):
                            raise ValueError("轨道电路占用时间参数必须为有限数值。")
                        context.windows[route.id, cell] = shifts
                movements.append(context)
            trains.append(Train(item, movements))
        return cls(data, settings, routes, trains, horizon)


def prepare_process(train: dict) -> None:
    process = defaults(train["processConstraints"], originSeconds=0, events=[], anchors=[], precedences=[])
    index_by_id(process["events"], "过程事件")
    index_by_id(process["anchors"], "过程锚")
    for event in process["events"]:
        defaults(event, locationIds=[], anchorChoicesByLocation={})
        event["locationIds"] = [location_key(key) for key in event["locationIds"]]
        event["anchorChoicesByLocation"] = {location_key(key): value for key, value in event["anchorChoicesByLocation"].items()}
    for precedence in process["precedences"]:
        defaults(precedence, intervalSeconds=0, isExact=False)


def validate_process(train: dict, routes: dict[str, Route], horizon: float, *, strict_mip: bool = False) -> None:
    process = train.get("processConstraints")
    if process is None:
        return
    origin = process["originSeconds"]
    if not finite(origin) or origin < 0 or (strict_mip and (origin > horizon or not process["events"])):
        raise ValueError(f"列车 {train['id']} 的过程事件图无效。")
    events = index_by_id(process["events"], "过程事件")
    anchors = index_by_id(process["anchors"], "过程锚")
    for anchor in anchors.values():
        ids = anchor.setdefault("routeIds", [])
        if not isinstance(ids, list) or (strict_mip and not ids) or any(not isinstance(r, str) or r.lower() not in routes for r in ids) or len({r.lower() for r in ids}) != len(ids):
            raise ValueError("锚地点约束包含无效进路。")
        if anchor.get("movementId") is not None and not any(m["id"] == anchor["movementId"] for m in train["movements"]):
            raise ValueError("锚地点约束包含无效移动。")
    for event in events.values():
        for key in ("originalTimeSeconds", "fixedTimeSeconds"):
            value = event.get(key)
            if value is not None and (not finite(value) or value < 0 or (strict_mip and value > horizon)):
                raise ValueError(f"事件 {event['id']} 时刻无效。")
        if len(set(event["locationIds"])) != len(event["locationIds"]):
            raise ValueError(f"事件 {event['id']} 地点重复。")
        for key, choice in event["anchorChoicesByLocation"].items():
            if key not in event["locationIds"] or not choice or choice.get("anchorId") not in anchors or choice.get("routeId") not in anchors[choice["anchorId"]]["routeIds"]:
                raise ValueError(f"事件 {event['id']} 锚地点候选无效。")
        for key in event["locationIds"]:
            _, anchor_id, route_id = location_parts(key)
            if anchor_id is not None and anchor_id not in anchors:
                raise ValueError(f"事件 {event['id']} 引用了不存在的锚。")
            if anchor_id is not None and route_id is not None and route_id not in anchors[anchor_id]["routeIds"]:
                raise ValueError(f"事件 {event['id']} 引用了不存在的锚进路。")
    for movement in train["movements"]:
        start, end = movement.get("startEventId"), movement.get("endEventId")
        if start not in events or end not in events or (strict_mip and (start == end or not movement["candidateRouteIds"] or any(r.lower() not in routes for r in movement["candidateRouteIds"]))):
            raise ValueError(f"过程移动 {movement['id']} 缺少有效事件或候选进路。")
        for side in ("start", "end") if strict_mip else ():
            choices = {route.lower(): locations for route, locations in movement[side + "LocationsByRoute"].items()}
            if events[movement[side + "EventId"]]["locationIds"] and any(not choices.get(r.lower()) for r in movement["candidateRouteIds"]):
                raise ValueError(f"过程移动 {movement['id']} 地点候选不完整。")
    for precedence in process["precedences"]:
        first, second = precedence.get("leadingEventId"), precedence.get("followingEventId")
        if first not in events or second not in events or (strict_mip and first == second) or not finite(precedence["intervalSeconds"]) or precedence["intervalSeconds"] < 0:
            raise ValueError("过程次序约束无效。")


def validate_mip_problem(problem: CapacityProblem) -> None:
    """Keep ordinary MIP's stricter input requirements separate from shared graph assembly."""
    if not 0 < problem.input["horizonSeconds"] <= MAX_HORIZON:
        raise ValueError("求解时间范围无效，最长支持七天。")
    if not problem.routes or not problem.trains:
        raise ValueError("输入中没有进路或列车数据。")
    if any(not route.cells for route in problem.routes.values()):
        raise ValueError("每条进路都必须包含 ID 和至少一个轨道电路。")
    for train in problem.trains:
        if not train.movements:
            raise ValueError(f"列车 {train.input['id']} 必须包含至少一个作业。")
        validate_process(train.input, problem.routes, problem.horizon, strict_mip=True)
