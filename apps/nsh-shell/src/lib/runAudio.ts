// 运行时的提示音/震动封装：使用 NSH 的 Sound（SoundPool/Sound 字节加载）与 Haptics。
// 纯 WAV 字节由 `toolSounds.ts` 生成，不打包音频资源；失败时静默降级到震动/无提示，不影响界面。

import { Sound } from "nsh";
import { Haptics } from "nsh/mobile";
import { runBridge } from "../host/run";
import { buildClickWav, type ClickKind } from "./toolSounds";

const loaded = new Map<ClickKind, Promise<Sound | null>>();
let disposed = false;

function loadSound(kind: ClickKind): Promise<Sound | null> {
  const cached = loaded.get(kind);
  if (cached !== undefined) return cached;
  const promise = (async () => {
    try {
      if (typeof Sound.available === "function") {
        const ok = await Sound.available();
        if (!ok) return null;
      }
      return await Sound.load(buildClickWav(kind));
    } catch (error) {
      console.log(`提示音加载失败（${kind}）：${String(error)}`);
      return null;
    }
  })();
  loaded.set(kind, promise);
  return promise;
}

/** 预加载提示音（在用户点击开关/开始后调用，减少首次触发延迟）。 */
export async function primeRunSounds(): Promise<void> {
  await Promise.all([loadSound("accent"), loadSound("beat"), loadSound("countdown"), loadSound("finish"), loadSound("alert")]);
}

/** 播放短提示音；成功返回 true。优先 native（后台可用），再退回 NSH Sound。 */
export async function playRunSound(kind: ClickKind, volume = 0.8): Promise<boolean> {
  const bridge = runBridge();
  if (bridge?.audioPlayCue !== undefined) {
    try {
      if (await bridge.audioPlayCue(kind, volume)) return true;
    } catch {
      // native 不可用时回退。
    }
  }
  if (disposed) return false;
  const sound = await loadSound(kind);
  if (sound === null) return false;
  try {
    sound.play({ volume: Math.max(0, Math.min(1, volume)), rate: 1 });
    return true;
  } catch (error) {
    console.log(`提示音播放失败（${kind}）：${String(error)}`);
    return false;
  }
}

/** Android 后台节拍器（native HandlerThread 精确排程）；不支持返回 false。 */
export async function startNativeMetronome(bpm: number, beatsPerBar: number): Promise<boolean> {
  const bridge = runBridge();
  if (bridge?.audioMetronomeStart === undefined) return false;
  try {
    return await bridge.audioMetronomeStart(bpm, beatsPerBar);
  } catch {
    return false;
  }
}

/** 停止 Android 后台节拍器。 */
export async function stopNativeMetronome(): Promise<void> {
  const bridge = runBridge();
  if (bridge?.audioMetronomeStop === undefined) return;
  try {
    await bridge.audioMetronomeStop();
  } catch {
    // 忽略。
  }
}

/** 后台循环/热身训练：把所有未来提示一次性排程到 native（Android HandlerThread）。 */
export async function scheduleNativeIntervalCues(
  cues: readonly { readonly atMs: number; readonly kind: ClickKind; readonly text?: string }[],
): Promise<boolean> {
  const bridge = runBridge();
  if (bridge?.audioScheduleInterval === undefined) return false;
  try {
    return await bridge.audioScheduleInterval(cues);
  } catch {
    return false;
  }
}

/** 取消 native 循环训练提示（暂停/跳过/重置/完成时调用）。 */
export async function cancelNativeIntervalCues(): Promise<void> {
  const bridge = runBridge();
  if (bridge?.audioCancelInterval === undefined) return;
  try {
    await bridge.audioCancelInterval();
  } catch {
    // 忽略。
  }
}

/** 语音/SYSTEM TTS 提醒；Android native 可用时播报，否则返回 false（UI 仍显示文字）。 */
export async function speakRunAlert(text: string): Promise<boolean> {
  const bridge = runBridge();
  if (bridge?.audioSpeak === undefined) return false;
  try {
    return await bridge.audioSpeak(text);
  } catch {
    return false;
  }
}

export type HapticKind = "light" | "medium" | "heavy" | "soft" | "rigid" | "success" | "warning" | "error";

/** 震动/触感反馈；失败静默（例如桌面/关闭触感反馈）。 */
export function playHaptic(kind: HapticKind = "light"): void {
  try {
    if (kind === "success" || kind === "warning" || kind === "error") {
      Haptics.notification(kind);
      return;
    }
    Haptics.impact(kind);
  } catch {
    // 平台不支持或用户关闭触感时忽略。
  }
}

/** 同时播放提示音 + 轻震动（节拍器/间歇提示默认用）。 */
export async function playCue(kind: ClickKind, volume = 0.8, haptic: HapticKind | null = null): Promise<void> {
  if (haptic !== null) playHaptic(haptic);
  await playRunSound(kind, volume);
}

/** 页面销毁/关闭工具时释放已加载 Sound。 */
export function disposeRunSounds(): void {
  disposed = true;
  for (const promise of loaded.values()) {
    void promise.then((sound) => {
      try {
        sound?.dispose();
      } catch {
        // 已释放/平台不支持时忽略。
      }
    });
  }
  loaded.clear();
}

/** 允许重新初始化（页面再次打开时）。 */
export function resetRunSounds(): void {
  disposed = false;
  loaded.clear();
}
