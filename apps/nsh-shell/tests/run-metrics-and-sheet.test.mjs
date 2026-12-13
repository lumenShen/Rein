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
  formatGrade,
  formatSpeed,
  gradeAdjustedPace,
  metersPerBeat,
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

  assert.equal(nextDetent("peek"), "medium");
  assert.equal(nextDetent("medium"), "expanded");
  assert.equal(nextDetent("expanded"), "peek");
});
