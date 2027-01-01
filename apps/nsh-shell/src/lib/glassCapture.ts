// Android 窄屏：外壳玻璃共用「一次背景采图」（docs/performance.md §17）。
//
// 真机高档滚动矩阵：日程 34.3 fps（UI 线程 26.8 ms）、课表 25.6 fps（UI 38.6 ms）。
// 低档同一棵树 UI 只要 1 ms —— 多出来的时间几乎全是每个玻璃面每帧在 Java 里
// 各自拍一张背景（HardwareRenderer + ImageReader + CPU 回读 + GPU 同步），
// 一屏 6–10 个面就是 6–10 次 GPU 往返。
//
// 只要给「采图提供者」（一层完全透明的 Shader，见 GLASS_CAPTURE_PROVIDER_WGSL）
// 拍一次，把它的画幅切成每个外壳玻璃面自己的矩形分发下去（native 端
// `Shaders::provide_backdrop`），各玻璃面的着色器、uniforms、画质档位都逐字不变。
//
// 外壳玻璃面（工具栏键、底部浮条、AI 输入条、Tab Bar、主屏键、任务浮条）传
// `sharedBackdrop`；页面内容里的玻璃、弹层/Sheet 的玻璃保持各自普通采图。

import { cleanup, computed, effect, platform, signal, windowSize } from "nsh";

import { NARROW_BREAK } from "../theme";

/** 当前是否走 Android 窄屏的共用采图（provider 与 consumer 都以此为准）。 */
export const glassCaptureActive = computed(
  () => platform.os === "android" && windowSize().width <= NARROW_BREAK,
);

const overlayCaptureDepth = signal(0);

/**
 * 外壳（`AppShell` / `PageShell`）的采图 provider 是否生效：
 * 整屏浮层（如 `ExerciseLibraryView`、`HistPanel`）盖住壳时挂起壳层 provider，
 * 避免对不可见页面白做逐帧 `Pictures.takeAsync`，浮层卸载后自动恢复。
 */
export const shellGlassCaptureActive = computed(
  () => glassCaptureActive() && overlayCaptureDepth() === 0,
);

/**
 * 整屏浮层挂载期间声明自己接管了共享背景采图：返回释放函数，接入 `cleanup(...)`。
 * 支持多层浮层嵌套（引用计数），全部卸载后自动恢复外壳 provider。
 */
export function acquireOverlayGlassCapture(): () => void {
  overlayCaptureDepth.set(overlayCaptureDepth() + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    overlayCaptureDepth.set(Math.max(0, overlayCaptureDepth() - 1));
  };
}

/**
 * 整屏浮层的声明式接管辅助：
 * - 不传 `active`：组件挂载期间接管，卸载时自动释放；
 * - 传 `active`（如 `presence.mounted`）：随显隐状态自动申请 / 释放外壳采图挂起。
 */
export function useOverlayGlassCapture(active?: () => boolean): void {
  if (active === undefined) {
    cleanup(acquireOverlayGlassCapture());
    return;
  }
  let release: (() => void) | null = null;
  effect(() => {
    if (active()) {
      if (release === null) release = acquireOverlayGlassCapture();
    } else if (release !== null) {
      release();
      release = null;
    }
  });
  cleanup(() => {
    if (release !== null) {
      release();
      release = null;
    }
  });
}
