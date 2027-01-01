// 基础选择器：一个滚轮 + 一棵日历。
//
// 程序里所有「选一个值 / 选一个日子」的地方都从这里取，不再各写一套：
//   - `WheelPicker`：一列（或多列）数字，拖动 / 点选 / 滚轮 / 读屏都在组件里；
//   - `TimeWheel`：到点时刻（今天/明天 + 时:分），由 `WheelPicker` 拼成；
//   - `DateField`：`YYYY-MM-DD` 日期字段（iOS 27 IosPopover + IosInlineCalendar）。
//
// 纯数学（换几格、回绕、值域）在 `../../lib/wheelModel.ts`，可以脱离 nsh 断言。

export { WheelPicker } from "./WheelPicker";
export type { WheelColumn, WheelPickerProps } from "./WheelPicker";
export { TimeWheel } from "./TimeWheel";
export type { TimeWheelProps, UntilValue } from "./TimeWheel";
export { DateField, dateKeyLabel } from "./DateField";
export type { DateFieldProps } from "./DateField";
