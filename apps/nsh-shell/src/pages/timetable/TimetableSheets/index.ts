// 课表浮层面板的对外入口。
//
// 按三个 Sheet 拆成独立模块后在这里统一转出，外部
// `from "./TimetableSheets"` 的写法与导出清单不变。
//
// 三个 `Timetable*Sheet` 各自完整（不是同一表单的三个步骤），所以按组件边界切分。
// 三个文件都要表单输入框的统一外观，那份度量抽到了 `./shared.ts`。

export type { TimetableLoginSubmitPayload, TimetableLoginSheetProps } from "./login";
export { TimetableLoginSheet } from "./login";
export type { TimetableDetailSheetProps } from "./detail";
export { TimetableDetailSheet } from "./detail";
export type { TimetableEditorSheetProps } from "./editor";
export { TimetableEditorSheet } from "./editor";
