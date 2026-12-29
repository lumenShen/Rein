// 共享组件动画运行时：把 `ui/motionTokens.ts` 的令牌接到 NSH 原生动画原语上。
//
// 选工具的优先级（最便宜的够用）：
// 1. **按压 / 悬停 / 背景色反馈** → NSH 原生 `transitionProperty`（样式层 CSS 式过渡，
//    零 JS 逐帧、天然响应中断，且 `<View>` 与 `<GlassSurface>` 的 `activeStyle` 都支持）；
// 2. **滑块位移、液态透镜形变、折叠箭头** → `createAnimatedValue`（UI 线程动画图，
//    位移与形变各自独立插值、互不覆盖，中途反向从当前值接着走）；
// 3. **页面内卡片 / 列表级联入场** → 单进度 `AnimatedValue` + `timing(delay, easing)`（只播一次）；
// 4. **折叠内容高度 reveal** → `nsh/base` 的 `<Collapsible reveal revealSpring>`（原生布局弹簧）。
//
// 减弱动态效果（`reduceMotion()`）每次驱动动画前实时读取（它是响应式 `Accessor`，
// 系统开关变化后下一次交互立即生效）：去掉位移 / 缩放 / 旋转，保留不透明度反馈。

import {
  Easing,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  untracked,
} from "nsh";
import type { AnimatedValue, TransformStep, ViewStyle } from "nsh";
import {
  DURATION,
  EASE,
  REVEAL_PRESETS,
  SPRING,
  TOGGLE_LENS,
  disclosureAngle,
  pressMotionPlan,
  shakeKeyframes,
  staggerDelayMs,
  toastExitTarget,
  type PressPresetName,
  type RevealPreset,
} from "../ui/motionTokens.ts";

/** 安全读取系统「减弱动态效果」开关（测试宿主未注入时回退 false）。 */
export function isReducedMotion(): boolean {
  try {
    return reduceMotion() === true;
  } catch {
    return false;
  }
}

const bezier = (c: readonly [number, number, number, number]) => Easing.bezier(c[0], c[1], c[2], c[3]);

/* ───────────────── 1. 按压 / 悬停反馈（原生 transition） ───────────────── */

export interface PressStyles {
  readonly activeStyle: ViewStyle;
  /** 需要并入元素自身 `style` 的 `transition*` 字段（否则按下有变化、松开无过渡）。 */
  readonly transitionStyle: ViewStyle;
}

/**
 * 给可按压元素一套「按下收缩 + 松手回弹」的原生过渡参数。
 *
 * 用法：`style={{ ...base, ...press.transitionStyle }} activeStyle={press.activeStyle}`。
 * 组件重渲染时把 `press` 放进响应式函数（`const p = () => pressStyle("button")`）即可跟随
 * 系统 `reduceMotion()` 变化。
 */
export function pressStyle(kind: PressPresetName = "button"): PressStyles {
  const plan = pressMotionPlan(kind, isReducedMotion());
  return {
    activeStyle: plan.active as ViewStyle,
    transitionStyle: {
      transitionProperty: plan.transition.properties,
      transitionDuration: plan.transition.durationMs,
      transitionTimingFunction: plan.transition.timing as ViewStyle["transitionTimingFunction"],
    },
  };
}

/* ───────────────── 2. 开关滑块与透镜形变（AnimatedValue） ───────────────── */

export interface ToggleMotion {
  readonly pressIn: () => void;
  readonly pressOut: () => void;
  readonly setPressed: (pressed: boolean) => void;
  /**
   * 滑块样式：`lens` 传 false 时关闭透镜形变（只滑动）；缺省或 true 时形变跟随按压进度。
   * 玻璃高光 / 阴影等材质样式仍由组件按自己的 `pressed` 状态叠加。
   */
  readonly knobStyle: (lens?: boolean) => ViewStyle;
}

/**
 * `IosToggle` 的滑块运动：
 * - `progress`（0..1）跟随 `checked` 平滑滑动，弹簧 `SPRING.snappy`（可从任意进度反向）；
 *   创建时已在开启态则直接落在终值，不在挂载时从 0 滑到 1；
 * - `lensAmount`（0..1）由按压驱动，按下 `timing` 展开液态透镜、松开 `spring` 带回一点 Q 弹。
 */
export function createToggleMotion(
  checked: () => boolean,
  travel: () => number,
): ToggleMotion {
  const progress = createAnimatedValue(checked() ? 1 : 0);
  const lensAmount = createAnimatedValue(0);
  let initial = true;

  effect(() => {
    const on = checked();
    if (initial) {
      initial = false;
      progress.set(on ? 1 : 0);
      return;
    }
    if (isReducedMotion()) {
      progress.set(on ? 1 : 0);
      return;
    }
    void progress.spring(on ? 1 : 0, SPRING.snappy);
  });

  const setPressed = (pressed: boolean): void => {
    if (isReducedMotion()) {
      lensAmount.set(0);
      return;
    }
    if (pressed) {
      void lensAmount.timing(1, { duration: DURATION.pressIn, easing: bezier(EASE.out) });
    } else {
      void lensAmount.spring(0, SPRING.elastic);
    }
  };

  return {
    pressIn: () => setPressed(true),
    pressOut: () => setPressed(false),
    setPressed,
    knobStyle: (lens = true): ViewStyle => {
      const scaleX = lens ? TOGGLE_LENS.pressedScaleX : 1;
      const scaleY = lens ? TOGGLE_LENS.pressedScaleY : 1;
      return {
        transform: [
          { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, travel()] }) },
          { scaleX: lensAmount.interpolate({ inputRange: [0, 1], outputRange: [1, scaleX] }) },
          { scaleY: lensAmount.interpolate({ inputRange: [0, 1], outputRange: [1, scaleY] }) },
        ],
      };
    },
  };
}

/** 通用「透镜形变」：输入一个激活态（按压 / 拖动），输出平滑 `scaleX` / `scaleY` 的样式函数。 */
export function createLensScale(
  active: () => boolean,
  targetScaleX: number,
  targetScaleY: number,
): () => ViewStyle {
  const amount = createAnimatedValue(0);
  effect(() => {
    const on = active();
    if (isReducedMotion()) {
      amount.set(0);
      return;
    }
    if (on) {
      void amount.timing(1, { duration: DURATION.control, easing: bezier(EASE.out) });
    } else {
      void amount.spring(0, SPRING.elastic);
    }
  });
  return () => ({
    transform: [
      { scaleX: amount.interpolate({ inputRange: [0, 1], outputRange: [1, targetScaleX] }) },
      { scaleY: amount.interpolate({ inputRange: [0, 1], outputRange: [1, targetScaleY] }) },
    ] as TransformStep[],
  });
}

/* ───────────────── 3. 折叠箭头与折叠参数 ───────────────── */

export interface DisclosureMotion {
  readonly angle: AnimatedValue;
  readonly style: () => ViewStyle;
  /** 给 `nsh/base` `<Collapsible>` 的 `revealSpring` 配置（减弱动态效果时传 null）。 */
  readonly revealSpring: () => { stiffness: number; damping: number; mass: number } | null;
}

export function createDisclosureMotion(expanded: () => boolean): DisclosureMotion {
  const angle = createAnimatedValue(disclosureAngle(untracked(expanded)));
  let initial = true;
  effect(() => {
    const target = disclosureAngle(expanded());
    if (initial || isReducedMotion()) {
      initial = false;
      angle.set(target);
      return;
    }
    void angle.spring(target, SPRING.elastic);
  });
  return {
    angle,
    style: () => ({
      transform: [
        {
          rotate: angle.interpolate({ inputRange: [0, 90], outputRange: ["0deg", "90deg"] }),
        },
      ] as TransformStep[],
      transformOrigin: "50% 50%",
    }),
    revealSpring: () => (isReducedMotion() ? null : SPRING.snappy),
  };
}

/* ───────────────── 4. 页面内渐进 / 列表级联入场（只播一次） ───────────────── */

export interface RevealMotion {
  readonly progress: AnimatedValue;
  readonly style: () => ViewStyle;
}

export interface RevealOptions {
  readonly preset?: RevealPreset["kind"];
  /** 级联索引：决定 `delay = staggerDelayMs(index)`；单卡不传即 0。 */
  readonly index?: () => number;
  /** 返回 false 时跳过入场动画直接落位（例如首屏已稳定内容）。 */
  readonly enabled?: () => boolean;
}

/**
 * 非浮层内容的入场（页面内展开卡片、空态/分组卡、列表首批级联）。
 *
 * 只播放一次：在组件体里 `createAnimatedValue(0)`，挂载后的首轮 `effect` 启动到 1，
 * 之后父级重渲染不会重播。中途没有反向状态，不参与高频开关。
 */
export function createRevealMotion(options: RevealOptions = {}): RevealMotion {
  const preset = REVEAL_PRESETS[options.preset ?? "card"] ?? REVEAL_PRESETS.card;
  const progress = createAnimatedValue(0);
  let started = false;

  effect(() => {
    if (started) return;
    started = true;
    const allow = options.enabled === undefined || options.enabled();
    if (!allow) {
      progress.set(1);
      return;
    }
    if (isReducedMotion()) {
      // 减弱动态效果：去掉位移与缩放，保留一段短淡入帮助内容过渡。
      void progress.timing(1, { duration: DURATION.hover, easing: bezier(EASE.out) });
      return;
    }
    const delay = options.index === undefined ? 0 : staggerDelayMs(options.index());
    void progress.timing(1, {
      duration: preset.durationMs,
      delay,
      easing: bezier(preset.easing),
    });
  });

  return {
    progress,
    style: () => {
      const reduce = isReducedMotion();
      const transform: TransformStep[] = [];
      if (!reduce && preset.shiftY !== 0) {
        transform.push({ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [preset.shiftY, 0] }) });
      }
      if (!reduce && preset.scaleFrom !== 1) {
        transform.push({ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [preset.scaleFrom, 1] }) });
      }
      return {
        opacity: progress,
        ...(transform.length > 0 ? { transform } : {}),
      };
    },
  };
}

/* ───────────────── 5. 注意反馈（校验失败摇头） ───────────────── */

export interface ShakeMotion {
  readonly style: () => ViewStyle;
  readonly shake: () => void;
}

export function createShakeMotion(amplitude = 7): ShakeMotion {
  const offset = createAnimatedValue(0);
  const keys = shakeKeyframes(amplitude);
  return {
    style: () => ({ transform: [{ translateX: offset }] }),
    shake: () => {
      if (isReducedMotion()) return;
      void offset.keyframes(keys as number[], {
        duration: DURATION.attention,
        easing: Easing.linear,
      });
    },
  };
}

/* ───────────────── 6. Toast 进出场（连续替换不闪退） ───────────────── */

export interface ToastPresence<T> {
  readonly current: () => T | undefined;
  readonly mounted: () => boolean;
  readonly closing: () => boolean;
  readonly style: () => ViewStyle;
  readonly dismiss: (after?: () => void) => void;
}

/**
 * Toast 专用在场管理：
 * - 创建时 `read()` 已有值（例如热更新 / 页面重挂）：直接落位不假装播入场；
 * - 新消息到来直接更新文本并接着播入场（不先退场再进场，连续替换不闪）；
 * - `read()` 变 null / undefined 时先播向下淡出退场，再把 `current` 置空卸载；
 * - 退场中途来了新消息：取消旧退场（旧回调作废，避免把刚来的新 Toast 清掉）、从当前透明度接着进场；
 * - 退场期间 `pointerEvents` 置 `none`（胶囊消失前的最后 180ms 不再吞点击）。
 */
export function createToastPresence<T>(
  read: () => T | null | undefined,
  config: { shiftY?: number } = {},
): ToastPresence<T> {
  const shiftY = config.shiftY ?? REVEAL_PRESETS.toast.shiftY;
  const initial = read();
  const progress = createAnimatedValue(initial === null || initial === undefined ? 0 : 1);
  const current = signal<T | undefined>(initial ?? undefined);
  const mounted = signal(initial !== null && initial !== undefined);
  const closing = signal(false);
  let token = 0;
  let pendingAfter: (() => void) | undefined;

  const enter = (item: T): void => {
    token += 1;
    pendingAfter = undefined;
    closing.set(false);
    current.set(item);
    mounted.set(true);
    const reduce = isReducedMotion();
    void progress.timing(1, {
      duration: reduce ? DURATION.hover : DURATION.toastIn,
      easing: bezier(EASE.out),
    });
  };

  const exit = (after?: () => void): void => {
    if (!untracked(mounted)) {
      after?.();
      return;
    }
    if (untracked(closing)) {
      if (after !== undefined) {
        const prev = pendingAfter;
        pendingAfter = prev === undefined ? after : () => { prev(); after(); };
      }
      return;
    }
    const mine = ++token;
    closing.set(true);
    pendingAfter = after;
    const finish = (): void => {
      if (mine !== token) return;
      const cb = pendingAfter;
      pendingAfter = undefined;
      current.set(undefined);
      mounted.set(false);
      closing.set(false);
      cb?.();
    };
    const reduce = isReducedMotion();
    const target = toastExitTarget(reduce, shiftY);
    void progress
      .timing(target.opacity, {
        duration: reduce ? DURATION.hover : DURATION.toastOut,
        easing: bezier(reduce ? EASE.out : EASE.exit),
      })
      .then((res) => {
        if (res.finished) finish();
      });
  };

  effect(() => {
    const next = read();
    if (next !== null && next !== undefined) {
      enter(next);
    } else if (untracked(mounted)) {
      exit();
    }
  });

  return {
    current: () => current(),
    mounted: () => mounted(),
    closing: () => closing(),
    style: () => {
      const reduce = isReducedMotion();
      const y = progress.interpolate({
        inputRange: [0, 1],
        outputRange: [reduce ? 0 : shiftY, 0],
      });
      return {
        opacity: progress,
        ...(reduce ? {} : { transform: [{ translateY: y }] as TransformStep[] }),
        pointerEvents: closing() ? "none" : "auto",
      };
    },
    dismiss: (after?: () => void) => exit(after),
  };
}
