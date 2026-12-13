import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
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

const { buildRunningStats, runEntries } = await import("../src/demo/runStats.ts");
const { trainingEntries } = await import("../src/demo/fitnessStats.ts");
const { offsetOfDate } = await import("../src/agenda/model.ts");
const { todayKey } = await import("../src/demo/time.ts");

function makeRunItem(id, dateKey, distanceM, movingS, avgPaceSPerKm, elevationGainM = 20) {
  return {
    id,
    title: `户外跑 ${(distanceM / 1000).toFixed(2)} km`,
    source: "rein.fitness",
    day: offsetOfDate(dateKey, todayKey()),
    start: 420,
    end: 420 + Math.round(movingS / 60),
    hasRun: true,
    run: {
      distanceM,
      durationS: movingS,
      movingS,
      pausedS: 0,
      autoPausedS: 0,
      autoPauseCount: 0,
      avgPaceSPerKm,
      bestPaceSPerKm: avgPaceSPerKm - 15,
      elevationGainM,
      elevationLossM: elevationGainM,
      kcal: 300,
      kcalSource: "acsm",
      splits: [],
      gaps: { slowCount: 0, fastCount: 0, dropCount: 0, totalS: 0, creditM: 0 },
      track: { id: "trk_1", points: 100, encoding: "v1", distanceM, synced: true, bytes: 1000 },
      goal: { kind: "open" },
      goalAchieved: null,
      source: "gps",
      algorithm: "rein_run_v1",
      startedAtMs: 1700000000000,
      endedAtMs: 1700001800000,
    },
  };
}

test("跑步统计按周聚合距离、配速趋势，且不污染力量训练统计", () => {
  const items = [
    makeRunItem("r1", "2026-12-07", 5000, 1500, 300, 35),
    makeRunItem("r2", "2026-12-09", 10000, 3200, 320, 60),
    makeRunItem("r0", "2026-12-02", 4000, 1320, 330, 10),
  ];

  // 力量训练分流：0 条力量记录
  assert.equal(trainingEntries(items).length, 0);

  const allRuns = runEntries(items);
  assert.equal(allRuns.length, 3);

  const week = buildRunningStats(allRuns, "week", "2026-12-09", "2026-12-09");
  assert.ok(week !== null);
  assert.equal(week.count, 2);
  assert.equal(week.metrics[0].value, "15.00 km");
  assert.equal(week.metrics[0].delta?.label, "较上期 +11.0 km");
  assert.equal(week.distanceBars.length, 7);
  assert.equal(week.paceTrend.length, 2);
  // 5'00"/km 比 5'20"/km 更快，ratio 更高
  assert.ok(week.paceTrend[0].ratio > week.paceTrend[1].ratio);
  assert.equal(week.runs.length, 2);
});

test("月/年/总视图正常生成跑量柱状图", () => {
  const items = [
    makeRunItem("r1", "2026-12-03", 6000, 1800, 300),
    makeRunItem("r2", "2026-12-12", 8000, 2400, 300),
  ];
  const allRuns = runEntries(items);

  const month = buildRunningStats(allRuns, "month", "2026-12-12", "2026-12-12");
  assert.ok(month !== null);
  assert.equal(month.count, 2);
  assert.ok(month.distanceBars.length >= 4);

  const year = buildRunningStats(allRuns, "year", "2026-12-12", "2026-12-12");
  assert.ok(year !== null);
  assert.equal(year.distanceBars.length, 12);
  assert.equal(year.distanceBars[11].km, 14);

  const total = buildRunningStats(allRuns, "total", "2026-12-12", "2026-12-12");
  assert.ok(total !== null);
  assert.equal(total.distanceBars.length, 1);
  assert.equal(total.distanceBars[0].label, "2026");
});
