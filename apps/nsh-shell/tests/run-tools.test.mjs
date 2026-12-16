// 运动工具纯逻辑单测：计算器、节拍器、循环器、语音提醒规划。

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

const calculators = await import("../src/lib/tools/calculators.ts");
const metronome = await import("../src/lib/tools/metronome.ts");
const interval = await import("../src/lib/tools/interval.ts");
const alerts = await import("../src/lib/tools/alerts.ts");
const { gradeAdjustedPace } = await import("../src/lib/runMetrics.ts");

// ---------------------------------------------------------------------------
// calculators.ts
// ---------------------------------------------------------------------------

test("计算器：时间字符串解析与格式化支持 mm:ss / hh:mm:ss 并拒绝非法输入", () => {
  const { parseDuration, formatDuration, formatTime } = calculators;

  assert.equal(parseDuration("05:30"), 330);
  assert.equal(parseDuration(" 4:30 "), 270);
  assert.equal(parseDuration("1:02:03"), 3723);
  assert.equal(parseDuration("90:00"), 5_400);
  assert.equal(parseDuration("0:00"), 0);
  assert.equal(parseDuration("0:00:00"), 0);

  for (const bad of [
    "",
    "abc",
    "5",
    "1:60",
    "1:2:60",
    "1:60:00",
    "-1:00",
    "1:-2",
    "1:2:3:4",
    "1.5:00",
    "4:30am",
  ]) {
    assert.equal(parseDuration(bad), null, `parseDuration(${JSON.stringify(bad)})`);
  }
  assert.equal(parseDuration(null), null);
  assert.equal(parseDuration(123), null);

  assert.equal(formatDuration(330), "05:30");
  assert.equal(formatDuration(3_723), "01:02:03");
  assert.equal(formatDuration(0), "00:00");
  assert.equal(formatDuration(59.6), "01:00");
  assert.equal(formatTime(330), "05:30");
  assert.equal(formatDuration(null), null);
  assert.equal(formatDuration(undefined), null);
  assert.equal(formatDuration(-1), null);
  assert.equal(formatDuration(Number.NaN), null);
  assert.equal(formatDuration(Number.POSITIVE_INFINITY), null);
  assert.equal(formatDuration(Number.MAX_VALUE), null);

  // 格式化后再解析回原值
  for (const seconds of [0, 59, 60, 330, 3_599, 3_600, 3_723, 36_000]) {
    const text = formatDuration(seconds);
    assert.ok(text !== null);
    assert.equal(parseDuration(text), seconds);
  }
});

test("计算器：配速与完赛时间换算及边界", () => {
  const { paceSecondsPerKmFromTarget, finishSecondsFromPace } = calculators;

  assert.equal(paceSecondsPerKmFromTarget(10, 3_000), 300);
  assert.equal(paceSecondsPerKmFromTarget(5, 1_500), 300);
  assert.equal(paceSecondsPerKmFromTarget(42.195, 12_658.5), 300);
  assert.equal(finishSecondsFromPace(5, 300), 1_500);
  assert.equal(finishSecondsFromPace(10, 330), 3_300);

  // 0 距离 / 0 时间 / 负数 / NaN / Infinity
  assert.equal(paceSecondsPerKmFromTarget(0, 300), null);
  assert.equal(paceSecondsPerKmFromTarget(-5, 300), null);
  assert.equal(paceSecondsPerKmFromTarget(5, 0), null);
  assert.equal(paceSecondsPerKmFromTarget(5, -1), null);
  assert.equal(paceSecondsPerKmFromTarget(Number.NaN, 300), null);
  assert.equal(paceSecondsPerKmFromTarget(5, Number.POSITIVE_INFINITY), null);
  assert.equal(finishSecondsFromPace(0, 300), null);
  assert.equal(finishSecondsFromPace(-1, 300), null);
  assert.equal(finishSecondsFromPace(5, 0), null);
  assert.equal(finishSecondsFromPace(5, -300), null);
  assert.equal(finishSecondsFromPace(Number.NaN, 300), null);
  assert.equal(finishSecondsFromPace(5, Number.NaN), null);

  // 极大值导致溢出或舍入为 0 时返回 null
  assert.equal(paceSecondsPerKmFromTarget(1e-300, Number.MAX_VALUE), null);
  assert.equal(paceSecondsPerKmFromTarget(Number.MAX_VALUE, 1), null);
  assert.equal(finishSecondsFromPace(Number.MAX_VALUE, 300), null);
});

test("计算器：GAP 与 runMetrics 口径一致，非法输入返回 null", () => {
  const { gradeAdjustedPaceForGrade, minettiCostFactor } = calculators;

  assert.equal(minettiCostFactor(0), 1);
  assert.equal(gradeAdjustedPaceForGrade(360, 0), 360);
  // 与 runMetrics.gradeAdjustedPace 对同一组坡度比例完全一致（gradePercent/100）
  for (const gradePercent of [-30, -10, -5, 0, 3, 5, 10, 25, 60]) {
    assert.equal(
      gradeAdjustedPaceForGrade(360, gradePercent),
      gradeAdjustedPace(360, gradePercent / 100),
      `grade ${gradePercent}%`,
    );
  }
  const uphill = gradeAdjustedPaceForGrade(360, 10);
  const flat = gradeAdjustedPaceForGrade(360, 0);
  const downhill = gradeAdjustedPaceForGrade(360, -10);
  assert.ok(uphill !== null && flat !== null && downhill !== null);
  assert.ok(uphill < flat, "上坡 GAP 应更快（数值更小）");
  assert.ok(downhill > flat, "下坡 GAP 应更慢（数值更大）");
  // 超过 ±45% 被夹取，不再继续发散
  assert.equal(gradeAdjustedPaceForGrade(360, 100), gradeAdjustedPaceForGrade(360, 45));
  assert.equal(gradeAdjustedPaceForGrade(360, -100), gradeAdjustedPaceForGrade(360, -45));

  assert.equal(gradeAdjustedPaceForGrade(0, 5), null);
  assert.equal(gradeAdjustedPaceForGrade(-360, 5), null);
  assert.equal(gradeAdjustedPaceForGrade(Number.NaN, 5), null);
  assert.equal(gradeAdjustedPaceForGrade(360, Number.NaN), null);
  assert.equal(gradeAdjustedPaceForGrade(360, Number.POSITIVE_INFINITY), null);
  assert.equal(minettiCostFactor(Number.NaN), null);
});

test("计算器：最大心率公式、心率区间与边界", () => {
  const { estimateMaxHeartRate, heartRateZones, MAX_HEART_RATE_FORMULAS } = calculators;

  assert.deepEqual([...MAX_HEART_RATE_FORMULAS], ["classic", "tanaka"]);
  assert.equal(estimateMaxHeartRate(30), 190);
  assert.equal(estimateMaxHeartRate(30, "classic"), 190);
  assert.equal(estimateMaxHeartRate(30, "tanaka"), 187);
  assert.equal(estimateMaxHeartRate(40, "tanaka"), 180);
  assert.equal(estimateMaxHeartRate(10), 210);
  assert.equal(estimateMaxHeartRate(100), 120);
  assert.equal(estimateMaxHeartRate(30.4), 190);

  assert.equal(estimateMaxHeartRate(9), null);
  assert.equal(estimateMaxHeartRate(101), null);
  assert.equal(estimateMaxHeartRate(0), null);
  assert.equal(estimateMaxHeartRate(-20), null);
  assert.equal(estimateMaxHeartRate(Number.NaN), null);
  assert.equal(estimateMaxHeartRate(Number.POSITIVE_INFINITY), null);
  assert.equal(estimateMaxHeartRate(30, "unknown"), null);

  const zones = heartRateZones(200);
  assert.equal(zones.length, 5);
  assert.deepEqual(
    zones.map((z) => z.key),
    ["warmup", "fatBurn", "cardio", "anaerobic", "peak"],
  );
  assert.deepEqual(
    zones.map((z) => z.name),
    ["热身", "燃脂", "有氧", "无氧", "极限"],
  );
  // 区间连续覆盖且上下界闭区间：0–119, 120–139, 140–159, 160–179, 180–200
  assert.equal(zones[0].lowerBpm, 0);
  assert.equal(zones[0].upperBpm, 119);
  assert.equal(zones[1].lowerBpm, 120);
  assert.equal(zones[1].upperBpm, 139);
  assert.equal(zones[2].lowerBpm, 140);
  assert.equal(zones[3].upperBpm, 179);
  assert.equal(zones[4].lowerBpm, 180);
  assert.equal(zones[4].upperBpm, 200);
  for (let i = 0; i < zones.length; i += 1) {
    assert.ok(zones[i].purpose.length > 0);
    if (i > 0) assert.equal(zones[i].lowerBpm, zones[i - 1].upperBpm + 1);
  }
  assert.equal(heartRateZones(190)[4].upperBpm, 190);

  for (const bad of [0, -100, 99, 221, 1e9, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(heartRateZones(bad), [], `heartRateZones(${bad})`);
  }
});

test("计算器：周训练负荷速算与非法输入", () => {
  const { weeklyLoadFromSessions } = calculators;

  assert.equal(weeklyLoadFromSessions(null), null);
  assert.equal(weeklyLoadFromSessions(undefined), null);
  assert.equal(weeklyLoadFromSessions("bad"), null);
  assert.deepEqual(weeklyLoadFromSessions([]), {
    sessionCount: 0,
    totalMinutes: 0,
    load: 0,
    estimated: true,
  });

  const summary = weeklyLoadFromSessions([
    { durationMinutes: 30, intensityFactor: 1 },
    { durationMinutes: 40, intensityFactor: 1.5 },
    { durationMinutes: 20 }, // 缺省强度系数按 1
    { durationMinutes: 0, intensityFactor: 1 }, // 跳过
    { durationMinutes: -10, intensityFactor: 2 }, // 跳过
    { durationMinutes: Number.NaN, intensityFactor: 1 }, // 跳过
    { durationMinutes: 10, intensityFactor: 0 }, // 非法强度跳过
    { durationMinutes: 10, intensityFactor: Number.NaN }, // 跳过
    null,
  ]);
  assert.ok(summary !== null);
  assert.equal(summary.sessionCount, 3);
  assert.equal(summary.totalMinutes, 90);
  assert.equal(summary.load, 110); // 30 + 60 + 20
  assert.equal(summary.estimated, true);

  // 强度系数夹取到 0.1–3
  const clamped = weeklyLoadFromSessions([
    { durationMinutes: 10, intensityFactor: 99 },
    { durationMinutes: 10, intensityFactor: 0.001 },
  ]);
  assert.ok(clamped !== null);
  assert.equal(clamped.load, 31); // 10*3 + 10*0.1
  // 极大值溢出返回 null
  assert.equal(
    weeklyLoadFromSessions([{ durationMinutes: Number.MAX_VALUE, intensityFactor: 3 }]),
    null,
  );
});

// ---------------------------------------------------------------------------
// metronome.ts
// ---------------------------------------------------------------------------

test("节拍器：BPM 夹取、状态变更与拍号/重音", () => {
  const {
    clampBpm,
    createMetronomeState,
    startMetronome,
    stopMetronome,
    setMetronomeBpm,
    setMetronomeTimeSignature,
    setMetronomeAccent,
  } = metronome;

  assert.equal(clampBpm(30), 30);
  assert.equal(clampBpm(240), 240);
  assert.equal(clampBpm(20), 30);
  assert.equal(clampBpm(300), 240);
  assert.equal(clampBpm(172.34), 172.3);
  assert.equal(clampBpm(Number.NaN), null);
  assert.equal(clampBpm(Number.POSITIVE_INFINITY), null);
  assert.equal(clampBpm("120"), null);

  const created = createMetronomeState();
  assert.deepEqual(created, {
    bpm: 120,
    beatsPerBar: 4,
    accentFirst: true,
    running: false,
    startMs: 0,
  });

  const fallback = createMetronomeState({ bpm: Number.NaN, beatsPerBar: 5 });
  assert.equal(fallback.bpm, 120);
  assert.equal(fallback.beatsPerBar, 4);
  assert.equal(fallback.accentFirst, true);

  const custom = createMetronomeState({ bpm: 180, beatsPerBar: 3, accentFirst: false });
  assert.equal(custom.bpm, 180);
  assert.equal(custom.beatsPerBar, 3);
  assert.equal(custom.accentFirst, false);

  const started = startMetronome(created, 1_000);
  assert.equal(started.running, true);
  assert.equal(started.startMs, 1_000);
  assert.equal(startMetronome(started, 2_000), started); // 已在运行不重置
  assert.equal(startMetronome(created, Number.NaN), created);
  assert.equal(stopMetronome(started).running, false);

  const updated = setMetronomeBpm(created, 999);
  assert.equal(updated.bpm, 240);
  assert.equal(setMetronomeBpm(created, Number.NaN), created);
  // 运行中改 BPM 并传 nowMs 会重锚相位
  const rebased = setMetronomeBpm(started, 180, 5_000);
  assert.equal(rebased.bpm, 180);
  assert.equal(rebased.startMs, 5_000);
  // 运行中不传 nowMs 则保留原起点
  const keptAnchor = setMetronomeBpm(started, 180);
  assert.equal(keptAnchor.startMs, 1_000);

  assert.equal(setMetronomeTimeSignature(created, 3).beatsPerBar, 3);
  assert.equal(setMetronomeTimeSignature(created, 2), created);
  assert.equal(setMetronomeAccent(created, false).accentFirst, false);
  assert.equal(setMetronomeAccent(created, "no"), created);
});

test("节拍器：planBeats 半开窗口、拍号重音与边界", () => {
  const { createMetronomeState, startMetronome, planBeats } = metronome;

  const stopped = createMetronomeState({ bpm: 120 });
  assert.deepEqual(planBeats(stopped, 0, 5_000), []);

  const state = startMetronome(createMetronomeState({ bpm: 120 }), 1_000);
  // [1000, 2000)：1000、1500（2000 属于半开区间外）
  const first = planBeats(state, 1_000, 2_000);
  assert.deepEqual(first, [
    { atMs: 1_000, beatIndex: 0, beatInBar: 0, accent: true },
    { atMs: 1_500, beatIndex: 1, beatInBar: 1, accent: false },
  ]);

  const windowed = planBeats(state, 2_100, 3_600);
  assert.deepEqual(
    windowed.map((b) => [b.atMs, b.beatIndex, b.beatInBar, b.accent]),
    [
      [2_500, 3, 3, false],
      [3_000, 4, 0, true],
      [3_500, 5, 1, false],
    ],
  );

  // 窗口早于 startMs 时从第 0 拍开始
  const beforeStart = planBeats(state, 0, 1_600);
  assert.deepEqual(
    beforeStart.map((b) => b.atMs),
    [1_000, 1_500],
  );

  // 3/4 拍：每 3 拍一次重音
  const waltz = startMetronome(
    createMetronomeState({ bpm: 120, beatsPerBar: 3 }),
    0,
  );
  const waltzBeats = planBeats(waltz, 0, 2_000);
  assert.deepEqual(
    waltzBeats.map((b) => [b.atMs, b.beatInBar, b.accent]),
    [
      [0, 0, true],
      [500, 1, false],
      [1_000, 2, false],
      [1_500, 0, true],
    ],
  );

  // 关闭首拍重音：全都非重音
  const noAccent = startMetronome(
    createMetronomeState({ bpm: 120, accentFirst: false }),
    0,
  );
  assert.ok(planBeats(noAccent, 0, 2_000).every((b) => b.accent === false));

  // 非法窗口/参数
  assert.deepEqual(planBeats(state, 2_000, 2_000), []);
  assert.deepEqual(planBeats(state, 2_000, 1_000), []);
  assert.deepEqual(planBeats(state, Number.NaN, 2_000), []);
  assert.deepEqual(planBeats(state, 1_000, Number.POSITIVE_INFINITY), []);
  assert.deepEqual(planBeats({ ...state, bpm: Number.NaN }, 0, 2_000), []);
  assert.deepEqual(planBeats(null, 0, 2_000), []);
});

test("节拍器：长时间运行无累计漂移，超大窗口有条数上限", () => {
  const { createMetronomeState, startMetronome, planBeats, MAX_PLANNED_BEATS } = metronome;

  const bpm = 137;
  const state = startMetronome(createMetronomeState({ bpm }), 0);
  const hour = 3_600_000;
  const beats = planBeats(state, hour, hour + 1_000);
  assert.ok(beats.length >= 2);
  const exactIntervalMs = 60_000 / bpm;
  for (const beat of beats) {
    // 与理论位置比较，1 小时后误差仍小于 3ms（整数 µs 计算，无逐拍浮点累加）
    assert.ok(
      Math.abs(beat.atMs - beat.beatIndex * exactIntervalMs) < 3,
      `beat ${beat.beatIndex} at ${beat.atMs}`,
    );
  }
  // 相邻拍间隔稳定
  for (let i = 1; i < beats.length; i += 1) {
    const gap = beats[i].atMs - beats[i - 1].atMs;
    assert.ok(Math.abs(gap - exactIntervalMs) < 0.01);
  }

  // 相邻时间窗无缝衔接：不重不漏
  const a = planBeats(state, 10_000, 10_500);
  const b = planBeats(state, 10_500, 11_000);
  const combined = [...a, ...b];
  for (let i = 1; i < combined.length; i += 1) {
    assert.ok(combined[i].beatIndex > combined[i - 1].beatIndex);
    assert.ok(combined[i].atMs > combined[i - 1].atMs);
  }

  // 超长时间窗被安全截断
  const huge = planBeats(state, 0, 1_000_000_000);
  assert.equal(huge.length, MAX_PLANNED_BEATS);
});

test("节拍器：tapTempo 平滑限幅、停顿过滤与非法输入", () => {
  const { tapTempo } = metronome;

  assert.equal(tapTempo([0, 500, 1_000, 1_500]), 120);
  assert.equal(tapTempo([1_500, 0, 500, 1_000]), 120); // 乱序自动排序
  assert.equal(tapTempo([0, 400, 800, 1_200]), 150);
  assert.equal(tapTempo([0, 500, 1_000, 1_480, 2_000]), 120); // 平均间隔 500ms
  assert.equal(tapTempo([0, 0, 500, 1_000]), 120); // 重复时间戳忽略

  // 停顿（>3000ms）被过滤，只取正常间隔
  assert.equal(tapTempo([0, 500, 1_000, 5_000, 5_500, 6_000]), 120);
  // 少于 2 个有效点击 / 非法输入
  assert.equal(tapTempo([]), null);
  assert.equal(tapTempo([100]), null);
  assert.equal(tapTempo([0, 0, 0]), null);
  assert.equal(tapTempo([Number.NaN, Number.POSITIVE_INFINITY]), null);
  assert.equal(tapTempo(null), null);
  assert.equal(tapTempo("bad"), null);
  // 限幅到 [30, 240]
  assert.equal(tapTempo([0, 100, 200, 300]), 240);
  assert.equal(tapTempo([0, 5_000, 10_000]), 30);
  assert.equal(tapTempo([0, 3_000, 6_000]), 30);
});

test("节拍器：跑步步频与力量节奏预设", () => {
  const {
    RUNNING_CADENCE_PRESETS,
    STRENGTH_TEMPO_PRESETS,
    parseStrengthTempo,
    createMetronomeStateFromPreset,
    startMetronome,
    planBeats,
  } = metronome;

  assert.deepEqual(
    RUNNING_CADENCE_PRESETS.map((p) => p.bpm),
    [160, 170, 180, 190],
  );
  assert.ok(RUNNING_CADENCE_PRESETS.every((p) => p.kind === "running" && p.beatsPerBar === 4));

  const tempo202 = parseStrengthTempo("2-0-2");
  assert.ok(tempo202 !== null);
  assert.equal(tempo202.kind, "strength");
  assert.equal(tempo202.bpm, 60);
  assert.equal(tempo202.beatsPerBar, 4);
  assert.equal(tempo202.accentFirst, true);
  assert.equal(tempo202.eccentricSec, 2);
  assert.equal(tempo202.pauseSec, 0);
  assert.equal(tempo202.concentricSec, 2);
  assert.equal(tempo202.secondsPerRep, 4);
  assert.equal(tempo202.repsPerMinute, 15);

  const tempo313 = parseStrengthTempo(" 3-1-3 ");
  assert.ok(tempo313 !== null);
  assert.equal(tempo313.secondsPerRep, 7);
  assert.equal(tempo313.repsPerMinute, 8.6);

  for (const bad of ["", "abc", "2-0", "-1-0-2", "0-0-0", "2--2", "2-0-2-0", "61-0-1"]) {
    assert.equal(parseStrengthTempo(bad), null, `parseStrengthTempo(${JSON.stringify(bad)})`);
  }
  assert.equal(parseStrengthTempo(null), null);

  assert.deepEqual(
    STRENGTH_TEMPO_PRESETS.map((p) => p.tempo),
    ["2-0-2", "3-1-3"],
  );

  // 由预设创建状态并规划
  const fromPreset = createMetronomeStateFromPreset(RUNNING_CADENCE_PRESETS[2]);
  assert.equal(fromPreset.bpm, 180);
  assert.equal(fromPreset.running, false);
  const running = startMetronome(fromPreset, 0);
  const beats = planBeats(running, 0, 1_000);
  assert.equal(beats.length, 4); // 180 bpm => 333.33ms 一拍
  assert.equal(beats[0].accent, true);
  assert.equal(beats[1].accent, false);
});

// ---------------------------------------------------------------------------
// interval.ts
// ---------------------------------------------------------------------------

test("循环器：预设与计划校验", () => {
  const {
    createIntervalPlan,
    resolveIntervalPlan,
    createIntervalSession,
    warmupCircuitPlan,
    runningIntervalPlan,
    tabataPlan,
    restBetweenSetsPlan,
    INTERVAL_PRESETS,
  } = interval;

  const warmup = warmupCircuitPlan();
  const warmupSteps = resolveIntervalPlan(warmup);
  assert.ok(warmupSteps !== null);
  assert.equal(warmupSteps.length, 11); // 1 热身 + 5 × (work + rest)
  assert.equal(warmupSteps[0].type, "warmup");
  assert.equal(warmupSteps[0].durationSec, 300);
  assert.equal(warmupSteps[1].type, "work");
  assert.equal(warmupSteps[1].durationSec, 30);
  assert.equal(warmupSteps[1].round, 1);
  assert.equal(warmupSteps[1].rounds, 5);
  assert.equal(warmupSteps[10].type, "rest");
  assert.equal(warmupSteps[10].round, 5);
  const warmupTotal = warmupSteps.reduce((sum, s) => sum + s.durationSec, 0);
  assert.equal(warmupTotal, 600);

  const running = runningIntervalPlan();
  const runningSteps = resolveIntervalPlan(running);
  assert.ok(runningSteps !== null);
  assert.equal(runningSteps[0].type, "warmup");
  assert.equal(runningSteps[runningSteps.length - 1].type, "cooldown");
  assert.equal(runningSteps.filter((s) => s.type === "work").length, 6);

  const tabata = tabataPlan();
  const tabataSteps = resolveIntervalPlan(tabata);
  assert.ok(tabataSteps !== null);
  assert.equal(tabataSteps.length, 18); // 1 + 8×2 + 1
  assert.equal(tabataSteps.filter((s) => s.type === "work").length, 8);
  assert.equal(tabataSteps.filter((s) => s.type === "work")[0].durationSec, 20);
  assert.equal(tabataSteps.filter((s) => s.type === "rest")[0].durationSec, 10);
  assert.equal(tabataSteps.reduce((sum, s) => sum + s.durationSec, 0), 360);

  const rest = restBetweenSetsPlan({ seconds: 45, label: "组间" });
  const restSteps = resolveIntervalPlan(rest);
  assert.ok(restSteps !== null);
  assert.equal(restSteps.length, 1);
  assert.equal(restSteps[0].type, "rest");
  assert.equal(restSteps[0].durationSec, 45);
  assert.equal(restSteps[0].label, "组间");

  // 非法选项回退默认值
  const badOpts = restBetweenSetsPlan({ seconds: -5, rounds: 0, label: "  " });
  const badOptsSteps = resolveIntervalPlan(badOpts);
  assert.ok(badOptsSteps !== null);
  assert.equal(badOptsSteps[0].durationSec, 90);
  assert.equal(badOptsSteps[0].label, "组间休息");

  assert.equal(INTERVAL_PRESETS.length, 4);
  assert.deepEqual(
    INTERVAL_PRESETS.map((p) => p.id),
    ["warmup-circuit", "running-intervals", "tabata", "rest-between-sets"],
  );

  // 自定义计划与校验
  const custom = createIntervalPlan({
    name: "自定义",
    blocks: [{ repeat: 2, steps: [{ type: "work", durationSec: 30 }, { type: "rest", durationSec: 15 }] }],
  });
  assert.ok(custom !== null);
  assert.equal(resolveIntervalPlan(custom).length, 4);

  assert.equal(createIntervalPlan(null), null);
  assert.equal(createIntervalPlan({ blocks: [] }), null);
  assert.equal(
    createIntervalPlan({ blocks: [{ repeat: 0, steps: [{ type: "work", durationSec: 10 }] }] }),
    null,
  );
  assert.equal(
    createIntervalPlan({ blocks: [{ repeat: 1, steps: [{ type: "work", durationSec: 0 }] }] }),
    null,
  );
  assert.equal(
    createIntervalPlan({ blocks: [{ repeat: 1, steps: [{ type: "work", durationSec: Number.NaN }] }] }),
    null,
  );
  assert.equal(
    createIntervalPlan({ blocks: [{ repeat: 1, steps: [{ type: "sprint", durationSec: 10 }] }] }),
    null,
  );
  assert.equal(
    createIntervalPlan({ blocks: [{ repeat: 1_000, steps: [{ type: "work", durationSec: 10 }, { type: "rest", durationSec: 10 }] }] }),
    null,
  );
  assert.equal(createIntervalSession({ id: "x", name: "x", blocks: [] }), null);
});

test("循环器：倒计时、步骤切换与 tick 事件去重", () => {
  const { createIntervalPlan, createIntervalSession, start, tick, currentStep, remainingSeconds } =
    interval;

  const plan = createIntervalPlan({
    id: "test",
    name: "测试",
    blocks: [
      { repeat: 1, steps: [{ type: "warmup", durationSec: 5, label: "热身" }] },
      {
        repeat: 2,
        steps: [
          { type: "work", durationSec: 10 },
          { type: "rest", durationSec: 4 },
        ],
      },
    ],
  });
  assert.ok(plan !== null);
  const idle = createIntervalSession(plan);
  assert.ok(idle !== null);
  assert.equal(idle.status, "idle");
  assert.equal(currentStep(idle).type, "warmup");
  assert.equal(currentStep(idle).remainingSec, 5);
  assert.deepEqual(interval.roundProgress(idle), { round: 1, rounds: 1 });

  let session = start(idle, 0);
  assert.equal(session.status, "running");

  // t=1000：无事件
  let result = tick(session, 1_000);
  assert.deepEqual(result.events, []);
  session = result.session;
  assert.equal(remainingSeconds(session, 1_000), 4);

  // 剩余 3 秒：t=2000 触发 Countdown3(3)
  result = tick(session, 2_000);
  session = result.session;
  assert.deepEqual(result.events, [
    { type: "Countdown3", atMs: 2_000, stepIndex: 0, secondsLeft: 3 },
  ]);
  // 同一时刻重复 tick 不重复触发
  result = tick(session, 2_000);
  assert.deepEqual(result.events, []);

  // t=3000 / t=4000 分别触发 2 秒、1 秒倒计时
  result = tick(session, 3_000);
  session = result.session;
  assert.deepEqual(result.events, [
    { type: "Countdown3", atMs: 3_000, stepIndex: 0, secondsLeft: 2 },
  ]);
  result = tick(session, 4_000);
  session = result.session;
  assert.deepEqual(result.events, [
    { type: "Countdown3", atMs: 4_000, stepIndex: 0, secondsLeft: 1 },
  ]);

  // t=5000：热身结束切换到 work（round 1/2）
  result = tick(session, 5_000);
  session = result.session;
  assert.equal(session.stepIndex, 1);
  assert.equal(session.stepElapsedMs, 0);
  assert.deepEqual(result.events, [
    {
      type: "StepChanged",
      atMs: 5_000,
      stepIndex: 1,
      stepType: "work",
      label: "训练",
      round: 1,
      rounds: 2,
    },
  ]);
  assert.deepEqual(interval.roundProgress(session, 5_000), { round: 1, rounds: 2 });
  assert.equal(currentStep(session, 5_000).type, "work");
  assert.equal(remainingSeconds(session, 5_000), 10);

  // work 最后 3 秒倒计时
  result = tick(session, 12_000); // work 从 5000 到 15000（10s），t=12000 已过 7s -> 剩余 3s
  session = result.session;
  assert.deepEqual(
    result.events.map((e) => [e.type, e.secondsLeft]),
    [["Countdown3", 3]],
  );
});

test("循环器：暂停不计时、恢复保持进度、跳过与多步推进", () => {
  const { createIntervalPlan, createIntervalSession, start, pause, resume, skip, tick, currentStep, remainingSeconds, totalProgress } =
    interval;

  const plan = createIntervalPlan({
    id: "life",
    name: "生命周期",
    blocks: [
      { repeat: 1, steps: [{ type: "warmup", durationSec: 5, label: "热身" }] },
      {
        repeat: 1,
        steps: [
          { type: "work", durationSec: 10, label: "训练" },
          { type: "cooldown", durationSec: 5, label: "放松" },
        ],
      },
    ],
  });
  assert.ok(plan !== null);
  let session = createIntervalSession(plan, 0);
  session = start(session, 0);
  session = tick(session, 1_000).session;

  // 暂停在 t=2000，随后 10 秒暂停期不推进
  session = pause(session, 2_000);
  assert.equal(session.status, "paused");
  assert.equal(session.stepElapsedMs, 2_000);
  assert.equal(remainingSeconds(session, 12_000), 3);
  const pausedTick = tick(session, 12_000);
  assert.equal(pausedTick.events.length, 0);
  assert.equal(pausedTick.session.stepElapsedMs, 2_000);

  // 恢复于 t=20000：再跑 3 秒（活动时间满 5 秒）才切换到 work
  session = resume(session, 20_000);
  assert.equal(session.status, "running");
  let result = tick(session, 22_000);
  session = result.session;
  // 暂停前已触发 3 秒倒计时；恢复后跨过剩余 2 秒、1 秒阈值时在精确墙钟时刻补发
  assert.deepEqual(result.events, [
    { type: "Countdown3", atMs: 21_000, stepIndex: 0, secondsLeft: 2 },
    { type: "Countdown3", atMs: 22_000, stepIndex: 0, secondsLeft: 1 },
  ]);
  assert.equal(session.stepIndex, 0);
  assert.equal(session.stepElapsedMs, 4_000);
  // t=25000 时活动时间已过 5 秒：边界在墙钟 23000（20000+3000）触发
  result = tick(session, 25_000);
  session = result.session;
  assert.equal(session.stepIndex, 1);
  assert.equal(session.stepElapsedMs, 2_000);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].type, "StepChanged");
  assert.equal(result.events[0].atMs, 23_000);
  assert.equal(result.events[0].stepType, "work");

  const total = totalProgress(session, 25_000);
  assert.ok(total !== null);
  // 活动总计 7 秒（5 秒热身 + work 2 秒），总长 20 秒
  assert.equal(total.elapsedSec, 7);
  assert.equal(total.totalSec, 20);
  assert.equal(total.remainingSec, 13);
  assert.equal(total.percent, 35);

  // 跳过 work -> cooldown；再跳过最后一步 -> finished
  session = skip(session, 26_000);
  assert.equal(session.stepIndex, 2);
  assert.equal(session.stepElapsedMs, 0);
  assert.equal(session.status, "running");
  assert.equal(currentStep(session, 26_000).type, "cooldown");

  session = skip(session, 27_000);
  assert.equal(session.status, "finished");
  assert.equal(session.stepIndex, 2);
  assert.equal(remainingSeconds(session, 30_000), 0);
  const done = totalProgress(session, 30_000);
  assert.ok(done !== null);
  assert.equal(done.percent, 100);
  assert.equal(done.remainingSec, 0);
  assert.equal(done.status, "finished");
  assert.deepEqual(tick(session, 40_000).events, []);
  assert.equal(skip(session, 40_000), session);

  // 暂停时跳过保持 paused
  const pausedAgain = pause(start(createIntervalSession(plan), 0), 1_000);
  const skippedPaused = skip(pausedAgain, 2_000);
  assert.equal(skippedPaused.status, "paused");
  assert.equal(skippedPaused.stepIndex, 1);
  assert.equal(skippedPaused.stepElapsedMs, 0);
});

test("循环器：时间倒退、非法输入与一次 tick 跨多步", () => {
  const { createIntervalPlan, createIntervalSession, start, pause, resume, skip, tick, currentStep, totalProgress } =
    interval;

  const plan = createIntervalPlan({
    id: "short",
    name: "短计划",
    blocks: [
      {
        repeat: 1,
        steps: [
          { type: "warmup", durationSec: 3 },
          { type: "work", durationSec: 3 },
          { type: "cooldown", durationSec: 3 },
        ],
      },
    ],
  });
  assert.ok(plan !== null);
  const idle = createIntervalSession(plan, 0);
  assert.ok(idle !== null);

  // 非法时间与非法会话
  assert.equal(start(idle, Number.NaN), idle);
  assert.equal(pause(idle, 1_000), idle);
  assert.equal(resume(idle, 1_000), idle);
  assert.equal(skip(idle, 1_000), idle);
  assert.deepEqual(tick(idle, Number.NaN).events, []);

  let session = start(idle, 1_000);
  let result = tick(session, 2_000);
  session = result.session;
  assert.equal(session.stepElapsedMs, 1_000);

  // 时间倒退：不扣时间、不回退步骤，仅把锚点调整到现在
  result = tick(session, 1_500);
  assert.deepEqual(result.events, []);
  assert.equal(result.session.anchorMs, 1_500);
  assert.equal(result.session.stepElapsedMs, 1_000);
  assert.equal(result.session.stepIndex, 0);
  session = result.session;

  // 之后继续正常推进
  result = tick(session, 2_500);
  session = result.session;
  assert.equal(session.stepElapsedMs, 2_000);

  // 一次 tick 跨 2 步：锚点 t=2500、stepElapsed=2000，跳到 t=7000：
  // step0 在 3500 结束，step1 在 6500 结束，step2 已进行 500ms。
  result = tick(session, 7_000);
  session = result.session;
  assert.equal(session.stepIndex, 2);
  assert.equal(session.stepElapsedMs, 500);
  assert.deepEqual(
    result.events.map((e) => [e.type, e.atMs, e.stepIndex]),
    [
      ["StepChanged", 3_500, 1],
      ["StepChanged", 6_500, 2],
    ],
  );

  // 直接跳到一个完整计划的末尾之后 -> 自动完成
  const fresh = start(createIntervalSession(plan, 0), 0);
  result = tick(fresh, 20_000);
  assert.equal(result.session.status, "finished");
  assert.deepEqual(
    result.events.map((e) => [e.type, e.atMs]),
    [
      ["StepChanged", 3_000],
      ["StepChanged", 6_000],
      ["Finished", 9_000],
    ],
  );
  // 时间戳事件均按顺序
  for (let i = 1; i < result.events.length; i += 1) {
    assert.ok(result.events[i].atMs >= result.events[i - 1].atMs);
  }
});

// ---------------------------------------------------------------------------
// alerts.ts
// ---------------------------------------------------------------------------

test("提醒：冷却判断 shouldFire / shouldFireFor", () => {
  const { shouldFire, shouldFireFor } = alerts;

  assert.equal(shouldFire(undefined, 1_000, 500), true);
  assert.equal(shouldFire(null, 1_000, 500), true);
  assert.equal(shouldFire(Number.NaN, 1_000, 500), true);
  assert.equal(shouldFire(1_000, 1_000, 500), false);
  assert.equal(shouldFire(1_000, 1_499, 500), false);
  assert.equal(shouldFire(1_000, 1_500, 500), true);
  assert.equal(shouldFire(1_000, 2_000, 0), true);
  // 时钟倒退不允许触发
  assert.equal(shouldFire(2_000, 1_000, 500), false);
  // 非法 now / 冷却
  assert.equal(shouldFire(1_000, Number.NaN, 500), false);
  assert.equal(shouldFire(1_000, Number.POSITIVE_INFINITY, 500), false);
  assert.equal(shouldFire(1_000, 2_000, Number.NaN), true);
  assert.equal(shouldFire(1_000, 2_000, -100), true);

  assert.equal(shouldFireFor("pace", { pace: 1_000 }, 1_200, 500), false);
  assert.equal(shouldFireFor("pace", { pace: 1_000 }, 1_600, 500), true);
  assert.equal(shouldFireFor("other", { pace: 1_000 }, 1_200, 500), true);
  assert.equal(shouldFireFor("pace", null, 1_200, 500), true);
});

test("提醒：设置归一化与总开关/分项开关", () => {
  const { normalizeAlertSettings, DEFAULT_ALERT_SETTINGS, buildRunAlerts } = alerts;

  assert.deepEqual(normalizeAlertSettings(undefined), DEFAULT_ALERT_SETTINGS);
  assert.deepEqual(normalizeAlertSettings(null), DEFAULT_ALERT_SETTINGS);
  const custom = normalizeAlertSettings({
    enabled: false,
    volume: 5,
    kmSplit: false,
    pace: false,
    heartRate: false,
    autoPause: false,
    cadence: false,
  });
  assert.equal(custom.enabled, false);
  assert.equal(custom.volume, 1);
  assert.equal(custom.kmSplit, false);
  assert.equal(normalizeAlertSettings({ volume: -3 }).volume, 0);
  assert.equal(normalizeAlertSettings({ volume: Number.NaN }).volume, DEFAULT_ALERT_SETTINGS.volume);
  assert.equal(normalizeAlertSettings({ pace: "yes" }).pace, true);

  const triggerInput = {
    nowMs: 100_000,
    distanceM: 2_500,
    lastAnnouncedKm: 0,
    paceSPerKm: 360,
    targetPaceSPerKm: { minSPerKm: 300, maxSPerKm: 330 },
    bpm: 190,
    targetHeartRateBpm: { minBpm: 130, maxBpm: 170 },
    autoPaused: true,
    previousAutoPaused: false,
    cadenceSpm: 150,
    targetCadenceSpm: { minSpm: 170, maxSpm: 190 },
  };

  // 总开关关闭：全不触发，冷却表不更新
  const off = buildRunAlerts({
    ...triggerInput,
    settings: { enabled: false },
    cooldowns: { pace: 1 },
  });
  assert.deepEqual(off.alerts, []);
  assert.deepEqual(off.cooldowns, { pace: 1 });

  // 仅开启每公里：只触发 kmSplit
  const onlyKm = buildRunAlerts({
    ...triggerInput,
    settings: { pace: false, heartRate: false, autoPause: false, cadence: false },
  });
  assert.deepEqual(
    onlyKm.alerts.map((a) => a.kind),
    ["kmSplit"],
  );
  // 仅开启步频
  const onlyCadence = buildRunAlerts({
    ...triggerInput,
    settings: { kmSplit: false, pace: false, heartRate: false, autoPause: false },
  });
  assert.deepEqual(
    onlyCadence.alerts.map((a) => a.kind),
    ["cadence"],
  );
});

test("提醒：每公里播报、配速/心率/步频/自动暂停事件与冷却", () => {
  const { buildRunAlerts, ALERT_COOLDOWNS_MS } = alerts;

  // 每公里：distanceM 1500 => 第 1 公里；边界 999 不触发
  assert.deepEqual(
    buildRunAlerts({ nowMs: 10_000, distanceM: 999, lastAnnouncedKm: 0 }).alerts,
    [],
  );
  const km = buildRunAlerts({
    nowMs: 10_000,
    distanceM: 1_500,
    lastAnnouncedKm: 0,
    paceSPerKm: 330,
    settings: { volume: 0.6 },
  });
  assert.equal(km.alerts.length, 1);
  assert.equal(km.alerts[0].kind, "kmSplit");
  assert.equal(km.alerts[0].priority, "normal");
  assert.equal(km.alerts[0].volume, 0.6);
  assert.match(km.alerts[0].text, /第 1 公里完成/);
  assert.match(km.alerts[0].text, /5'30"\/公里/);
  assert.equal(km.cooldowns.kmSplit, 10_000);
  // 同一公里再次调用被冷却拦截
  assert.deepEqual(
    buildRunAlerts({
      nowMs: 15_000,
      distanceM: 1_600,
      lastAnnouncedKm: 0,
      cooldowns: km.cooldowns,
    }).alerts,
    [],
  );
  // 已播报过的公里数不重复
  assert.deepEqual(
    buildRunAlerts({
      nowMs: 200_000,
      distanceM: 1_600,
      lastAnnouncedKm: 1,
    }).alerts,
    [],
  );
  // 已完成公里可显式传入，小数向下取整
  const km2 = buildRunAlerts({
    nowMs: 200_000,
    completedKm: 2.9,
    lastAnnouncedKm: 1,
  });
  assert.equal(km2.alerts.length, 1);
  assert.match(km2.alerts[0].text, /第 2 公里完成/);
  assert.equal(km2.alerts[0].text.includes("配速"), false);

  // 配速：闭区间边界不提醒，偏快 high / 偏慢 normal，冷却 30s
  const paceTarget = { minSPerKm: 300, maxSPerKm: 330 };
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1_000, paceSPerKm: 300, targetPaceSPerKm: paceTarget }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1_000, paceSPerKm: 330, targetPaceSPerKm: paceTarget }).alerts,
    [],
  );
  const fast = buildRunAlerts({ nowMs: 1_000, paceSPerKm: 299, targetPaceSPerKm: paceTarget });
  assert.equal(fast.alerts.length, 1);
  assert.equal(fast.alerts[0].kind, "pace");
  assert.equal(fast.alerts[0].priority, "high");
  assert.match(fast.alerts[0].text, /配速偏快/);
  assert.match(fast.alerts[0].text, /目标 5'00"–5'30"\/公里/);
  const slow = buildRunAlerts({ nowMs: 1_000, paceSPerKm: 331, targetPaceSPerKm: paceTarget });
  assert.equal(slow.alerts.length, 1);
  assert.equal(slow.alerts[0].priority, "normal");
  assert.match(slow.alerts[0].text, /配速偏慢/);
  // 冷却内不重复，冷却满 30s 后可再次触发
  assert.deepEqual(
    buildRunAlerts({
      nowMs: 1_000 + ALERT_COOLDOWNS_MS.pace - 1,
      paceSPerKm: 360,
      targetPaceSPerKm: paceTarget,
      cooldowns: slow.cooldowns,
    }).alerts,
    [],
  );
  const afterCooldown = buildRunAlerts({
    nowMs: 1_000 + ALERT_COOLDOWNS_MS.pace,
    paceSPerKm: 360,
    targetPaceSPerKm: paceTarget,
    cooldowns: slow.cooldowns,
  });
  assert.equal(afterCooldown.alerts.length, 1);
  // 非法区间/数值不触发
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, paceSPerKm: 200, targetPaceSPerKm: { minSPerKm: 400, maxSPerKm: 300 } }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, paceSPerKm: 0, targetPaceSPerKm: paceTarget }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, paceSPerKm: Number.NaN, targetPaceSPerKm: paceTarget }).alerts,
    [],
  );

  // 心率：边界闭区间，超高 high / 偏低 normal
  const hrTarget = { minBpm: 140, maxBpm: 170 };
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, bpm: 140, targetHeartRateBpm: hrTarget }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, bpm: 170, targetHeartRateBpm: hrTarget }).alerts,
    [],
  );
  const hrHigh = buildRunAlerts({ nowMs: 1_000, bpm: 171, targetHeartRateBpm: hrTarget });
  assert.equal(hrHigh.alerts.length, 1);
  assert.equal(hrHigh.alerts[0].priority, "high");
  assert.match(hrHigh.alerts[0].text, /心率偏高：当前 171，上限 170/);
  const hrLow = buildRunAlerts({ nowMs: 1_000, bpm: 139, targetHeartRateBpm: hrTarget });
  assert.equal(hrLow.alerts.length, 1);
  assert.equal(hrLow.alerts[0].priority, "normal");
  assert.match(hrLow.alerts[0].text, /心率偏低：当前 139，目标下限 140/);
  assert.deepEqual(
    buildRunAlerts({
      nowMs: 2_000,
      bpm: 180,
      targetHeartRateBpm: hrTarget,
      cooldowns: hrHigh.cooldowns,
    }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, bpm: Number.NaN, targetHeartRateBpm: hrTarget }).alerts,
    [],
  );

  // 自动暂停/恢复：仅在状态跃迁时提示
  const paused = buildRunAlerts({ nowMs: 5_000, previousAutoPaused: false, autoPaused: true });
  assert.equal(paused.alerts.length, 1);
  assert.equal(paused.alerts[0].kind, "autoPause");
  assert.equal(paused.alerts[0].priority, "normal");
  assert.equal(paused.alerts[0].text, "已自动暂停");
  const resumed = buildRunAlerts({ nowMs: 5_000, previousAutoPaused: true, autoPaused: false });
  assert.equal(resumed.alerts.length, 1);
  assert.equal(resumed.alerts[0].kind, "autoResume");
  assert.equal(resumed.alerts[0].priority, "low");
  assert.match(resumed.alerts[0].text, /已恢复记录/);
  assert.deepEqual(
    buildRunAlerts({ nowMs: 5_000, previousAutoPaused: true, autoPaused: true }).alerts,
    [],
  );
  assert.deepEqual(buildRunAlerts({ nowMs: 5_000, autoPaused: true }).alerts, []);

  // 步频：闭区间边界不提醒，越界 low，冷却 45s
  const cadenceTarget = { minSpm: 170, maxSpm: 190 };
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, cadenceSpm: 170, targetCadenceSpm: cadenceTarget }).alerts,
    [],
  );
  assert.deepEqual(
    buildRunAlerts({ nowMs: 1, cadenceSpm: 190, targetCadenceSpm: cadenceTarget }).alerts,
    [],
  );
  const cadenceLow = buildRunAlerts({
    nowMs: 1_000,
    cadenceSpm: 169,
    targetCadenceSpm: cadenceTarget,
  });
  assert.equal(cadenceLow.alerts.length, 1);
  assert.equal(cadenceLow.alerts[0].priority, "low");
  assert.match(cadenceLow.alerts[0].text, /步频偏低：当前 169，目标 170–190 步\/分/);
  const cadenceHigh = buildRunAlerts({
    nowMs: 1_000,
    cadenceSpm: 191,
    targetCadenceSpm: cadenceTarget,
  });
  assert.match(cadenceHigh.alerts[0].text, /步频偏快：当前 191/);
  assert.deepEqual(
    buildRunAlerts({
      nowMs: 1_000 + ALERT_COOLDOWNS_MS.cadence - 1,
      cadenceSpm: 150,
      targetCadenceSpm: cadenceTarget,
      cooldowns: cadenceLow.cooldowns,
    }).alerts,
    [],
  );
});

test("提醒：多事件按优先级排序并分别记录冷却", () => {
  const { buildRunAlerts } = alerts;
  const input = {
    nowMs: 50_000,
    distanceM: 3_200,
    lastAnnouncedKm: 2,
    paceSPerKm: 360,
    targetPaceSPerKm: { minSPerKm: 300, maxSPerKm: 330 },
    bpm: 190,
    targetHeartRateBpm: { minBpm: 130, maxBpm: 170 },
    autoPaused: true,
    previousAutoPaused: false,
    cadenceSpm: 150,
    targetCadenceSpm: { minSpm: 170, maxSpm: 190 },
    settings: { volume: 0.5 },
  };
  const result = buildRunAlerts(input);
  const kinds = result.alerts.map((a) => a.kind);
  assert.ok(kinds.includes("heartRate"));
  assert.ok(kinds.includes("pace"));
  assert.ok(kinds.includes("kmSplit"));
  assert.ok(kinds.includes("autoPause"));
  assert.ok(kinds.includes("cadence"));
  assert.equal(result.alerts.length, 5);
  // 优先级单调：high → normal → low
  const order = { high: 0, normal: 1, low: 2 };
  for (let i = 1; i < result.alerts.length; i += 1) {
    assert.ok(order[result.alerts[i - 1].priority] <= order[result.alerts[i].priority]);
  }
  assert.equal(result.alerts[0].priority, "high");
  assert.equal(result.alerts[result.alerts.length - 1].priority, "low");
  assert.ok(result.alerts.every((a) => a.volume === 0.5 && a.atMs === 50_000));
  for (const key of ["kmSplit", "pace", "heartRate", "autoPause", "cadence"]) {
    assert.equal(result.cooldowns[key], 50_000);
  }
  // 原冷却表不被原地修改（复制后更新）
  assert.deepEqual(input.cooldowns, undefined);

  // 立刻再次调用：全部在冷却中
  const again = buildRunAlerts({ ...input, cooldowns: result.cooldowns });
  assert.deepEqual(again.alerts, []);

  // 非法 nowMs 返回空结果
  const invalid = buildRunAlerts({ ...input, nowMs: Number.NaN });
  assert.deepEqual(invalid.alerts, []);
});

test("提醒目标解析：配速 ±15s、心率/步频区间与非法输入", () => {
  const { parsePaceTarget, parseHeartRateTarget, parseCadenceTarget } = alerts;
  assert.deepEqual(parsePaceTarget("5:30"), { minSPerKm: 315, maxSPerKm: 345 });
  assert.deepEqual(parsePaceTarget(" 4:00 ", 10), { minSPerKm: 230, maxSPerKm: 250 });
  assert.equal(parsePaceTarget(""), null);
  assert.equal(parsePaceTarget("5.5"), null);
  assert.equal(parsePaceTarget("0:30"), null);
  assert.equal(parsePaceTarget("5:60"), null);

  assert.deepEqual(parseHeartRateTarget("140-160"), { minBpm: 140, maxBpm: 160 });
  assert.deepEqual(parseHeartRateTarget("165 - 135"), { minBpm: 135, maxBpm: 165 });
  assert.equal(parseHeartRateTarget("40-160"), null);
  assert.equal(parseHeartRateTarget("150"), null);

  assert.deepEqual(parseCadenceTarget("170-190"), { minSpm: 170, maxSpm: 190 });
  assert.deepEqual(parseCadenceTarget("190~170"), { minSpm: 170, maxSpm: 190 });
  assert.equal(parseCadenceTarget("80-120"), null);
});

test("循环器：buildIntervalCues 生成绝对时间的步骤切换与倒计时（跳过已触发倒计时）", () => {
  const plan = interval.tabataPlan();
  const base = 1_700_000_000_000;
  const session = interval.start(interval.createIntervalSession(plan, base), base);
  const cues = interval.buildIntervalCues(session, base);
  assert.ok(cues.length > 10);
  // 第一步倒计时在 57s，热身结束后的步骤切换在 60s。
  const first = cues.find((cue) => cue.kind !== "countdown");
  assert.ok(first !== undefined);
  assert.equal(first?.atMs, base + 60_000);
  assert.equal(first?.kind, "accent");
  const firstCountdown = cues.find((cue) => cue.kind === "countdown");
  assert.ok(firstCountdown !== undefined);
  assert.equal(firstCountdown?.atMs, base + 57_000);
  // 所有时间单调非降且在 [base, 结束] 内。
  for (let i = 1; i < cues.length; i += 1) {
    assert.ok(cues[i].atMs >= cues[i - 1].atMs);
  }
  const totalSec = interval.totalProgress(session, base).totalSec;
  const totalMs = totalSec * 1_000;
  assert.ok(cues.every((cue) => cue.atMs <= base + totalMs + 1_000));
  // 暂停状态不生成提示。
  const paused = interval.pause(session, base + 10_000);
  assert.deepEqual(interval.buildIntervalCues(paused, base + 10_000), []);
  // 倒计时位图已触发 3 秒后，不再生成该阈值。
  const ticked = interval.tick(session, base + 57_000);
  const remainingCues = interval.buildIntervalCues(ticked.session, base + 57_000);
  assert.ok(
    remainingCues.every(
      (cue) => !(cue.kind === "countdown" && cue.atMs === base + 57_000),
    ),
  );
  // 非法输入不抛异常。
  assert.deepEqual(interval.buildIntervalCues(session, Number.NaN), []);
});
