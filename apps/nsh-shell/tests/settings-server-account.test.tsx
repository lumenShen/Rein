// 「我的与设置」交互验收：完整身份展开、切换服务器、添加个人服务器、设备两步撤销。

import { expect, open, test } from "nsh/test";

test("身份总览可展开完整 ID、切换服务器并执行两步设备撤销", async () => {
  const app = await open("./settings-server-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });

  // 默认落在「我的与账号」：能看到身份总览、存储后端与本机设备
  expect(app.texts()).toContain("我的与设置");
  expect(app.texts()).toContain("已连接");
  expect(app.texts()).toContain("SQLite 持久化");
  expect(app.texts()).toContain("14 ms");
  expect(app.texts()).toContain("本机");

  // 展开完整 ID
  await app.press("查看完整身份标识");
  await app.wait(80);
  expect(app.texts()).toContain("acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813");
  expect(app.texts()).toContain("dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813");

  // 设备两步撤销：第一次点击仅 arm，第二次点击才触发撤销
  await app.press("撤销设备 主力工作站");
  await app.wait(80);
  expect(app.texts()).toContain("revoked=");
  await app.press("确认撤销设备 主力工作站");
  await app.wait(80);
  expect(app.texts()).toContain("revoked=dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813");

  // 一键跳转到「服务器连接」并切换到家庭 NAS 服务器
  await app.press("切换或配置服务器");
  await app.wait(80);
  expect(app.texts()).toContain("服务器连接");
  expect(app.texts()).toContain("家庭 NAS 服务器");
  expect(app.texts()).toContain("http://192.168.1.88:8080");

  await app.press("切换到 家庭 NAS 服务器");
  await app.wait(80);
  expect(app.texts()).toContain("active=srv_nas");

  // 打开添加个人服务器表单并填入预设
  await app.press("+ 添加服务器");
  await app.wait(80);
  expect(app.texts()).toContain("添加可用 / 个人服务器");
  await app.press("填入模板 局域网个人服");
  await app.wait(80);
  await app.press("保存并连接服务器");
  await app.wait(80);
  expect(app.texts()).toContain("局域网个人服务器");
});
