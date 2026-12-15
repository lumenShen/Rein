// 玻璃材质真窗口视觉验收（`nsh test tests/glass-visual.test.tsx --target windows`）。
//
// 用真实 Windows 宿主打开应用，分别以低 / 中 / 高三档启动：把窗口缩到 390×844
// 切到窄屏布局，截下底栏、顶栏与「更多」面板的真实像素；并点开「更多」验证
// `ShaderEffect` 包住的玻璃面仍然可点。
//
// 截图写到 `.tmp-verify/glass/`（已被 .gitignore 排除，不入库）。

import { open, expect, test } from "nsh/test";

import { seedStorage, todayAt } from "./local-seed";

const OUT = "../../.tmp-verify/glass";

function prefs(quality: "low" | "medium" | "high", divisor: 1 | 2 | 4): Record<string, string> {
  return {
    ...seedStorage([
      { title: "晨跑热身与配速", start_at_utc: todayAt(7), end_at_utc: todayAt(8), priority: "normal" },
      { title: "写架构方案", start_at_utc: todayAt(9), end_at_utc: todayAt(10), priority: "urgent" },
      { title: "设计评审同步", start_at_utc: todayAt(10), end_at_utc: todayAt(11), priority: "high" },
      { title: "补齐回归测试", start_at_utc: todayAt(11), end_at_utc: todayAt(12), priority: "normal" },
      { title: "午休与拉伸", start_at_utc: todayAt(12), end_at_utc: todayAt(13), priority: "low" },
      { title: "核对 Android 打包", start_at_utc: todayAt(14), end_at_utc: todayAt(15), priority: "urgent" },
      { title: "整理发布说明", start_at_utc: todayAt(15), end_at_utc: todayAt(16), priority: "high" },
      { title: "下肢力量训练", start_at_utc: todayAt(17), end_at_utc: todayAt(18), priority: "normal" },
      { title: "蛋白质与复盘", start_at_utc: todayAt(19), end_at_utc: todayAt(20), priority: "low" },
      { title: "明日日程预排", start_at_utc: todayAt(21), end_at_utc: todayAt(22), priority: "high" },
    ]),
    "rein.glass.v1": JSON.stringify({ quality, divisor }),
  };
}

async function capture(
  app: Awaited<ReturnType<typeof open>>,
  path: string,
): Promise<Uint8Array | null> {
  try {
    return await app.screenshot(path);
  } catch (error) {
    if (String(error).includes("needs a real platform")) return null;
    throw error;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

test("真窗口三档（low / medium / high）：底栏 / 顶栏 / 更多面板与深色高档", async () => {
  const moreShots: Partial<Record<"low" | "medium" | "high", Uint8Array>> = {};

  for (const quality of ["low", "medium", "high"] as const) {
    const app = await open("../App.tsx", {
      platform: "windows",
      network: {},
      storage: prefs(quality, quality === "high" ? 1 : 2),
    });
    // 真宿主上 `width` 不会缩窗口：用 setViewport 把窗口真正缩到手机宽度，
    // 壳才会切到窄屏布局（悬浮玻璃键、Tab Bar、更多面板）。
    await app.setViewport(390, 844);
    await app.wait(900);
    await capture(app, `${OUT}/win-${quality}-narrow.png`);

    // 底栏主胶囊在窄屏一定在场；它的材质在低档是实色、中高档是玻璃。
    expect(app.shows("id:tabbar-main")).toBe(true);
    expect(app.shows("id:tabbar-home")).toBe(true);

    // 「更多」面板是 sheet 玻璃面；挂上折射层后仍必须能按开。
    await app.press("更多");
    await app.wait(600);
    expect(app.shows("label:课表")).toBe(true);
    const shot = await capture(app, `${OUT}/win-${quality}-more.png`);
    if (shot !== null) moreShots[quality] = shot;

    if (quality === "high") {
      await app.setColorScheme("dark");
      await app.wait(600);
      await capture(app, `${OUT}/win-high-dark-more.png`);
    }

    app.dispose();
  }

  if (moreShots.low && moreShots.medium && moreShots.high) {
    expect(bytesEqual(moreShots.low, moreShots.medium)).toBe(false);
    expect(bytesEqual(moreShots.medium, moreShots.high)).toBe(false);
    expect(bytesEqual(moreShots.low, moreShots.high)).toBe(false);
  }
}, 30000);
