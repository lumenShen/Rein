// Apple iOS 27 UI Kit 统一出口（1:1 覆盖 `Apple iOS 27 UI Kit.sketch` 全部基础组件）。

export {
  IOS27_DARK,
  IOS27_LIGHT,
  IOS27_METRICS,
  IOS27_TYPE,
  ios27Tokens,
} from "./tokens.ts";
export type {
  Ios27Backgrounds,
  Ios27ColorSet,
  Ios27Fills,
  Ios27Grays,
  Ios27Labels,
  Ios27Materials,
  Ios27Separators,
  Ios27SystemColors,
  Ios27TypeStyle,
} from "./tokens.ts";

export { ios27, isIos27Dark, semanticButtonColors } from "./theme";
export { IosButton } from "./Button";
export type { Ios27ButtonProps, Ios27ButtonRole, Ios27ButtonSize, Ios27ButtonVariant } from "./Button";
export { IosToggle } from "./Toggle";
export type { Ios27ToggleProps } from "./Toggle";
export { IosSegmentedControl } from "./SegmentedControl";
export type { Ios27SegmentItem, Ios27SegmentedControlProps } from "./SegmentedControl";
export { IosSlider, normalizeSliderValue, sliderRatio } from "./Slider";
export type { Ios27SliderProps } from "./Slider";
export { IosLabeledStepper, IosStepper, clampStepperValue } from "./Stepper";
export type { Ios27LabeledStepperProps, Ios27StepperProps } from "./Stepper";
export { IosSearchField, IosTextField, inputFieldStyle } from "./TextField";
export type { Ios27SearchFieldProps, Ios27TextFieldProps } from "./TextField";
export {
  IosActivityIndicator,
  IosProgressBar,
  SPINNER_PETAL_OPACITIES,
  clampProgress,
} from "./ProgressIndicator";
export type {
  Ios27ActivityIndicatorProps,
  Ios27ProgressBarProps,
  Ios27SpinnerSize,
} from "./ProgressIndicator";
export { IosPageControl, computePageControlDots } from "./PageControl";
export type { Ios27PageControlProps, PageControlDotSpec } from "./PageControl";
export { IosAlert } from "./Alert";
export type { Ios27AlertAction, Ios27AlertInput, Ios27AlertProps } from "./Alert";
export { IosActionSheet } from "./ActionSheet";
export type { Ios27ActionSheetAction, Ios27ActionSheetProps } from "./ActionSheet";
export { IosSheet } from "./Sheet";
export { SheetFooter } from "./SheetChrome";
export type { SheetFooterProps } from "./SheetChrome";
export type {
  Ios27SheetDetent,
  Ios27SheetLeadingAction,
  Ios27SheetPlacement,
  Ios27SheetProps,
} from "./Sheet";
export { IosPopover } from "./Popover";
export type { Ios27PopoverArrow, Ios27PopoverProps } from "./Popover";
export { IosMenu } from "./Menu";
export type {
  Ios27MenuDensity,
  Ios27MenuItem,
  Ios27MenuProps,
  Ios27MenuQuickAction,
  Ios27MenuSection,
} from "./Menu";
export { IosEditMenu } from "./EditMenu";
export type { Ios27EditMenuAction, Ios27EditMenuProps } from "./EditMenu";
export { IosListButton, IosListFooter, IosListGroup, IosListHeader, IosListRow } from "./List";
export type {
  Ios27ListButtonProps,
  Ios27ListGroupProps,
  Ios27ListHeaderProps,
  Ios27ListRowProps,
  Ios27RowAccessory,
} from "./List";
export { IosSwipeActionRow } from "./SwipeActionRow";
export type { Ios27SwipeAction, Ios27SwipeActionRowProps } from "./SwipeActionRow";
export { IosEmptyState } from "./EmptyState";
export type { Ios27EmptyStateProps } from "./EmptyState";
export { IosDateTimeTrigger, IosInlineCalendar } from "./DateTimePicker";
export type { Ios27DateTimeTriggerProps, Ios27InlineCalendarProps } from "./DateTimePicker";
export { IosCompactDateTimePicker, IosTimePickerRow } from "./TimePickerRow";
export type { Ios27CompactDateTimePickerProps, Ios27TimePickerRowProps } from "./TimePickerRow";
export {
  WEEKDAY_LABELS,
  buildCalendarMonth,
  formatDateKey,
  formatMonthHeading,
  formatTimeDisplay,
  parseDateKey,
  stepYearMonth,
  todayDateKey,
} from "./dateTimeModel.ts";
export type { CalendarDayCell } from "./dateTimeModel.ts";
export { IosColorPicker } from "./ColorPicker";
export type { Ios27ColorPickerProps } from "./ColorPicker";
export { IOS27_COLOR_GRID, IOS27_DEFAULT_SWATCHES, hexToRgb, rgbToHex } from "./colorGridData.ts";
export type { RgbColor } from "./colorGridData.ts";
export { IosActivityView } from "./ActivityView";
export type {
  Ios27ActivityAction,
  Ios27ActivityTarget,
  Ios27ActivityViewProps,
} from "./ActivityView";
export { IosBadge, IosHomeIndicator, IosScrollEdgeEffect } from "./ScrollEdgeEffect";
export type { Ios27BadgeProps, Ios27BadgeTone, Ios27ScrollEdgeEffectProps } from "./ScrollEdgeEffect";
export {
  IosNavigationBar,
  IosSidebarHeader,
  IosSidebarItem,
  IosToolbarButtonGroup,
} from "./NavigationChrome";
export type { Ios27ToolbarGroupItem } from "./NavigationChrome";
export { DURATION, EASE, PRESS_PRESETS, REVEAL_PRESETS, SPRING, STAGGER, TOGGLE_LENS } from "../motionTokens.ts";
export type { PressPresetName } from "../motionTokens.ts";
export { CONTAINER_LIFT, CONTAINER_PRESETS } from "../containerMotionTokens.ts";
export type { ContainerPresetName, ContainerSwitchKind, MotionRect } from "../containerMotionTokens.ts";
