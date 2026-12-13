// 动作库左栏的界面验收：部位是「文件夹」，点开才列出这个部位下的细分肌群。
//
// 之前左栏是「部位横排 + 当前部位的肌群」：默认落在胸部时只看得见胸大肌与前锯肌，
// 其余 17 个肌群要先把横排往右滑，看上去像数据缺了大半。这条用例锁住折叠树的行为。

import { open, expect, test } from "nsh/test";

const PARTS = ["胸部", "背部", "大腿", "小腿", "肩部", "上臂", "前臂", "腰腹", "颈部", "有氧"];

test("动作库左栏：部位是文件夹，点开才列出细分肌群", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:开始训练");
  await app.waitFor("text:自选动作");

  // 10 个部位都在左栏，不用先滑一排 chip。
  const opened = app.texts();
  for (const part of PARTS) {
    expect(opened).toContain(part);
  }

  // 默认选中胸部 → 它自动展开，两个肌群都看得见。
  expect(app.texts()).toContain("胸大肌");
  expect(app.texts()).toContain("前锯肌");
  // 没展开的部位不留子项（背阔肌只在背部的子树里）。
  expect(app.texts()).not.toContain("背阔肌");

  // 点「背部」= 展开并切到它：子项出现，计数条跟着换。
  await app.press("id:library-part-back");
  await app.waitUntil(() => app.texts().includes("背阔肌"));
  expect(app.texts().some((text) => text.startsWith("背部 ·"))).toBe(true);

  // 再点「胸部」收起：胸大肌消失，背部的子树还在。
  await app.press("id:library-part-chest");
  await app.waitUntil(() => !app.texts().includes("胸大肌"));
  expect(app.texts()).toContain("背阔肌");

  // 子项可以点：选「背阔肌」后计数条收窄成这个肌群。
  await app.press("id:library-muscle-lats");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("背部 · 背阔肌")));
  expect((app.layout("id:library-close")?.y ?? 0) >= 52).toBe(true);
  await app.press("id:library-close");
  await app.waitFor("text:本周运动");
  expect(app.shows("id:library-close")).toBe(false);
});
