// 程序内 WAV 音色生成测试。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { buildClickWav, buildToneWav } = await import("../src/lib/toolSounds.ts");

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

test("生成 16-bit 单声道 WAV，头部与长度正确", () => {
  const wav = buildToneWav({ frequencyHz: 1_000, durationMs: 100, sampleRate: 8_000 });
  assert.equal(ascii(wav, 0, 4), "RIFF");
  assert.equal(ascii(wav, 8, 4), "WAVE");
  assert.equal(ascii(wav, 12, 4), "fmt ");
  assert.equal(ascii(wav, 36, 4), "data");
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 8_000);
  assert.equal(view.getUint16(34, true), 16);
  const samples = 800; // 100ms * 8000Hz
  assert.equal(view.getUint32(40, true), samples * 2);
  assert.equal(wav.length, 44 + samples * 2);
});

test("预置 click 音色可用且非静音", () => {
  for (const kind of ["accent", "beat", "countdown", "finish", "alert"]) {
    const wav = buildClickWav(kind);
    assert.ok(wav.length > 44);
    let peak = 0;
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    for (let i = 44; i < wav.length; i += 2) {
      peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    }
    assert.ok(peak > 1_000, `${kind} 应有可听振幅`);
  }
});
