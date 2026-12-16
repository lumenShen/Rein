// 动作说明是按需加载的：打开动作详情抽屉后，步骤文字要能出现。
//
// 回归点：动作库索引不再包含 instructions（见 tests/exercise-lazy.test.mjs），
// 详情抽屉的步骤来自动态 import 的 exerciseInstructions.ts 注入。
// 若加载完成后的信号刷新没接上，这里会停在「动作说明」标题而没有步骤文字。

import { open, expect, test } from "nsh/test";

test("动作详情：按需加载的动作步骤能在抽屉里出现", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:开始训练");
  await app.waitFor("text:自选动作");

  await app.type("label:搜索动作", "高杠深蹲");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("搜索「高杠深蹲」")));
  // 动作库 id 是数据集里的固定值（1436 = 杠铃高杠深蹲）。
  await app.press("id:library-points-1436");
  await app.waitFor("text:动作说明");
  // 第一条步骤来自 exerciseInstructions.ts（懒加载完成后注入详情投影）。
  await app.waitFor("text:站立，双脚分开与肩同宽，脚趾稍微向外。");
  const texts = app.texts();
  expect(texts).toContain("重复所需的重复次数。");
  await app.press("id:sheet-detail-close");
});
