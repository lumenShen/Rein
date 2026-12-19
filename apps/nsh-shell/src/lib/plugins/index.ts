// 插件管理纯逻辑层（对外入口）。
//
// 原先是单文件 `lib/plugins.ts`（1066 行），把「类型 / 模板数据 / 可见性投影 /
// 视图派生 / 解析校验 / 本地写路径 / 内置目录」七件事塞在一起。按职责拆开之后
// 由这里统一转出：外部 `from "../lib/plugins"` 的写法与导出清单完全不变。
//
// 不 import 任何 NSH 模块，供 App.tsx、demo 投影与 node:test 单元测试共用。

export * from "./types";
export * from "./templates";
export * from "./visibility";
export * from "./parse";
export * from "./local";
export * from "./catalog";
