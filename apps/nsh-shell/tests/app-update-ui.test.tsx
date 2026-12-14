// 应用内版本更新监听与弹窗端到端 UI 验收：
// - 启动自动监听 GitHub latest release：发现新版本即弹窗提醒；
// - 首次可点击「忽略本次更新（剩 1 次）」关闭弹窗并持久化忽略次数；
// - 再次启动遇到同一新版本时，不再提供忽略按钮，进入必须更新状态；
// - 完全离线时静默不打扰，设置页仍展示当前版本号与手动「检查更新」入口。

import { expect, open, test } from "nsh/test";

const RELEASE_ENDPOINT = "GET https://api.github.com/repos/lumenShen/Rein/releases/latest";
const UPDATE_STORAGE_KEY = "rein.update.state.v1";

function releaseResponse(tag: string) {
  const ver = tag.replace(/^v/, "");
  return {
    status: 200,
    body: {
      tag_name: tag,
      name: `Rein ${tag}`,
      body: "## 本版更新\n- 全功能支持离线完整使用\n- 新增应用内版本更新监听与弹窗提醒",
      html_url: `https://github.com/lumenShen/Rein/releases/tag/${tag}`,
      published_at: "2026-12-14T08:00:00Z",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: `Rein-${ver}-windows-x86_64-setup.exe`,
          browser_download_url: `https://github.com/lumenShen/Rein/releases/download/${tag}/Rein-${ver}-windows-x86_64-setup.exe`,
          size: 14_000_000,
        },
        {
          name: `Rein-${ver}-android-arm64-v8a.apk`,
          browser_download_url: `https://github.com/lumenShen/Rein/releases/download/${tag}/Rein-${ver}-android-arm64-v8a.apk`,
          size: 24_000_000,
        },
      ],
    },
  };
}

test("发现新版本：首次弹出更新提醒并允许忽略 1 次，忽略后弹窗关闭", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {
      [RELEASE_ENDPOINT]: releaseResponse("v9.9.0"),
    },
  });

  await app.waitFor("id:update-dialog");
  const texts = app.texts();
  expect(texts).toContain("发现新版本 v9.9.0");
  expect(texts).toContain("忽略本次更新（剩 1 次）");
  expect(texts.some((t) => t.includes("Windows 安装包"))).toBe(true);
  expect(app.shows("id:update-dialog-ignore")).toBe(true);

  await app.press("label:忽略本次更新");
  await app.wait(250);
  expect(app.shows("id:update-dialog")).toBe(false);
});

test("已忽略过 1 次后再次启动：同一新版本强制弹窗提醒且不再提供忽略按钮", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    storage: {
      [UPDATE_STORAGE_KEY]: JSON.stringify({
        version: "9.9.0",
        ignoreCount: 1,
        ignoredAtMs: Date.now() - 60_000,
      }),
    },
    network: {
      [RELEASE_ENDPOINT]: releaseResponse("v9.9.0"),
    },
  });

  await app.waitFor("id:update-dialog");
  const texts = app.texts();
  expect(texts).toContain("发现新版本 v9.9.0");
  expect(texts).toContain("需要更新");
  expect(texts.some((t) => t.includes("已使用本次更新唯一的 1 次忽略机会"))).toBe(true);
  // 忽略按钮必须彻底消失，无法再次忽略。
  expect(app.shows("id:update-dialog-ignore")).toBe(false);
  expect(app.shows("id:update-dialog-now")).toBe(true);
  expect(app.shows("id:update-dialog-recheck")).toBe(true);
});

test("完全离线时不弹更新报错框，设置页展示当前版本与手动检查入口", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(400);

  expect(app.shows("id:update-dialog")).toBe(false);
  await app.press("设置");
  await app.waitFor("版本与更新");
  expect(app.shows("label:检查更新")).toBe(true);
});
