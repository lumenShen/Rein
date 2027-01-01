// 跑步偏好（自动暂停开关）的本地存储解析/序列化单测。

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

const {
  RUN_AUTO_PAUSE_DEFAULT,
  RUN_AUTO_PAUSE_STORAGE_KEY,
  RUN_TOOL_CONFIG_DEFAULT,
  RUN_TOOL_CONFIG_STORAGE_KEY,
  RUN_VOICE_SUB_ALERTS_DEFAULT,
  parseRunAutoPause,
  parseRunToolConfig,
  serializeRunAutoPause,
  serializeRunToolConfig,
} = await import("../src/lib/runPrefs.ts");

test("自动暂停默认开启，序列化与解析往返一致", () => {
  assert.equal(RUN_AUTO_PAUSE_DEFAULT, true);
  assert.equal(RUN_AUTO_PAUSE_STORAGE_KEY, "rein.run.autoPause.v1");
  assert.equal(parseRunAutoPause(serializeRunAutoPause(true)), true);
  assert.equal(parseRunAutoPause(serializeRunAutoPause(false)), false);
  assert.equal(serializeRunAutoPause(false), "false");
  assert.equal(serializeRunAutoPause(true), "true");
});

test("自动暂停读取容错：缺失或脏值回退为开启", () => {
  assert.equal(parseRunAutoPause(null), true);
  assert.equal(parseRunAutoPause(undefined), true);
  assert.equal(parseRunAutoPause(""), true);
  assert.equal(parseRunAutoPause("not-a-bool"), true);
  assert.equal(parseRunAutoPause("0"), false);
  assert.equal(parseRunAutoPause("false"), false);
  assert.equal(parseRunAutoPause(" FALSE "), false);
  assert.equal(parseRunAutoPause("off"), false);
  assert.equal(parseRunAutoPause("1"), true);
  assert.equal(parseRunAutoPause("true"), true);
});

test("跑步工具配置：序列化往返与坏值回退", () => {
  assert.equal(RUN_TOOL_CONFIG_STORAGE_KEY, "rein.run.tools.v1");
  assert.equal(RUN_TOOL_CONFIG_DEFAULT.metronome, false);
  assert.equal(RUN_TOOL_CONFIG_DEFAULT.metronomeBpm, 180);

  assert.deepEqual(RUN_TOOL_CONFIG_DEFAULT.voiceSubAlerts, RUN_VOICE_SUB_ALERTS_DEFAULT);

  const custom = {
    metronome: true,
    metronomeBpm: 190,
    voiceAlerts: true,
    voiceSubAlerts: {
      kmSplit: false,
      pace: true,
      heartRate: false,
      autoPause: true,
      cadence: false,
    },
    intervalRunner: true,
    intervalPreset: "tabata",
    trackTools: true,
  };
  assert.deepEqual(parseRunToolConfig(serializeRunToolConfig(custom)), custom);
  assert.equal(parseRunToolConfig(JSON.stringify({ intervalPreset: "warmup-circuit" })).intervalPreset, "warmup-circuit");

  // 旧版配置没有 voiceSubAlerts 字段：五个子开关回退全开，不因升级丢默认行为。
  const legacy = parseRunToolConfig(JSON.stringify({ metronome: true }));
  assert.equal(legacy.voiceSubAlerts.kmSplit, true);
  assert.equal(legacy.voiceSubAlerts.pace, true);
  assert.equal(legacy.voiceSubAlerts.heartRate, true);
  assert.equal(legacy.voiceSubAlerts.autoPause, true);
  assert.equal(legacy.voiceSubAlerts.cadence, true);

  // 非法/缺项逐项回退默认值。
  const malformedSub = parseRunToolConfig(
    JSON.stringify({ voiceSubAlerts: { kmSplit: false, pace: "no", autoPause: null } }),
  );
  assert.equal(malformedSub.voiceSubAlerts.kmSplit, false);
  assert.equal(malformedSub.voiceSubAlerts.pace, true);
  assert.equal(malformedSub.voiceSubAlerts.heartRate, true);
  assert.equal(malformedSub.voiceSubAlerts.autoPause, true);
  assert.equal(malformedSub.voiceSubAlerts.cadence, true);
  const oldSerialize = serializeRunToolConfig({ ...custom, voiceSubAlerts: undefined });
  assert.deepEqual(JSON.parse(oldSerialize).voiceSubAlerts, RUN_VOICE_SUB_ALERTS_DEFAULT);

  assert.deepEqual(parseRunToolConfig(null), RUN_TOOL_CONFIG_DEFAULT);
  assert.deepEqual(parseRunToolConfig("not json"), RUN_TOOL_CONFIG_DEFAULT);
  assert.deepEqual(parseRunToolConfig("[]"), RUN_TOOL_CONFIG_DEFAULT);
  const partial = parseRunToolConfig(
    JSON.stringify({ metronome: true, metronomeBpm: 999, intervalPreset: "bad", voiceAlerts: "yes" }),
  );
  assert.equal(partial.metronome, true);
  assert.equal(partial.metronomeBpm, 240);
  assert.equal(partial.intervalPreset, RUN_TOOL_CONFIG_DEFAULT.intervalPreset);
  assert.equal(partial.voiceAlerts, false);
  assert.equal(partial.intervalRunner, false);
  assert.equal(serializeRunToolConfig({ ...custom, metronomeBpm: -5 }).includes("\"metronomeBpm\":30"), true);
});
