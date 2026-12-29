// 底栏系统的声明式解析与动效参数（纯数据 / 纯函数，不 import `nsh` 运行时）。
//
// 分工：
// - `registry.ts` 声明每页 `tabBar`（底部导航）与 `bottomBar`（Tab Bar 之上的悬浮操作行种类）；
// - 本文件统一回答「当前上下文下底栏该不该显示、显示哪一类」，并提供进出场帧映射；
// - `bottomBarRuntime.ts` 把这里的参数接到 NSH 的 `AnimatedValue` 上（可打断、收完才卸载）；
// - 宿主的职责只剩把业务数据与回调投成 `BottomBarModel`，不再拼 JSX、不再按页面名决定显隐。

import type { ShellPane } from "../view";
import type { AgendaScale } from "../pages/agenda/types";
import type { PeriodSwitchItem } from "../pages/agenda/PeriodSwitch";
import type { FitnessStatsScale } from "../pages/FitnessStats";
import type { TimetableTab } from "../pages/timetable/palette";
import { EASE, type MotionCurve } from "../ui/motionTokens.ts";
import { resolveShell } from "./registry.ts";
import type { BottomBarKind } from "./types.ts";

export type { BottomBarKind } from "./types.ts";

/* ── 底部悬浮行模型（纯数据 + 回调，宿主到壳之间的声明式接口） ── */

export type BottomBarPeriodView = AgendaScale | FitnessStatsScale;

export interface PeriodBottomBarModel {
  readonly kind: "period-switch";
  readonly items: readonly PeriodSwitchItem<BottomBarPeriodView>[];
  readonly view: BottomBarPeriodView;
  readonly onViewChange: (view: BottomBarPeriodView) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onToday: () => void;
  readonly steppable: boolean;
  readonly showToday: boolean;
}

export interface TimetableBottomBarModel {
  readonly kind: "timetable";
  readonly tab: TimetableTab;
  readonly week: number;
  readonly totalWeeks: number;
  readonly currentWeek: number | null;
  readonly examCount: number;
  readonly onTabChange: (tab: TimetableTab) => void;
  readonly onPrevWeek: () => void;
  readonly onNextWeek: () => void;
  readonly onCurrentWeek: () => void;
}

export type BottomBarModel = PeriodBottomBarModel | TimetableBottomBarModel;

/* ── 显隐判定（唯一一份上下文规则，壳与测试共用） ── */

export interface BottomBarVisibilityInput {
  readonly page: string;
  readonly narrow: boolean;
  readonly pane: ShellPane;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  /** 软键盘已抬起（底部悬浮行让给键盘上方的输入区）。 */
  readonly keyboardOpen: boolean;
  /** 全屏训练 / 跑步等任务覆盖层已挂载。 */
  readonly taskOverlayActive: boolean;
}

/**
 * 当前上下文应该显示的悬浮行种类；不该显示时返回 `null`。
 *
 * 返回值只描述**目标态**：退场动画期间组件仍然挂载由 presence 负责，不把「正在退场」
 * 混进这里，否则内容区让位与判断条件会分叉。
 */
export function bottomBarActiveKind(input: BottomBarVisibilityInput): BottomBarKind | null {
  const declared = resolveShell(input.page).bottomBar?.kind;
  if (declared === undefined) return null;
  if (!input.narrow || input.pane !== "content") return null;
  if (input.mobileSearchOpen || input.moreOpen) return null;
  if (input.keyboardOpen || input.taskOverlayActive) return null;
  return declared;
}

export function bottomBarVisible(input: BottomBarVisibilityInput): boolean {
  return bottomBarActiveKind(input) !== null;
}

/* ── 底栏动效参数与帧映射 ── */

export type BottomBarMotionVariant = "bar" | "item";

export interface BottomBarMotionSpec {
  readonly enterMs: number;
  readonly exitMs: number;
  readonly enterCurve: MotionCurve;
  readonly exitCurve: MotionCurve;
  /** 收起时的纵向位移（pt，向下为正）；0 是终值。 */
  readonly shiftY: number;
  /** 收起时的缩放（必须 > 0，禁止 scale(0)）。 */
  readonly scaleFrom: number;
  /** 不透明度到达 1 的进度点（前快后慢，文字先清晰、位移后到位）。 */
  readonly opacityAt: number;
}

/**
 * 底栏（整条）与底栏内部子件（周次步进器、翻页键、「今天」键）的动效表。
 * 曲线与时长复用 `motionTokens` 的令牌，所有时长 ≤ 240ms，退场短于进场。
 */
export const BOTTOM_BAR_MOTION: Readonly<Record<BottomBarMotionVariant, BottomBarMotionSpec>> = {
  bar: {
    enterMs: 240,
    exitMs: 170,
    enterCurve: EASE.out,
    exitCurve: EASE.exit,
    shiftY: 14,
    scaleFrom: 0.98,
    opacityAt: 0.45,
  },
  item: {
    enterMs: 220,
    exitMs: 160,
    enterCurve: EASE.out,
    exitCurve: EASE.exit,
    shiftY: 4,
    scaleFrom: 0.92,
    opacityAt: 0.5,
  },
};

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 进度 → 一帧数值（`0` 完全收起、`1` 完全展开）。
 *
 * 减弱动态效果（`reduce: true`）时只去掉位移与缩放，**保留不透明度淡变**——
 * 这与运行时 `panelStyle` 一一对应，供纯函数测试直接断言。
 */
export function bottomBarFrame(
  spec: BottomBarMotionSpec,
  progress: number,
  reduce: boolean,
): { readonly opacity: number; readonly translateY: number; readonly scale: number } {
  const t = clamp01(progress);
  const ramp = Math.min(0.999, Math.max(0.001, spec.opacityAt));
  const opacity = t >= ramp ? 1 : t / ramp;
  return {
    opacity,
    translateY: reduce ? 0 : spec.shiftY * (1 - t),
    scale: reduce ? 1 : spec.scaleFrom + (1 - spec.scaleFrom) * t,
  };
}
