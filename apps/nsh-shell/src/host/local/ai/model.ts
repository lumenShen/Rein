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
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.startsWith("192.168.") ||
      host.startsWith("10.")
    );
  } catch {
    return false;
  }
}

export function validateProviderDraft(draft: {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelList: string;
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
  if (baseUrl.endsWith("/chat/completions")) {
    return {
      ok: false,
      error: "服务商地址不要带 /chat/completions：这里要填到 /v1 这一层（例如 https://host/v1）",
    };
  }
  const name = draft.name.trim() || id;
  return {
    ok: true,
    value: {
      id,
      name,
      base_url: baseUrl,
      api_key: draft.apiKey.trim(),
      model_list: draft.modelList.trim(),
      enabled: true,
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

  const requested = doc.active_model?.trim() || null;
  if (requested !== null) {
    // 优先在所有已启用服务商中查找被点名的模型（支持多服务商切换）。
    for (const provider of enabled) {
      const outcome = parseProviderModels(provider);
      const found = outcome.models.find((m) => m.id === requested);
      if (found) {
        return { provider, model: found, requestedMissing: null };
      }
    }
    const first = enabled[0];
    return {
      provider: first,
      model: defaultModelOf(parseProviderModels(first).models),
      requestedMissing: requested,
    };
  }

  const first = enabled[0];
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
    return {
      id: stored.id,
      name: stored.name || stored.id,
      base_url: stored.base_url,
      enabled: stored.enabled,
      has_key: stored.api_key.trim().length > 0,
      api_key: maskApiKey(stored.api_key),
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
  return headers;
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

