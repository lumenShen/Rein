// 本机 AI 引擎：服务商注册表、LobeHub 模型列表语法、直连 OpenAI 兼容 API、
// 本地工具循环与审批台、全文检索、记忆检索与每日 Reflect。
//
// 设计目标：
// 1. **不连 rein-server 也能完整使用 AI 助手**：用户可在「AI 设置」中配置本地 Ollama / vLLM
//    （如 `http://127.0.0.1:11434/v1`）或任意 OpenAI 兼容服务商，客户端直连完成对话与工具调用；
// 2. **零配置完全离线也可用**：尚未配置任何模型服务商时，仍可通过同一套工具与审批链路
//    处理本机常用指令（查时间、查日程、添日程、查专注、记笔记），并诚实说明如何配置模型；
// 3. **与服务端协议逐字段对齐**：返回形状与 `routes_providers.rs`、`routes_run.rs`、
//    `routes_search.rs`、`reflect.rs` 保持一致；API Key 永不以明文离开本模块。
//
// 边界：不依赖 NSH 运行时（`fetch` 可由全局或测试注入），供 `LocalHostApi` 与 `node --test` 共用。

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
} from "../http";
import { applyAgendaInput, dateKeyOf, expandRecord, startOfDay, uuid } from "./model";
import { localEnabledTools } from "../../lib/connectors";
import { focusEntityId, focusTitle } from "./timer";
import type {
  LocalMemory,
  LocalMessage,
  LocalProvidersDoc,
  LocalSnapshot,
  LocalStore,
  StoredLocalProvider,
} from "./store";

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

function resolveActiveProvider(doc: LocalProvidersDoc): ResolvedActiveModel | null {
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

function providerHeaders(provider: StoredLocalProvider): Record<string, string> {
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

const MAX_SEARCH_QUERY = 120;
const MAX_CONVERSATIONS_SCANNED = 200;
const SNIPPET_CONTEXT_CHARS = 24;

export function searchProjection(msg: Pick<LocalMessage, "text" | "parts">): string {
  if (!msg.parts || msg.parts.length === 0) return msg.text;
  const chunks: string[] = [];
  for (const part of msg.parts) {
    if (part.kind === "text") chunks.push(part.text);
    else if (part.kind === "step") chunks.push(part.title);
    else if (part.kind === "card") chunks.push(`${part.card.title} ${part.card.body}`);
    else if (part.kind === "attachment") chunks.push(part.attachment.name);
  }
  const joined = chunks.join(" ").trim();
  return joined.length > 0 ? joined : msg.text;
}

function buildSnippet(text: string, needleLower: string): string | null {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(needleLower);
  if (idx < 0) return null;
  const chars = [...text];
  const prefixChars = [...text.slice(0, idx)].length;
  const needleChars = [...needleLower].length;
  const from = Math.max(0, prefixChars - SNIPPET_CONTEXT_CHARS);
  const to = Math.min(chars.length, prefixChars + needleChars + SNIPPET_CONTEXT_CHARS);
  let out = from > 0 ? "…" : "";
  for (let i = from; i < to; i += 1) {
    if (i === prefixChars) out += "[";
    out += chars[i];
    if (i + 1 === prefixChars + needleChars) out += "]";
  }
  if (to < chars.length) out += "…";
  return out;
}

export function searchLocalMessages(
  snapshot: LocalSnapshot,
  query: string,
  options: { conversationId?: string; limit?: number } = {},
): MessageSearchResult {
  const needle = query.trim();
  if (needle.length === 0 || needle.length > MAX_SEARCH_QUERY) {
    return { hits: [], scanned_conversations: 0, truncated: false };
  }
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)));
  const needleLower = needle.toLowerCase();

  const sortedConvs = [...snapshot.conversations]
    .sort((a, b) => b.updated_at - a.updated_at)
    .filter((c) => !options.conversationId || c.conversation_id === options.conversationId);
  const truncated = sortedConvs.length > MAX_CONVERSATIONS_SCANNED;
  const scannedConvs = sortedConvs.slice(0, MAX_CONVERSATIONS_SCANNED);

  const byConv = new Map<string, LocalMessage[]>();
  for (const msg of snapshot.messages) {
    const list = byConv.get(msg.conversation_id) ?? [];
    list.push(msg);
    byConv.set(msg.conversation_id, list);
  }

  const hits: MessageSearchHit[] = [];
  for (const conv of scannedConvs) {
    const list = (byConv.get(conv.conversation_id) ?? []).slice().sort((a, b) => b.seq - a.seq);
    for (const msg of list) {
      if (hits.length >= limit) break;
      const text = searchProjection(msg);
      const snippet = buildSnippet(text, needleLower);
      if (snippet !== null) {
        hits.push({
          message_id: msg.message_id,
          conversation_id: conv.conversation_id,
          role: msg.role,
          snippet,
        });
      }
    }
    if (hits.length >= limit) break;
  }

  return {
    hits,
    scanned_conversations: scannedConvs.length,
    truncated,
  };
}

function charBigrams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/\s+/g, "");
  const chars = [...clean];
  const set = new Set<string>();
  for (let i = 0; i < chars.length; i += 1) {
    if (i + 1 < chars.length) set.add(chars[i] + chars[i + 1]);
    else set.add(chars[i]);
  }
  return set;
}

export function retrieveLocalMemories(
  memories: readonly LocalMemory[],
  prompt: string,
  nowMs: number,
  limit = 5,
): string[] {
  if (memories.length === 0 || limit <= 0) return [];
  const queryGrams = charBigrams(prompt);
  const scored = memories.map((memory) => {
    const memGrams = charBigrams(memory.content);
    let overlap = 0;
    for (const gram of queryGrams) {
      if (memGrams.has(gram)) overlap += 1;
    }
    const textScore = queryGrams.size > 0 ? overlap / queryGrams.size : 0;
    const ageMs = Math.max(0, nowMs - memory.created_at);
    const recency = Math.max(0, 1 - ageMs / (30 * 86_400_000));
    const score = textScore * 0.6 + Math.min(1, Math.max(0, memory.confidence)) * 0.25 + recency * 0.15;
    return { memory, score };
  });
  scored.sort((a, b) => b.score - a.score || b.memory.created_at - a.memory.created_at);
  return scored.slice(0, limit).map((item) => item.memory.content);
}

/* ───────────────────── 每日 Reflect ───────────────────── */

const MAX_REFLECT_ITEMS = 5;
const MAX_ITEM_CHARS = 200;
const SENSITIVE_NEEDLES = [
  "sk-",
  "oc_sk_",
  "api_key",
  "apikey",
  "password",
  "passwd",
  "token",
  "secret",
];

export function isSensitiveContent(text: string): boolean {
  const lower = text.toLowerCase();
  return SENSITIVE_NEEDLES.some((needle) => lower.includes(needle));
}

export function parseReflectCandidates(raw: string): string[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) {
    throw new Error(`模型没有返回 JSON 数组：${raw.slice(0, 200)}`);
  }
  const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("模型返回的不是数组");
  }
  const out: string[] = [];
  for (const item of parsed) {
    const value =
      typeof item === "string"
        ? item
        : typeof item === "object" && item !== null && typeof (item as { content?: unknown }).content === "string"
          ? (item as { content: string }).content
          : null;
    if (value === null) continue;
    const trimmed = [...value.trim()].slice(0, MAX_ITEM_CHARS).join("");
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
}

function buildReflectPrompt(material: readonly string[]): string {
  return [
    "下面是你和用户今天的对话摘录与笔记。",
    "",
    `请提炼出**值得长期记住**的事实，最多 ${MAX_REFLECT_ITEMS} 条：`,
    "- 用户的偏好、习惯、忌讳",
    "- 用户的身份信息（称呼、职业、所在城市这类）",
    "- 重要的长期安排",
    "",
    "要求：",
    `1. 每条一句话，中文，不超过 ${MAX_ITEM_CHARS} 字；`,
    "2. 只写**关于用户的事实**，不要写「今天聊了什么」；",
    "3. 不确定的不要写；没有值得记的就返回空数组 [];",
    "4. 只输出 JSON 数组，不要任何解释、不要代码块标记：",
    '[{"content": "..."}]',
    "",
    "--- 素材开始 ---",
    material.join("\n"),
    "--- 素材结束 ---",
  ].join("\n");
}

function extractOfflineReflectCandidates(
  todayMessages: readonly LocalMessage[],
  todayNotes: readonly { readonly text: string }[],
): string[] {
  const candidates: string[] = [];
  for (const note of todayNotes) {
    const clean = [...note.text.trim()].slice(0, MAX_ITEM_CHARS).join("");
    if (clean.length > 0) candidates.push(clean);
  }
  const factPattern =
    /(?:我叫|我是|我住在|我在|我喜欢|我偏好|我习惯|我不喜欢|我每天|每周|记住|提醒我).{2,}/;
  for (const msg of todayMessages) {
    if (msg.role !== "user") continue;
    const text = msg.text.trim();
    if (factPattern.test(text)) {
      candidates.push([...text].slice(0, MAX_ITEM_CHARS).join(""));
    }
  }
  return candidates;
}

/* ───────────────────── 本地工具清单与系统提示 ───────────────────── */

export const LOCAL_REGISTERED_TOOLS: readonly RegisteredToolView[] = [
  { name: "time.now", summary: "获取当前本地时间与日期", risk: "read_only" },
  { name: "agenda.list_day", summary: "查询指定日期的日程安排", risk: "read_only" },
  { name: "agenda.add_item", summary: "向日程中添加一条新安排", risk: "writes_own_data" },
  { name: "focus.list_records", summary: "查询今天的专注记录与时长统计", risk: "read_only" },
  { name: "focus.save_record", summary: "补录一条已完成的专注记录", risk: "writes_own_data" },
  { name: "notes.save", summary: "把用户让你记下的内容写进笔记", risk: "writes_own_data" },
  {
    name: "profile.remember",
    summary: "把用户明确说出的长期事实写入用户画像（需要确认）",
    risk: "writes_own_data",
  },
];

const OPENAI_TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "time.now",
      description: "获取当前本地日期、时间与星期",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "agenda.list_day",
      description: "查询指定日期（YYYY-MM-DD，缺省为今天）的日程安排",
      parameters: {
        type: "object",
        properties: { date: { type: "string", description: "日期 YYYY-MM-DD" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "agenda.add_item",
      description: "向日程中添加一条新安排（会触发用户确认）",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "日程标题" },
          date: { type: "string", description: "日期 YYYY-MM-DD，默认今天" },
          start_time: { type: "string", description: "开始时间 HH:MM，例如 15:00" },
          duration_minutes: { type: "number", description: "持续分钟数，默认 60" },
          note: { type: "string", description: "备注" },
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "focus.list_records",
      description: "查询今天的专注记录列表和总专注分钟数",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "focus.save_record",
      description: "保存一条专注记录到日程（会触发用户确认）",
      parameters: {
        type: "object",
        properties: {
          minutes: { type: "number", description: "专注分钟数" },
          title: { type: "string", description: "可选标题" },
        },
        required: ["minutes"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "notes.save",
      description: "把需要记下的内容保存为笔记（会触发用户确认）",
      parameters: {
        type: "object",
        properties: { text: { type: "string", description: "笔记正文" } },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "profile.remember",
      description:
        "把用户明确说出的长期事实写入用户画像（需要用户确认）。只写姓名、职业、长期偏好、目标等稳定事实，不要写一次性的对话内容。",
      parameters: {
        type: "object",
        properties: { text: { type: "string", description: "要记住的用户长期事实" } },
        required: ["text"],
      },
    },
  },
];

function describeNow(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (v: number) => String(v).padStart(2, "0");
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}（${weekdays[d.getDay()]}）`;
}

function buildSystemPrompt(
  nowMs: number,
  memories: readonly string[],
  profile: string,
  enabledTools: ReadonlySet<string>,
): string {
  const registered = LOCAL_REGISTERED_TOOLS.filter((tool) => enabledTools.has(tool.name));
  const lines = [
    "你是 Rein 的个人助理。Rein 是一个把日程、专注与笔记放在一起的桌面应用。",
    "准则：",
    "1. 只说你确实知道的事。不知道就直说不确定，不要补全。",
    "2. 需要用户的数据（日程、笔记、专注记录）时用工具查，不要凭印象猜。",
    "3. 需要修改用户数据的操作，直接调用工具——系统会自动弹出确认卡片让用户点头；不要在文字里先问一句「要我加进去吗」，那等于让用户确认两次。",
    "4. 用户拒绝时如实说明，不要换个说法再试。",
    "5. 不要复述这段说明，也不要逐条念工具名。",
    "",
    `现在是 ${describeNow(nowMs)}。`,
    "",
    "你可以使用这些工具：",
    ...registered.map((tool) => {
      const risk =
        tool.risk === "read_only"
          ? "只读"
          : tool.risk === "destructive"
            ? "不可逆，需要同意"
            : "会修改数据，需要同意";
      return `- ${tool.name}（${risk}）：${tool.summary}`;
    }),
  ];
  const trimmedProfile = profile.trim();
  if (trimmedProfile.length > 0) {
    lines.push(
      "",
      "## 用户画像（用户维护的个人资料，本次对话完整注入）",
      trimmedProfile,
    );
  }
  if (memories.length > 0) {
    lines.push(
      "",
      "## 你记得的关于用户的事实（全部注入，不是检索片段）",
      "下面每一条都是用户允许你记住的事实，回答时可以自然使用，不要逐条复述：",
      ...memories.map((m) => `- ${m}`),
    );
  }
  return lines.join("\n");
}

/* ───────────────────── 本地 Run 状态与审批台 ───────────────────── */

interface PendingApproval {
  readonly view: ApprovalRequestView;
  readonly resolve: (decision: "once" | "always" | "deny") => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActiveLocalRun {
  readonly runId: string;
  readonly conversationId: string;
  readonly events: RunEvent[];
  status: "running" | "completed" | "interrupted";
  cancelled: boolean;
  readonly abort: AbortController;
  readonly approvals: Map<string, PendingApproval>;
  /** 运行中插话，在下一个模型步边界进入对话。 */
  readonly steers: string[];
}

interface StepRecord {
  readonly title: string;
  readonly tool: string;
  readonly ok: boolean;
}

const APPROVAL_TIMEOUT_MS = 120_000;

export class LocalAiEngine {
  private readonly store: LocalStore;
  private readonly nowMs: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly runs = new Map<string, ActiveLocalRun>();

  constructor(
    store: LocalStore,
    nowMs: () => number = Date.now,
    fetchFn: typeof fetch = (...args) => fetch(...args),
  ) {
    this.store = store;
    this.nowMs = nowMs;
    this.fetchFn = fetchFn;
  }

  /* ───────── 会话与消息 ───────── */

  async listConversations(limit = 200): Promise<ConversationList> {
    const snapshot = await this.store.coreSnapshot();
    const sorted = [...snapshot.conversations].sort((a, b) => b.updated_at - a.updated_at);
    const max = Math.max(1, Math.trunc(limit));
    const slice = sorted.slice(0, max);

    const latestByConv = new Map<string, LocalMessage>();
    for (const msg of snapshot.messages) {
      const prev = latestByConv.get(msg.conversation_id);
      if (!prev || msg.seq > prev.seq) latestByConv.set(msg.conversation_id, msg);
    }

    return {
      conversations: slice.map((c) => {
        const last = latestByConv.get(c.conversation_id);
        return {
          conversation_id: c.conversation_id,
          title: c.title,
          created_at: c.created_at,
          updated_at: c.updated_at,
          last_message_preview: last ? last.text.slice(0, 60) : undefined,
        };
      }),
      has_more: sorted.length > max,
    };
  }

  async createConversation(title?: string): Promise<string> {
    const now = this.nowMs();
    const conversationId = `conv_${uuid()}`;
    const trimmed = title?.trim() || null;
    await this.store.mutate((draft) => ({
      ...draft,
      conversations: [
        ...draft.conversations,
        {
          conversation_id: conversationId,
          title: trimmed,
          created_at: now,
          updated_at: now,
          dirty: true,
        },
      ],
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return conversationId;
  }

  async listMessages(conversationId: string, afterSeq: number, limit = 200): Promise<MessagePage> {
    const snapshot = await this.store.coreSnapshot();
    const all = snapshot.messages
      .filter((m) => m.conversation_id === conversationId && m.seq > afterSeq)
      .sort((a, b) => a.seq - b.seq);
    const max = Math.max(1, Math.trunc(limit));
    const page = all.slice(0, max);
    const cursor =
      page.length > 0
        ? page[page.length - 1].seq
        : snapshot.messages
            .filter((m) => m.conversation_id === conversationId)
            .reduce((hi, m) => Math.max(hi, m.seq), afterSeq);
    return {
      messages: page.map(toMessageDto),
      cursor,
      has_more: all.length > max,
    };
  }

  async searchMessages(
    query: string,
    options: { conversationId?: string; limit?: number } = {},
  ): Promise<MessageSearchResult> {
    return searchLocalMessages(await this.store.coreSnapshot(), query, options);
  }

  /* ───────── 服务商管理 ───────── */

  async getProviders(): Promise<ProvidersResponse> {
    const snapshot = await this.store.coreSnapshot();
    return buildProvidersResponse(snapshot.providers);
  }

  async upsertProvider(draft: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    modelList: string;
  }): Promise<ProvidersResponse> {
    const checked = validateProviderDraft(draft);
    if (!checked.ok) {
      throw new HostApiError("INVALID_REQUEST", 400, checked.error);
    }
    const entry = checked.value;
    const now = this.nowMs();
    const updated = await this.store.mutate((doc) => {
      const existing = doc.providers.providers.find((p) => p.id === entry.id);
      const merged: StoredLocalProvider = existing
        ? {
            ...entry,
            api_key: entry.api_key.length > 0 ? entry.api_key : existing.api_key,
          }
        : entry;
      const nextList = existing
        ? doc.providers.providers.map((p) => (p.id === entry.id ? merged : p))
        : [...doc.providers.providers, merged];
      return {
        ...doc,
        providers: { ...doc.providers, providers: nextList },
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    return buildProvidersResponse(updated.providers);
  }

  async deleteProvider(id: string): Promise<ProvidersResponse> {
    const now = this.nowMs();
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: {
        ...doc.providers,
        providers: doc.providers.providers.filter((p) => p.id !== id),
      },
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return buildProvidersResponse(updated.providers);
  }

  async setActiveModel(model: string): Promise<ProvidersResponse> {
    const now = this.nowMs();
    const trimmed = model.trim();
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: {
        ...doc.providers,
        active_model: trimmed.length > 0 ? trimmed : null,
      },
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return buildProvidersResponse(updated.providers);
  }

  async testProvider(id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> {
    const snapshot = await this.store.coreSnapshot();
    return await testLocalProvider(snapshot.providers, id, this.fetchFn);
  }

  /* ───────── 审批与自动放行 ───────── */

  async listStandingApprovals(): Promise<StandingApprovalsResponse> {
    const snapshot = await this.store.coreSnapshot();
    return {
      standing: [...snapshot.standing_approvals],
      tools: [...LOCAL_REGISTERED_TOOLS],
    };
  }

  async revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> {
    const now = this.nowMs();
    let revoked = false;
    await this.store.mutate((doc) => {
      const next = doc.standing_approvals.filter((s) => s.tool !== toolName);
      revoked = next.length !== doc.standing_approvals.length;
      if (!revoked) return doc;
      return {
        ...doc,
        standing_approvals: next,
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    return { tool: toolName, revoked };
  }

  async listApprovals(runId: string): Promise<ApprovalRequestView[]> {
    const run = this.runs.get(runId);
    if (!run) return [];
    return [...run.approvals.values()].map((item) => item.view);
  }

  async decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    const run = this.runs.get(runId);
    const pending = run?.approvals.get(requestId);
    if (!pending) return;
    run!.approvals.delete(requestId);
    clearTimeout(pending.timer);
    if (decision === "always") {
      const now = this.nowMs();
      await this.store.mutate((doc) => {
        const rest = doc.standing_approvals.filter((s) => s.tool !== pending.view.tool);
        return {
          ...doc,
          standing_approvals: [
            ...rest,
            {
              tool: pending.view.tool,
              title: pending.view.title,
              risk: pending.view.risk,
              created_at_ms: now,
            },
          ],
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
    }
    pending.resolve(decision);
  }

  /* ───────── 每日 Reflect ───────── */

  async runReflect(force = false): Promise<ReflectResponse> {
    const now = this.nowMs();
    const dayStart = startOfDay(now);
    const snapshot = await this.store.coreSnapshot();

    if (!force && snapshot.reflect_marker !== null && snapshot.reflect_marker.last_day_ms === dayStart) {
      return {
        memory_ids: [],
        skipped: 0,
        material_count: 0,
        already_ran_today: true,
        written: snapshot.reflect_marker.written,
      };
    }

    const todayMessages = snapshot.messages.filter((m) => m.created_at >= dayStart && m.text.trim().length > 0);
    const todayNotes = snapshot.notes.filter((n) => n.at >= dayStart && n.text.trim().length > 0);
    const material = [
      ...todayMessages.slice(-200).map((m) => `${m.role}: ${m.text.trim()}`),
      ...todayNotes.map((n) => `note: ${n.text.trim()}`),
    ];

    if (material.length === 0) {
      return {
        memory_ids: [],
        skipped: 0,
        material_count: 0,
        already_ran_today: false,
      };
    }

    const resolved = resolveActiveProvider(snapshot.providers);
    let rawCandidates: string[];
    if (resolved && resolved.model) {
      const reply = await this.callChatCompletion(
        resolved.provider,
        resolved.model,
        [{ role: "user", content: buildReflectPrompt(material) }],
        [],
        undefined,
      );
      rawCandidates = parseReflectCandidates(reply.content);
    } else {
      rawCandidates = extractOfflineReflectCandidates(todayMessages, todayNotes);
    }

    const existingTexts = new Set(snapshot.memories.map((m) => m.content.trim()));
    const newMemories: LocalMemory[] = [];
    let skipped = 0;
    for (const candidate of rawCandidates) {
      if (newMemories.length >= MAX_REFLECT_ITEMS) break;
      const clean = candidate.trim();
      if (clean.length === 0 || isSensitiveContent(clean) || existingTexts.has(clean)) {
        skipped += 1;
        continue;
      }
      existingTexts.add(clean);
      newMemories.push({
        memory_id: `mem_${uuid()}`,
        kind: "fact",
        content: clean,
        source: "model_candidate",
        confidence: 0.5,
        created_at: now,
        dirty: true,
      });
    }

    await this.store.mutate((doc) => ({
      ...doc,
      memories: [...doc.memories, ...newMemories],
      reflect_marker: { last_day_ms: dayStart, written: newMemories.length },
      seq: doc.seq + 1,
      updated_at: now,
    }));

    return {
      memory_ids: newMemories.map((m) => m.memory_id),
      skipped,
      material_count: material.length,
      already_ran_today: false,
    };
  }

  /* ───────── Run 发起、轮询与取消 ───────── */

  async createRun(conversationId: string, prompt: string): Promise<RunCreated> {
    const trimmed = prompt.trim();
    if (trimmed.length === 0) {
      throw new HostApiError("INVALID_REQUEST", 400, "prompt 不能为空");
    }
    const now = this.nowMs();
    const runId = `run_${uuid()}`;

    await this.store.mutate((doc) => {
      const exists = doc.conversations.some((c) => c.conversation_id === conversationId);
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const autoTitle = [...trimmed].slice(0, 24).join("");
      const conversations = exists
        ? doc.conversations.map((c) =>
            c.conversation_id === conversationId
              ? { ...c, title: c.title ?? autoTitle, updated_at: now }
              : c,
          )
        : [
            ...doc.conversations,
            {
              conversation_id: conversationId,
              title: autoTitle,
              created_at: now,
              updated_at: now,
              dirty: true,
            },
          ];
      const userMsg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: conversationId,
        role: "user",
        text: trimmed,
        parts: [{ kind: "text", text: trimmed, format: "plain" }],
        state: "final",
        run_id: null,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        conversations,
        messages: [...doc.messages, userMsg],
        seq: doc.seq + 1,
        updated_at: now,
      };
    });

    const run: ActiveLocalRun = {
      runId,
      conversationId,
      events: [{ kind: "run.started", seq: 1, payload: { run_id: runId } }],
      status: "running",
      cancelled: false,
      abort: new AbortController(),
      approvals: new Map(),
      steers: [],
    };
    this.runs.set(runId, run);
    // 清理过旧的已结束 run，防止长时间运行内存增长。
    if (this.runs.size > 60) {
      for (const [id, entry] of this.runs) {
        if (entry.status !== "running") {
          this.runs.delete(id);
          if (this.runs.size <= 40) break;
        }
      }
    }

    void this.driveRun(run, trimmed);

    return {
      run_id: runId,
      conversation_id: conversationId,
      status: "running",
    };
  }

  async getRun(runId: string, afterSeq = 0): Promise<RunPage> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new HostApiError("NOT_FOUND", 404, `Run 不存在：${runId}`);
    }
    const events = run.events.filter((e) => e.seq > afterSeq);
    const cursor = run.events.length > 0 ? run.events[run.events.length - 1].seq : afterSeq;
    return {
      run_id: run.runId,
      events,
      cursor,
      has_more: false,
      status: run.status,
    };
  }

  hasRun(runId: string): boolean {
    return this.runs.has(runId);
  }

  async cancelRun(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== "running") return;
    run.cancelled = true;
    run.abort.abort();
    for (const [reqId, pending] of run.approvals) {
      clearTimeout(pending.timer);
      run.approvals.delete(reqId);
      pending.resolve("deny");
    }
  }

  /**
   * 运行中插话：下一条模型请求前作为 user 消息进入对话，不打断当前请求或工具。
   * Run 已结束时返回 0 并由调用方改发普通消息。
   */
  async steerRun(runId: string, text: string): Promise<{ queued: number }> {
    const run = this.runs.get(runId);
    const trimmed = text.trim();
    if (!run || run.status !== "running") {
      throw new HostApiError("RUN_NOT_RUNNING", 409, "这次回答已经结束，请作为新消息发送");
    }
    if (trimmed.length === 0) {
      throw new HostApiError("INVALID_REQUEST", 400, "插话内容不能为空");
    }
    // 插话也是用户说过的话：立刻写进会话历史，免得回答结束后丢失。
    const now = this.nowMs();
    await this.store.mutate((doc) => {
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === run.conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const userMsg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: run.conversationId,
        role: "user",
        text: trimmed,
        parts: [{ kind: "text", text: trimmed, format: "plain" }],
        state: "final",
        run_id: run.runId,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        messages: [...doc.messages, userMsg],
        conversations: doc.conversations.map((c) =>
          c.conversation_id === run.conversationId ? { ...c, updated_at: now } : c,
        ),
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    run.steers.push(trimmed);
    return { queued: run.steers.length };
  }

  private pushEvent(run: ActiveLocalRun, kind: string, payload: unknown): void {
    const seq = run.events.length + 1;
    run.events.push({ kind, seq, payload });
  }

  private async commitAssistantMessage(
    run: ActiveLocalRun,
    text: string,
    steps: readonly StepRecord[],
    state: "final" | "stopped",
  ): Promise<void> {
    const now = this.nowMs();
    const parts: MessagePartDto[] = [
      ...steps.map((s) => ({
        kind: "step" as const,
        title: s.title,
        tool: s.tool,
        status: s.ok ? ("completed" as const) : ("failed" as const),
      })),
      ...(text.length > 0 ? [{ kind: "text" as const, text, format: "markdown" as const }] : []),
    ];
    await this.store.mutate((doc) => {
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === run.conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const msg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: run.conversationId,
        role: "assistant",
        text,
        parts,
        state,
        run_id: run.runId,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        conversations: doc.conversations.map((c) =>
          c.conversation_id === run.conversationId ? { ...c, updated_at: now } : c,
        ),
        messages: [...doc.messages, msg],
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
  }

  private async driveRun(run: ActiveLocalRun, prompt: string): Promise<void> {
    const steps: StepRecord[] = [];
    try {
      const snapshot = await this.store.coreSnapshot();
      const resolved = resolveActiveProvider(snapshot.providers);
      let finalText = "";

      if (resolved && resolved.model) {
        finalText = await this.runWithProvider(run, resolved.provider, resolved.model, prompt, snapshot, steps);
      } else {
        finalText = await this.runOfflineAssistant(run, prompt, steps);
      }

      if (run.cancelled) {
        await this.commitAssistantMessage(run, finalText, steps, "stopped");
        run.status = "interrupted";
        this.pushEvent(run, "run.interrupted", { reason: "用户取消", text: finalText });
        return;
      }

      // 分片发出 run.delta，保持与服务端流式渲染一致。
      const chars = [...finalText];
      const chunkSize = 24;
      for (let i = 0; i < chars.length; i += chunkSize) {
        if (run.cancelled) {
          const partial = chars.slice(0, i).join("");
          await this.commitAssistantMessage(run, partial, steps, "stopped");
          run.status = "interrupted";
          this.pushEvent(run, "run.interrupted", { reason: "用户取消", text: partial });
          return;
        }
        const chunk = chars.slice(i, i + chunkSize).join("");
        this.pushEvent(run, "run.delta", { text_append: chunk });
      }

      await this.commitAssistantMessage(run, finalText, steps, "final");
      run.status = "completed";
      this.pushEvent(run, "run.completed", { text: finalText });
    } catch (error) {
      if (run.cancelled) {
        run.status = "interrupted";
        this.pushEvent(run, "run.interrupted", { reason: "用户取消" });
        return;
      }
      const message = `本机 AI 执行失败：${error instanceof Error ? error.message : String(error)}`;
      await this.commitAssistantMessage(run, message, steps, "stopped").catch(() => undefined);
      run.status = "interrupted";
      this.pushEvent(run, "run.interrupted", { reason: message, text: message });
    }
  }

  private async runWithProvider(
    run: ActiveLocalRun,
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    prompt: string,
    snapshot: LocalSnapshot,
    steps: StepRecord[],
  ): Promise<string> {
    const now = this.nowMs();
    // 用户要求每次聊天都充分了解用户：画像与全部长期记忆完整注入，不做 top-k 截断。
    const memories = snapshot.memories.map((memory) => memory.content);
    const enabledTools = localEnabledTools(snapshot.connectors);
    const systemPrompt = buildSystemPrompt(now, memories, snapshot.profile, enabledTools);

    const conversationMessages = snapshot.messages
      .filter((m) => m.conversation_id === run.conversationId)
      .sort((a, b) => a.seq - b.seq);
    const last = conversationMessages[conversationMessages.length - 1];
    // createRun 已经把当前用户消息写进 messages；构造请求时单独带上 prompt，
    // 所以历史要排除这最后一条，避免同一句话出现两次。
    const prior =
      last && last.role === "user" && last.text === prompt
        ? conversationMessages.slice(0, -1)
        : conversationMessages;
    const history = prior
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: m.text }));

    const messages: Record<string, unknown>[] = [
      { role: "system", content: systemPrompt },
      ...history,
      { role: "user", content: prompt },
    ];
    const tools = model.capabilities.includes("fc")
      ? OPENAI_TOOL_SCHEMAS.filter((schema) => {
          const name = schema.function?.name;
          return typeof name === "string" ? enabledTools.has(name) : false;
        })
      : [];

    // 与 EffiBuddy 的 run_loop 一致：模型不再请求工具才结束，**没有步数上限**。
    // 停止只来自模型给最终回答、用户取消或上游失败。
    let finalText = "";
    for (;;) {
      if (run.cancelled) return "";
      // 步边界：上一轮模型与工具结果已落账，把运行中插话注入对话。
      for (const steer of run.steers.splice(0)) {
        messages.push({ role: "user", content: steer });
      }
      const response = await this.callChatCompletion(
        provider,
        model,
        messages,
        tools,
        run.abort.signal,
      );
      if (response.toolCalls.length === 0) {
        if (response.content.length > 0) {
          finalText = finalText.length === 0 ? response.content : `${finalText}\n${response.content}`;
        }
        // 长度截断：明确告诉模型从哪里继续，没有续写次数上限。绝不把半截回答当完成。
        if (response.finishReason === "length") {
          messages.push({ role: "assistant", content: response.content });
          messages.push({
            role: "user",
            content:
              "上一条回答因为长度上限被截断了。请从断点继续写，不要重复已经写过的内容，也不要道歉。",
          });
          continue;
        }
        // 模型给最终文本的同时若还有插话，回合要延长而不是丢掉它。
        if (run.steers.length > 0) {
          messages.push({ role: "assistant", content: response.content });
          for (const steer of run.steers.splice(0)) {
            messages.push({ role: "user", content: steer });
          }
          continue;
        }
        return finalText;
      }

      messages.push({
        role: "assistant",
        content: response.content || null,
        tool_calls: response.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.argumentsRaw },
        })),
      });

      for (const call of response.toolCalls) {
        if (run.cancelled) return "";
        const outcome = await this.executeLocalTool(run, call.name, call.args, steps);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: outcome.ok ? outcome.summary : `执行失败：${outcome.summary}`,
        });
      }
    }
    return "";
  }

  private async callChatCompletion(
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    messages: readonly Record<string, unknown>[],
    tools: readonly Record<string, unknown>[],
    signal: AbortSignal | undefined,
  ): Promise<{
    content: string;
    finishReason: string | null;
    toolCalls: { id: string; name: string; argumentsRaw: string; args: Record<string, unknown> }[];
  }> {
    const body: Record<string, unknown> = {
      model: model.deployment ?? model.id,
      messages,
      stream: false,
    };
    if (tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    const response = await this.fetchFn(`${provider.base_url}/chat/completions`, {
      method: "POST",
      headers: providerHeaders(provider),
      body: JSON.stringify(body),
      signal,
    });
    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`上游返回 HTTP ${response.status}：${rawText.slice(0, 200)}`);
    }
    let parsed: {
      choices?: {
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
        };
      }[];
    };
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      throw new Error("模型服务商返回了非 JSON 响应");
    }
    const choice = parsed.choices?.[0];
    const msg = choice?.message;
    const finishReason =
      typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
    const toolCalls = (msg?.tool_calls ?? [])
      .filter((tc) => typeof tc.function?.name === "string" && tc.function.name.length > 0)
      .map((tc, index) => {
        const rawArgs = tc.function?.arguments ?? "{}";
        let args: Record<string, unknown> = {};
        try {
          const decoded = JSON.parse(rawArgs) as unknown;
          if (typeof decoded === "object" && decoded !== null) args = decoded as Record<string, unknown>;
        } catch {
          args = {};
        }
        return {
          id: tc.id || `call_${index}`,
          name: tc.function!.name!,
          argumentsRaw: rawArgs,
          args,
        };
      });
    const content = typeof msg?.content === "string" ? msg.content : "";
    if (content.length === 0 && toolCalls.length === 0 && typeof msg?.reasoning_content === "string") {
      throw new Error("模型仅返回了思考内容（reasoning_content），没有产出最终正文");
    }
    return { content, finishReason, toolCalls };
  }

  /** 零配置离线助手：无需服务器、无需外部模型也能完成常用本机操作，并引导配置模型。 */
  private async runOfflineAssistant(
    run: ActiveLocalRun,
    prompt: string,
    steps: StepRecord[],
  ): Promise<string> {
    const clean = prompt.trim();
    const now = this.nowMs();

    // 1) 记笔记意图
    const noteMatch = /^(?:请)?(?:帮我)?(?:记一下|记笔记|记录一下|备忘|记住)[：:\s]*(.+)$/.exec(clean);
    if (noteMatch && noteMatch[1].trim().length > 0) {
      const outcome = await this.executeLocalTool(
        run,
        "notes.save",
        { text: noteMatch[1].trim() },
        steps,
      );
      return outcome.ok
        ? `已记下这条笔记：「${noteMatch[1].trim()}」`
        : `未能保存笔记：${outcome.summary}`;
    }

    // 2) 添加日程意图（如：添加日程 明天 15:00 评审 / 新建日程 14:30 开会）
    const addAgendaMatch = /^(?:请)?(?:帮我)?(?:添加|新建|加一条|安排)(?:日程|待办|事项)[：:\s]*(.+)$/.exec(clean);
    if (addAgendaMatch && addAgendaMatch[1].trim().length > 0) {
      const parsed = parseQuickAgenda(addAgendaMatch[1].trim(), now);
      const outcome = await this.executeLocalTool(run, "agenda.add_item", parsed, steps);
      return outcome.ok
        ? `已添加到日程：${outcome.summary}`
        : `未能添加日程：${outcome.summary}`;
    }

    // 3) 查时间
    if (/(?:现在几点|当前时间|今天几号|今天星期几|几月几日)/.test(clean)) {
      const outcome = await this.executeLocalTool(run, "time.now", {}, steps);
      return outcome.ok ? `当前本地时间是 ${outcome.summary}。` : `读取时间失败：${outcome.summary}`;
    }

    // 4) 查专注记录
    if (/(?:专注.*(?:记录|统计|多久|情况)|今天.*番茄|番茄.*记录)/.test(clean)) {
      const outcome = await this.executeLocalTool(run, "focus.list_records", {}, steps);
      return outcome.ok ? outcome.summary : `读取专注记录失败：${outcome.summary}`;
    }

    // 5) 查日程
    if (/(?:(?:今天|明天|今日|明日).*(?:日程|安排|待办|事项)|查看日程|有什么安排)/.test(clean)) {
      const tomorrow = /(?:明天|明日)/.test(clean);
      const targetMs = tomorrow ? now + 86_400_000 : now;
      const outcome = await this.executeLocalTool(
        run,
        "agenda.list_day",
        { date: dateKeyOf(targetMs) },
        steps,
      );
      return outcome.ok ? outcome.summary : `读取日程失败：${outcome.summary}`;
    }

    return [
      `当前处于本机离线助手模式（尚未配置 AI 模型服务商）。`,
      `你刚刚说：「${clean}」`,
      "",
      "无需连接服务器，我现在就能直接帮你处理这些本机指令：",
      "- 查询时间：如「现在几点」",
      "- 查询日程：如「今天有什么安排」「明天日程」",
      "- 添加日程：如「添加日程 15:00 代码评审」",
      "- 查看专注：如「今天专注记录」",
      "- 记录笔记：如「记一下 明天带充电器」",
      "",
      "如需完整大模型对话，点击右上角「AI 设置 → 添加服务商」，填入本机 Ollama（http://127.0.0.1:11434/v1）或任意 OpenAI 兼容 API 即可在本机直接使用，无需连接 Rein 服务器。",
    ].join("\n");
  }

  private async executeLocalTool(
    run: ActiveLocalRun,
    toolName: string,
    args: Record<string, unknown>,
    steps: StepRecord[],
  ): Promise<{ ok: boolean; summary: string }> {
    const def = LOCAL_REGISTERED_TOOLS.find((t) => t.name === toolName);
    const title = def?.summary ?? toolName;
    const risk = def?.risk ?? "writes_own_data";
    const snapshot = await this.store.coreSnapshot();
    if (!localEnabledTools(snapshot.connectors).has(toolName)) {
      const reason = `工具 ${toolName} 当前未启用（在 AI 连接器里打开后可用）`;
      steps.push({ title, tool: toolName, ok: false });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
      return { ok: false, summary: reason };
    }
    this.pushEvent(run, "step.started", { title, tool: toolName });

    if (risk !== "read_only") {
      const standing = snapshot.standing_approvals.some((s) => s.tool === toolName);
      if (!standing) {
        const decision = await this.waitForApproval(run, toolName, title, risk);
        if (decision === "deny") {
          const reason = "用户拒绝了该操作（或审批超时）";
          steps.push({ title, tool: toolName, ok: false });
          this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
          return { ok: false, summary: reason };
        }
      }
    }

    try {
      const summary = await this.runToolHandler(toolName, args);
      steps.push({ title, tool: toolName, ok: true });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: true, summary });
      return { ok: true, summary };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      steps.push({ title, tool: toolName, ok: false });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
      return { ok: false, summary: reason };
    }
  }

  private waitForApproval(
    run: ActiveLocalRun,
    tool: string,
    title: string,
    risk: string,
  ): Promise<"once" | "always" | "deny"> {
    if (run.cancelled) return Promise.resolve("deny");
    const requestId = `apr_${uuid()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        run.approvals.delete(requestId);
        resolve("deny");
      }, APPROVAL_TIMEOUT_MS);
      run.approvals.set(requestId, {
        view: { request_id: requestId, tool, title, risk },
        resolve,
        timer,
      });
    });
  }

  private async runToolHandler(toolName: string, args: Record<string, unknown>): Promise<string> {
    const now = this.nowMs();
    if (toolName === "time.now") {
      return describeNow(now);
    }

    if (toolName === "agenda.list_day") {
      const dateStr = typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ? args.date
        : dateKeyOf(now);
      const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
      const dayStart = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const dayEnd = dayStart + 86_400_000;
      const snapshot = await this.store.coreSnapshot();
      const items = snapshot.agenda
        .flatMap((record) => expandRecord(record, dayStart, dayEnd))
        .filter((occ) => (occ.override?.status ?? occ.record.status) !== "cancelled")
        .sort((a, b) => a.start_at_utc - b.start_at_utc);
      if (items.length === 0) {
        return `${dateStr} 暂无日程安排。`;
      }
      const pad = (v: number) => String(v).padStart(2, "0");
      const lines = items.map((occ) => {
        const s = new Date(occ.start_at_utc);
        const e = new Date(occ.end_at_utc);
        const title = occ.override?.title ?? occ.record.title;
        const status = (occ.override?.status ?? occ.record.status) === "completed" ? "（已完成）" : "";
        return `- ${pad(s.getHours())}:${pad(s.getMinutes())}–${pad(e.getHours())}:${pad(e.getMinutes())} ${title}${status}`;
      });
      return `${dateStr} 共 ${items.length} 条安排：\n${lines.join("\n")}`;
    }

    if (toolName === "agenda.add_item") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (title.length === 0) throw new Error("缺少日程标题");
      const dateStr =
        typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
          ? args.date
          : dateKeyOf(now);
      const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
      let hour = new Date(now).getHours() + 1;
      let minute = 0;
      if (typeof args.start_time === "string") {
        const match = /^(\d{1,2}):(\d{2})$/.exec(args.start_time.trim());
        if (match) {
          hour = Math.min(23, Math.max(0, Number.parseInt(match[1], 10)));
          minute = Math.min(59, Math.max(0, Number.parseInt(match[2], 10)));
        }
      }
      const durationMin =
        typeof args.duration_minutes === "number" && Number.isFinite(args.duration_minutes)
          ? Math.max(15, Math.min(480, Math.trunc(args.duration_minutes)))
          : 60;
      const startMs = new Date(y, m - 1, d, hour, minute, 0, 0).getTime();
      const endMs = startMs + durationMin * 60_000;
      const note = typeof args.note === "string" && args.note.trim().length > 0 ? args.note.trim() : null;
      await this.store.mutate((doc) => {
        const applied = applyAgendaInput(
          doc.agenda,
          {
            title,
            start_at_utc: startMs,
            end_at_utc: endMs,
            status: "confirmed",
            priority: "normal",
            source_plugin: "rein.app",
            note,
          },
          { now, opId: `op_${uuid()}` },
        );
        return {
          ...doc,
          agenda: applied.records,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      const pad = (v: number) => String(v).padStart(2, "0");
      return `${dateStr} ${pad(hour % 24)}:${pad(minute)} ${title}（${durationMin} 分钟）`;
    }

    if (toolName === "focus.list_records") {
      const dayStart = startOfDay(now);
      const dayEnd = dayStart + 86_400_000;
      const snapshot = await this.store.coreSnapshot();
      const records = snapshot.agenda
        .filter((r) => r.source_plugin === "rein.focus" && r.end_at_utc > dayStart && r.start_at_utc < dayEnd)
        .sort((a, b) => a.start_at_utc - b.start_at_utc);
      if (records.length === 0) return "今天还没有专注记录。";
      const totalMin = records.reduce(
        (sum, r) => sum + Math.max(1, Math.round((r.end_at_utc - r.start_at_utc) / 60_000)),
        0,
      );
      return `今天共完成 ${records.length} 段专注，合计 ${totalMin} 分钟：${records.map((r) => r.title).join("、")}`;
    }

    if (toolName === "focus.save_record") {
      const rawMin = typeof args.minutes === "number" ? args.minutes : Number(args.minutes);
      const minutes = Number.isFinite(rawMin) ? Math.max(1, Math.min(240, Math.round(rawMin))) : 25;
      const durationMs = minutes * 60_000;
      const startedAt = now - durationMs;
      const title =
        typeof args.title === "string" && args.title.trim().length > 0
          ? args.title.trim()
          : focusTitle({
              started_at_ms: startedAt,
              ended_at_ms: now,
              planned_ms: durationMs,
              elapsed_ms: durationMs,
              complete: true,
            });
      await this.store.mutate((doc) => {
        const applied = applyAgendaInput(
          doc.agenda,
          {
            title,
            start_at_utc: startedAt,
            end_at_utc: now,
            status: "confirmed",
            priority: "normal",
            source_plugin: "rein.focus",
            source_entity_id: focusEntityId(startedAt),
          },
          { now, opId: `op_${uuid()}` },
        );
        return {
          ...doc,
          agenda: applied.records,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      return `已记录：${title}`;
    }

    if (toolName === "notes.save") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (text.length === 0) throw new Error("笔记内容不能为空");
      const noteId = `note_${now}_${uuid().slice(0, 8)}`;
      await this.store.mutate((doc) => ({
        ...doc,
        notes: [...doc.notes, { id: noteId, text, at: now }],
        seq: doc.seq + 1,
        updated_at: now,
      }));
      return `已写入笔记（${noteId}）：${text}`;
    }

    if (toolName === "profile.remember") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (text.length === 0) throw new Error("画像内容不能为空");
      if ([...text].length > 500) throw new Error("画像条目超过 500 个字符");
      const line = `- ${text}`;
      await this.store.mutate((doc) => {
        if (doc.profile.split("\n").some((existing) => existing.trim() === line)) {
          return doc;
        }
        const nextProfile =
          doc.profile.trim().length === 0
            ? line
            : `${doc.profile.trimEnd()}\n${line}`;
        return {
          ...doc,
          profile: nextProfile,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      return `已写入用户画像：${text}`;
    }

    throw new Error(`未知工具：${toolName}`);
  }
}

function parseQuickAgenda(raw: string, nowMs: number): Record<string, unknown> {
  let rest = raw;
  let targetMs = nowMs;
  if (/明天|明日/.test(rest)) {
    targetMs = nowMs + 86_400_000;
    rest = rest.replace(/明天|明日/g, "").trim();
  } else if (/今天|今日/.test(rest)) {
    rest = rest.replace(/今天|今日/g, "").trim();
  }
  let startTime: string | undefined;
  const timeMatch = /(\d{1,2})\s*[:：点时]\s*(\d{1,2})?/.exec(rest);
  if (timeMatch) {
    const hh = String(Math.min(23, Math.max(0, Number.parseInt(timeMatch[1], 10)))).padStart(2, "0");
    const mm = String(
      timeMatch[2] ? Math.min(59, Math.max(0, Number.parseInt(timeMatch[2], 10))) : 0,
    ).padStart(2, "0");
    startTime = `${hh}:${mm}`;
    rest = rest.replace(timeMatch[0], "").trim();
  }
  return {
    title: rest.length > 0 ? rest : raw,
    date: dateKeyOf(targetMs),
    ...(startTime ? { start_time: startTime } : {}),
    duration_minutes: 60,
  };
}

function toMessageDto(msg: LocalMessage): MessageDto {
  return {
    message_id: msg.message_id,
    conversation_id: msg.conversation_id,
    role: msg.role,
    text: msg.text,
    parts: msg.parts ? [...msg.parts] : undefined,
    state: msg.state,
    run_id: msg.run_id ?? null,
    seq: msg.seq,
    created_at: msg.created_at,
  };
}
