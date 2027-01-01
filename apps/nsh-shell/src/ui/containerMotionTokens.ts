// 容器遮罩 / 托举容器（Shared Container Transform）动画令牌与纯数学。
//
// 纯模块：不 import `nsh`，只依赖 `motionTokens` 与 `format`，由 `node --test` 直接断言。
//
// 两种场景（对应用户语义）：
// 1. `crossfade`（A、B 完全没有共享元素）：A/B 内容错峰交叉淡化，同时一枚托举容器从
//    A 的外框滑向并变形为 B 的外框，垫在内容底下「托举」，让人眼以为底框是同一个共享容器。
// 2. `shared`（有共享元素）：托举容器从源组件外框展开到目标外框（组件卡片或整页区域），
//    同时一枚共享元素（头像 / 图标 / 封面）幽灵层从源矩形连续飞到目标矩形，收完精准落位卸载。
//
// 为什么不用 CSS `transitionProperty` 改 `width/height/left/top`：
// NSH 的 `transitionProperty` 只接受 `transform / opacity / border-radius / clip-path /
// background-color / colors` 等绘制属性，不接受布局属性（实测会打 `invalid value`）。
// 因此容器外框用 `requestAnimationFrame` + 信号驱动数值 `left/top/width/height/borderRadius`
// （与 `MessageFlightLayer` 一致），外框为 `position: "absolute"` 不挤压兄弟节点布局；
// 透明度与阴影同步插值，可被打断、可被 `retarget` 平滑改终点，且可被手动时钟精确验收。

import { clamp } from "./format.ts";
import { DURATION, EASE, type MotionCurve } from "./motionTokens.ts";

/** 根 / 页面坐标系下的矩形（由 `ViewRef.measure()` 的 `pagePosition` + `bounds.size` 构造）。 */
export interface MotionRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type ContainerSwitchKind = "crossfade" | "shared";
export type ContainerPresetName = "component" | "page" | "exit";

export interface ContainerPreset {
  readonly durationMs: number;
  /** 切换真实视图（挂载 B / 卸载 A）的时机；此时 A 内容已基本淡出且托举容器盖在原位上。 */
  readonly commitDelayMs: number;
  /** 几何形变曲线（强 ease-out / iOS 抽屉曲线，禁止 ease-in 起步）。 */
  readonly curve: MotionCurve;
  /** 旧内容透明度窗口（占总时长的 0..1 比例区间），配 `EASE.out`。 */
  readonly outWindow: readonly [number, number];
  /** 新内容非共享部分透明度窗口。 */
  readonly inWindow: readonly [number, number];
  /** 减弱动态效果下是否显示托举容器（false：只做原地透明度渐变）。 */
  readonly travelUnderReduce: boolean;
}

export const CONTAINER_PRESETS: Readonly<Record<ContainerPresetName, ContainerPreset>> = {
  /** 组件 → 组件 / 组件内展开卡片。 */
  component: {
    durationMs: DURATION.container,
    commitDelayMs: 104,
    curve: EASE.glide,
    outWindow: [0, 0.3],
    inWindow: [0.22, 0.86],
    travelUnderReduce: false,
  },
  /** 列表卡 → 页面 / 跨页共享容器展开。 */
  page: {
    durationMs: DURATION.container,
    commitDelayMs: 112,
    curve: EASE.glide,
    outWindow: [0, 0.3],
    inWindow: [0.24, 0.88],
    travelUnderReduce: false,
  },
  /** 返回 / 收回：比展开快，曲线同样平缓收回。 */
  exit: {
    durationMs: DURATION.containerOut,
    commitDelayMs: 48,
    curve: EASE.glide,
    outWindow: [0, 0.32],
    inWindow: [0.24, 0.86],
    travelUnderReduce: false,
  },
} as const;

/** 托举容器中段抬升阴影参数（`4t(1-t)` 抛物线在首尾精确为 0，落位无阴影跳变）。 */
export const CONTAINER_LIFT = {
  peakAlpha: 0.18,
  baseOffsetY: 2,
  peakOffsetY: 14,
  baseBlur: 10,
  peakBlur: 30,
} as const;

/** 纯 cubic-bezier 求解器（牛顿迭代 + 二分兜底）：返回给定 x 对应的 y。 */
export function cubicBezierAt(curve: MotionCurve, x: number): number {
  const u = clamp(x, 0, 1);
  if (u === 0 || u === 1) return u;
  const [x1, y1, x2, y2] = curve;
  const sampleX = (t: number): number => {
    const inv = 1 - t;
    return 3 * inv * inv * t * x1 + 3 * inv * t * t * x2 + t * t * t;
  };
  const sampleY = (t: number): number => {
    const inv = 1 - t;
    return 3 * inv * inv * t * y1 + 3 * inv * t * t * y2 + t * t * t;
  };
  let t = u;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(t) - u;
    if (Math.abs(err) < 1e-6) return sampleY(t);
    const dx =
      3 * (1 - t) * (1 - t) * x1 +
      6 * (1 - t) * t * (x2 - x1) +
      3 * t * t * (1 - x2);
    if (Math.abs(dx) < 1e-6) break;
    t -= err / dx;
    if (t < 0 || t > 1) break;
  }
  let lo = 0;
  let hi = 1;
  t = u;
  for (let i = 0; i < 16; i++) {
    if (sampleX(t) < u) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return sampleY(t);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpRect(from: MotionRect, to: MotionRect, t: number): MotionRect {
  const k = clamp(t, 0, 1);
  return {
    x: lerp(from.x, to.x, k),
    y: lerp(from.y, to.y, k),
    width: Math.max(1, lerp(from.width, to.width, k)),
    height: Math.max(1, lerp(from.height, to.height, k)),
  };
}

interface Channels { readonly r: number; readonly g: number; readonly b: number; readonly a: number }

function parseChannels(color: string): Channels | null {
  const v = color.trim();
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/u.exec(v);
  if (fn) {
    return {
      r: clamp(Number(fn[1]), 0, 255),
      g: clamp(Number(fn[2]), 0, 255),
      b: clamp(Number(fn[3]), 0, 255),
      a: fn[4] === undefined ? 1 : clamp(Number(fn[4]), 0, 1),
    };
  }
  const hex = v.startsWith("#") ? v.slice(1) : "";
  if (!/^[0-9a-fA-F]{3,8}$/u.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
  const full = hex.length <= 4 ? hex.split("").map((c) => c + c).join("") : hex;
  const alpha = full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1;
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
    a: alpha,
  };
}

/** 插值两个表面色（支持 `#rgb[a]`、`#rrggbb[aa]`、`rgb()/rgba()`；无法解析时安全回退目标色）。 */
export function mixSurfaceColor(from: string, to: string, t: number, alphaScale = 1): string {
  const k = clamp(t, 0, 1);
  const a = parseChannels(from);
  const b = parseChannels(to);
  if (a === null || b === null) return k >= 0.5 ? to : from;
  const r = Math.round(lerp(a.r, b.r, k));
  const g = Math.round(lerp(a.g, b.g, k));
  const bl = Math.round(lerp(a.b, b.b, k));
  const alpha = clamp(lerp(a.a, b.a, k) * alphaScale, 0, 1);
  return `rgba(${r},${g},${bl},${Number(alpha.toFixed(4))})`;
}

function rampWindow(p: number, window: readonly [number, number]): number {
  const span = Math.max(1e-4, window[1] - window[0]);
  // 与几何共用平缓曲线：避免透明度在窗口前 1/4 就冲到 90%（旧 EASE.out 的问题）。
  return cubicBezierAt(EASE.glide, (p - window[0]) / span);
}

/** 单帧计算输入：所有字段均为纯数据，便于 Node 单测与手动时钟无头测试。 */
export interface ContainerFrameInput {
  readonly preset: ContainerPresetName;
  readonly kind: ContainerSwitchKind;
  readonly elapsedMs: number;
  readonly reduceMotion: boolean;
  readonly startRect: MotionRect;
  readonly targetRect: MotionRect;
  readonly startRadius: number;
  readonly targetRadius: number;
  /** 几何段起点（相对整段 `elapsedMs` 的偏移；`retarget` 用它重置几何段而保持透明度窗口不动）。 */
  readonly segStartMs?: number;
  /** 几何段时长（默认 `durationMs - segStartMs`，即剩余时长）。 */
  readonly segDurationMs?: number;
  readonly surfaceFrom: string;
  readonly surfaceTo: string;
  readonly startInOpacity?: number;
  readonly startSharedRect?: MotionRect;
  readonly targetSharedRect?: MotionRect;
  readonly startSharedRadius?: number;
  readonly targetSharedRadius?: number;
}

export interface SharedGhostFrame { readonly rect: MotionRect; readonly radius: number }

export interface ContainerFrame {
  /** 线性进度 0..1（未做曲线整形）。 */
  readonly progress: number;
  /** 几何形变的曲线进度 0..1（`retarget` 后从 0 重新计这一段，但外框位置保持连续）。 */
  readonly geoProgress: number;
  readonly rect: MotionRect;
  readonly radius: number;
  /** 已乘上 `surfaceAlpha` 的托举容器底色（飞行后段溶解透出底下的 B，避免盖住 B 的淡入）。 */
  readonly surfaceColor: string;
  /** 托举容器自身表面不透明度：飞行初段为 1 托住 A 的底，进入 `inWindow` 后与 `inOpacity` 互补降到 0。 */
  readonly surfaceAlpha: number;
  /** 托举容器透明度：减弱动态效果为 0（不显示移动底框），正常飞行期恒为 1。 */
  readonly containerOpacity: number;
  /** 旧内容透明度（A 侧绑定）。 */
  readonly outOpacity: number;
  /** 新内容非共享部分透明度（B 侧绑定）。 */
  readonly inOpacity: number;
  readonly shadowAlpha: number;
  readonly shadowOffsetY: number;
  readonly shadowBlur: number;
  /** 共享元素幽灵框；无共享元素或减弱动态效果时为 null。 */
  readonly shared: SharedGhostFrame | null;
  readonly shouldCommit: boolean;
  readonly done: boolean;
}

export function resolveContainerDuration(preset: ContainerPresetName, reduceMotion: boolean): number {
  return reduceMotion ? DURATION.hover : (CONTAINER_PRESETS[preset] ?? CONTAINER_PRESETS.component).durationMs;
}

export function computeContainerFrame(input: ContainerFrameInput): ContainerFrame {
  const preset = CONTAINER_PRESETS[input.preset] ?? CONTAINER_PRESETS.component;
  const duration = resolveContainerDuration(input.preset, input.reduceMotion);
  const elapsed = Number.isFinite(input.elapsedMs) ? Math.max(0, input.elapsedMs) : 0;
  const rawP = clamp(elapsed / Math.max(1, duration), 0, 1);
  const done = elapsed >= duration;

  if (input.reduceMotion) {
    const p = clamp(elapsed / Math.max(1, DURATION.hover), 0, 1);
    return {
      progress: p,
      geoProgress: 1,
      rect: input.targetRect,
      radius: input.targetRadius,
      surfaceColor: input.surfaceTo,
      surfaceAlpha: 0,
      containerOpacity: preset.travelUnderReduce ? 1 : 0,
      outOpacity: 1 - p,
      inOpacity: lerp(input.startInOpacity ?? 0, 1, p),
      shadowAlpha: 0,
      shadowOffsetY: 0,
      shadowBlur: 0,
      shared: null,
      shouldCommit: true,
      done,
    };
  }

  const segStart = Math.max(0, input.segStartMs ?? 0);
  const segSpan = Math.max(1, input.segDurationMs ?? duration - segStart);
  const segElapsed = Math.max(0, elapsed - segStart);
  const geoT = cubicBezierAt(preset.curve, clamp(segElapsed / segSpan, 0, 1));
  const lift = 4 * rawP * (1 - rawP);

  const startShared = input.startSharedRect;
  const targetShared = input.targetSharedRect;
  const hasShared = input.kind === "shared" && startShared !== undefined && targetShared !== undefined;
  const surfaceAlpha = 1 - rampWindow(rawP, preset.inWindow);
  const inOpacity = lerp(input.startInOpacity ?? 0, 1, rampWindow(rawP, preset.inWindow));

  return {
    progress: rawP,
    geoProgress: geoT,
    rect: lerpRect(input.startRect, input.targetRect, geoT),
    radius: lerp(input.startRadius, input.targetRadius, geoT),
    surfaceColor: mixSurfaceColor(input.surfaceFrom, input.surfaceTo, geoT, surfaceAlpha),
    surfaceAlpha,
    containerOpacity: 1,
    outOpacity: 1 - rampWindow(rawP, preset.outWindow),
    inOpacity,
    shadowAlpha: CONTAINER_LIFT.peakAlpha * lift,
    shadowOffsetY: lerp(CONTAINER_LIFT.baseOffsetY, CONTAINER_LIFT.peakOffsetY, lift),
    shadowBlur: lerp(CONTAINER_LIFT.baseBlur, CONTAINER_LIFT.peakBlur, lift),
    shared:
      hasShared && startShared !== undefined && targetShared !== undefined
        ? {
            rect: lerpRect(startShared, targetShared, geoT),
            radius: lerp(input.startSharedRadius ?? 0, input.targetSharedRadius ?? 0, geoT),
          }
        : null,
    shouldCommit: elapsed >= preset.commitDelayMs,
    done,
  };
}
