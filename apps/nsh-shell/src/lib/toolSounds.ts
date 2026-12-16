// 程序内生成节拍/提示音 WAV 字节（不 import `nsh`，node 单测可跑）。
// 这样不需要打包音频资源，Android/iOS/Windows 的 NSH Sound 都可直接从 bytes 播放。

export interface ToneOptions {
  readonly frequencyHz: number;
  readonly durationMs: number;
  /** 0..1 相对振幅。 */
  readonly volume?: number;
  /** 指数衰减时间常数（ms）；默认按 duration 的 35%。 */
  readonly decayMs?: number;
  readonly sampleRate?: number;
  /** 起始/结束淡入淡出（ms），避免爆音。 */
  readonly fadeMs?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 生成 16-bit 单声道 WAV（PCM）字节。 */
export function buildToneWav(options: ToneOptions): Uint8Array {
  const sampleRate = Math.max(8_000, Math.round(options.sampleRate ?? 44_100));
  const durationMs = clamp(options.durationMs, 5, 3_000);
  const frequency = clamp(options.frequencyHz, 40, 12_000);
  const volume = clamp(options.volume ?? 0.7, 0, 1);
  const decayMs = Math.max(1, options.decayMs ?? durationMs * 0.35);
  const fadeMs = Math.max(0, options.fadeMs ?? 2);
  const sampleCount = Math.max(1, Math.round((durationMs / 1_000) * sampleRate));
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  const fadeSamples = Math.round((fadeMs / 1_000) * sampleRate);
  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t / (decayMs / 1_000));
    let fade = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) fade = i / fadeSamples;
      else if (i >= sampleCount - fadeSamples) fade = Math.max(0, (sampleCount - 1 - i) / fadeSamples);
    }
    // 基频 + 少量二次谐波，听感比纯正弦更清晰。
    const wave = Math.sin(2 * Math.PI * frequency * t) + 0.18 * Math.sin(4 * Math.PI * frequency * t);
    const sample = clamp(wave * envelope * fade * volume, -1, 1);
    view.setInt16(44 + i * 2, Math.round(sample * 32_767), true);
  }
  return new Uint8Array(buffer);
}

export type ClickKind = "accent" | "beat" | "countdown" | "finish" | "alert";

/** 节拍器/间歇提示音的预置音色（不同场景可区分）。 */
export function buildClickWav(kind: ClickKind): Uint8Array {
  switch (kind) {
    case "accent":
      return buildToneWav({ frequencyHz: 1_760, durationMs: 45, volume: 0.85, decayMs: 14 });
    case "beat":
      return buildToneWav({ frequencyHz: 1_320, durationMs: 38, volume: 0.55, decayMs: 11 });
    case "countdown":
      return buildToneWav({ frequencyHz: 880, durationMs: 70, volume: 0.5, decayMs: 25 });
    case "finish":
      return buildToneWav({ frequencyHz: 990, durationMs: 220, volume: 0.75, decayMs: 90 });
    case "alert":
      return buildToneWav({ frequencyHz: 740, durationMs: 130, volume: 0.7, decayMs: 55 });
  }
}
