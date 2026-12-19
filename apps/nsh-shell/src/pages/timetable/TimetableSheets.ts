// 课表浮层面板的入口壳（对外路径不变）。
//
// 实现已拆到 `./TimetableSheets/`：login / detail / editor 三个 Sheet 各自成文件，
// 表单输入框度量在 `./TimetableSheets/shared.ts`。
// 外部 `from "./pages/timetable/TimetableSheets"` 的写法与导出清单完全不变。
//
// 不要往这个文件里加实现。

export * from "./TimetableSheets/index";
