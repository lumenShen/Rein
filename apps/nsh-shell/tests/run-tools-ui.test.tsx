// 跑步页专属设置与工具面板 UI 冒烟测试。
import { expect, open, test } from "nsh/test";

test("跑步页设置：节拍器/语音/循环器/轨迹工具入口可用", async () => {
  const app = await open("./run-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:设定目标");
  await app.press("id:run-settings");
  await app.waitFor("text:跑步设置");
  const texts = app.texts();
  expect(texts).toContain("节拍器");
  expect(texts).toContain("语音音频提醒");
  expect(texts).toContain("组间、热身循环器");
  expect(texts).toContain("轨迹工具");

  // 节拍器详情：预设 BPM 修改生效
  await app.press("id:run-tool-metronome-open");
  await app.waitFor("text:当前节拍");
  expect(app.texts()).toContain("Tap 测速");
  await app.press("label:步频预设 190");
  await app.waitFor("text:190");
  await app.press("id:run-tools-back");

  // 语音提醒详情：目标区间输入与测试提示音
  await app.press("id:run-tool-voice-open");
  await app.waitFor("text:提醒目标区间（留空则该项不触发）");
  expect(app.texts()).toContain("测试提示音");
  await app.press("id:run-tools-back");

  // 循环器：开始 → 暂停
  await app.press("id:run-tool-interval-open");
  await app.waitFor("text:选择计划");
  await app.press("id:run-interval-start");
  await app.waitFor("text:暂停");
  await app.press("id:run-interval-pause");
  await app.waitFor("text:继续");
  await app.press("id:run-tools-back");

  // 轨迹工具：空轨迹时明确提示，不伪造点
  await app.press("id:run-tool-track-open");
  await app.waitFor("text:当前轨迹");
  expect(app.texts()).toContain("导入 GPX");
  await app.press("id:run-track-gpx-preview");
  await app.waitFor("text:还没有有效轨迹点；开始跑步后或恢复未完成跑步后可生成 GPX。");
  await app.press("id:run-tools-close");
  await app.waitFor("text:设定目标");
});

test("跑步语音提醒子开关从 Storage 读回", async () => {
  const app = await open("./run-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
    storage: {
      "rein.run.tools.v1": JSON.stringify({
        voiceAlerts: true,
        voiceSubAlerts: { kmSplit: false, pace: false, heartRate: true, autoPause: false, cadence: true },
      }),
    },
  });
  await app.waitFor("text:设定目标");
  await app.press("id:run-settings");
  await app.waitFor("text:跑步设置");
  await app.press("id:run-tool-voice-open");
  await app.waitFor("text:提醒目标区间（留空则该项不触发）");
  await app.wait(250);

  expect(String(app.accessibility("label:每公里播报开关")?.checked)).toBe("false");
  expect(String(app.accessibility("label:配速提醒开关")?.checked)).toBe("false");
  expect(String(app.accessibility("label:心率提醒开关")?.checked)).toBe("true");
  expect(String(app.accessibility("label:自动暂停/恢复开关")?.checked)).toBe("false");
  expect(String(app.accessibility("label:步频纠偏开关")?.checked)).toBe("true");

  await app.press("label:配速提醒开关");
  await app.wait(150);
  expect(String(app.accessibility("label:配速提醒开关")?.checked)).toBe("true");
});
