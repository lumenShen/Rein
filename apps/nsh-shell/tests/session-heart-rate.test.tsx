// 训练（沉浸）页的心率接线验收。
//
// 背景：GitHub release 0.2.0 的 APK 上，训练页的心率卡写着「未接入」，抽屉底部按钮
// 写着「这个构建未接入蓝牙心率」——不是构建没打包 nshm，而是 `StatusPane` 的卡片和
// `SessionPage` 的抽屉只接到了 `narrow/open/onOpen/onClose`，数据与回调全丢了。
//
// 这个用例从 App 走到训练页再打开心率抽屉，钉住「状态一路传到底」。

import { expect, open, test } from "nsh/test";

const FIRST = "杠铃卧推";
const SECOND = "哑铃卧推";

async function pressInLibrary(app: Awaited<ReturnType<typeof open>>, label: string): Promise<void> {
  try {
    await app.scroll("id:library-list", -20000);
  } catch {
    // 已经在顶部
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await app.press(`label:${label}`);
      return;
    } catch {
      await app.scroll("id:library-list", 400);
    }
  }
  throw new Error(`动作库里滚到底也没找到「${label}」`);
}

test("训练页：心率卡与抽屉接上了真实状态，不再说「未接入」", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:开始训练");
  await app.waitFor("text:自选动作");
  await app.type("label:搜索动作", "卧推");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("搜索「卧推」")));
  await pressInLibrary(app, `添加 ${FIRST}`);
  await pressInLibrary(app, `添加 ${SECOND}`);
  await app.waitFor("text:已选 2 个动作");
  await app.press("id:library-primary");
  await app.waitFor("text:准备开做");

  const board = app.texts();
  // 状态板上的心率卡：接上状态之后是「未连接」，不是「未接入」。
  expect(board).not.toContain("未接入");
  expect(board).toContain("未连接");

  await app.press("id:status-heart");
  await app.waitFor("text:设备");

  const sheet = app.texts();
  // 抽屉同样拿到状态：按钮是「连接最近的心率设备」，而不是「这个构建未接入蓝牙心率」。
  expect(sheet).not.toContain("未接入");
  expect(sheet).not.toContain("这个构建未接入蓝牙心率");
  expect(sheet).toContain("连接最近的心率设备");
  // 没有样本时不该出现占位符、空曲线或全 0 的区间表。
  // 训练页本身还有重量/1RM 的「—」，所以这里只钉心率抽屉里的信号：
  // 有读数才有「次/分」，有样本才有曲线，有摘要才有区间表。
  expect(sheet).not.toContain("次/分");
  expect(sheet).not.toContain("本次曲线");
  expect(sheet).not.toContain("本次区间时长");
  expect(sheet.some((text) => text.includes("还没有样本"))).toBe(false);
  expect(sheet.some((text) => text.includes("还没有连接心率带"))).toBe(false);
});
