// App 级：自动暂停开关从 Storage 读回并写回。
import { expect, open, test } from "nsh/test";

test("自动暂停：启动时从 Storage 读回关闭状态，点击后写回开启", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
    storage: { "rein.run.autoPause.v1": "false" },
  });
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("去跑步");
  await app.waitFor("text:设定目标");
  await app.wait(250);
  expect(String(app.accessibility("label:自动暂停")?.checked)).toBe("false");

  await app.press("label:自动暂停");
  await app.wait(150);
  expect(String(app.accessibility("label:自动暂停")?.checked)).toBe("true");
});
