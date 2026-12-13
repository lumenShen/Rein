// 容量必须按「负重口径」算，而不是直接把重量乘次数。
//
// 同一个数字 20kg：
//   哑铃每只 × 10 次 = 举起 400kg（两只都抬了）
//   单臂一组       × 10 次 = 200kg（只抬了一侧）
//   杠铃含杠总重   × 10 次 = 200kg
//   助力器械 / 弹力带       = 不计入（没有可比的绝对负荷）
//
// 这几条如果错了，历史容量、每周总量、以及「练了多少」全部翻倍或减半，而且
// 不会报错——只会安静地给出一个错数字。

import assert from "node:assert/strict";
import { test } from "node:test";

import { setWorkload } from "../src/lib/workload.ts";

test("每只（哑铃）：双侧一组要把两只都算上", () => {
  assert.equal(
    setWorkload({ weight_kg: 20, reps: 10, load_basis: "hand", unilateral: false }),
    400,
  );
});

test("每只 + 单臂：只算举起的一侧", () => {
  assert.equal(
    setWorkload({ weight_kg: 20, reps: 10, load_basis: "hand", unilateral: true }),
    200,
  );
});

test("每侧（挂片）：双侧与单侧各按自己的口径算", () => {
  assert.equal(
    setWorkload({ weight_kg: 20, reps: 10, load_basis: "side", unilateral: false }),
    400,
  );
  assert.equal(
    setWorkload({ weight_kg: 20, reps: 10, load_basis: "side", unilateral: true }),
    200,
  );
});

test("总重（杠铃 / 插片 / 自重）：原值", () => {
  assert.equal(setWorkload({ weight_kg: 20, reps: 10, load_basis: "total" }), 200);
  assert.equal(setWorkload({ weight_kg: 20, reps: 10, load_basis: "stack" }), 200);
});

test("助力与弹力带不计入容量", () => {
  assert.equal(setWorkload({ weight_kg: 40, reps: 10, load_basis: "assist" }), 0);
  assert.equal(setWorkload({ weight_kg: 40, reps: 10, load_basis: "band" }), 0);
});

test("没有口径的老记录按总重算", () => {
  // v2 的表里没有这一列，只能这么兜底：它是用户填数字时最直观的理解。
  assert.equal(setWorkload({ weight_kg: 20, reps: 10 }), 200);
  assert.equal(setWorkload({ weight_kg: 20, reps: 10, load_basis: null }), 200);
});

test("缺重量 / 缺次数 / 非正数都是 0", () => {
  assert.equal(setWorkload({ weight_kg: null, reps: 10 }), 0);
  assert.equal(setWorkload({ weight_kg: 20, reps: null }), 0);
  assert.equal(setWorkload({ weight_kg: 0, reps: 10 }), 0);
  assert.equal(setWorkload({ weight_kg: -5, reps: 10 }), 0);
});

// ---- 口径推断：v2 动作名没有 equipment 字段时的兜底 ----
//
// 「反向蝴蝶机飞鸟」在 1324 条动作库里查不到，`equipment` 为空。没有名字兜底，
// 它会被当成自重，配重框直接消失——用户就填不了重量。

const { inferLoadSetup } = await import("../src/lib/loadBasis.ts");

test("v2 动作名能从中文名推出读法", () => {
  const cases = [
    ["反向蝴蝶机飞鸟", "stack"],
    ["坐姿器械推胸", "stack"],
    ["杠铃卧推", "side"],
    ["哑铃侧平举", "hand"],
    ["绳索下压", "stack"],
    ["引体向上", "bw"],
  ];
  for (const [name, basis] of cases) {
    const setup = inferLoadSetup("", name);
    assert.equal(setup.basis, basis, `${name} 应推成 ${basis}，实际 ${setup.basis}`);
  }
});

test("认不出的名字仍然退回自重，不瞎猜", () => {
  assert.equal(inferLoadSetup("", "某某动作").basis, "bw");
});

test("器械字段明确时，名字兜底不生效", () => {
  // 库里标了 cable 就是绳索，即使名字里带「杠铃」两个字也不该改成挂片。
  const setup = inferLoadSetup("cable", "杠铃式绳索下压");
  assert.equal(setup.basis, "stack");
});
