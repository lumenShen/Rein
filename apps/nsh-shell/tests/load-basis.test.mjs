// 负重口径（load basis）的测试。
//
// 纯函数，用 node:test 直接跑——与 `session-machine.test.mjs` 同一套转译钩子。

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
  inferLoadSetup,
  withBasis,
  basisAlternatives,
  convertLoad,
  perSideOf,
  workloadOf,
  readLoad,
  fmtKg,
  fmtPlates,
  DEFAULT_BAR_KG,
  EZ_BAR_KG,
} = await import("../src/lib/loadBasis.ts");

test("挂片杠铃默认读每侧，EZ 杆按 10kg", () => {
  const barbell = inferLoadSetup("barbell", "杠铃卧推");
  assert.equal(barbell.basis, "side");
  assert.equal(barbell.barKg, DEFAULT_BAR_KG);
  assert.equal(barbell.pendingConfirm, false);

  const ez = inferLoadSetup("ez barbell", "EZ 杠弯举");
  assert.equal(ez.barKg, EZ_BAR_KG);
});

test("哑铃读每只，且杆重为 0（一对总重里没有杆）", () => {
  const dumbbell = inferLoadSetup("dumbbell", "哑铃卧推");
  assert.equal(dumbbell.basis, "hand");
  assert.equal(dumbbell.barKg, 0);
  assert.equal(dumbbell.step, 2);
});

test("插片器械读插销读数；双形态机器暂定每侧并待确认", () => {
  assert.equal(inferLoadSetup("leverage machine", "坐姿腿弯举").basis, "stack");
  const dual = inferLoadSetup("leverage machine", "器械推胸");
  assert.equal(dual.basis, "side");
  assert.equal(dual.pendingConfirm, true);
});

test("单臂绳索按单侧记录，不乘二", () => {
  const single = inferLoadSetup("cable", "绳索单臂划船");
  assert.equal(single.basis, "side");
  assert.equal(single.unilateral, true);
  assert.equal(workloadOf(20, single), 20);
  assert.equal(workloadOf(20, inferLoadSetup("barbell", "杠铃卧推")), 40);
});

test("有氧与拉伸不涉及负重：basis 为 null，界面不该画重量输入", () => {
  for (const equipment of ["stationary bike", "elliptical machine", "roller", "bosu ball"]) {
    assert.equal(inferLoadSetup(equipment, "任意动作").basis, null);
  }
  assert.equal(readLoad(40, inferLoadSetup("stationary bike", "动感单车")).chip, "无负重");
});

test("助力与弹力带不由推断产出，也不计容量", () => {
  const assisted = inferLoadSetup("assisted", "器械辅助引体");
  assert.equal(assisted.basis, "assist");
  assert.equal(workloadOf(30, assisted), 0);
  assert.equal(workloadOf(30, inferLoadSetup("band", "弹力带侧平举")), 0);
});

test("换口径不换负荷：每侧 20 ⇄ 含杠 60", () => {
  const setup = inferLoadSetup("barbell", "杠铃卧推");
  const total = convertLoad(20, "side", "total", setup.barKg);
  assert.equal(total, 60);
  assert.equal(convertLoad(total, "total", "side", setup.barKg), 20);
  // 哑铃：每只 12.5 ⇄ 一对 25（没有杆）
  assert.equal(convertLoad(12.5, "hand", "total", 0), 25);
  assert.equal(convertLoad(25, "total", "hand", 0), 12.5);
});

test("用户覆盖口径后不再是推断值，也不再追问", () => {
  const dual = inferLoadSetup("leverage machine", "器械推胸");
  const confirmed = withBasis(dual, "stack");
  assert.equal(confirmed.basis, "stack");
  assert.equal(confirmed.inferred, false);
  assert.equal(confirmed.pendingConfirm, false);
});

test("只有单边/总重二义的器械才给两个语义选项", () => {
  assert.deepEqual(basisAlternatives(inferLoadSetup("barbell", "杠铃卧推")), ["side", "total"]);
  assert.deepEqual(basisAlternatives(inferLoadSetup("dumbbell", "哑铃卧推")), ["hand", "total"]);
  assert.deepEqual(basisAlternatives(inferLoadSetup("cable", "绳索下压")), ["stack"]);
  assert.deepEqual(basisAlternatives(inferLoadSetup("stationary bike", "动感单车")), []);
  // 哑铃切到「一对总重」后，语义选项要能切回「每只」
  const pair = withBasis(inferLoadSetup("dumbbell", "哑铃卧推"), "total");
  assert.deepEqual(basisAlternatives(pair), ["total", "hand"]);
});

test("读法：主数字是操作数，合计与含杠只进副标", () => {
  const side = readLoad(20, inferLoadSetup("barbell", "杠铃卧推"));
  assert.equal(side.main, "20");
  assert.equal(side.unit, "kg/侧");
  assert.equal(side.chip, "每侧");
  assert.match(side.sub, /合计 40 kg/);

  const total = readLoad(60, withBasis(inferLoadSetup("barbell", "杠铃卧推"), "total"), [20]);
  assert.equal(total.main, "60");
  assert.equal(total.unit, "kg");
  assert.equal(total.chip, "含杠");
  assert.match(total.sub, /含杠 20 · 每侧 20/);

  const hand = readLoad(12.5, inferLoadSetup("dumbbell", "哑铃卧推"));
  assert.equal(hand.unit, "kg/只");
  assert.match(hand.sub, /一对 25 kg/);
});

test("哑铃的一对总重不说「含杠 0」", () => {
  const pair = readLoad(25, withBasis(inferLoadSetup("dumbbell", "哑铃卧推"), "total"));
  assert.equal(pair.sub, "每只 12.5");
  assert.equal(pair.workload, 25);
});

test("没有重量时给口径提示，而不是一个空破折号", () => {
  const empty = readLoad(null, inferLoadSetup("barbell", "杠铃卧推"));
  assert.equal(empty.main, "—");
  assert.equal(empty.sub, "按每侧挂片记录");
  assert.equal(readLoad(0, inferLoadSetup("body weight", "俯卧撑")).main, "自重");
});

test("perSideOf 不为负：空杆不算负片", () => {
  assert.equal(perSideOf(60, 20), 20);
  assert.equal(perSideOf(20, 20), 0);
  assert.equal(perSideOf(10, 20), 0);
});

test("数字与片组合的写法", () => {
  assert.equal(fmtKg(20), "20");
  assert.equal(fmtKg(1.25), "1.25");
  assert.equal(fmtKg(12.5), "12.5");
  assert.equal(fmtPlates([]), "未挂片");
  assert.equal(fmtPlates([20, 20, 2.5]), "20×2 + 2.5");
});
