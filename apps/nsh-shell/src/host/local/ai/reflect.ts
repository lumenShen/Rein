// 记忆检索与每日 Reflect：二元组相似度、敏感内容过滤、候选解析。
//
// 从 `local/ai.ts` 拆出。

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

export const MAX_REFLECT_ITEMS = 5;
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

export function buildReflectPrompt(material: readonly string[]): string {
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

export function extractOfflineReflectCandidates(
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
  {
    name: "search_memory",
    summary: "按需检索用户长期记忆库（只读、免确认；宽松 Top-K 候选供甄别）",
    risk: "read_only",
  },
];

