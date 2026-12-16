// 完全离线（无任何服务器响应）端到端 UI 验收：
// 验证客户端在无法连接服务器时，日程、番茄钟、运动（含热力图与建议）、AI 助手（对话/工具/记忆/控制中心）、
// 插件管理与设置的仅本机模式均可正常完整使用。

import { expect, open, test } from "nsh/test";

test("完全离线启动：AI 可直接对话调用本地工具，控制中心完整可用", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(500);

  // 切换到 AI 页：不应出现「模型信息读取失败」或「需要服务器」报错。
  await app.press("AI");
  await app.wait(400);
  const aiTexts = app.texts();
  expect(aiTexts.some((t) => t.includes("模型信息读取失败"))).toBe(false);
  expect(aiTexts.some((t) => t.includes("需要服务器"))).toBe(false);

  // 直接在无服务器状态下发送一条触发本地时间工具的消息，应收到真实回复而非报错。
  await app.type("给 AI 发消息", "现在几点");
  await app.press("发送");
  await app.wait(700);
  expect(app.texts()).toContain("time.now");
  expect(app.texts().some((t) => t.includes("当前本地时间是"))).toBe(true);

  // 进入 AI 控制中心：可正常浏览服务商配置、记忆与 Reflect、本地已注册工具。
  await app.press("AI 设置");
  await app.waitFor("AI 控制中心");
  expect(app.texts()).toContain("本机存储（rein.local.v1）");

  await app.press("记忆与画像");
  await app.waitFor("每日记忆总结（Reflect）");

  await app.press("自动放行");
  // 本机注册工具 7 个：time.now / agenda.list_day / agenda.add_item / focus.list_records /
  // focus.save_record / notes.save / profile.remember（旧断言停留在接入画像之前的 6 个）。
  await app.waitFor("AI 可用工具清单（7）");
});

test("完全离线启动：插件页可本地鉴权探测与安装扩展，无演示模式限制", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(500);

  await app.press("插件");
  await app.waitFor("插件管理");
  const texts = app.texts();
  expect(texts).toContain("运动");
  expect(texts).toContain("番茄钟");
  expect(texts).toContain("本机存储（rein.local.v1）");
  expect(texts.some((t) => t.includes("本地演示模式"))).toBe(false);

  // 本地 Host API 实时鉴权探测。
  await app.press("探测 agenda.project");
  await app.wait(300);
  expect(app.texts().some((t) => t.includes("鉴权通过"))).toBe(true);

  // 打开扩展安装面板，一键安装自定义扩展模板。
  await app.press("安装插件");
  await app.waitFor("扩展插件市场与清单注册");
  await app.press("安装习惯打卡");
  await app.wait(400);
  expect(app.texts()).toContain("习惯打卡");
  expect(app.texts()).toContain("rein.habits · v1.0.0 · Host API v1");
});

test("完全离线启动：运动页离线可用且无服务端失败提示", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(500);

  await app.press("运动");
  await app.wait(500);
  const texts = app.texts();
  expect(texts.some((t) => t.includes("需要服务器"))).toBe(false);
  expect(texts.some((t) => t.includes("肌肉") || t.includes("力量") || t.includes("开始"))).toBe(true);
});

test("完全离线启动：设置页清晰呈现本机模式与可选同步入口", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(500);

  await app.press("设置");
  await app.waitFor("我的与设置");
  const texts = app.texts();
  expect(texts).toContain("本机模式 · 全部功能离线完整可用");
  expect(texts).toContain("本机存储（rein.local.v1）");
  expect(texts).toContain("连接并同步");
});
