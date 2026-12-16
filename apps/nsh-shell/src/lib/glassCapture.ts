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

import { computed, platform, windowSize } from "nsh";

import { NARROW_BREAK } from "../theme";

/** 当前是否走 Android 窄屏的共用采图（provider 与 consumer 都以此为准）。 */
export const glassCaptureActive = computed(
  () => platform.os === "android" && windowSize().width <= NARROW_BREAK,
);
