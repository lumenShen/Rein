// 客户端版本更新监听与「最多允许忽略一次本次更新」状态机。
//
// 纯 TypeScript 模块（不引入 `nsh` 运行时），方便在 `node --test` 下直接覆盖全部状态迁移，
// 再由 `App.tsx` 接上 `Storage`、`openUrl`、窗口前景事件与 `UpdateDialog`。

import {
  APP_VERSION,
  GITHUB_LATEST_RELEASE_URL,
  GITHUB_RELEASES_PAGE_URL,
} from "./appVersion";

export const APP_UPDATE_STORAGE_KEY = "rein.update.state.v1";

/** 同一个新版本最多允许用户忽略的次数。 */
export const MAX_IGNORE_COUNT = 1;

/** 应用常驻期间自动轮询新版本的间隔（30 分钟）。 */
export const UPDATE_POLL_INTERVAL_MS = 30 * 60_000;

/** 窗口重新获得焦点触发检查的最小冷却间隔（5 分钟），避免频繁请求触发 GitHub 限流。 */
export const UPDATE_FOREGROUND_COOLDOWN_MS = 5 * 60_000;

/** 用户在同一进程内用完唯一一次忽略后，若持续不重启应用，超过此窗口将再次强制提醒（24 小时）。 */
export const UPDATE_IGNORE_SNOOZE_MS = 24 * 60 * 60_000;

/** 检查更新 HTTP 超时（8 秒）。 */
export const UPDATE_FETCH_TIMEOUT_MS = 8_000;

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export interface SemverParts {
  readonly raw: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

export interface ReleaseAsset {
  readonly name: string;
  readonly downloadUrl: string;
  readonly size: number;
}

export interface AppReleaseInfo {
  readonly version: string;
  readonly tagName: string;
  readonly title: string;
  readonly body: string;
  readonly htmlUrl: string;
  readonly publishedAt: string | null;
  readonly assets: readonly ReleaseAsset[];
}

export interface UpdateIgnoreState {
  readonly version: string;
  readonly ignoreCount: number;
  readonly ignoredAtMs: number;
}

export interface PlatformDownload {
  readonly url: string;
  readonly label: string;
  readonly assetName: string | null;
  readonly sizeLabel: string | null;
  readonly isDirectAsset: boolean;
}

export type UpdatePromptDecision =
  | { readonly kind: "up_to_date" }
  | {
      readonly kind: "update_available";
      readonly release: AppReleaseInfo;
      readonly shouldShow: boolean;
      readonly canIgnore: boolean;
      readonly ignoreCount: number;
      readonly remainingIgnores: number;
    };

export type FetchReleaseResult =
  | { readonly ok: true; readonly release: AppReleaseInfo }
  | { readonly ok: false; readonly error: string; readonly status?: number };

export interface UpdateStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem?(key: string): Promise<void> | void;
}

export interface UpdateWatcherSnapshot {
  readonly currentVersion: string;
  readonly checking: boolean;
  readonly lastCheckedAtMs: number | null;
  readonly latestRelease: AppReleaseInfo | null;
  readonly hasUpdate: boolean;
  readonly dialogOpen: boolean;
  readonly canIgnore: boolean;
  readonly ignoreCount: number;
  readonly remainingIgnores: number;
  /** 仅在用户主动检查或展示最新结果时给可读状态；自动后台检查断网时保持静默。 */
  readonly statusMessage: string | null;
  readonly errorMessage: string | null;
}

export interface UpdateWatcherOptions {
  readonly currentVersion?: string;
  readonly endpoint?: string;
  readonly storage?: UpdateStorage;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly foregroundCooldownMs?: number;
  readonly ignoreSnoozeMs?: number;
  readonly timeoutMs?: number;
  readonly onChange?: (snapshot: UpdateWatcherSnapshot) => void;
}

export interface UpdateWatcher {
  readonly snapshot: () => UpdateWatcherSnapshot;
  readonly hydrate: () => Promise<void>;
  readonly check: (options?: { readonly force?: boolean }) => Promise<UpdateWatcherSnapshot>;
  readonly onForeground: () => Promise<void>;
  readonly ignoreCurrent: () => Promise<boolean>;
  readonly openPrompt: () => boolean;
  readonly start: () => void;
  readonly stop: () => void;
}

/* ───────────────────── SemVer 比较 ───────────────────── */

export function stripLeadingV(raw: string): string {
  return String(raw ?? "").trim().replace(/^v/i, "");
}

export function parseSemver(raw: string): SemverParts | null {
  const cleaned = stripLeadingV(raw);
  const match = SEMVER_RE.exec(cleaned);
  if (!match) return null;
  return {
    raw: cleaned,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** 标准 SemVer 比较：`a > b` 返回 1，`a < b` 返回 -1，相等返回 0；任一方非法返回 null。 */
export function compareSemver(aStr: string, bStr: string): number | null {
  const a = parseSemver(aStr);
  const b = parseSemver(bStr);
  if (!a || !b) return null;

  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const cmp = compareSemver(candidate, current);
  return cmp !== null && cmp > 0;
}

/* ───────────────────── GitHub Release 解析与下载匹配 ───────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseGithubRelease(payload: unknown): AppReleaseInfo | null {
  if (!isRecord(payload)) return null;
  if (payload.draft === true || payload.prerelease === true) return null;

  const tagName = typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
  const parsed = parseSemver(tagName);
  if (!parsed) return null;

  const titleRaw = typeof payload.name === "string" ? payload.name.trim() : "";
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  const htmlUrl =
    typeof payload.html_url === "string" && payload.html_url.trim().length > 0
      ? payload.html_url.trim()
      : `${GITHUB_RELEASES_PAGE_URL}/tag/${tagName}`;
  const publishedAt =
    typeof payload.published_at === "string" && payload.published_at.trim().length > 0
      ? payload.published_at.trim()
      : null;

  const assets: ReleaseAsset[] = [];
  if (Array.isArray(payload.assets)) {
    for (const item of payload.assets) {
      if (!isRecord(item)) continue;
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const downloadUrl =
        typeof item.browser_download_url === "string" ? item.browser_download_url.trim() : "";
      const size = typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0;
      if (name && downloadUrl) {
        assets.push({ name, downloadUrl, size });
      }
    }
  }

  return {
    version: parsed.raw,
    tagName,
    title: titleRaw || `Rein v${parsed.raw}`,
    body,
    htmlUrl,
    publishedAt,
    assets,
  };
}

export function formatByteSize(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

/** 按运行平台挑选最合适的下载产物；找不到对应包时回退到 GitHub Release 页面。 */
export function pickPlatformDownload(
  release: AppReleaseInfo,
  platform: string,
): PlatformDownload {
  const lower = platform.toLowerCase();
  const findAsset = (pred: (nameLower: string) => boolean): ReleaseAsset | undefined =>
    release.assets.find((asset) => pred(asset.name.toLowerCase()));

  if (lower === "windows" || lower === "win32") {
    const setup = findAsset((n) => n.startsWith("rein-") && n.includes("windows") && n.endsWith("-setup.exe"));
    if (setup) {
      return {
        url: setup.downloadUrl,
        label: "Windows 安装包",
        assetName: setup.name,
        sizeLabel: formatByteSize(setup.size),
        isDirectAsset: true,
      };
    }
    const zip = findAsset((n) => n.startsWith("rein-") && n.includes("windows") && n.endsWith(".zip"));
    if (zip) {
      return {
        url: zip.downloadUrl,
        label: "Windows 便携包",
        assetName: zip.name,
        sizeLabel: formatByteSize(zip.size),
        isDirectAsset: true,
      };
    }
  }

  if (lower === "android") {
    const signedApk = findAsset(
      (n) => n.startsWith("rein-") && n.includes("android") && n.endsWith(".apk") && !n.includes("debug-signed"),
    );
    const anyApk =
      signedApk ??
      findAsset((n) => n.startsWith("rein-") && n.includes("android") && n.endsWith(".apk"));
    if (anyApk) {
      return {
        url: anyApk.downloadUrl,
        label: "Android 安装包 (APK)",
        assetName: anyApk.name,
        sizeLabel: formatByteSize(anyApk.size),
        isDirectAsset: true,
      };
    }
  }

  return {
    url: release.htmlUrl,
    label: "GitHub 发布页",
    assetName: null,
    sizeLabel: null,
    isDirectAsset: false,
  };
}

/** 把 GitHub Release Markdown 正文提炼为适合弹窗展示的简洁纯文本行。 */
export function formatReleaseNotesLines(body: string, maxLines = 18): readonly string[] {
  const trimmed = body.trim();
  if (!trimmed) {
    return ["包含最新功能更新与问题修复，建议升级体验。"];
  }
  const lines: string[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const stripped = rawLine.trim();
    if (!stripped) continue;
    // 跳过 Markdown 表格分隔行与纯链接参考行
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(stripped)) continue;
    if (stripped.startsWith("|")) continue;
    const clean = stripped
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*]\s+/, "• ")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
    if (!clean) continue;
    lines.push(clean);
    if (lines.length >= maxLines) break;
  }
  return lines.length > 0 ? lines : ["包含最新功能更新与问题修复，建议升级体验。"];
}

/* ───────────────────── 忽略一次持久化状态机 ───────────────────── */

export function parseUpdateIgnoreState(raw: string | null | undefined): UpdateIgnoreState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const version = typeof parsed.version === "string" ? stripLeadingV(parsed.version) : "";
    if (!parseSemver(version)) return null;
    const ignoreCount =
      typeof parsed.ignoreCount === "number" && Number.isFinite(parsed.ignoreCount)
        ? Math.max(0, Math.floor(parsed.ignoreCount))
        : 0;
    const ignoredAtMs =
      typeof parsed.ignoredAtMs === "number" && Number.isFinite(parsed.ignoredAtMs)
        ? parsed.ignoredAtMs
        : 0;
    return { version, ignoreCount, ignoredAtMs };
  } catch {
    return null;
  }
}

export function serializeUpdateIgnoreState(state: UpdateIgnoreState): string {
  return JSON.stringify({
    version: stripLeadingV(state.version),
    ignoreCount: Math.max(0, Math.floor(state.ignoreCount)),
    ignoredAtMs: state.ignoredAtMs,
  });
}

export function ignoreCountForVersion(
  persisted: UpdateIgnoreState | null,
  targetVersion: string,
): number {
  if (!persisted) return 0;
  return stripLeadingV(persisted.version) === stripLeadingV(targetVersion)
    ? Math.max(0, persisted.ignoreCount)
    : 0;
}

export function recordUpdateIgnore(
  persisted: UpdateIgnoreState | null,
  targetVersion: string,
  nowMs: number,
): UpdateIgnoreState {
  const cleanVersion = stripLeadingV(targetVersion);
  const currentCount = ignoreCountForVersion(persisted, cleanVersion);
  return {
    version: cleanVersion,
    ignoreCount: Math.min(MAX_IGNORE_COUNT, currentCount + 1),
    ignoredAtMs: nowMs,
  };
}

export function evaluateUpdatePrompt(input: {
  readonly currentVersion: string;
  readonly release: AppReleaseInfo | null;
  readonly persisted: UpdateIgnoreState | null;
  readonly dismissedInSession: boolean;
  readonly force?: boolean;
  readonly nowMs: number;
  readonly snoozeMs?: number;
}): UpdatePromptDecision {
  const { release, currentVersion, persisted, dismissedInSession, nowMs } = input;
  if (!release || !isNewerVersion(release.version, currentVersion)) {
    return { kind: "up_to_date" };
  }

  const ignoreCount = ignoreCountForVersion(persisted, release.version);
  const remainingIgnores = Math.max(0, MAX_IGNORE_COUNT - ignoreCount);
  const canIgnore = remainingIgnores > 0;
  const snoozeMs = input.snoozeMs ?? UPDATE_IGNORE_SNOOZE_MS;

  let shouldShow: boolean;
  if (input.force === true) {
    shouldShow = true;
  } else if (!dismissedInSession) {
    shouldShow = true;
  } else if (!canIgnore && persisted && nowMs - persisted.ignoredAtMs >= snoozeMs) {
    // 同一会话内已忽略过 1 次且一直未重启：超过静默窗口后再次弹出强制更新提醒。
    shouldShow = true;
  } else {
    shouldShow = false;
  }

  return {
    kind: "update_available",
    release,
    shouldShow,
    canIgnore,
    ignoreCount,
    remainingIgnores,
  };
}

/* ───────────────────── 远端拉取与监听控制器 ───────────────────── */

export function resolveUpdateEndpoint(override?: string): string {
  if (override && override.trim().length > 0) return override.trim();
  const globalObj = globalThis as { __REIN_UPDATE_URL__?: unknown };
  if (typeof globalObj.__REIN_UPDATE_URL__ === "string" && globalObj.__REIN_UPDATE_URL__.trim().length > 0) {
    return globalObj.__REIN_UPDATE_URL__.trim();
  }
  return GITHUB_LATEST_RELEASE_URL;
}

export async function fetchLatestRelease(options?: {
  readonly url?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<FetchReleaseResult> {
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { ok: false, error: "当前运行环境不支持网络请求" };
  }
  const url = resolveUpdateEndpoint(options?.url);
  const timeoutMs = options?.timeoutMs ?? UPDATE_FETCH_TIMEOUT_MS;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer =
    controller !== null && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `Rein/${APP_VERSION}`,
      },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `检查更新失败（HTTP ${response.status}）`,
      };
    }
    const payload: unknown = await response.json();
    const release = parseGithubRelease(payload);
    if (!release) {
      return { ok: false, error: "未解析到有效的正式版发布信息" };
    }
    return { ok: true, release };
  } catch (error) {
    return { ok: false, error: `无法连接更新服务器：${String(error)}` };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function createUpdateWatcher(options: UpdateWatcherOptions = {}): UpdateWatcher {
  const currentVersion = stripLeadingV(options.currentVersion ?? APP_VERSION);
  const now = options.now ?? (() => Date.now());
  const pollIntervalMs = options.pollIntervalMs ?? UPDATE_POLL_INTERVAL_MS;
  const foregroundCooldownMs = options.foregroundCooldownMs ?? UPDATE_FOREGROUND_COOLDOWN_MS;
  const ignoreSnoozeMs = options.ignoreSnoozeMs ?? UPDATE_IGNORE_SNOOZE_MS;

  let persisted: UpdateIgnoreState | null = null;
  let hydrated = false;
  let dismissedVersionInSession: string | null = null;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let inflight: Promise<UpdateWatcherSnapshot> | null = null;

  let state: UpdateWatcherSnapshot = {
    currentVersion,
    checking: false,
    lastCheckedAtMs: null,
    latestRelease: null,
    hasUpdate: false,
    dialogOpen: false,
    canIgnore: true,
    ignoreCount: 0,
    remainingIgnores: MAX_IGNORE_COUNT,
    statusMessage: null,
    errorMessage: null,
  };

  const emit = (next: UpdateWatcherSnapshot): UpdateWatcherSnapshot => {
    state = next;
    options.onChange?.(state);
    return state;
  };

  const hydrate = async (): Promise<void> => {
    if (hydrated) return;
    hydrated = true;
    if (!options.storage) return;
    try {
      const raw = await options.storage.getItem(APP_UPDATE_STORAGE_KEY);
      persisted = parseUpdateIgnoreState(raw);
      // 若已升级到不低于已记录版本的新版本，顺手清理过期忽略记录。
      if (persisted && !isNewerVersion(persisted.version, currentVersion)) {
        persisted = null;
        await options.storage.removeItem?.(APP_UPDATE_STORAGE_KEY);
      }
    } catch {
      persisted = null;
    }
  };

  const check = async (
    checkOptions?: { readonly force?: boolean },
  ): Promise<UpdateWatcherSnapshot> => {
    const force = checkOptions?.force === true;
    if (inflight) return inflight;

    inflight = (async () => {
      await hydrate();
      emit({
        ...state,
        checking: true,
        ...(force ? { errorMessage: null } : {}),
      });

      const result = await fetchLatestRelease({
        url: options.endpoint,
        fetchFn: options.fetchFn,
        timeoutMs: options.timeoutMs,
      });
      const checkedAt = now();

      if (!result.ok) {
        return emit({
          ...state,
          checking: false,
          lastCheckedAtMs: checkedAt,
          // 自动后台检查断网时保持静默（离线优先）；用户主动点击「检查更新」才提示原因。
          errorMessage: force ? result.error : state.errorMessage,
          statusMessage: force ? null : state.statusMessage,
        });
      }

      const release = result.release;
      const dismissedInSession = dismissedVersionInSession === release.version;
      const decision = evaluateUpdatePrompt({
        currentVersion,
        release,
        persisted,
        dismissedInSession,
        force,
        nowMs: checkedAt,
        snoozeMs: ignoreSnoozeMs,
      });

      if (decision.kind === "up_to_date") {
        if (persisted && !isNewerVersion(persisted.version, currentVersion)) {
          persisted = null;
          try {
            await options.storage?.removeItem?.(APP_UPDATE_STORAGE_KEY);
          } catch {
            // 忽略存储清理失败
          }
        }
        return emit({
          ...state,
          checking: false,
          lastCheckedAtMs: checkedAt,
          latestRelease: release,
          hasUpdate: false,
          dialogOpen: false,
          canIgnore: true,
          ignoreCount: 0,
          remainingIgnores: MAX_IGNORE_COUNT,
          statusMessage: `已是最新版本（v${currentVersion}）`,
          errorMessage: null,
        });
      }

      // 若本次检查触发强制再提醒（跨静默窗口），解除同会话已忽略标记。
      if (decision.shouldShow && !decision.canIgnore) {
        dismissedVersionInSession = null;
      }

      return emit({
        ...state,
        checking: false,
        lastCheckedAtMs: checkedAt,
        latestRelease: release,
        hasUpdate: true,
        dialogOpen: state.dialogOpen || decision.shouldShow,
        canIgnore: decision.canIgnore,
        ignoreCount: decision.ignoreCount,
        remainingIgnores: decision.remainingIgnores,
        statusMessage: `发现新版本 v${release.version}`,
        errorMessage: null,
      });
    })();

    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  };

  const ignoreCurrent = async (): Promise<boolean> => {
    await hydrate();
    const release = state.latestRelease;
    if (!release || !state.hasUpdate) return false;
    const count = ignoreCountForVersion(persisted, release.version);
    if (count >= MAX_IGNORE_COUNT) {
      // 已用完唯一一次忽略机会：拒绝关闭，强制保持弹窗打开。
      emit({
        ...state,
        dialogOpen: true,
        canIgnore: false,
        ignoreCount: count,
        remainingIgnores: 0,
      });
      return false;
    }
    const nextPersisted = recordUpdateIgnore(persisted, release.version, now());
    persisted = nextPersisted;
    dismissedVersionInSession = release.version;
    try {
      await options.storage?.setItem(
        APP_UPDATE_STORAGE_KEY,
        serializeUpdateIgnoreState(nextPersisted),
      );
    } catch {
      // 存储失败不阻塞当前会话关闭，内存仍保留计数
    }
    emit({
      ...state,
      dialogOpen: false,
      canIgnore: false,
      ignoreCount: nextPersisted.ignoreCount,
      remainingIgnores: Math.max(0, MAX_IGNORE_COUNT - nextPersisted.ignoreCount),
    });
    return true;
  };

  const openPrompt = (): boolean => {
    if (!state.latestRelease || !state.hasUpdate) return false;
    const count = ignoreCountForVersion(persisted, state.latestRelease.version);
    const remaining = Math.max(0, MAX_IGNORE_COUNT - count);
    emit({
      ...state,
      dialogOpen: true,
      canIgnore: remaining > 0,
      ignoreCount: count,
      remainingIgnores: remaining,
    });
    return true;
  };

  const onForeground = async (): Promise<void> => {
    if (state.dialogOpen) return;
    if (state.lastCheckedAtMs !== null && now() - state.lastCheckedAtMs < foregroundCooldownMs) {
      return;
    }
    await check({ force: false });
  };

  const start = (): void => {
    if (intervalId !== null) return;
    void check({ force: false });
    if (pollIntervalMs > 0) {
      intervalId = setInterval(() => {
        void check({ force: false });
      }, pollIntervalMs);
    }
  };

  const stop = (): void => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  return {
    snapshot: () => state,
    hydrate,
    check,
    onForeground,
    ignoreCurrent,
    openPrompt,
    start,
    stop,
  };
}
