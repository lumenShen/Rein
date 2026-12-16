// GPX 生成/解析纯函数测试。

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

const { buildGpx, parseGpx, trackSummaryForTools } = await import("../src/lib/gpx.ts");

test("GPX 生成包含轨迹点、海拔与时间，并跳过无效坐标", () => {
  const points = [
    { tMs: 0, lat: 31.2304, lon: 121.4737, altM: 12.34 },
    { tMs: 1_000, lat: 31.2305, lon: 121.4738, altM: null },
    { tMs: 2_000, lat: Number.NaN, lon: 121.47 },
  ];
  const gpx = buildGpx(points, { name: "晨跑 <A&B>", startedAtMs: Date.UTC(2026, 0, 1, 0, 0, 0) });
  assert.match(gpx, /^<\?xml version="1.0"/);
  assert.match(gpx, /<name>晨跑 &lt;A&amp;B&gt;<\/name>/);
  assert.match(gpx, /<trkpt lat="31.2304000" lon="121.4737000"><ele>12.34<\/ele><time>2026-01-01T00:00:00.000Z<\/time><\/trkpt>/);
  assert.equal((gpx.match(/<trkpt/g) ?? []).length, 2);
});

test("GPX 往返解析：经纬度/海拔/相对时间保持一致", () => {
  const points = [
    { tMs: 0, lat: 31.23, lon: 121.47, altM: 10 },
    { tMs: 5_000, lat: 31.2305, lon: 121.4705, altM: 11.5 },
  ];
  const parsed = parseGpx(buildGpx(points, { startedAtMs: 1_700_000_000_000 }));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].lat, 31.23);
  assert.equal(parsed[0].lon, 121.47);
  assert.equal(parsed[0].altM, 10);
  assert.equal(parsed[1].tMs, 5_000);
  assert.equal(parsed[1].altM, 11.5);
});

test("空轨迹不生成 GPX，也不伪造点", () => {
  assert.equal(buildGpx([]), "");
  assert.equal(trackSummaryForTools([]).valid, false);
  const summary = trackSummaryForTools([{ tMs: 0, lat: 1, lon: 2 }]);
  assert.equal(summary.valid, true);
  assert.equal(summary.points, 1);
  assert.equal(summary.distanceM, 0);
  assert.equal(summary.hasAltitude, false);
  const walked = trackSummaryForTools([
    { tMs: 0, lat: 31.23, lon: 121.47 },
    { tMs: 1_000, lat: 31.2305, lon: 121.4705 },
    { tMs: 2_000, lat: 31.231, lon: 121.471, brk: true },
  ]);
  assert.ok(walked.distanceM > 50 && walked.distanceM < 90, `distanceM=${walked.distanceM}`);
});
