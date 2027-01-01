// 共享组件动画令牌与预设（纯数值 / 纯函数，不 import `nsh`）。
//
// 分工：
// - 本文件只定义**控件自身**的动效语言（按压反馈、开关滑块、折叠展开与箭头旋转、
//   列表/菜单项级联入场、页面内卡片渐进出现、注意反馈、Toast 进出场、叠层 Sheet 深度）。
// - 「唤出浮层」（menu / popover / sheet / dialog / overlay）仍由 `lib/motion.ts` 的
//   `LAYER_MOTION` 掌管，本文件不重定义那五张表（遵循「扩展既有令牌，不另起炉灶」）。
// - 纯函数部分不碰 NSH 运行时，能被 `node --test` 直接断言：
//   收回不快于展开、起步是 ease-out、没有 `scale(0)`、没有 `ease-in` 入场、
//   减弱动态效果时保留透明度/颜色过渡而去掉位移缩放。

/** cubic-bezier 四个控制点（与 `lib/motion.ts` 的 `MotionCurve` 同构）。 */
export type MotionCurve = readonly [number, number, number, number];

/** 曲线令牌：强 ease-out 进场、屏幕内移动 ease-in-out、抽屉曲线、标准缓动。 */
export const EASE = {
  /** 强 ease-out：进场默认（Emil Kowalski 标准 `0.23, 1, 0.32, 1`）。 */
  out: [0.23, 1, 0.32, 1] as MotionCurve,
  /** 强 ease-in-out：屏幕上移动/变形。 */
  inOut: [0.77, 0, 0.175, 1] as MotionCurve,
  /** iOS 抽屉曲线（Ionic）。 */
  drawer: [0.32, 0.72, 0, 1] as MotionCurve,
  /** 悬停/颜色变化的标准缓动。 */
  standard: [0.2, 0, 0, 1] as MotionCurve,
  /** 托举容器 / 容器遮罩专用：平缓地把运动分摊到全程（旧抽屉曲线前 1/3 就基本收完，显得太快结束）。 */
  glide: [0.42, 0.12, 0.28, 1] as MotionCurve,
  /** 退场同样用强 ease-out：收尾立即变透明，不用先慢后快的曲线卡住最后可见帧。 */
  exit: [0.23, 1, 0.32, 1] as MotionCurve,
} as const;

/** 时长刻度（ms）：常规 UI 过渡 <= 300ms；只有抽屉拖拽入场（360ms）与托举容器整页展开（400ms）例外。 */
export const DURATION = {
  /** 按压下沉：立即确认「界面听到了」。 */
  pressIn: 110,
  /** 按压回弹。 */
  pressOut: 180,
  /** 悬停 / 颜色切换。 */
  hover: 140,
  /** 小气泡 / Tooltip。 */
  tooltip: 160,
  /** 开关、滑块、分段器。 */
  control: 220,
  /** 折叠展开 / 列表重排。 */
  expand: 240,
  /** 注意反馈（摇头 / 脉冲）单周期。 */
  attention: 240,
  /** Toast 进场 / 退场。 */
  toastIn: 280,
  toastOut: 180,
  /** 级联入场单项时长。 */
  cascadeItem: 240,
  /** 托举容器（共享容器 / 容器遮罩）展开形变与收回：大面跨页/全屏展开给足 400ms 更平缓。 */
  container: 400,
  containerOut: 220,
} as const;

/** 弹簧令牌（传给 NSH `AnimatedValue.spring` / `revealSpring`）。 */
export const SPRING = {
  /** 开关滑块、折叠 reveal：临界阻尼附近，不抢视线。 */
  snappy: { stiffness: 320, damping: 30, mass: 1 },
  /** 滑块松手、轻弹窗：极少过冲。 */
  gentle: { stiffness: 260, damping: 26, mass: 1 },
  /** 抽屉与叠层滑块：保留手感的干脆回弹。 */
  drawer: { stiffness: 300, damping: 28, mass: 1 },
  /** 液态透镜松手、折叠箭头：阻尼比约 0.7，允许一点点 Q 弹过冲（约 4–5%）。 */
  elastic: { stiffness: 340, damping: 26, mass: 1 },
} as const;

/** 控件按压预设：静态样式（配 `pressTransition` 走原生 `transitionProperty`）。 */
export interface PressPreset {
  readonly scale: number;
  readonly opacity: number;
}

export const PRESS_PRESETS = {
  /** 实心按钮 / 胶囊操作键：明显收缩 + 轻微降透明。 */
  button: { scale: 0.96, opacity: 0.88 },
  /** 图标圆钮 / 工具栏键：更小半径需要更收一档才不会显得碎。 */
  icon: { scale: 0.94, opacity: 0.9 },
  /** 列表行 / 菜单项：几乎不缩放（避免文字糊），靠底色与轻微透明度反馈。 */
  row: { scale: 0.985, opacity: 0.92 },
  /** 分段器单键：轻触收缩。 */
  segment: { scale: 0.97, opacity: 0.9 },
} as const satisfies Record<string, PressPreset>;

export type PressPresetName = keyof typeof PRESS_PRESETS;

/** 原生 `transition` 参数三元组（纯数据，运行时组装成 `ViewStyle`）。 */
export interface TransitionSpec {
  readonly properties: string;
  readonly durationMs: number;
  /** CSS 形式的 cubic-bezier(...) 或 spring(k, d, m)，供 `transitionTimingFunction`。 */
  readonly timing: string;
}

export function cssBezier(curve: MotionCurve): string {
  return `cubic-bezier(${curve[0]}, ${curve[1]}, ${curve[2]}, ${curve[3]})`;
}

export function cssSpring(spring: { stiffness: number; damping: number; mass?: number }): string {
  const mass = spring.mass ?? 1;
  return `spring(${spring.stiffness}, ${spring.damping}, ${mass})`;
}

export function transitionSpec(
  properties: string,
  durationMs: number,
  timing: MotionCurve | string,
): TransitionSpec {
  return {
    properties,
    durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
    timing: typeof timing === "string" ? timing : cssBezier(timing),
  };
}

/** 按压反馈的 `activeStyle` + 过渡参数（减弱动态效果时不做缩放，只降透明度）。 */
export interface PressMotionPlan {
  readonly active: {
    readonly transform?: readonly { readonly scale: number }[];
    readonly opacity: number;
    /** 覆盖按下方向的过渡时长（NSH 原生 transition 支持状态级 `transitionDuration`）。 */
    readonly transitionDuration: number;
  };
  readonly transition: TransitionSpec;
}

export function pressMotionPlan(kind: PressPresetName, reduce: boolean): PressMotionPlan {
  const preset = PRESS_PRESETS[kind] ?? PRESS_PRESETS.button;
  return {
    active: reduce
      ? { opacity: preset.opacity, transitionDuration: DURATION.hover }
      : { transform: [{ scale: preset.scale }], opacity: preset.opacity, transitionDuration: DURATION.pressIn },
    transition: transitionSpec(
      reduce ? "opacity, background-color" : "transform, opacity, background-color",
      reduce ? DURATION.hover : DURATION.pressOut,
      EASE.out,
    ),
  };
}

/** 开关滑块在进度 `t`（0=关，1=开）与按压透镜状态下的几何。 */
export interface ToggleKnobFrame {
  readonly translateX: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

export const TOGGLE_LENS = {
  /** 按下且未拖动时的液态玻璃透镜倍率：Sketch togglePressedKnobW/H = 59/37 ÷ knob 38/24。 */
  pressedScaleX: 59 / 38,
  pressedScaleY: 37 / 24,
} as const;

export function toggleKnobFrame(
  travel: number,
  progress: number,
  pressed: boolean,
  reduce: boolean,
): ToggleKnobFrame {
  const t = clamp01(progress);
  const x = travel * t;
  const lens = pressed && !reduce;
  return {
    translateX: x,
    scaleX: lens ? TOGGLE_LENS.pressedScaleX : 1,
    scaleY: lens ? TOGGLE_LENS.pressedScaleY : 1,
  };
}

/** 折叠展开箭头：闭合 0°，展开 90°（`chevR` 顺时针 90° 即 `chevD`）。减弱动态效果时直接落角度、不播旋转。 */
export function disclosureAngle(expanded: boolean): number {
  return expanded ? 90 : 0;
}

/** 级联入场延迟（ms）：默认每项错开 36ms，封顶 8 项（最多 252ms），避免长列表排半天。 */
export const STAGGER = {
  stepMs: 36,
  maxItems: 8,
} as const;

export function staggerDelayMs(index: number, stepMs = STAGGER.stepMs): number {
  const safeIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  const capped = Math.min(STAGGER.maxItems, safeIndex);
  return capped * Math.max(0, stepMs);
}

/** 页面内非浮层元素的入场预设（卡片、提示块、列表首批内容）。 */
export interface RevealPreset {
  readonly kind: "card" | "subtle" | "toast" | "listItem";
  readonly durationMs: number;
  readonly shiftY: number;
  readonly scaleFrom: number;
  readonly easing: MotionCurve;
}

export const REVEAL_PRESETS: Readonly<Record<RevealPreset["kind"], RevealPreset>> = {
  /** 页面内展开卡片：只轻抬 8pt + 淡入，不做大幅缩放（避免挤压周围阅读视线）。 */
  card: { kind: "card", durationMs: DURATION.expand, shiftY: 8, scaleFrom: 1, easing: EASE.out },
  /** 次级内容渐进出现：原地淡入。 */
  subtle: { kind: "subtle", durationMs: 180, shiftY: 0, scaleFrom: 1, easing: EASE.out },
  /** Toast：从底部升起。 */
  toast: { kind: "toast", durationMs: DURATION.toastIn, shiftY: 20, scaleFrom: 0.97, easing: EASE.out },
  /** 列表项级联：位移比卡片更小，整批干净。 */
  listItem: { kind: "listItem", durationMs: DURATION.cascadeItem, shiftY: 10, scaleFrom: 1, easing: EASE.out },
};

export function revealFrame(
  preset: RevealPreset,
  progress: number,
  reduce: boolean,
): { readonly opacity: number; readonly translateY: number; readonly scale: number } {
  const t = clamp01(progress);
  return {
    opacity: t,
    translateY: reduce ? 0 : preset.shiftY * (1 - t),
    scale: reduce ? 1 : preset.scaleFrom + (1 - preset.scaleFrom) * t,
  };
}

/** 注意反馈（校验失败摇头）：关键帧位移（pt），对称往复、振幅递减。 */
export function shakeKeyframes(amplitude = 7): readonly number[] {
  const a = Math.max(1, amplitude);
  return [0, -a, a * 0.85, -a * 0.6, a * 0.35, 0];
}

/** Toast 退场目标：沿进场方向退回底部，不反方向乱飘。 */
export function toastExitTarget(reduce: boolean, shiftY = REVEAL_PRESETS.toast.shiftY): { readonly opacity: number; readonly translateY: number } {
  return { opacity: 0, translateY: reduce ? 0 : shiftY };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
