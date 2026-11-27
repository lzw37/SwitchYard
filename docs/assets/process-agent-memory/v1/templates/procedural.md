---
schema: switchyard.process-memory/v1
id: proc.replace-me
kind: procedural
revision: 1
status: draft
scope: {level: scheme, instanceID: "<实例 ID>", stationSchemeID: "<方案 ID>"}
summary: "<什么任务下，用这套步骤得到什么结果>"
keywords: []
related: []
sources: []
updated: "<YYYY-MM-DD>"
---

# 方法名称

## 适用条件

写明可识别的业务表达、必需的站场数据，以及易混淆但应转用其他方法的情况。

## 操作与默认值

1. 读取哪些宿主字段，保留哪些用户原文。
2. 如何把活动、候选进路及事件关系写入意图。给出各缺省项的默认值、适用范围，以及无法绑定真实资源时应记录的诊断。
3. 怎样调用编译器，用哪个参数集验证，以及如何处理结果。

## 验收与依据

给出一个可重放的输入及预期约束，再给出会误用本方法的反例。将支持这一版方法的契约、模板版本或经历写入 `sources`。
