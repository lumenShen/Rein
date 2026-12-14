// 崩溃边界：页面抛错时显示恢复视图，不把整个壳拖成白屏。
import { expect, open, test } from "nsh/test";

test("页面级崩溃被拦住，重试后恢复且不残留错误页", async () => {
  const app = await open("./error-boundary-entry.tsx", {
    platform: "windows",
    width: 900,
    height: 700,
  });
  await app.waitFor("text:正常内容");

  await app.press("id:trigger-oneshot");
  await app.waitFor("text:出了点问题");
  const failed = app.texts();
  expect(failed.some((text) => text.includes("一次性渲染错误"))).toBe(true);
  expect(failed).not.toContain("正常内容");

  await app.press("重试");
  await app.waitFor("text:一次性页面已恢复");
  const recovered = app.texts();
  expect(recovered.some((text) => text.includes("出了点问题"))).toBe(false);
});

test("永久崩溃也能回到首页并复位边界", async () => {
  const app = await open("./error-boundary-entry.tsx", {
    platform: "windows",
    width: 900,
    height: 700,
  });
  await app.waitFor("text:正常内容");

  await app.press("id:trigger-boom");
  await app.waitFor("text:出了点问题");
  expect(app.texts().some((text) => text.includes("永久渲染错误：数据异常"))).toBe(true);

  await app.press("回到首页");
  await app.waitFor("text:正常内容");
  expect(app.texts()).toContain("home=1");
});
