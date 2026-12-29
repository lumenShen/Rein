// 容器遮罩 / 托举容器共享组件动画运行时（NSH 层）。
//
// 与 `componentMotionRuntime.ts` 分工：那里管开关、按压、折叠、入场与 Toast；
// 这里管「从 A 的外框托举起一枚容器并展开到 B（组件或页面）」的跨组件过渡：
// - `crossfade`：无共享元素，托举容器走几何 + 底色溶解，A/B 内容错峰交叉淡化；
// - `shared`：有共享元素，托举容器展开的同时共享元素幽灵框从源飞到目标。
//
// 数学全部在 `ui/containerMotionTokens.ts`（纯函数）；这里只负责 rAF 驱动、`measure()`、
// 一次性 commit 时机、被打断时的旧 Promise / 旧回调作废，以及 `cleanup` 回收。

import { cleanup, signal } from "nsh";
import type { ViewRef } from "nsh";
import {
  CONTAINER_PRESETS,
  computeContainerFrame,
  mixSurfaceColor,
  resolveContainerDuration,
  type ContainerFrame,
  type ContainerFrameInput,
  type ContainerPresetName,
  type ContainerSwitchKind,
  type MotionRect,
} from "../ui/containerMotionTokens.ts";
import { isReducedMotion } from "./componentMotionRuntime.ts";

/** 测量视图在根视图坐标系中的矩形（`pagePosition` + `bounds.size`）；视图未挂载时返回 null。 */
export async function measureMotionRect(ref: ViewRef | undefined): Promise<MotionRect | null> {
  if (ref === undefined) return null;
  const m = await ref.measure();
  if (m === null) return null;
  return {
    x: m.pagePosition.x,
    y: m.pagePosition.y,
    width: m.bounds.size.width,
    height: m.bounds.size.height,
  };
}

export interface ContainerRunOptions {
  /** A 侧外框矩形（根坐标系）。 */
  readonly sourceRect: MotionRect;
  /** B 侧目标外框矩形（根坐标系；若 B 尚未挂载可给估计值，随后用 `retarget` 精修）。 */
  readonly targetRect: MotionRect;
  /** 缺省：同时给了起止共享矩形则为 `"shared"`，否则 `"crossfade"`。 */
  readonly kind?: ContainerSwitchKind;
  readonly preset?: ContainerPresetName;
  readonly sourceRadius?: number;
  readonly targetRadius?: number;
  /** 起始 / 结束容器表面色（支持 `#rrggbb`、`rgba(...)`），建议传目标实色面板色。 */
  readonly surfaceFrom?: string;
  readonly surfaceTo: string;
  /** `shared` 模式：共享元素在 A / B 中的矩形。 */
  readonly sourceSharedRect?: MotionRect;
  readonly targetSharedRect?: MotionRect;
  readonly sourceSharedRadius?: number;
  readonly targetSharedRadius?: number;
  /** 切换真实视图（挂载 B / 更新路由）回调：每轮 `run` 最多调用一次，且在动画开始前被打断则绝不调用。 */
  readonly onCommit?: () => void;
}

export interface ContainerRetargetOptions {
  readonly targetRect: MotionRect;
  readonly targetSharedRect?: MotionRect;
  readonly targetRadius?: number;
  readonly targetSharedRadius?: number;
  readonly surfaceTo?: string;
}

export interface ContainerTransitionController {
  /** 托举遮罩层是否应挂载（飞行中为 true，完成或取消后为 false）。 */
  readonly active: () => boolean;
  /** 当前这一轮是否已越过 `onCommit` 时机。 */
  readonly committed: () => boolean;
  /** 当前帧数据（响应式 signal，供 `<ContainerTransitionLayer>` 与 A/B 内容透明度绑定）。 */
  readonly frame: () => ContainerFrame;
  /** 旧内容（A）当前不透明度。 */
  readonly outOpacity: () => number;
  /** 新内容（B）非共享部分当前不透明度。 */
  readonly inOpacity: () => number;
  /** 启动或打断重开一轮容器过渡；旧 Promise 立即以 `{ finished: false }` 结算。 */
  readonly run: (options: ContainerRunOptions) => Promise<{ readonly finished: boolean }>;
  /**
   * B 挂载并 `onLayout` / `measure()` 后精修目标矩形：从**当前插值位置**平滑转向新终点，
   * 保持透明度与 commit 进度不变（不会从零重播淡入、当前位置也不会跳变）。
   */
  readonly retarget: (next: ContainerRetargetOptions) => void;
  /** 立即中止并收起托举层，不触发未发生的 commit。 */
  readonly cancel: () => void;
}

type LiveLeg = {
  -readonly [K in keyof ContainerFrameInput]: ContainerFrameInput[K];
} & {
  startedAtMs: number;
  durationMs: number;
  onCommit?: () => void;
  committed: boolean;
  resolve: ((result: { readonly finished: boolean }) => void) | null;
};

const IDLE_FRAME: ContainerFrame = {
  progress: 0,
  geoProgress: 0,
  rect: { x: 0, y: 0, width: 1, height: 1 },
  radius: 0,
  surfaceColor: "rgba(0,0,0,0)",
  surfaceAlpha: 0,
  containerOpacity: 0,
  outOpacity: 1,
  inOpacity: 1,
  shadowAlpha: 0,
  shadowOffsetY: 0,
  shadowBlur: 0,
  shared: null,
  shouldCommit: false,
  done: true,
};

export function createContainerTransition(): ContainerTransitionController {
  const activeSignal = signal(false);
  const committedSignal = signal(false);
  const frameSignal = signal<ContainerFrame>(IDLE_FRAME);

  let leg: LiveLeg | null = null;
  let rafId: number | null = null;

  const nowMs = (): number =>
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const stopLoop = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const settleLeg = (target: LiveLeg, finished: boolean): void => {
    const resolve = target.resolve;
    target.resolve = null;
    resolve?.({ finished });
  };

  const computeAt = (l: LiveLeg, elapsedMs: number): ContainerFrame =>
    computeContainerFrame({ ...l, elapsedMs });

  const fireCommit = (l: LiveLeg): void => {
    if (l.committed) return;
    l.committed = true;
    if (leg === l) committedSignal.set(true);
    l.onCommit?.();
  };

  const finishLeg = (l: LiveLeg): void => {
    if (leg !== l) return;
    fireCommit(l);
    frameSignal.set(computeAt(l, l.durationMs));
    activeSignal.set(false);
    leg = null;
    stopLoop();
    settleLeg(l, true);
  };

  const tick = (timestampMs: number): void => {
    rafId = null;
    const l = leg;
    if (l === null) return;
    const elapsed = timestampMs - l.startedAtMs;
    const f = computeContainerFrame({ ...l, elapsedMs: elapsed });
    if (f.shouldCommit) fireCommit(l);
    frameSignal.set(f);
    if (f.done) {
      finishLeg(l);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  const startLoop = (): void => {
    if (rafId !== null || leg === null) return;
    if (typeof requestAnimationFrame !== "function") {
      finishLeg(leg);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  const cancel = (): void => {
    const old = leg;
    leg = null;
    stopLoop();
    activeSignal.set(false);
    committedSignal.set(false);
    frameSignal.set(IDLE_FRAME);
    if (old !== null) settleLeg(old, false);
  };

  const run = (options: ContainerRunOptions): Promise<{ readonly finished: boolean }> => {
    const presetName = options.preset ?? "component";
    const preset = CONTAINER_PRESETS[presetName] ?? CONTAINER_PRESETS.component;
    const reduce = isReducedMotion();
    const durationMs = resolveContainerDuration(presetName, reduce);
    const sourceRadius = options.sourceRadius ?? 16;
    const targetRadius = options.targetRadius ?? (presetName === "page" ? 0 : 20);
    const surfaceFrom = options.surfaceFrom ?? options.surfaceTo;
    const kind: ContainerSwitchKind =
      options.kind ??
      (options.sourceSharedRect !== undefined && options.targetSharedRect !== undefined
        ? "shared"
        : "crossfade");

    if (leg !== null) cancel();

    return new Promise((resolve) => {
      const startedAtMs = nowMs();
      const nextLeg: LiveLeg = {
        preset: presetName,
        kind,
        elapsedMs: 0,
        reduceMotion: reduce,
        startRect: options.sourceRect,
        targetRect: options.targetRect,
        startRadius: sourceRadius,
        targetRadius,
        surfaceFrom,
        surfaceTo: options.surfaceTo,
        startInOpacity: 0,
        ...(options.sourceSharedRect !== undefined
          ? { startSharedRect: options.sourceSharedRect }
          : {}),
        ...(options.targetSharedRect !== undefined
          ? { targetSharedRect: options.targetSharedRect }
          : {}),
        ...(options.sourceSharedRadius !== undefined
          ? { startSharedRadius: options.sourceSharedRadius }
          : {}),
        ...(options.targetSharedRadius !== undefined
          ? { targetSharedRadius: options.targetSharedRadius }
          : {}),
        startedAtMs,
        durationMs,
        committed: false,
        onCommit: options.onCommit,
        resolve,
        segStartMs: 0,
        segDurationMs: durationMs,
      };
      leg = nextLeg;
      committedSignal.set(false);
      frameSignal.set(computeAt(nextLeg, 0));
      activeSignal.set(true);
      if (reduce) {
        fireCommit(nextLeg);
      }
      startLoop();
    });
  };

  const retarget = (next: ContainerRetargetOptions): void => {
    const l = leg;
    if (l === null) return;
    const elapsed = Math.max(0, Math.min(l.durationMs, nowMs() - l.startedAtMs));
    const current = computeAt(l, elapsed);
    // 几何段从当前插值外框重起，底色从不透明混色锚点重起（不叠乘 surfaceAlpha）。
    l.surfaceFrom = mixSurfaceColor(l.surfaceFrom, l.surfaceTo, current.geoProgress);
    l.startRect = current.rect;
    l.startRadius = current.radius;
    l.targetRect = next.targetRect;
    if (next.targetRadius !== undefined) l.targetRadius = next.targetRadius;
    if (next.surfaceTo !== undefined) l.surfaceTo = next.surfaceTo;
    if (next.targetSharedRect !== undefined) l.targetSharedRect = next.targetSharedRect;
    if (next.targetSharedRadius !== undefined) l.targetSharedRadius = next.targetSharedRadius;
    if (current.shared !== null && l.targetSharedRect !== undefined) {
      l.startSharedRect = current.shared.rect;
      l.startSharedRadius = current.shared.radius;
    }
    l.segStartMs = elapsed;
    l.segDurationMs = Math.max(1, l.durationMs - elapsed);
    frameSignal.set(computeAt(l, elapsed));
  };

  cleanup(cancel);

  return {
    active: () => activeSignal(),
    committed: () => committedSignal(),
    frame: () => frameSignal(),
    outOpacity: () => frameSignal().outOpacity,
    inOpacity: () => frameSignal().inOpacity,
    run,
    retarget,
    cancel,
  };
}
