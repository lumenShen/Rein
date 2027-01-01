// 整页/主内容区滚动系统的共享运行时控制器（类型见 rubberBandTypes.ts，物理见 overscroll.ts）。
import { PanResponder, createAnimatedValue, reduceMotion, type ScrollEvent, type WheelEvent } from "nsh";
import { PAGE_OVERSCROLL, clampGlideVelocity, clampSpringVelocity, displayForRawPosition, evaluateLayerPull, normalizeWheelDeltaY, rawPositionForVisual, shouldCommitLayerPull, stepGlide, stepWheelScroll, type LayerCommitDetail, type LayerPullStage } from "./overscroll.ts";
import { SPRING } from "../ui/motionTokens.ts";
import { nowMs, type RubberBandController, type RubberBandControllerOptions, type RubberBandScrollTarget } from "./rubberBandTypes.ts";

export function createRubberBandController(
  options: RubberBandControllerOptions,
): RubberBandController {
  const translateY = createAnimatedValue(0);
  let scrollNode: RubberBandScrollTarget | null = null;

  let viewportH = 0;
  let contentH = 0;
  /** List 在首次 `onScroll` 前不知道内容总高：此时底部边界未知，先按“无底”放行原生夹紧。 */
  let contentKnown = false;
  let scrollOffset = 0;
  let lastNativeOffset: number | null = null;

  // 视觉 translateY 记账：appliedVisual 对应真正 set 进 AnimatedValue 的值，
  // emittedVisual 对应最近一次回调出去的值（弹簧播放期间实际值由原生驱动）。
  let appliedVisual: number | null = 0;
  let emittedVisual = 0;

  // 手指 / 鼠标纵向拖拽（JS 驱动滚动与越界）
  let dragging = false;
  let grabDy = 0;
  let grabRaw = 0;
  let dragRaw = 0;
  let grabReady = false;
  let lastMoveAt = 0;

  // 跨层手势（顶部下拉进上一层 / 底部上拉进下一层）
  let pullDirection: "top" | "bottom" | null = null;
  let reportedStage: LayerPullStage = "idle";
  let topPullStarted = false;

  // 松手后的惯性滑行
  let gliding = false;
  let glideRaf: number | null = null;
  let glideLastTime = 0;
  let glideRaw = 0;
  let glideVelocity = 0;

  // 弹簧回弹期间逐帧采样真实 translateY，让 onOverscrollChange 反映真实过冲帧。
  let sampleRaf: number | null = null;
  let samplingToken = 0;

  // 滚轮 / 触控板越界
  let wheelVisual = 0;
  let wheelPredictedOffset = 0;
  let lastWheelAt = -1e9;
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

  /** 有限最大偏移（供对外/夹紧使用）；内容高度未知时回落 0。 */
  const maxScroll = (): number =>
    contentKnown ? Math.max(0, contentH - viewportH) : 0;
  /** 拖拽/惯性内部使用：内容高度未知时按无底处理，让原生先夹紧并回报内容高度。 */
  const effectiveMax = (): number =>
    contentKnown ? Math.max(0, contentH - viewportH) : Number.POSITIVE_INFINITY;

  const driveNative = (offset: number, force = false): void => {
    if (
      scrollNode !== null &&
      (force || lastNativeOffset === null || Math.abs(offset - lastNativeOffset) > 0.01)
    ) {
      lastNativeOffset = offset;
      scrollNode.scrollTo({ y: offset, animated: false });
    }
  };

  const applyVisual = (visual: number, force = false): void => {
    // 减弱动态效果：界内照常 1:1 跟手拖动，但不产生越界位移（跨层手势仍按 raw 计算阈值）。
    const v = reduced() || Math.abs(visual) < 0.01 ? 0 : visual;
    if (force || appliedVisual === null || v !== appliedVisual) {
      appliedVisual = v;
      translateY.set(v);
    }
    if (force || v !== emittedVisual) {
      emittedVisual = v;
      options.onOverscrollChange?.(v);
    }
  };

  /** 把原始滚动位置（可越界）落到原生偏移 + 视觉 translateY。 */
  const applyRaw = (raw: number, force = false): void => {
    const display = displayForRawPosition(raw, effectiveMax());
    driveNative(display.nativeOffset, force);
    applyVisual(display.visualOffset, force);
  };

  const stopSampling = (): void => {
    samplingToken += 1;
    if (sampleRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(sampleRaf);
    }
    sampleRaf = null;
  };

  const startSampling = (token: number): void => {
    if (typeof requestAnimationFrame !== "function") return;
    const tick = (): void => {
      sampleRaf = null;
      if (token !== samplingToken) return;
      void translateY.getValue().then((raw) => {
        if (token !== samplingToken) return;
        const v = Math.abs(raw) < 0.05 ? 0 : raw;
        if (v !== emittedVisual) {
          emittedVisual = v;
          options.onOverscrollChange?.(v);
        }
        sampleRaf = requestAnimationFrame(tick);
      });
    };
    sampleRaf = requestAnimationFrame(tick);
  };

  const cancelGlide = (): void => {
    if (glideRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(glideRaf);
    }
    glideRaf = null;
    gliding = false;
    glideVelocity = 0;
  };

  /** 让 translateY 弹回 0；初速度单位 pt/s（正 = 内容向下，负 = 内容向上）。 */
  const reboundToRest = (velocityPtPerSec: number): void => {
    cancelGlide();
    stopSampling();
    emittedVisual = 0;
    options.onOverscrollChange?.(0);
    appliedVisual = null;
    if (reduced()) {
      appliedVisual = 0;
      translateY.set(0);
      return;
    }
    const token = samplingToken;
    const animation = translateY.spring(0, {
      ...SPRING.elastic,
      velocity: clampSpringVelocity(velocityPtPerSec),
    });
    startSampling(token);
    void animation.then(({ finished }) => {
      if (!finished || token !== samplingToken) return;
      stopSampling();
      emittedVisual = 0;
      options.onOverscrollChange?.(0);
      appliedVisual = 0;
    });
  };

  // ── 跨层越界手势 ────────────────────────────────────────────────────────

  const hasTopPull = (): boolean =>
    options.onPullTopCommit !== undefined ||
    options.onPullTopStageChange !== undefined ||
    options.onTopPullStart !== undefined;
  const hasBottomPull = (): boolean =>
    options.onPullBottomCommit !== undefined || options.onPullBottomStageChange !== undefined;

  const reportPullStage = (
    dir: "top" | "bottom",
    stage: LayerPullStage,
    progress: number,
  ): void => {
    // 沿用旧 ElasticScrollView 语义：stage 变化时通知；非 idle 时每帧同步 progress。
    if (stage === reportedStage && stage === "idle") return;
    reportedStage = stage;
    if (dir === "top") options.onPullTopStageChange?.(stage, progress);
    else options.onPullBottomStageChange?.(stage, progress);
  };

  const resetPullState = (notifyIdle: boolean): void => {
    if (pullDirection !== null) {
      if (notifyIdle) reportPullStage(pullDirection, "idle", 0);
    }
    pullDirection = null;
    topPullStarted = false;
    if (!notifyIdle) reportedStage = "idle";
  };

  /** 拖拽过程中根据 raw 更新跨层方向、阶段与预取。 */
  const trackPull = (raw: number, max: number): void => {
    const topOver = raw < 0 ? -raw : 0;
    const bottomOver = raw > max ? raw - max : 0;
    const nextDir: "top" | "bottom" | null =
      topOver > 0 && hasTopPull() ? "top" : bottomOver > 0 && hasBottomPull() ? "bottom" : null;
    if (pullDirection !== null && pullDirection !== nextDir) {
      reportPullStage(pullDirection, "idle", 0);
      pullDirection = null;
    }
    if (nextDir === null) {
      if (topOver === 0) topPullStarted = false;
      return;
    }
    pullDirection = nextDir;
    const over = nextDir === "top" ? topOver : bottomOver;
    if (nextDir === "top" && !topPullStarted && over > 2) {
      topPullStarted = true;
      options.onTopPullStart?.();
    }
    const evaluation = evaluateLayerPull(over);
    reportPullStage(nextDir, evaluation.stage, evaluation.progress);
  };

  /** 松手结算跨层手势：达到阈值提交并带上阻尼位移 + 外甩速度（px/ms）。 */
  const finishPullOnRelease = (finalRaw: number, releaseVy: number, max: number): void => {
    const topOver = finalRaw < 0 ? -finalRaw : 0;
    const bottomOver = finalRaw > max ? finalRaw - max : 0;
    const dir: "top" | "bottom" | null =
      topOver > 0 && hasTopPull() ? "top" : bottomOver > 0 && hasBottomPull() ? "bottom" : null;
    if (dir === null) {
      resetPullState(true);
      return;
    }
    const over = dir === "top" ? topOver : bottomOver;
    const evaluation = evaluateLayerPull(over);
    // 顶部外甩 = 手指向下（vy > 0）；底部外甩 = 手指向上（vy < 0）。NSH 的 vy 是 pt/s。
    const outwardVy = dir === "top" ? Math.max(0, releaseVy) : Math.max(0, -releaseVy);
    const velocityPxMs = outwardVy / 1000;
    const commitCallback = dir === "top" ? options.onPullTopCommit : options.onPullBottomCommit;
    const committed =
      commitCallback !== undefined && shouldCommitLayerPull(over, velocityPxMs);
    reportPullStage(dir, committed ? "committed" : "idle", 0);
    pullDirection = null;
    topPullStarted = false;
    if (!committed) return;
    commitCallback?.({
      trigger: "gesture",
      offset_px: evaluation.dampedOffset,
      velocity_px_ms: velocityPxMs,
    });
  };

  // ── 惯性滑行 ────────────────────────────────────────────────────────────

  const glideTick = (timestampMs: number): void => {
    glideRaf = null;
    if (!gliding) return;
    const now = Number.isFinite(timestampMs) ? timestampMs : nowMs();
    const dt = glideLastTime === 0 ? 16 : now - glideLastTime;
    glideLastTime = now;
    const step = stepGlide(glideRaw, glideVelocity, dt, effectiveMax());
    glideRaw = step.raw;
    glideVelocity = step.velocity;
    applyRaw(step.raw);
    if (step.edgeVelocity !== 0) {
      gliding = false;
      glideVelocity = 0;
      // 惯性撞到边界（或内容高度刚回报）：把撞边速度交给弹簧，先超伸再拉回 0。
      reboundToRest(-step.edgeVelocity);
      return;
    }
    if (step.done) {
      gliding = false;
      applyRaw(step.raw, true);
      return;
    }
    if (typeof requestAnimationFrame === "function") {
      glideRaf = requestAnimationFrame(glideTick);
    } else {
      gliding = false;
      applyRaw(step.raw, true);
    }
  };

  const startGlide = (raw: number, velocity: number): void => {
    cancelGlide();
    if (typeof requestAnimationFrame !== "function") return;
    gliding = true;
    glideRaw = raw;
    glideVelocity = velocity;
    glideLastTime = 0;
    glideRaf = requestAnimationFrame(glideTick);
  };

  // ── 滚轮 / 触控板越界 ──────────────────────────────────────────────────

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

  const scheduleWheelRebound = (): void => {
    clearWheelTimer();
    wheelTimer = setTimeout(() => {
      wheelTimer = null;
      wheelBurstActive = false;
      wheelBurstSynced = false;
      pendingWheelDeltas = [];
      const offset = wheelVisual;
      wheelVisual = 0;
      if (offset === 0) {
        emittedVisual = 0;
        options.onOverscrollChange?.(0);
        appliedVisual = 0;
        translateY.set(0);
        return;
      }
      reboundToRest(0);
    }, PAGE_OVERSCROLL.wheelIdleMs);
  };

  const applyWheelStep = (dyPoints: number): void => {
    const step = stepWheelScroll(wheelPredictedOffset, wheelVisual, dyPoints, effectiveMax());
    wheelPredictedOffset = Number.isFinite(step.scrollOffset) ? step.scrollOffset : scrollOffset;
    wheelVisual = step.visualOffset;
    if (options.jsWheel === true) {
      // 宿主禁用了原生滚动：界内滚动也由这里落到原生偏移上。
      scrollOffset = wheelPredictedOffset;
      driveNative(wheelPredictedOffset);
    }
    if (reduced()) {
      wheelVisual = 0;
      applyVisual(0, true);
    } else {
      applyVisual(wheelVisual);
    }
    scheduleWheelRebound();
  };

  const handleWheel = (event: WheelEvent): void => {
    // Ctrl + 滚轮在 Windows 上是触控板捏合缩放；拖拽中与减弱动态效果不接管。
    if (event.modifiers.control || dragging || reduced()) return;
    const { x: dx, y: dy } = event.delta;
    if (dy === 0 || Math.abs(dx) > Math.abs(dy)) return;
    if (gliding) {
      // 滚轮接管：把原生偏移对齐到惯性滑行当前帧的位置，再停掉 JS 惯性。
      scrollOffset = Number.isFinite(glideRaw)
        ? Math.max(0, Math.min(maxScroll(), glideRaw))
        : scrollOffset;
      cancelGlide();
    }
    const dyPoints = normalizeWheelDeltaY(dy, event.deltaMode);
    const now = nowMs();
    if (!wheelBurstActive && now - lastWheelAt > PAGE_OVERSCROLL.wheelIdleMs) {
      wheelPredictedOffset = scrollOffset;
    }
    lastWheelAt = now;

    if (!wheelBurstActive) {
      const preview = stepWheelScroll(
        wheelPredictedOffset,
        wheelVisual,
        dyPoints,
        effectiveMax(),
      );
      if (preview.visualOffset === 0 && wheelVisual === 0) {
        // 仍在界内：原生自己滚；jsWheel 模式由这里代劳。
        wheelPredictedOffset = preview.scrollOffset;
        if (options.jsWheel === true) {
          scrollOffset = wheelPredictedOffset;
          driveNative(wheelPredictedOffset);
        }
        return;
      }
      // 第一次越界 / 反向抵消：先停掉可能在播的回弹弹簧，读回真实视觉位移再起步，避免跳帧。
      wheelBurstActive = true;
      wheelBurstSynced = false;
      pendingWheelDeltas = [dyPoints];
      stopSampling();
      void translateY.stop();
      appliedVisual = null;
      void translateY.getValue().then((visual) => {
        if (!wheelBurstActive || dragging) return;
        const queued = pendingWheelDeltas;
        pendingWheelDeltas = [];
        wheelVisual = reduced() ? 0 : Math.abs(visual) < 0.01 ? 0 : visual;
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

  // ── 纵向拖拽：任意位置起拖，界内滚动，越界连续进入橡皮筋 ─────────────

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) => {
      if (viewportH <= 0) return false;
      const { dx, dy } = gesture;
      if (Math.abs(dy) <= PAGE_OVERSCROLL.gestureSlopPx) return false;
      return Math.abs(dy) > Math.abs(dx);
    },
    onPanResponderReject: () => {
      dragging = false;
      grabReady = false;
    },
    onPanResponderGrant: (_event, gesture) => {
      cancelGlide();
      resetWheelBurst();
      resetPullState(true);
      wheelVisual = 0;
      dragging = true;
      grabDy = gesture.dy;
      grabRaw = scrollOffset;
      dragRaw = scrollOffset;
      grabReady = false;
      lastMoveAt = 0;
      stopSampling();
      void translateY.stop();
      appliedVisual = null;
      // 读回当前真实 translateY（可能在回弹半路或滚轮弹回中），反推等效 raw 起点。
      void translateY.getValue().then((visual) => {
        if (!dragging) return;
        const v = reduced() ? 0 : visual;
        grabRaw = rawPositionForVisual(v, scrollOffset, maxScroll());
        dragRaw = grabRaw;
        grabReady = true;
      });
    },
    onPanResponderMove: (event, gesture) => {
      if (!dragging) return;
      lastMoveAt = event.timestamp;
      if (!grabReady) return;
      // 手指上移（dy 变小）→ 内容向上 → raw 增大（朝列表末尾滚动）。
      const delta = -(gesture.dy - grabDy);
      const max = effectiveMax();
      const raw = grabRaw + delta;
      dragRaw = raw;
      applyRaw(raw);
      trackPull(raw, max);
    },
    onPanResponderRelease: (event, gesture) => {
      if (!dragging) return;
      dragging = false;
      const wasReady = grabReady;
      grabReady = false;
      if (!wasReady) {
        resetPullState(true);
        reboundToRest(0);
        return;
      }
      const delta = -(gesture.dy - grabDy);
      const max = effectiveMax();
      const finalRaw = grabRaw + delta;
      dragRaw = finalRaw;
      // 按住停顿后再松手不该带着之前的残余速度继续甩。
      const heldStillMs = lastMoveAt === 0 ? 0 : Math.max(0, event.timestamp - lastMoveAt);
      const releaseVy = heldStillMs > PAGE_OVERSCROLL.releaseHoldMs ? 0 : gesture.vy;
      trackPull(finalRaw, max);
      if (reduced()) {
        applyRaw(finalRaw, true);
        finishPullOnRelease(finalRaw, releaseVy, max);
        applyVisual(0, true);
        return;
      }
      applyRaw(finalRaw, true);
      if (finalRaw < 0 || finalRaw > max) {
        // 越界松手：弹簧直接回 0（带松手瞬间外甩初速度），并结算跨层提交。
        reboundToRest(releaseVy);
        finishPullOnRelease(finalRaw, releaseVy, max);
        return;
      }
      finishPullOnRelease(finalRaw, releaseVy, max);
      // 界内松手：按惯性朝松手方向滑行；撞边由 glideTick 交给弹簧超伸回弹。
      const velocity = clampGlideVelocity(-releaseVy);
      if (Math.abs(velocity) >= PAGE_OVERSCROLL.minGlideVelocity) {
        startGlide(finalRaw, velocity);
      }
    },
    onPanResponderTerminate: () => {
      if (!dragging) return;
      dragging = false;
      const wasReady = grabReady;
      grabReady = false;
      resetPullState(true);
      if (!wasReady) {
        reboundToRest(0);
        return;
      }
      const max = effectiveMax();
      if (reduced()) {
        applyRaw(Math.max(0, Math.min(Number.isFinite(max) ? max : dragRaw, dragRaw)), true);
        applyVisual(0, true);
        return;
      }
      if (dragRaw < 0 || dragRaw > max) {
        reboundToRest(0);
      } else {
        applyRaw(dragRaw, true);
      }
    },
    onPanResponderTerminationRequest: () => false,
  });

  // ── 原生事件与外部命令 ──────────────────────────────────────────────────

  const handleScroll = (event: ScrollEvent): void => {
    scrollOffset = event.offset.y;
    contentH = Math.max(0, event.contentSize.height);
    viewportH = Math.max(0, event.size.height);
    contentKnown = true;
    options.onScroll?.(event);
  };

  const setViewportHeight = (height: number): void => {
    if (Number.isFinite(height) && height > 0) viewportH = height;
  };

  const setContentHeight = (height: number): void => {
    if (Number.isFinite(height) && height >= 0) {
      contentH = height;
      contentKnown = true;
    }
  };

  const syncOffset = (y: number): void => {
    if (!Number.isFinite(y)) return;
    const clamped = contentKnown
      ? Math.max(0, Math.min(maxScroll(), y))
      : Math.max(0, y);
    scrollOffset = clamped;
    lastNativeOffset = clamped;
  };

  /** 外部命令式滚动前先停掉一切 JS 动画，避免惯性 rAF 覆盖原生滚动。 */
  const stopMotion = (): void => {
    cancelGlide();
    resetWheelBurst();
    resetPullState(true);
    wheelVisual = 0;
    lastWheelAt = -1e9;
    stopSampling();
    emittedVisual = 0;
    options.onOverscrollChange?.(0);
    appliedVisual = 0;
    void translateY.stop();
    translateY.set(0);
  };

  const externalScroll = (
    run: (node: RubberBandScrollTarget) => void,
    immediateY?: number,
  ): void => {
    stopMotion();
    if (immediateY !== undefined) syncOffset(immediateY);
    if (scrollNode !== null) run(scrollNode);
  };

  const handleNativeScrollDragStart = (): void => {
    if (gliding) cancelGlide();
  };

  const dispose = (): void => {
    resetWheelBurst();
    cancelGlide();
    stopSampling();
    void translateY.stop();
  };

  return {
    translateY,
    panHandlers: panResponder.panHandlers,
    attachNode: (node) => {
      scrollNode = node;
      if (node === null) lastNativeOffset = null;
    },
    handleScroll,
    handleWheel,
    setViewportHeight,
    setContentHeight,
    handleNativeScrollDragStart,
    stopMotion,
    dispose,
    syncOffset,
    externalScroll,
    currentOffset: () => scrollOffset,
    maxScroll,
  };
}

