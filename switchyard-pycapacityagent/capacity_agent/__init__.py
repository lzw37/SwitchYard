"""SwitchYard's standalone Python capacity agent."""

__version__ = "2.5.0"
MODEL_ID = "station-capacity-v1"
MODEL_DESCRIPTOR = {
    "id": MODEL_ID,
    "name": "铁路车站通过能力 MIP 求解器",
    "version": __version__,
    "description": "支持原列车作业与完整作业过程事件图、资源地点、持续时间和轨道电路占用约束。",
}
