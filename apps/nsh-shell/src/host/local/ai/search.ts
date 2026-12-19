// 本机消息的全文检索：投影、片段截取、打分。
//
// 从 `local/ai.ts` 拆出。，与服务端 `routes_search.rs` 的结果形状逐字段对齐。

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

