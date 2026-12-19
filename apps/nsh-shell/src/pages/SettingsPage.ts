// 「我的与设置」页的入口壳（对外路径不变）。
//
// 实现已按卡片拆到 `./SettingsPage/`：account / server / devices / sections，
// 类型在 `./SettingsPage/types`，共用小件在 `./SettingsPage/shared`。
// 外部 `from "./pages/SettingsPage"` 的写法与导出清单完全不变。
//
// 不要往这个文件里加实现。

export * from "./SettingsPage/index";
