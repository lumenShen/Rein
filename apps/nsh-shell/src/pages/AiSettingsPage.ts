// AI 控制中心的入口壳（对外路径不变）。
//
// 实现已按分段拆到 `./AiSettingsPage/`：providers / memory / approvals / connectors，
// 类型、常量与共用小件各成一个模块。
// 外部 `from "./pages/AiSettingsPage"` 的写法与导出清单完全不变。
//
// 不要往这个文件里加实现。

export * from "./AiSettingsPage/index";
