// LobeHub 模型列表语法、服务商草稿校验、服务商视图构建与连通性测试。
//
// 从 `local/ai.ts`（1932 行）拆出。全部是纯函数 / 与 store 打交道的无状态函数，
// 不依赖 `LocalAiEngine` 的实例状态。

import {
  HostApiError,
  type ApprovalRequestView,
  type ConversationList,
  type MessageDto,
  type MessagePage,
  type MessagePartDto,
  type MessageSearchHit,
  type MessageSearchResult,
  type ProviderModelView,
  type ProvidersResponse,
  type ProviderView,
  type ReflectResponse,
  type RegisteredToolView,
  type RunCreated,
  type RunEvent,
  type RunPage,
  type StandingApprovalsResponse,
} from "../../http.ts";
import { applyAgendaInput, dateKeyOf, expandRecord, startOfDay, uuid } from "../model.ts";
import { localEnabledTools } from "../../../lib/connectors.ts";
import { allowsKeylessBaseUrl } from "../../../lib/aiModel.ts";
import { focusEntityId, focusTitle } from "../timer.ts";
import type {
  LocalMemory,
  LocalMessage,
  LocalProvidersDoc,
  LocalSnapshot,
  LocalStore,
  StoredLocalProvider,
} from "../store.ts";

/* ───────────────────── LobeHub 模型列表解析 ───────────────────── */

type CapabilityKey = "fc" | "vision" | "image_output" | "reasoning" | "search" | "video" | "file";

export interface ParsedModelSpec {
  id: string;
  deployment: string | null;
  display_name: string;
  max_tokens: number | null;
  capabilities: CapabilityKey[];
}

export interface ModelListOutcome {
  readonly models: ParsedModelSpec[];
  readonly warnings: string[];
}

function parseCapability(raw: string): CapabilityKey | null {
  switch (raw.trim().toLowerCase()) {
    case "fc":
      return "fc";
    case "vision":
      return "vision";
    case "imageoutput":
    case "image_output":
      return "image_output";
    case "reasoning":
      return "reasoning";
    case "search":
      return "search";
    case "video":
      return "video";
    case "file":
      return "file";
    default:
      return null;
  }
}

export function parseModelList(input: string, builtin: readonly ParsedModelSpec[] = []): ModelListOutcome {
  const models: ParsedModelSpec[] = builtin.map((m) => ({
    ...m,
    capabilities: [...m.capabilities],
  }));
  const warnings: string[] = [];

  for (const rawEntry of input.split(",")) {
    const entry = rawEntry.trim();
    if (entry.length === 0) continue;

    let action: "add" | "hide" | "override" = "override";
    let rest = entry;
    if (entry.startsWith("-")) {
      action = "hide";
      rest = entry.slice(1).trim();
    } else if (entry.startsWith("+")) {
      action = "add";
      rest = entry.slice(1).trim();
    }

    if (action === "hide" && rest.toLowerCase() === "all") {
      models.length = 0;
      continue;
    }
    if (rest.length === 0) {
      warnings.push(`「${entry}」缺少模型名，已忽略`);
      continue;
    }

    const lt = rest.indexOf("<");
    let head = rest;
    let capsRaw: string | null = null;
    if (lt >= 0) {
      const gt = rest.indexOf(">", lt);
      if (gt < 0) {
        warnings.push(`「${rest}」的 \`<\` 没有闭合，已忽略`);
        continue;
      }
      head = rest.slice(0, lt).trim();
      capsRaw = rest.slice(lt + 1, gt);
    }

    const eq = head.indexOf("=");
    const left = (eq >= 0 ? head.slice(0, eq) : head).trim();
    const displayRaw = eq >= 0 ? head.slice(eq + 1).trim() : "";
    const display = displayRaw.length > 0 ? displayRaw : null;

    const arrow = left.indexOf("->");
    const id = (arrow >= 0 ? left.slice(0, arrow) : left).trim();
    const deployRaw = arrow >= 0 ? left.slice(arrow + 2).trim() : "";
    const deployment = deployRaw.length > 0 ? deployRaw : null;

    if (id.length === 0) {
      warnings.push(`「${entry}」缺少模型 ID，已忽略`);
      continue;
    }
    if (action === "hide") {
      for (let i = models.length - 1; i >= 0; i -= 1) {
        if (models[i].id === id) models.splice(i, 1);
      }
      continue;
    }

    let maxTokens: number | null = null;
    const caps: CapabilityKey[] = [];
    const capWarnings: string[] = [];
    if (capsRaw !== null) {
      const fields = capsRaw
        .split(":")
        .map((f) => f.trim())
        .filter((f) => f.length > 0);
      for (let i = 0; i < fields.length; i += 1) {
        const field = fields[i];
        const isPosInt = /^\d+$/.test(field) && Number.parseInt(field, 10) > 0;
        if (i === 0 && isPosInt) {
          maxTokens = Number.parseInt(field, 10);
          continue;
        }
        if (i > 0 && /^\d+$/.test(field)) {
          capWarnings.push(
            `上下文长度必须写在尖括号的**第一位**（例如 \`<8192:fc>\`），\`${field}\` 已按能力标签忽略`,
          );
          continue;
        }
        const parsed = parseCapability(field);
        if (parsed !== null) {
          if (!caps.includes(parsed)) caps.push(parsed);
        } else {
          capWarnings.push(`未知的能力标签 \`${field}\`，已忽略`);
        }
      }
    }

    const existing = models.find((m) => m.id === id);
    if (action === "override" && !existing) {
      warnings.push(`「${entry}」试图修改一个不存在的模型 \`${id}\`：想新增请在前面加 \`+\`，已忽略`);
      continue;
    }
    if (existing) {
      if (deployment !== null) existing.deployment = deployment;
      if (display !== null) existing.display_name = display;
      if (maxTokens !== null) existing.max_tokens = maxTokens;
      for (const cap of caps) {
        if (!existing.capabilities.includes(cap)) existing.capabilities.push(cap);
      }
    } else {
      models.push({
        id,
        deployment,
        display_name: display ?? id,
        max_tokens: maxTokens,
        capabilities: caps,
      });
    }
    if (capWarnings.length > 0) warnings.push(capWarnings[0]);
  }

  return { models, warnings };
}

/* ───────────────────── 服务商注册表与校验 ───────────────────── */

export function maskApiKey(raw: string): string {
  const chars = [...raw];
  if (chars.length === 0) return "";
  if (chars.length < 12) return "•".repeat(chars.length);
  return `${chars.slice(0, 4).join("")}••••••${chars.slice(-4).join("")}`;
}

export function isLocalEndpoint(baseUrl: string): boolean {
  return allowsKeylessBaseUrl(baseUrl);
}

const VALID_API_FORMATS = new Set(["chat", "responses"]);
const VALID_REASONING_DIALECTS = new Set(["none", "openai", "deepseek", "anthropic", "gemini"]);

export function validateProviderDraft(draft: {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelList: string;
  readonly enabled?: boolean;
  readonly apiFormat?: string;
  readonly reasoningDialect?: string;
  readonly reasoningEffort?: string;
  readonly customHeaders?: readonly { readonly key: string; readonly value: string }[];
}): { ok: true; value: StoredLocalProvider } | { ok: false; error: string } {
  const id = draft.id.trim().toLowerCase();
  if (id.length === 0) {
    return { ok: false, error: "服务商标识不能为空" };
  }
  if (!/^[a-z0-9_-]+$/.test(id)) {
    return { ok: false, error: `服务商标识 \`${id}\` 只能用英文小写字母、数字、\`-\`、\`_\`` };
  }
  const baseUrl = draft.baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(baseUrl)) {
    return { ok: false, error: "服务商地址必须以 http:// 或 https:// 开头" };
  }
  if (baseUrl.endsWith("/chat/completions") || baseUrl.endsWith("/responses")) {
    return {
      ok: false,
      error: "服务商地址不要带 /chat/completions 或 /responses：这里要填到 /v1 这一层（例如 https://host/v1）",
    };
  }
  const apiFormat = (draft.apiFormat ?? "chat").trim().toLowerCase() || "chat";
  if (!VALID_API_FORMATS.has(apiFormat)) {
    return { ok: false, error: `不支持的 API 协议格式：${apiFormat}（可选 chat 或 responses）` };
  }
  const dialect = (draft.reasoningDialect ?? "none").trim().toLowerCase() || "none";
  const reasoningDialect = VALID_REASONING_DIALECTS.has(dialect) ? dialect : "none";
  const effort = (draft.reasoningEffort ?? "off").trim().toLowerCase() || "off";
  const name = draft.name.trim() || id;
  const customHeaders = (draft.customHeaders ?? [])
    .map((header) => ({ key: header.key.trim(), value: header.value }))
    .filter((header) => header.key.length > 0);
  return {
    ok: true,
    value: {
      id,
      name,
      base_url: baseUrl,
      api_key: draft.apiKey.trim(),
      model_list: draft.modelList.trim(),
      enabled: draft.enabled ?? true,
      api_format: apiFormat,
      reasoning_dialect: reasoningDialect,
      reasoning_effort: effort,
      custom_headers: customHeaders,
    },
  };
}

interface ResolvedActiveModel {
  readonly provider: StoredLocalProvider;
  readonly model: ParsedModelSpec | null;
  readonly requestedMissing: string | null;
}

function parseProviderModels(stored: StoredLocalProvider): ModelListOutcome {
  return parseModelList(stored.model_list, []);
}

function defaultModelOf(models: readonly ParsedModelSpec[]): ParsedModelSpec | null {
  return models.find((m) => m.capabilities.includes("fc")) ?? models[0] ?? null;
}

export function resolveActiveProvider(doc: LocalProvidersDoc): ResolvedActiveModel | null {
  const enabled = doc.providers.filter((p) => p.enabled);
  if (enabled.length === 0) return null;

  const requestedProviderId = doc.active_provider?.trim() || null;
  const explicitProvider = requestedProviderId
    ? enabled.find((p) => p.id === requestedProviderId)
    : undefined;

  const requested = doc.active_model?.trim() || null;
  if (requested !== null) {
    // 指定了服务商归属时先看该服务商；否则按模型名在已启用服务商中匹配（支持跨服务商切换）。
    if (explicitProvider) {
      const found = parseProviderModels(explicitProvider).models.find((m) => m.id === requested);
      if (found) {
        return { provider: explicitProvider, model: found, requestedMissing: null };
      }
    }
    for (const provider of enabled) {
      const outcome = parseProviderModels(provider);
      const found = outcome.models.find((m) => m.id === requested);
      if (found) {
        return { provider, model: found, requestedMissing: null };
      }
    }
    const fallback = explicitProvider ?? enabled[0];
    return {
      provider: fallback,
      model: defaultModelOf(parseProviderModels(fallback).models),
      requestedMissing: requested,
    };
  }

  const first = explicitProvider ?? enabled[0];
  return {
    provider: first,
    model: defaultModelOf(parseProviderModels(first).models),
    requestedMissing: null,
  };
}

export function buildProvidersResponse(doc: LocalProvidersDoc): ProvidersResponse {
  const warnings: string[] = [];
  const providers: ProviderView[] = doc.providers.map((stored) => {
    const outcome = parseProviderModels(stored);
    warnings.push(...outcome.warnings);
    const models: ProviderModelView[] = outcome.models.map((m) => ({
      id: m.id,
      display_name: m.display_name,
      deployment: m.deployment,
      max_tokens: m.max_tokens,
      supports_tools: m.capabilities.includes("fc"),
      capabilities: [...m.capabilities],
    }));
    const baseUrl = stored.base_url;
    return {
      id: stored.id,
      name: stored.name || stored.id,
      base_url: baseUrl,
      enabled: stored.enabled,
      is_local: allowsKeylessBaseUrl(baseUrl),
      has_key: stored.api_key.trim().length > 0,
      api_key: maskApiKey(stored.api_key),
      api_format: stored.api_format === "responses" ? "responses" : "chat",
      reasoning_dialect: stored.reasoning_dialect ?? "none",
      reasoning_effort: stored.reasoning_effort ?? "off",
      custom_headers: (stored.custom_headers ?? []).map((header) => ({
        key: header.key,
        value: header.value,
      })),
      models,
    };
  });

  const resolved = resolveActiveProvider(doc);
  const active = resolved
    ? {
        provider: resolved.provider.id,
        model: resolved.model?.id ?? "",
        requested_missing: resolved.requestedMissing,
      }
    : null;

  return {
    configured: providers.length > 0,
    providers,
    active,
    warnings,
    config_path: "本机存储（rein.local.v1）",
  };
}

export function providerHeaders(provider: StoredLocalProvider): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider.api_key.trim().length > 0) {
    headers.authorization = `Bearer ${provider.api_key.trim()}`;
  }
  if (provider.base_url.includes("opencode.ai")) {
    headers["x-opencode-session"] = "rein-local";
  }
  for (const header of provider.custom_headers ?? []) {
    const key = header.key.trim();
    if (key.length === 0) continue;
    const existing = Object.keys(headers).find((name) => name.toLowerCase() === key.toLowerCase());
    if (existing) delete headers[existing];
    headers[key] = header.value;
  }
  return headers;
}

/** 从上游 `GET {base}/models` 拉取模型列表（本地免 Key 可用）。 */
export async function listLocalProviderModels(
  baseUrl: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch = fetch,
): Promise<{ id: string; context_window: number | null; supports_tools: boolean }[]> {
  const response = await fetchFn(`${baseUrl.trim().replace(/\/+$/, "")}/models`, {
    method: "GET",
    headers,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}：${text.slice(0, 180)}`);
  }
  interface RawRemoteModel {
    id?: unknown;
    name?: unknown;
    context_length?: unknown;
    context_window?: unknown;
  }
  const parsed = JSON.parse(text) as {
    data?: RawRemoteModel[];
    models?: RawRemoteModel[];
  };
  const rawList: RawRemoteModel[] = Array.isArray(parsed.data)
    ? parsed.data
    : Array.isArray(parsed.models)
      ? parsed.models
      : [];
  const seen = new Set<string>();
  const out: { id: string; context_window: number | null; supports_tools: boolean }[] = [];
  for (const item of rawList) {
    const rawId = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
    const id = rawId.trim();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    const ctx = item.context_length ?? item.context_window;
    out.push({
      id,
      context_window: typeof ctx === "number" && Number.isFinite(ctx) && ctx > 0 ? ctx : null,
      supports_tools: true,
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

export async function testLocalProvider(
  doc: LocalProvidersDoc,
  id: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: number; model_count?: number; message: string }> {
  const provider = doc.providers.find((p) => p.id === id);
  if (!provider) {
    return { ok: false, message: `没有标识为 \`${id}\` 的服务商` };
  }
  if (provider.api_key.trim().length === 0 && !isLocalEndpoint(provider.base_url)) {
    return { ok: false, message: "还没有填 API Key：请先填写密钥再测试" };
  }
  try {
    const response = await fetchFn(`${provider.base_url}/models`, {
      method: "GET",
      headers: providerHeaders(provider),
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: `HTTP ${response.status}：${text.slice(0, 180)}`,
      };
    }
    let count: number | undefined;
    try {
      const parsed = JSON.parse(text) as { data?: unknown[]; models?: unknown[] };
      if (Array.isArray(parsed.data)) count = parsed.data.length;
      else if (Array.isArray(parsed.models)) count = parsed.models.length;
    } catch {
      // 非标准 JSON 也视为连通
    }
    return {
      ok: true,
      status: response.status,
      model_count: count,
      message:
        count !== undefined
          ? `连接成功，该服务商当前可见 ${count} 个模型`
          : "连接成功",
    };
  } catch (error) {
    return {
      ok: false,
      message: `无法连接 ${provider.base_url}：${String(error)}`,
    };
  }
}

/* ───────────────────── 全文检索与记忆检索 ───────────────────── */

