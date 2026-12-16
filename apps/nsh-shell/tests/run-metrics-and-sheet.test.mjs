// 跑步专业指标与多档位抽屉物理的纯逻辑单测。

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
  computeRunMetrics,
  estimateLiveKcal,
  formatCadence,
  formatGrade,
  formatSpeed,
  formatStride,
  gradeAdjustedPace,
  metersPerBeat,
  placementLabel,
  speedKmhFromPace,
} = await import("../src/lib/runMetrics.ts");

const {
  applyRubberband,
  computeSheetGeometry,
  nextDetent,
  resolveSnapDetent,
} = await import("../src/lib/runSheet.ts");

const { demoRunTrack } = await import("../src/lib/runSession.ts");

test("速度、等强配速 GAP 与有氧效率换算准确", () => {
  assert.equal(formatSpeed(speedKmhFromPace(300)), "12.0");
  assert.equal(formatSpeed(speedKmhFromPace(null)), "—");

  // 平地 GAP 等于原配速；上坡（+10%）GAP 数值更小（等效更快）
  assert.equal(gradeAdjustedPace(360, 0), 360);
  const uphillGap = gradeAdjustedPace(360, 0.1);
  assert.ok(uphillGap !== null && uphillGap < 300);

  // 有氧效率：5'00"/km (= 200 m/min) @ 160 bpm => 1.25 m/beat
  const eff = metersPerBeat(300, 160);
  assert.ok(eff !== null && Math.abs(eff - 1.25) < 0.01);
  assert.equal(metersPerBeat(300, null), null);

  assert.equal(formatGrade(0.045), "+4.5%");
  assert.equal(formatGrade(-0.023), "-2.3%");
  assert.equal(formatGrade(null), "—");
});

test("实时专业指标：无海拔不造数，有轨迹产出爬升、分段与曲线", () => {
  const flatPoints = [
    { tMs: 0, lat: 31.23, lon: 121.47 },
    { tMs: 10_000, lat: 31.2305, lon: 121.47 },
  ];
  // 实时定位精度：优先展示最新快照（即使还没有入账轨迹点），缺省退回最新点。
  const liveOnly = computeRunMetrics({
    points: flatPoints,
    distanceM: 0,
    elapsedMs: 5_000,
    paceSPerKm: null,
    goal: { kind: "open" },
    summary: null,
    liveBpm: null,
    liveAccuracyM: 70.6,
  });
  assert.equal(liveOnly.accuracyM, 71);
  const pointFallback = computeRunMetrics({
    points: [{ tMs: 0, lat: 31.23, lon: 121.47, accM: 5.4 }],
    distanceM: 0,
    elapsedMs: 5_000,
    paceSPerKm: null,
    goal: { kind: "open" },
    summary: null,
    liveBpm: null,
  });
  assert.equal(pointFallback.accuracyM, 5);
  const noAlt = computeRunMetrics({
    points: flatPoints,
    distanceM: 55,
    elapsedMs: 10_000,
    paceSPerKm: 360,
    goal: { kind: "distance", km: 5 },
    summary: null,
    liveBpm: null,
  });
  assert.equal(noAlt.elevation.currentM, null);
  assert.equal(noAlt.elevation.gainM, null);
  assert.equal(noAlt.gapSPerKm, null);
  assert.equal(noAlt.metersPerBeat, null);
  assert.ok(noAlt.goalProjection?.remainingLabel.includes("剩余"));
  assert.ok(noAlt.goalProjection?.projectedLabel?.includes("预计完赛"));

  // 使用 10 分钟演示轨迹（含海拔与爬升）
  const track = demoRunTrack(600);
  const rich = computeRunMetrics({
    points: track,
    distanceM: 1_680,
    elapsedMs: 600_000,
    paceSPerKm: 357,
    goal: { kind: "time", minutes: 30 },
    summary: null,
    liveBpm: 152,
  });
  assert.ok(rich.elevation.currentM !== null);
  assert.ok(rich.elevation.gainM !== null && rich.elevation.gainM > 0);
  assert.ok(rich.liveSplits.length >= 1);
  assert.ok(rich.currentKm !== null && rich.currentKm.kmIndex === rich.liveSplits.length + 1);
  assert.ok(rich.charts.paces.length >= 4);
  assert.ok(rich.charts.altitudes.length >= 4);
  assert.ok(rich.kcal !== null && rich.kcal > 50);
  assert.ok(rich.metersPerBeat !== null && rich.metersPerBeat > 0.5);
  assert.ok(estimateLiveKcal(1000, 360_000, 10) !== null);
});

test("多档抽屉几何、橡皮筋阻尼与动量吸附", () => {
  const geom = computeSheetGeometry(844);
  assert.equal(geom.offsets.expanded, 0);
  assert.ok(geom.offsets.medium > geom.offsets.expanded);
  assert.ok(geom.offsets.peek > geom.offsets.medium);

  // 越过上界（< 0）时橡皮筋阻尼减小位移幅度
  const overTop = applyRubberband(-100, geom.offsets.expanded, geom.offsets.peek, geom.sheetHeight);
  assert.ok(overTop < 0 && overTop > -100);

  // 越过下界（> peek）时同理
  const overBot = applyRubberband(
    geom.offsets.peek + 100,
    geom.offsets.expanded,
    geom.offsets.peek,
    geom.sheetHeight,
  );
  assert.ok(overBot > geom.offsets.peek && overBot < geom.offsets.peek + 100);

  // 在 medium 向上猛甩（负速度）→ 吸附 expanded；向下猛甩（正速度）→ 吸附 peek
  assert.equal(resolveSnapDetent(geom.offsets.medium, -1.2, geom.offsets), "expanded");
  assert.equal(resolveSnapDetent(geom.offsets.medium, 1.2, geom.offsets), "peek");
  // 静止松手 → 停在最近档位
  assert.equal(resolveSnapDetent(geom.offsets.medium + 4, 0, geom.offsets), "medium");

  // 松手时已更靠近 peek，即使还残留一点向上（负）速度（< 甩动阈值），
  // 也必须按最终位置吸附到 peek，不能被残余速度投影到 medium。
  const nearPeek = geom.offsets.medium + (geom.offsets.peek - geom.offsets.medium) * 0.62;
  assert.equal(resolveSnapDetent(nearPeek, -0.2, geom.offsets), "peek");
  assert.equal(resolveSnapDetent(nearPeek, 0, geom.offsets), "peek");
  // 明确向上猛甩（|v| ≥ 阈值且方向向上）才允许覆盖为更展开的 medium。
  assert.equal(resolveSnapDetent(nearPeek, -0.5, geom.offsets), "medium");
  // 方向相反的小幅速度不改变最近档位。
  assert.equal(resolveSnapDetent(nearPeek, 0.2, geom.offsets), "peek");
  // 超过阈值但速度方向指向的档位之外没有更近档位时保持最近档位。
  assert.equal(resolveSnapDetent(geom.offsets.peek - 2, -0.3, geom.offsets), "peek");

  assert.equal(nextDetent("peek"), "medium");
  assert.equal(nextDetent("medium"), "expanded");
  assert.equal(nextDetent("expanded"), "peek");
});

test("运动传感器派生指标：步频/步幅/放置/跑姿与手持低置信隐藏", () => {
  const base = {
    points: [],
    distanceM: 0,
    elapsedMs: 20_000,
    paceSPerKm: null,
    goal: { kind: "open" },
    summary: null,
    liveBpm: null,
  };
  const pocket = computeRunMetrics({
    ...base,
    motion: {
      placement: "pocket",
      placement_confidence: 0.92,
      cadence_spm: 176.4,
      cadence_confidence: 0.88,
      stride_m: 1.12,
      stride_calibrated: true,
      estimated_speed_mps: 3.3,
      estimated_distance_m: 66,
      speed_source: "imu_estimate",
      vertical_osc_m: 0.074,
      impact_g: 2.13,
      rhythm_regularity: 0.9,
      cadence_stability: 0.82,
      fatigue_score: 0.15,
      moving: true,
      motion_confidence: 0.9,
    },
  });
  assert.equal(formatCadence(pocket.cadenceSpm), "176");
  assert.equal(formatStride(pocket.strideM), "1.12 m");
  assert.equal(placementLabel(pocket.placement), "口袋");
  assert.equal(pocket.strideCalibrated, true);
  assert.ok(Math.abs((pocket.motionSpeedKmh ?? 0) - 11.88) < 0.001);
  assert.equal(pocket.verticalOscM, 0.074);
  assert.equal(pocket.impactG, 2.13);
  assert.equal(pocket.motionMoving, true);

  const handLow = computeRunMetrics({
    ...base,
    motion: {
      placement: "hand",
      placement_confidence: 0.4,
      cadence_spm: 174,
      cadence_confidence: 0.6,
      vertical_osc_m: 0.1,
      impact_g: 3.0,
    },
  });
  assert.equal(formatCadence(handLow.cadenceSpm), "174");
  assert.equal(handLow.verticalOscM, null);
  assert.equal(handLow.impactG, null);
  assert.equal(formatCadence(null), "—");
  assert.equal(formatStride(null), "—");
  assert.equal(placementLabel("unknown"), "识别中");
});
