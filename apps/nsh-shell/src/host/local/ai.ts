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

// 纯函数、常量与内部状态类型已按域拆到 ./ai/，这里只转出。
export * from "./ai/model.ts";
export * from "./ai/search.ts";
export * from "./ai/reflect.ts";
export * from "./ai/prompt.ts";
export * from "./ai/shared.ts";

import {
  type ParsedModelSpec,
  buildProvidersResponse,
  providerHeaders,
  resolveActiveProvider,
  testLocalProvider,
  validateProviderDraft,
} from "./ai/model.ts";
import { searchLocalMessages } from "./ai/search.ts";
import {
  LOCAL_REGISTERED_TOOLS,
  MAX_REFLECT_ITEMS,
  buildReflectPrompt,
  extractOfflineReflectCandidates,
  isSensitiveContent,
  parseReflectCandidates,
} from "./ai/reflect.ts";
import {
  OPENAI_TOOL_SCHEMAS,
  buildSystemPrompt,
  describeNow,
} from "./ai/prompt.ts";
import type { ActiveLocalRun, StepRecord } from "./ai/shared.ts";
import { APPROVAL_TIMEOUT_MS, parseQuickAgenda, toMessageDto } from "./ai/shared.ts";
import { conversationMethods } from "./ai/methods/conversation.ts";
import type { ConversationMethods } from "./ai/methods/conversation.ts";
import { providerMethods } from "./ai/methods/providers.ts";
import type { ProviderMethods } from "./ai/methods/providers.ts";
import { approvalMethods } from "./ai/methods/approvals.ts";
import type { ApprovalMethods } from "./ai/methods/approvals.ts";
import { runMethods } from "./ai/methods/run.ts";
import type { RunMethods } from "./ai/methods/run.ts";
import { driveMethods } from "./ai/methods/drive.ts";
import type { DriveMethods } from "./ai/methods/drive.ts";
import { toolMethods } from "./ai/methods/tool.ts";
import type { ToolMethods } from "./ai/methods/tool.ts";
import { embeddingMethods } from "./ai/methods/embedding.ts";
import type { EmbeddingMethods } from "./ai/methods/embedding.ts";

export class LocalAiEngine {
  readonly store: LocalStore;
  readonly nowMs: () => number;
  readonly fetchFn: typeof fetch;
  readonly runs = new Map<string, ActiveLocalRun>();
  readonly embeddingCache = new Map<string, number[]>();
  embeddingRuntime: { key: string | null; dim: number; lastError: string | null } = {
    key: null,
    dim: 0,
    lastError: null,
  };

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

}

/**
 * 28 个业务方法按域挂在 prototype 上（见 ./ai/methods/）。
 *
 * 同名 interface 合并让这些方法在类型上属于 LocalAiEngine；实现靠下面的
 * Object.assign 在模块加载时注入。方法体里用 `this` 访问 store / nowMs /
 * fetchFn / runs 等实例状态，与类内写法完全一致。
 */
export interface LocalAiEngine
  extends ConversationMethods,
    ProviderMethods,
    ApprovalMethods,
    RunMethods,
    DriveMethods,
    ToolMethods,
    EmbeddingMethods {}

Object.assign(
  LocalAiEngine.prototype,
  conversationMethods,
  providerMethods,
  approvalMethods,
  runMethods,
  driveMethods,
  toolMethods,
  embeddingMethods,
);
