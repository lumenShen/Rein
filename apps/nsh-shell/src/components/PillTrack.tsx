// 物理弹性胶囊轨道（1:1 复刻自 AI-Bulter `ui/primitives/pill_track.tsx`）。
//
// 驱动 `pillPhysics.ts` 的非对称欠阻尼弹簧、按压膨胀、8px 擦洗门限、橡皮筋超伸、
// 速度联动厚度与 Apple 动量投影；按压与擦洗同时向 2.5D 点光源场发射光斑。
// 减弱动态效果开启时直接瞬时落位，零抖动。

import { PanResponder, View, cleanup, effect, reduceMotion, signal, untracked } from "nsh";
import type { JSX, ViewProps, ViewStyle } from "nsh";
import { GlassSurface } from "./GlassSurface";
import {
  createPillState,
  movePill,
  pressPill,
  releasePill,
  snapPillToIndex,
  stepPillFrame,
  type PillSlot,
  type PillState,
} from "../lib/pillPhysics.ts";
import {
  emitLightPulse,
  movePointerLight,
  releasePointerLight,
  startPointerLight,
} from "../lib/lightFieldRuntime";
import type { LightGroup } from "../lib/lightField";
import { palette } from "../theme";
import { ios27 } from "../ui/ios27/theme";

export interface PillTrackItem {
  readonly id: string;
}

export interface PillTrackProps<T extends PillTrackItem> {
  readonly items: readonly T[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
  readonly orientation?: "horizontal" | "vertical";
  /** `glass`: 液态玻璃外壳胶囊（TabBar / 侧轨）；`surface`: 实色分段轨道。 */
  readonly variant?: "glass" | "surface";
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly lightGroup?: LightGroup;
  readonly padding?: number;
  readonly borderRadius?: number;
  readonly style?: ViewStyle;
  readonly testID?: string;
  readonly renderItem: (item: () => T, active: () => boolean, index: () => number) => JSX.Element;
}

export function PillTrack<T extends PillTrackItem>(props: PillTrackProps<T>): JSX.Element {
  const c = () => palette();
  const isVertical = () => props.orientation === "vertical";
  const pad = () => props.padding ?? 4;
  const radius = () => props.borderRadius ?? 31;

  const trackSize = signal({ width: 0, height: 0 });
  const indicatorRect = signal({ start: 0, size: 0, heightOffset: 0, ready: false });

  let phys: PillState = createPillState([], 0);
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let lightId: number | null = null;
  let dragStartAxis = 0;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const computeSlots = (): readonly PillSlot[] => {
    const count = props.items.length;
    if (count === 0) return [];
    const { width, height } = trackSize();
    const innerMain = Math.max(0, (isVertical() ? height : width) - pad() * 2);
    const slotSize = innerMain / count;
    const out: PillSlot[] = [];
    for (let i = 0; i < count; i++) {
      out.push({ start: pad() + i * slotSize, size: slotSize });
    }
    return out;
  };

  const activeIndex = (): number => {
    const idx = props.items.findIndex((it) => it.id === props.activeId);
    return idx >= 0 ? idx : 0;
  };

  const syncSignalFromPhys = (): void => {
    const start = Math.min(phys.startEdge.x, phys.endEdge.x);
    const size = Math.max(4, Math.abs(phys.endEdge.x - phys.startEdge.x));
    const heightOffset = phys.heightOffset.x;
    const ready = size > 4;
    const prev = untracked(() => indicatorRect());
    if (
      prev.start === start &&
      prev.size === size &&
      prev.heightOffset === heightOffset &&
      prev.ready === ready
    ) {
      return;
    }
    indicatorRect.set({ start, size, heightOffset, ready });
  };

  const stopRaf = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const startRaf = (): void => {
    if (rafId !== null || typeof requestAnimationFrame !== "function") return;
    lastFrameMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const loop = (nowMs: number): void => {
      rafId = null;
      const dt = Math.max(0, Math.min(0.05, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      const res = stepPillFrame(phys, dt);
      phys = res.state;
      syncSignalFromPhys();
      if (!res.settled) {
        rafId = requestAnimationFrame(loop);
      }
    };
    rafId = requestAnimationFrame(loop);
  };

  effect(() => {
    const slots = computeSlots();
    const idx = activeIndex();
    if (slots.length === 0) return;
    const isReady = untracked(() => indicatorRect().ready);
    if (!isReady || reduced()) {
      phys = createPillState(slots, idx);
      syncSignalFromPhys();
      return;
    }
    if (phys.phase !== "dragging" && phys.activeIndex !== idx) {
      phys = snapPillToIndex(phys, slots, idx, 0);
      startRaf();
    } else if (phys.phase === "idle") {
      phys = createPillState(slots, idx);
      syncSignalFromPhys();
    }
  });

  cleanup(() => {
    stopRaf();
    releasePointerLight(lightId);
    lightId = null;
  });

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_evt, gs) => {
      const mainDelta = isVertical() ? Math.abs(gs.dy) : Math.abs(gs.dx);
      const crossDelta = isVertical() ? Math.abs(gs.dx) : Math.abs(gs.dy);
      return mainDelta >= 8 && mainDelta > crossDelta;
    },
    onPanResponderGrant: (evt) => {
      const slots = computeSlots();
      if (slots.length === 0) return;
      const slot = slots[activeIndex()] ?? slots[0];
      dragStartAxis = slot.start + slot.size * 0.5;
      phys = pressPill(phys, dragStartAxis);
      startRaf();
      if (props.variant === "glass") {
        lightId = startPointerLight({
          x: evt.pageX,
          y: evt.pageY,
          intensity: 0.9,
          group: props.lightGroup ?? "global",
        });
      }
    },
    onPanResponderMove: (evt, gs) => {
      const slots = computeSlots();
      if (slots.length === 0) return;
      const axis = dragStartAxis + (isVertical() ? gs.dy : gs.dx);
      phys = movePill(phys, slots, axis, 1 / 60);
      syncSignalFromPhys();
      movePointerLight(lightId, evt.pageX, evt.pageY);
    },
    onPanResponderRelease: (evt) => {
      const slots = computeSlots();
      const { state, targetIndex } = releasePill(phys, slots);
      phys = state;
      startRaf();
      releasePointerLight(lightId);
      lightId = null;
      if (props.variant === "glass") {
        emitLightPulse({
          x: evt.pageX,
          y: evt.pageY,
          intensity: 0.85,
          group: props.lightGroup ?? "global",
        });
      }
      const target = props.items[targetIndex];
      if (target !== undefined && target.id !== props.activeId) {
        props.onSelect(target.id);
      }
    },
    onPanResponderTerminate: () => {
      const slots = computeSlots();
      phys = snapPillToIndex(phys, slots, activeIndex(), 0);
      startRaf();
      releasePointerLight(lightId);
      lightId = null;
    },
  });

  const onLayout: NonNullable<ViewProps["onLayout"]> = (e) => {
    trackSize.set({ width: e.bounds.size.width, height: e.bounds.size.height });
  };

  const indicatorStyle = (): ViewStyle => {
    const r = indicatorRect();
    const p = pad();
    const expand = r.heightOffset;
    const glassSel = ios27().fills.secondary;
    if (isVertical()) {
      return {
        position: "absolute",
        left: Math.max(1, p - expand),
        right: Math.max(1, p - expand),
        top: r.start,
        height: r.size,
        borderRadius: Math.max(8, radius() - p),
        backgroundColor: props.variant === "glass" ? glassSel : c().sheetBg,
        boxShadow: props.variant === "surface" ? c().ctlShadow : undefined,
        pointerEvents: "none",
      };
    }
    return {
      position: "absolute",
      top: Math.max(1, p - expand),
      bottom: Math.max(1, p - expand),
      left: r.start,
      width: r.size,
      borderRadius: Math.max(8, radius() - p),
      backgroundColor: props.variant === "glass" ? glassSel : c().sheetBg,
      boxShadow: props.variant === "surface" ? c().ctlShadow : undefined,
      pointerEvents: "none",
    };
  };

  const innerContent = (
    <View
      onLayout={onLayout}
      class={isVertical() ? "flex-col items-stretch" : "flex-row items-center"}
      style={{
        position: "relative",
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        padding: pad(),
      }}
      {...panResponder.panHandlers}
    >
      <If when={indicatorRect().ready}>
        <View testID="pill-track-indicator" style={indicatorStyle()} />
      </If>
      <Each of={props.items}>
        {(item, idx) => props.renderItem(item, () => item().id === props.activeId, idx)}
      </Each>
    </View>
  );

  if (props.variant === "glass") {
    return (
      <GlassSurface
        testID={props.testID}
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        lightGroup={props.lightGroup}
        kind="pill"
        radius={radius()}
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          borderRadius: radius(),
          pointerEvents: "auto",
          ...props.style,
        }}
      >
        {innerContent}
      </GlassSurface>
    );
  }

  return (
    <View
      testID={props.testID}
      style={{
        borderRadius: radius(),
        backgroundColor: c().fill3,
        ...props.style,
      }}
    >
      {innerContent}
    </View>
  );
}
