"""SwitchYard's standalone Python capacity agent."""

__version__ = "2.6.0"
MODEL_ID = "station-capacity-v1"
MODEL_DESCRIPTOR = {
    "id": MODEL_ID,
    "name": "铁路车站通过能力 MIP 求解器",
    "version": "2.5.0",
    "description": "支持原列车作业与完整作业过程事件图、资源地点、持续时间和轨道电路占用约束。",
}

MODEL_DESCRIPTORS = (
    MODEL_DESCRIPTOR,
    {"id": "station-capacity-fast-v1", "name": "铁路车站通过能力启发式求解器", "version": "2.6.0",
     "description": "固定初始进路与资源占用顺序，保持严格事件间隔，按最小时间间隔进行拓扑最长路求解；普通持续时间超出原上限时返回提示，并校验资源冲突。"},
    {"id": "station-capacity-complex-v1", "name": "技术站复杂作业过程车站通过能力MIP求解器", "version": "0.1.0",
     "description": "支持接发车作业、机车出入段作业和调车作业的车站能力计算模型。"},
    {"id": "station-capacity-train-by-train-v1", "name": "技术站逐列加车通过能力MIP求解器", "version": "0.1.0",
     "description": "按首事件时刻逐列加车，保留已有选路及锚点，并将已确定的顺序代入间隔约束。"},
)
