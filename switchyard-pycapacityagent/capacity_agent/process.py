"""Rebuild the v2.5 process projection; editor durations are minutes, solver times seconds."""
from __future__ import annotations

import json
import math
import re
from decimal import Decimal

MAX_HORIZON = 7 * 86400


def finite(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def valid_time(value) -> bool:
    return finite(value) and 0 <= value <= MAX_HORIZON


def index_by_id(items: list, name: str, *, ignore_case: bool = False) -> dict:
    result = {}
    if not isinstance(items, list):
        raise ValueError(f"{name} 必须为数组。")
    for item in items:
        key = item.get("id") if isinstance(item, dict) else None
        if not isinstance(key, str) or not key.strip():
            raise ValueError(f"{name} 包含空对象或空 ID。")
        key = key.lower() if ignore_case else key
        if key in result:
            raise ValueError(f"{name} 包含重复 ID：{key}")
        result[key] = item
    return result


def location_parts(value) -> tuple[str | None, str | None, str | None]:
    if isinstance(value, str):
        if not value.strip():
            raise ValueError("候选地点不能为空。")
        if not value.lstrip().startswith("["):
            return value, None, None
        parts = json.loads(value)
        if not isinstance(parts, list) or len(parts) != 3:
            raise ValueError("旧候选地点必须是包含三个字符串或 null 的数组。")
    elif isinstance(value, dict):
        data = {key.lower(): val for key, val in value.items()}
        parts = [data.get(key) for key in ("nodeid", "anchorid", "dwellingrouteid")]
    else:
        raise ValueError("候选地点必须是对象或旧格式字符串。")
    if any(part is not None and not isinstance(part, str) for part in parts):
        raise ValueError("候选地点必须包含字符串或 null。")
    return tuple(parts)


def location_key(value) -> str:
    parts = location_parts(value)
    if isinstance(value, str) and not value.lstrip().startswith("["):
        return value
    # Use semantic tuples consistently; JSON escaping differences must not change identity.
    return json.dumps(parts, ensure_ascii=True, separators=(",", ":"))


def parse_node_list(value: str | None) -> list[str]:
    if not value or not value.strip():
        return []
    try:
        values = json.loads(value)
        if not isinstance(values, list):
            raise ValueError()
        values = [str(item).strip() for item in values]
    except ValueError:
        values = [item.strip("\"'") for item in re.split(r"(?:\s*->\s*)|[\s,，;；]+", value.strip().strip("[]"))]
    return list(dict.fromkeys(item for item in values if item))


def seconds(value) -> float:
    if not finite(value):
        raise ValueError("作业过程时间超出可求解范围。")
    result = float(Decimal(str(value)) * 60)
    if not math.isfinite(result):
        raise ValueError("作业过程时间超出可求解范围。")
    return result


def resolve_process_references(data: dict) -> None:
    definitions = index_by_id(data["operationProcesses"], "operationProcesses")
    for train in data["trains"]:
        process_id = train.get("operationProcessId")
        if not process_id or not process_id.strip():
            if train.get("processOriginSeconds") is not None or any(m.get("activityId") is not None for m in train["movements"]):
                raise ValueError(f"列车 {train['id']} 存在过程执行数据，但未指定作业过程编号。")
            continue
        if process_id not in definitions:
            raise ValueError(f"列车 {train['id']} 引用的作业过程 {process_id} 不存在。")
        try:
            train["processConstraints"] = resolve_train(data, train, definitions[process_id])
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError(f"列车 {train['id']} 的作业过程引用无效：{exc}") from exc


def resolve_train(data: dict, train: dict, source: dict) -> dict:
    origin = train.get("processOriginSeconds")
    if not valid_time(origin):
        raise ValueError("缺少有效的过程基准时刻。")
    events = index_by_id(source["events"], "作业过程事件")
    activities = index_by_id(source["activities"], "作业过程活动")
    if not events or not activities:
        raise ValueError("引用的作业过程缺少活动或事件。")
    movements = {}
    for movement in train["movements"]:
        activity = movement.get("activityId")
        if not activity or activity in movements:
            raise ValueError("移动缺少有效的活动映射，或活动映射重复。")
        movements[activity] = movement
    if set(movements) != set(activities):
        raise ValueError("活动与移动必须一一对应。")
    original_times = {}
    for activity_id, activity in activities.items():
        movement = movements[activity_id]
        start, end = activity.get("startEvent"), activity.get("endEvent")
        if start == end or start not in events or end not in events or movement.get("startEventId") != start or movement.get("endEventId") != end:
            raise ValueError(f"活动 {activity_id} 的起止事件与移动不一致。")
        for event_id, time in ((start, movement["originalStartSeconds"]), (end, movement["originalEndSeconds"])):
            if not valid_time(time) or time < origin:
                raise ValueError(f"事件 {event_id} 的移动原始时刻无效或早于基准时刻。")
            if event_id in original_times and original_times[event_id] != time:
                raise ValueError(f"共享事件 {event_id} 在不同移动中的原始时刻不一致。")
            original_times[event_id] = time
        minimum, maximum = seconds(activity.get("minDuration", 0)), seconds(activity.get("maxDuration", 0))
        if minimum < 0 or maximum < minimum or any(not finite(movement[key]) or abs(movement[key] - value) > 1e-6
                for key, value in (("minDurationSeconds", minimum), ("maxDurationSeconds", maximum))):
            raise ValueError(f"活动 {activity_id} 的持续时间与引用的作业过程不一致。")
        if not movement["candidateRouteIds"]:
            raise ValueError(f"活动 {activity_id} 缺少候选进路。")
        for side in ("start", "end"):
            choices = movement[side + "LocationsByRoute"]
            if any(not choices.get(route) for route in movement["candidateRouteIds"]):
                raise ValueError(f"活动 {activity_id} 缺少起止地点。")

    anchors = index_by_id(source["anchors"], "作业过程锚")
    process = {"originSeconds": origin, "events": [], "anchors": [], "precedences": []}
    for anchor in anchors.values():
        routes = anchor.get("routeIds", [])
        if not routes or any(not isinstance(route, str) or not route.strip() for route in routes) or len(set(routes)) != len(routes):
            raise ValueError("作业过程的锚候选进路无效。")
        owner = anchor.get("dwellingActivityId")
        if owner is not None and owner not in movements:
            raise ValueError(f"锚 {anchor['id']} 引用的停留活动不存在。")
        process["anchors"].append({"id": anchor["id"], "routeIds": list(routes),
                                   "movementId": movements[owner]["id"] if owner is not None else None})

    used = {a[side] for a in activities.values() for side in ("startEvent", "endEvent")}
    for event_id, event in events.items():
        fixed = origin + seconds(event["time"]) if event.get("time") is not None else None
        if fixed is not None and (not valid_time(fixed) or fixed < origin):
            raise ValueError(f"事件 {event_id} 的固定时刻无效。")
        possible = None
        if event_id not in used:
            allowed = [event["selectedAnchor"]] if event.get("selectedAnchor") is not None else event.get("anchorList", [])
            if allowed:
                possible = []
                for anchor in anchors.values():
                    if anchor["id"] not in allowed:
                        continue
                    for route in (data.get("stationLayout") or {}).get("routes", []):
                        if not route or route.get("id") not in anchor["routeIds"] or (route.get("type") or "").strip().lower() not in ("dwelling", "停留", "停留进路"):
                            continue
                        nodes = parse_node_list(route.get("nodeList"))
                        start = (route.get("startNodeId") or "").strip() or (nodes[0] if nodes else None)
                        end = (route.get("endNodeId") or "").strip() or (nodes[-1] if nodes else None)
                        for node in (start, end):
                            if node is not None and (event.get("nodeId") is None or event["nodeId"] == node):
                                key = location_key({"nodeId": node, "anchorId": anchor["id"], "dwellingRouteId": route["id"]})
                                if key not in possible:
                                    possible.append(key)
        endpoint_count = sum(m.get(side + "EventId") == event_id for m in train["movements"] for side in ("start", "end"))
        for movement in train["movements"]:
            for side in ("start", "end"):
                if movement.get(side + "EventId") != event_id:
                    continue
                keys = list(dict.fromkeys(location_key(loc) for values in movement[side + "LocationsByRoute"].values()
                                          for loc in values if endpoint_count <= 1 or location_parts(loc)[0] is not None))
                possible = keys if possible is None else [key for key in possible if key in keys]
        if possible == []:
            raise ValueError(f"事件 {event_id} 的候选资源没有共同地点或锚。")
        choices = {}
        for key in possible or []:
            _, anchor_id, route_id = location_parts(key)
            if anchor_id is None or route_id is None:
                continue
            if anchor_id not in anchors or route_id not in anchors[anchor_id]["routeIds"]:
                raise ValueError(f"事件 {event_id} 包含不存在的锚或锚进路。")
            choices[key] = {"anchorId": anchor_id, "routeId": route_id}
        process["events"].append({"id": event_id, "fixedTimeSeconds": fixed,
                                  "originalTimeSeconds": original_times.get(event_id, fixed),
                                  "locationIds": possible or [], "anchorChoicesByLocation": choices})
    for precedence in source["precedences"]:
        first, second = precedence.get("leadingEvent"), precedence.get("followingEvent")
        interval = seconds(precedence.get("interval", 0))
        if first == second or first not in events or second not in events or interval < 0:
            raise ValueError("作业过程次序引用了无效事件或间隔。")
        process["precedences"].append({"leadingEventId": first, "followingEventId": second,
                                       "intervalSeconds": interval, "isExact": precedence.get("isExact", False)})
    return process
