// 服务器与账号配置管理：支持本机默认服、局域网个人服与自托管 HTTPS 服务器。
//
// 为什么独立成纯逻辑模块：
// - 校验、归一化、序列化和预设模板不依赖 NSH 运行时，可以在 Node 单测里直接覆盖；
// - 解析本地存储必须容错：坏一条丢一条，绝不能因为一条脏配置让应用连不上默认服务；
// - 至少始终保留一个可用的内置本机配置（`local-dev`），防止用户删光所有服务器后无处回退。

import type { HostApiConfig } from "./http";

/** 存储键。带 v1：结构变化时升级键名，不污染旧版本。 */
export const SERVER_PROFILES_STORAGE_KEY = "rein.server.profiles.v1";

/** 内置本机开发服的默认配置常量（与 `host/config.ts` 保持唯一事实源）。 */
export const DEFAULT_LOCAL_SERVER_ID = "local-dev";
export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:8080";
export const DEFAULT_LOCAL_ACCOUNT_ID = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";
export const DEFAULT_LOCAL_DEVICE_ID = "dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813";

export type ServerAuthMode = "insecure-dev" | "ticket";

export interface ServerProfile {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly authMode: ServerAuthMode;
  readonly accountId: string;
  readonly deviceId: string;
  readonly ticket: string;
  readonly builtin?: boolean;
  readonly note?: string;
}

export interface ServerProfilesState {
  readonly activeId: string;
  readonly profiles: readonly ServerProfile[];
  /** 用户主动选择「仅本机使用」时为 true：启动不自动连接服务器，随时可在设置页重连同步。 */
  readonly offlineOnly?: boolean;
}

export interface ServerProfileDraft {
  readonly id?: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly authMode: ServerAuthMode;
  readonly accountId: string;
  readonly deviceId: string;
  readonly ticket: string;
  readonly note?: string;
}

export interface ServerPresetTemplate {
  readonly id: string;
  readonly label: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly authMode: ServerAuthMode;
  readonly note: string;
}

export const SERVER_PRESETS: readonly ServerPresetTemplate[] = [
  {
    id: "preset-local",
    label: "本机开发服",
    name: "本机开发服",
    baseUrl: "http://127.0.0.1:8080",
    authMode: "insecure-dev",
    note: "本机 rein-server 默认端口",
  },
  {
    id: "preset-lan",
    label: "局域网个人服",
    name: "局域网个人服务器",
    baseUrl: "http://192.168.1.100:8080",
    authMode: "insecure-dev",
    note: "家庭 NAS / 局域网主机",
  },
  {
    id: "preset-https",
    label: "自托管 HTTPS",
    name: "个人云服务器",
    baseUrl: "https://rein.example.com",
    authMode: "ticket",
    note: "公网反向代理 + 票据认证",
  },
];

const MAX_PROFILES = 24;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_EVEN_RE = /^[0-9a-f]+$/i;

export function defaultLocalProfile(): ServerProfile {
  return {
    id: DEFAULT_LOCAL_SERVER_ID,
    name: "本机默认服务",
    baseUrl: DEFAULT_LOCAL_BASE_URL,
    authMode: "insecure-dev",
    accountId: DEFAULT_LOCAL_ACCOUNT_ID,
    deviceId: DEFAULT_LOCAL_DEVICE_ID,
    ticket: "",
    builtin: true,
    note: "开发机本地 rein-server（127.0.0.1:8080）",
  };
}

export function defaultServerProfilesState(): ServerProfilesState {
  const local = defaultLocalProfile();
  return { activeId: local.id, profiles: [local] };
}

/**
 * 归一化服务器地址。
 *
 * 允许用户输入裸主机/IP（如 `192.168.1.10:8080` 或 `rein.mydomain.com`）：
 * - 本机/内网 IP 或带端口的裸地址默认补 `http://`；
 * - 其它裸域名默认补 `https://`；
 * - 去掉尾部斜杠与路径噪声后的根地址（保留显式子路径，仅去尾斜杠）。
 */
export function normalizeServerUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "请输入服务器地址，例如 http://127.0.0.1:8080" };
  }
  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    const looksLocal =
      /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(candidate) ||
      /:\d+($|\/)/.test(candidate);
    candidate = `${looksLocal ? "http" : "https"}://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "服务器地址格式无效，请检查协议、主机名与端口" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "服务器地址只支持 http:// 或 https://" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "服务器地址缺少主机名" };
  }
  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  return { ok: true, url: normalized };
}

/** 校验 `acc_<uuid>` 或 `dev_<uuid>` 形状。 */
export function isValidPrefixedId(value: string, prefix: "acc_" | "dev_"): boolean {
  const trimmed = value.trim();
  if (!trimmed.startsWith(prefix)) return false;
  return UUID_RE.test(trimmed.slice(prefix.length));
}

function randomHex(bytes: number): string {
  const out = new Uint8Array(bytes);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(out);
  } else {
    for (let i = 0; i < bytes; i += 1) {
      out[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 生成符合 UUIDv4 形状的随机标识（服务端 `AccountId::parse` / `DeviceId::parse` 可直接通过）。 */
export function generateUuid(): string {
  const hex = randomHex(16).split("");
  // version 4 + variant 10xx
  hex[12] = "4";
  const variant = (Number.parseInt(hex[16], 16) & 0x3) | 0x8;
  hex[16] = variant.toString(16);
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

export function generateAccountId(): string {
  return `acc_${generateUuid()}`;
}

export function generateDeviceId(): string {
  return `dev_${generateUuid()}`;
}

export function generateProfileId(): string {
  return `srv_${randomHex(6)}`;
}

/** 校验并构造可保存的 `ServerProfile`。 */
export function validateProfileDraft(
  draft: ServerProfileDraft,
  existing?: ServerProfile,
): { ok: true; profile: ServerProfile } | { ok: false; error: string } {
  const name = draft.name.trim();
  if (name.length === 0) {
    return { ok: false, error: "请填写服务器名称，方便在列表中区分" };
  }
  const normalizedUrl = normalizeServerUrl(draft.baseUrl);
  if (!normalizedUrl.ok) {
    return normalizedUrl;
  }

  const authMode: ServerAuthMode = draft.authMode === "ticket" ? "ticket" : "insecure-dev";
  const accountId = draft.accountId.trim();
  const deviceId = draft.deviceId.trim() || DEFAULT_LOCAL_DEVICE_ID;
  const ticket = draft.ticket.trim();

  if (authMode === "ticket") {
    if (ticket.length === 0) {
      return { ok: false, error: "票据模式必须填写连接票据（十六进制字符串）" };
    }
    if (ticket.length % 2 !== 0 || !HEX_EVEN_RE.test(ticket)) {
      return { ok: false, error: "连接票据格式不正确：应为偶数长度的十六进制字符串" };
    }
  } else {
    if (accountId.length === 0) {
      return { ok: false, error: "开发身份模式必须填写账号 ID（形如 acc_<uuid>）" };
    }
    if (!isValidPrefixedId(accountId, "acc_")) {
      return { ok: false, error: "账号 ID 格式需为 acc_<uuid>，可点击「随机生成」" };
    }
  }

  if (deviceId.length > 0 && !isValidPrefixedId(deviceId, "dev_")) {
    return { ok: false, error: "设备 ID 格式需为 dev_<uuid>，可点击「随机生成」" };
  }

  const id = draft.id?.trim() || existing?.id || generateProfileId();
  return {
    ok: true,
    profile: {
      id,
      name,
      baseUrl: normalizedUrl.url,
      authMode,
      accountId: authMode === "insecure-dev" ? accountId : accountId,
      deviceId,
      ticket: authMode === "ticket" ? ticket : "",
      builtin: existing?.builtin === true ? true : undefined,
      note: draft.note?.trim() || undefined,
    },
  };
}

/** 将 `ServerProfile` 转为 `HttpHostApi` / `ws.ts` 使用的 `HostApiConfig`。 */
export function profileToHostConfig(profile: ServerProfile): HostApiConfig {
  if (profile.authMode === "ticket") {
    return {
      baseUrl: profile.baseUrl,
      ticket: profile.ticket,
      deviceId: profile.deviceId || DEFAULT_LOCAL_DEVICE_ID,
      accountId: profile.accountId || undefined,
    };
  }
  return {
    baseUrl: profile.baseUrl,
    accountId: profile.accountId || DEFAULT_LOCAL_ACCOUNT_ID,
    deviceId: profile.deviceId || DEFAULT_LOCAL_DEVICE_ID,
  };
}

/** 读取当前激活的服务器配置；若 activeId 失效则回退第一项。 */
export function activeServerProfile(state: ServerProfilesState): ServerProfile {
  return state.profiles.find((p) => p.id === state.activeId) ?? state.profiles[0] ?? defaultLocalProfile();
}

/** 新增或更新配置并可选择立即激活。 */
export function upsertServerProfile(
  state: ServerProfilesState,
  profile: ServerProfile,
  activate = true,
): ServerProfilesState {
  const index = state.profiles.findIndex((item) => item.id === profile.id);
  const nextProfiles =
    index >= 0
      ? state.profiles.map((item, i) => (i === index ? profile : item))
      : [...state.profiles, profile].slice(0, MAX_PROFILES);
  return {
    activeId: activate ? profile.id : state.activeId,
    profiles: nextProfiles,
    offlineOnly: activate ? false : state.offlineOnly,
  };
}

/** 删除自定义服务器（内置项不允许删除）；若删掉的是当前激活项，自动切回第一项。 */
export function removeServerProfile(state: ServerProfilesState, id: string): ServerProfilesState {
  const target = state.profiles.find((item) => item.id === id);
  if (!target || target.builtin) {
    return state;
  }
  const nextProfiles = state.profiles.filter((item) => item.id !== id);
  if (nextProfiles.length === 0) {
    return defaultServerProfilesState();
  }
  const activeId = state.activeId === id ? nextProfiles[0].id : state.activeId;
  return { activeId, profiles: nextProfiles };
}

function parseSingleProfile(raw: unknown): ServerProfile | null {
  if (raw === null || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const name = typeof item.name === "string" ? item.name.trim() : "";
  const rawUrl = typeof item.baseUrl === "string" ? item.baseUrl.trim() : "";
  if (!id || !name || !rawUrl) return null;
  const urlRes = normalizeServerUrl(rawUrl);
  if (!urlRes.ok) return null;
  const authMode: ServerAuthMode = item.authMode === "ticket" ? "ticket" : "insecure-dev";
  const accountId = typeof item.accountId === "string" ? item.accountId.trim() : "";
  const deviceId = typeof item.deviceId === "string" ? item.deviceId.trim() : DEFAULT_LOCAL_DEVICE_ID;
  const ticket = typeof item.ticket === "string" ? item.ticket.trim() : "";
  if (authMode === "ticket" && !ticket) return null;
  if (authMode === "insecure-dev" && !accountId) return null;
  return {
    id,
    name,
    baseUrl: urlRes.url,
    authMode,
    accountId,
    deviceId: deviceId || DEFAULT_LOCAL_DEVICE_ID,
    ticket,
    builtin: item.builtin === true || id === DEFAULT_LOCAL_SERVER_ID ? true : undefined,
    note: typeof item.note === "string" && item.note.trim().length > 0 ? item.note.trim() : undefined,
  };
}

/** 容错反序列化：空、损坏、缺失内置服都会安全补齐。 */
export function parseServerProfiles(raw: string | null): ServerProfilesState {
  if (raw === null || raw.trim().length === 0) {
    return defaultServerProfilesState();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultServerProfilesState();
  }
  if (parsed === null || typeof parsed !== "object") {
    return defaultServerProfilesState();
  }
  const obj = parsed as Record<string, unknown>;
  const list = Array.isArray(obj.profiles)
    ? obj.profiles
        .map(parseSingleProfile)
        .filter((item): item is ServerProfile => item !== null)
    : [];

  const byId = new Map<string, ServerProfile>();
  for (const item of list) {
    byId.set(item.id, item);
  }
  if (!byId.has(DEFAULT_LOCAL_SERVER_ID)) {
    byId.set(DEFAULT_LOCAL_SERVER_ID, defaultLocalProfile());
  }
  const profiles = [...byId.values()].slice(0, MAX_PROFILES);
  const requestedActive = typeof obj.activeId === "string" ? obj.activeId.trim() : "";
  const activeId = profiles.some((p) => p.id === requestedActive)
    ? requestedActive
    : DEFAULT_LOCAL_SERVER_ID;
  const offlineOnly = obj.offlineOnly === true;
  return offlineOnly ? { activeId, profiles, offlineOnly: true } : { activeId, profiles };
}

export function serializeServerProfiles(state: ServerProfilesState): string {
  return JSON.stringify({
    activeId: state.activeId,
    profiles: state.profiles,
    ...(state.offlineOnly === true ? { offlineOnly: true } : {}),
  });
}

/** 从 URL 中提取简短主机显示（如 `127.0.0.1:8080` / `rein.example.com`）。 */
export function serverHostLabel(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    return parsed.host;
  } catch {
    return baseUrl;
  }
}
