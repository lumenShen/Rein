// 客户端版本更新监听与「最多允许忽略一次本次更新」状态机单测。

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  APP_UPDATE_STORAGE_KEY,
  MAX_IGNORE_COUNT,
  compareSemver,
  createUpdateWatcher,
  formatReleaseNotesLines,
  isNewerVersion,
  parseGithubRelease,
  parseUpdateIgnoreState,
  pickPlatformDownload,
} = await import("../src/lib/appUpdate.ts");

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

function fakeReleasePayload(tag = "v0.2.0", overrides = {}) {
  return {
    tag_name: tag,
    name: `Rein ${tag}`,
    body: "## 本版内容\n- **离线优先**：断网可完整使用全部功能\n- **版本更新监听**：支持应用内检查与提醒\n",
    html_url: `https://github.com/lumenShen/Rein/releases/tag/${tag}`,
    published_at: "2026-12-14T08:00:00Z",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: `Rein-${tag.replace(/^v/, "")}-windows-x86_64-setup.exe`,
        browser_download_url: `https://github.com/lumenShen/Rein/releases/download/${tag}/Rein-${tag.replace(/^v/, "")}-windows-x86_64-setup.exe`,
        size: 13_651_617,
      },
      {
        name: `Rein-${tag.replace(/^v/, "")}-windows-x86_64.zip`,
        browser_download_url: `https://github.com/lumenShen/Rein/releases/download/${tag}/Rein-${tag.replace(/^v/, "")}-windows-x86_64.zip`,
        size: 17_330_436,
      },
      {
        name: `Rein-${tag.replace(/^v/, "")}-android-arm64-v8a.apk`,
        browser_download_url: `https://github.com/lumenShen/Rein/releases/download/${tag}/Rein-${tag.replace(/^v/, "")}-android-arm64-v8a.apk`,
        size: 24_354_620,
      },
    ],
    ...overrides,
  };
}

function okFetch(payload) {
  return async () => ({
    ok: true,
    status: 200,
    async json() {
      return typeof payload === "function" ? payload() : payload;
    },
  });
}

test("SemVer 比较支持 v 前缀、预发布与非法字符串防呆", () => {
  assert.equal(compareSemver("v0.2.0", "0.1.0"), 1);
  assert.equal(compareSemver("0.1.0", "0.1.0"), 0);
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
  assert.equal(compareSemver("0.2.0", "0.2.0-rc.1"), 1);
  assert.equal(compareSemver("0.2.0-beta.2", "0.2.0-beta.10"), -1);
  assert.equal(compareSemver("not-a-ver", "0.1.0"), null);
  assert.equal(isNewerVersion("v0.2.0", "0.1.0"), true);
  assert.equal(isNewerVersion("v0.1.0", "0.1.0"), false);
});

test("GitHub Release 解析自动忽略 draft / prerelease，并按平台挑选最佳安装包", () => {
  assert.equal(parseGithubRelease(fakeReleasePayload("v0.2.0", { draft: true })), null);
  assert.equal(parseGithubRelease(fakeReleasePayload("v0.2.0-rc.1", { prerelease: true })), null);

  const parsed = parseGithubRelease(fakeReleasePayload("v0.2.0"));
  assert.ok(parsed);
  assert.equal(parsed.version, "0.2.0");
  assert.equal(parsed.assets.length, 3);

  const win = pickPlatformDownload(parsed, "windows");
  assert.equal(win.isDirectAsset, true);
  assert.ok(win.url.endsWith("-setup.exe"));
  assert.equal(win.label, "Windows 安装包");
  assert.equal(win.sizeLabel, "13.0 MB");

  const android = pickPlatformDownload(parsed, "android");
  assert.equal(android.isDirectAsset, true);
  assert.ok(android.url.endsWith(".apk"));
  assert.equal(android.label, "Android 安装包 (APK)");

  const web = pickPlatformDownload(parsed, "web");
  assert.equal(web.isDirectAsset, false);
  assert.equal(web.url, parsed.htmlUrl);

  const lines = formatReleaseNotesLines(parsed.body);
  assert.ok(lines.some((line) => line.includes("离线优先")));
});

test("同一新版本最多允许忽略 1 次：重启后变为强制更新弹窗，禁止第二次忽略", async () => {
  const storage = memoryStorage();
  let clock = 1_797_000_000_000;

  // 第 1 次启动：检测到 0.2.0 -> 弹窗打开且允许忽略（剩 1 次）
  const watcher1 = createUpdateWatcher({
    currentVersion: "0.1.0",
    storage,
    fetchFn: okFetch(fakeReleasePayload("v0.2.0")),
    now: () => clock,
    pollIntervalMs: 0,
  });

  const snap1 = await watcher1.check();
  assert.equal(snap1.hasUpdate, true);
  assert.equal(snap1.dialogOpen, true);
  assert.equal(snap1.canIgnore, true);
  assert.equal(snap1.remainingIgnores, MAX_IGNORE_COUNT);

  // 点击唯一一次忽略 -> 关闭弹窗并持久化 ignoreCount = 1
  const ignoredFirst = await watcher1.ignoreCurrent();
  assert.equal(ignoredFirst, true);
  assert.equal(watcher1.snapshot().dialogOpen, false);
  assert.equal(watcher1.snapshot().canIgnore, false);
  const persisted = parseUpdateIgnoreState(storage.map.get(APP_UPDATE_STORAGE_KEY));
  assert.ok(persisted);
  assert.equal(persisted.version, "0.2.0");
  assert.equal(persisted.ignoreCount, 1);

  // 同一会话内很快再次后台检查：不立即重复打扰
  clock += 10 * 60_000;
  const snapSameSession = await watcher1.check();
  assert.equal(snapSameSession.dialogOpen, false);
  assert.equal(snapSameSession.canIgnore, false);

  // 第 2 次启动（新实例读取同一份持久化存储）：弹出强制更新弹窗，不再允许忽略！
  const watcher2 = createUpdateWatcher({
    currentVersion: "0.1.0",
    storage,
    fetchFn: okFetch(fakeReleasePayload("v0.2.0")),
    now: () => clock + 60_000,
    pollIntervalMs: 0,
  });
  const snap2 = await watcher2.check();
  assert.equal(snap2.hasUpdate, true);
  assert.equal(snap2.dialogOpen, true);
  assert.equal(snap2.canIgnore, false);
  assert.equal(snap2.remainingIgnores, 0);

  // 试图再次调用 ignoreCurrent：必须被拒绝且弹窗保持打开
  const ignoredSecond = await watcher2.ignoreCurrent();
  assert.equal(ignoredSecond, false);
  assert.equal(watcher2.snapshot().dialogOpen, true);
  assert.equal(watcher2.snapshot().canIgnore, false);
});

test("同一会话持续挂起不重启时，超过静默窗口后也会再次强制提醒", async () => {
  const storage = memoryStorage();
  let clock = 1_797_000_000_000;
  const watcher = createUpdateWatcher({
    currentVersion: "0.1.0",
    storage,
    fetchFn: okFetch(fakeReleasePayload("v0.2.0")),
    now: () => clock,
    pollIntervalMs: 0,
    ignoreSnoozeMs: 60_000,
  });

  await watcher.check();
  assert.equal(await watcher.ignoreCurrent(), true);
  assert.equal(watcher.snapshot().dialogOpen, false);

  clock += 30_000;
  await watcher.check();
  assert.equal(watcher.snapshot().dialogOpen, false);

  clock += 31_000;
  const afterSnooze = await watcher.check();
  assert.equal(afterSnooze.dialogOpen, true);
  assert.equal(afterSnooze.canIgnore, false);
});

test("发布更新的下一版本（如 0.2.1）时，新版本重新获得 1 次忽略机会", async () => {
  const storage = memoryStorage({
    [APP_UPDATE_STORAGE_KEY]: JSON.stringify({
      version: "0.2.0",
      ignoreCount: 1,
      ignoredAtMs: 1_797_000_000_000,
    }),
  });

  const watcher = createUpdateWatcher({
    currentVersion: "0.1.0",
    storage,
    fetchFn: okFetch(fakeReleasePayload("v0.2.1")),
    pollIntervalMs: 0,
  });

  const snap = await watcher.check();
  assert.equal(snap.hasUpdate, true);
  assert.equal(snap.dialogOpen, true);
  assert.equal(snap.canIgnore, true);
  assert.equal(snap.remainingIgnores, 1);
});

test("前台切换冷却、已升级自动清理忽略记录与断网静默策略", async () => {
  const storage = memoryStorage({
    [APP_UPDATE_STORAGE_KEY]: JSON.stringify({
      version: "0.2.0",
      ignoreCount: 1,
      ignoredAtMs: 1_797_000_000_000,
    }),
  });
  let clock = 1_797_000_000_000;
  let calls = 0;

  // 当前已升级到 0.2.0：检查后不弹窗并清理旧忽略记录
  const upgraded = createUpdateWatcher({
    currentVersion: "0.2.0",
    storage,
    fetchFn: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return fakeReleasePayload("v0.2.0");
        },
      };
    },
    now: () => clock,
    foregroundCooldownMs: 5 * 60_000,
    pollIntervalMs: 0,
  });

  const snap = await upgraded.check();
  assert.equal(snap.hasUpdate, false);
  assert.equal(snap.dialogOpen, false);
  assert.equal(storage.map.has(APP_UPDATE_STORAGE_KEY), false);
  assert.equal(calls, 1);

  // 冷却期内切回前台不重复发请求
  clock += 60_000;
  await upgraded.onForeground();
  assert.equal(calls, 1);

  // 过冷却期后切回前台重新监听
  clock += 5 * 60_000;
  await upgraded.onForeground();
  assert.equal(calls, 2);

  // 断网：后台自动检查静默（不报错），手动强制检查才报告错误
  const offlineWatcher = createUpdateWatcher({
    currentVersion: "0.2.0",
    storage: memoryStorage(),
    fetchFn: async () => {
      throw new TypeError("offline");
    },
    pollIntervalMs: 0,
  });
  const bgSnap = await offlineWatcher.check({ force: false });
  assert.equal(bgSnap.dialogOpen, false);
  assert.equal(bgSnap.errorMessage, null);

  const manualSnap = await offlineWatcher.check({ force: true });
  assert.equal(manualSnap.dialogOpen, false);
  assert.ok(manualSnap.errorMessage && manualSnap.errorMessage.includes("无法连接更新服务器"));
});
