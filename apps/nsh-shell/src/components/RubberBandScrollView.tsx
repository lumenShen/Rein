// 整页滚动容器：纯位移的边界橡皮筋（Rubber-banding / Overscroll bounce）。
//
// 只用 `transform: [{ translateY }]` 把整块内容「拽出去再弹回来」，绝不用 `scale()`：
// - 手指 / 鼠标按住往外拽：PanResponder 在顶部下拉、底部上推时接管手势，
//   `rubberband` 阻尼累加原始位移；松手交给 `SPRING.elastic` 弹簧回 0（带一点过冲回弹）。
// - 鼠标滚轮 / 触控板：原生 `<Scroll>` 的 wheel 到边界就硬停（`nsh-core` 的 wheel clamp），
//   这里在 `<Scroll>` 上挂 `onWheel`（按 NSH 规则，滚动容器自身的 `onWheel` 只是观察，
//   不抢占原生滚动），只把越过边界的那部分增量转成视觉位移，静默 120ms 后弹回。
// - `bounces={false}` 关掉 Android 12+ 默认的 stretch（scale 拉伸）与 Windows 原生触摸
//   越界，避免原生越界和这里的 `translateY` 叠两次；开启 `reduceMotion()` 时完全不拽动。

import {
  PanResponder,
  Scroll,
  View,
  cleanup,
  createAnimatedValue,
  reduceMotion,
} from "nsh";
import type { JSX, ScrollEvent, ViewStyle, WheelEvent } from "nsh";
import {
  PAGE_OVERSCROLL,
  clampSpringVelocity,
  inverseRubberband,
  nextWheelOverscroll,
  normalizeWheelDeltaY,
  rubberband,
  scrollEdgeMetrics,
} from "../lib/overscroll.ts";
import { SPRING } from "../ui/motionTokens.ts";

export interface RubberBandScrollViewProps {
  readonly class?: string;
  readonly style?: ViewStyle;
  readonly contentStyle?: ViewStyle;
  readonly testID?: string;
  readonly onScroll?: (event: ScrollEvent) => void;
  /** 当前越界视觉位移（正 = 顶部下拉，负 = 底部上推；回弹目标为 0）回调。 */
  readonly onOverscrollChange?: (offsetY: number) => void;
  readonly children?: JSX.Element;
}

export function RubberBandScrollView(props: RubberBandScrollViewProps): JSX.Element {
  const translateY = createAnimatedValue(0);

  let viewportH = 0;
  let contentH = 0;
  let scrollOffsetY = 0;
  let edge = scrollEdgeMetrics(0, 0, 0);

  // 手指 / 鼠标拖拽态
  let dragDir: "top" | "bottom" | null = null;
  let grabDy = 0;
  let baseRaw = 0;
  let baseReady = false;
  let lastDamped = 0;

  // 滚轮 / 触控板越界态
  let wheelVisual = 0;
  let wheelBurstActive = false;
  let wheelBurstSynced = false;
  let pendingWheelDeltas: number[] = [];
  let wheelTimer: ReturnType<typeof setTimeout> | null = null;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const clearWheelTimer = (): void => {
    if (wheelTimer !== null) {
      clearTimeout(wheelTimer);
      wheelTimer = null;
    }
  };

  const resetWheelBurst = (): void => {
    clearWheelTimer();
    wheelBurstActive = false;
    wheelBurstSynced = false;
    pendingWheelDeltas = [];
  };

  const reboundToRest = (velocityPtPerSec: number): void => {
    props.onOverscrollChange?.(0);
    if (reduced()) {
      translateY.set(0);
      return;
    }
    void translateY.spring(0, { ...SPRING.elastic, velocity: clampSpringVelocity(velocityPtPerSec) });
  };

  const finishDrag = (velocityPtPerSec: number): void => {
    dragDir = null;
    baseReady = false;
    lastDamped = 0;
    reboundToRest(velocityPtPerSec);
  };

  const scheduleWheelRebound = (): void => {
    clearWheelTimer();
    wheelTimer = setTimeout(() => {
      wheelTimer = null;
      wheelBurstActive = false;
      wheelBurstSynced = false;
      const offset = wheelVisual;
      wheelVisual = 0;
      props.onOverscrollChange?.(0);
      if (offset === 0) {
        translateY.set(0);
        return;
      }
      reboundToRest(0);
    }, PAGE_OVERSCROLL.wheelIdleMs);
  };

  const applyWheelStep = (dyPoints: number): void => {
    const next = nextWheelOverscroll(wheelVisual, dyPoints, scrollOffsetY, edge.maxScroll);
    wheelVisual = next;
    props.onOverscrollChange?.(next);
    if (reduced()) {
      translateY.set(0);
    } else {
      translateY.set(next);
    }
    scheduleWheelRebound();
  };

  const handleWheel = (event: WheelEvent): void => {
    // Ctrl + 滚轮在 Windows 上是触控板捏合缩放；横向滚轮交给横向容器。
    if (event.modifiers.control || dragDir !== null || reduced()) return;
    const { x: dx, y: dy } = event.delta;
    if (dy === 0 || Math.abs(dx) > Math.abs(dy)) return;
    const dyPoints = normalizeWheelDeltaY(dy, event.deltaMode);

    if (!wheelBurstActive) {
      // 新一轮滚轮：先停掉可能在播的回弹弹簧，读回它停在半路的真实视觉位移再起步，避免跳帧。
      wheelBurstActive = true;
      wheelBurstSynced = false;
      pendingWheelDeltas = [dyPoints];
      void translateY.stop();
      void translateY.getValue().then((visual) => {
        if (!wheelBurstActive || dragDir !== null) return;
        const queued = pendingWheelDeltas;
        pendingWheelDeltas = [];
        wheelVisual = visual;
        wheelBurstSynced = true;
        for (const delta of queued) applyWheelStep(delta);
      });
      return;
    }
    if (!wheelBurstSynced) {
      pendingWheelDeltas.push(dyPoints);
      return;
    }
    applyWheelStep(dyPoints);
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) => {
      if (reduced()) return false;
      const { dx, dy } = gesture;
      if (Math.abs(dy) <= PAGE_OVERSCROLL.gestureSlopPx || Math.abs(dy) <= Math.abs(dx)) {
        return false;
      }
      if (dy > 0 && edge.atTop) {
        dragDir = "top";
        return true;
      }
      if (dy < 0 && edge.atEnd) {
        dragDir = "bottom";
        return true;
      }
      return false;
    },
    onPanResponderReject: () => {
      dragDir = null;
      baseReady = false;
    },
    onPanResponderGrant: (_event, gesture) => {
      resetWheelBurst();
      wheelVisual = 0;
      grabDy = gesture.dy;
      lastDamped = 0;
      baseReady = false;
      void translateY.stop();
      void translateY.getValue().then((visual) => {
        if (dragDir === null) return;
        const signedVisual = dragDir === "bottom" ? -visual : visual;
        baseRaw = Math.max(0, inverseRubberband(Math.max(0, signedVisual)));
        baseReady = true;
      });
    },
    onPanResponderMove: (_event, gesture) => {
      const dir = dragDir;
      if (dir === null || !baseReady) return;
      const outwardDelta = dir === "top" ? gesture.dy - grabDy : -(gesture.dy - grabDy);
      const damped = rubberband(Math.max(0, baseRaw + outwardDelta));
      lastDamped = damped;
      const signed = dir === "top" ? damped : -damped;
      props.onOverscrollChange?.(signed);
      translateY.set(signed);
    },
    onPanResponderRelease: (_event, gesture) => {
      if (dragDir === null) return;
      // 拖拽速度单位是 pt/s；顶部下拉时手指向下（vy>0）即 translateY 方向初速度。
      finishDrag(gesture.vy);
    },
    onPanResponderTerminate: () => {
      if (dragDir === null) return;
      finishDrag(0);
    },
    onPanResponderTerminationRequest: () => dragDir === null,
  });

  const updateEdges = (): void => {
    edge = scrollEdgeMetrics(scrollOffsetY, contentH, viewportH);
  };

  const handleScroll = (event: ScrollEvent): void => {
    scrollOffsetY = event.offset.y;
    contentH = event.contentSize.height;
    viewportH = event.size.height;
    updateEdges();
    props.onScroll?.(event);
  };

  cleanup(() => {
    resetWheelBurst();
    void translateY.stop();
  });

  return (
    <Scroll
      testID={props.testID}
      class={props.class}
      style={props.style}
      // 关闭原生 stretch / 系统越界：边界位移统一由上面的 translateY 提供。
      bounces={false}
      scrollEventThrottle={16}
      onScroll={handleScroll}
      onWheel={handleWheel}
      onLayout={(event) => {
        viewportH = event.bounds.size.height;
        updateEdges();
      }}
    >
      <View
        {...panResponder.panHandlers}
        testID={props.testID ? `${props.testID}-content` : undefined}
        style={[{ transform: [{ translateY }] }, props.contentStyle]}
        onLayout={(event) => {
          contentH = event.bounds.size.height;
          updateEdges();
        }}
      >
        {props.children}
      </View>
    </Scroll>
  );
}
