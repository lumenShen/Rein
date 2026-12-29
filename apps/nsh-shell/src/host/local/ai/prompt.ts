// 本机工具 schema（OpenAI function calling 形状）与系统提示构建。
//
// 从 `local/ai.ts` 拆出。schema 与服务端 `tools.rs` 的注册表必须逐字段一致。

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
import { LOCAL_REGISTERED_TOOLS } from "./reflect.ts";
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

export const OPENAI_TOOL_SCHEMAS = [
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
  {
    type: "function",
    function: {
      name: "search_memory",
      description:
        "按需检索用户长期记忆库（只读、免确认）。当问题可能涉及过去的偏好、禁忌、经历、人物关系等历史事实，而当前上下文与画像中未涵盖，或自动召回的记忆不足时调用；返回宽松 Top-K 候选，由你判断是否相关",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "要检索的记忆关键词或完整问题，例如「我对什么食物过敏」" },
          limit: { type: "integer", description: "最多返回的记忆条数，默认 5，最大 20" },
        },
        required: ["query"],
      },
    },
  },
];

export function describeNow(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (v: number) => String(v).padStart(2, "0");
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}（${weekdays[d.getDay()]}）`;
}

export function buildSystemPrompt(
  nowMs: number,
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
  ];
  const trimmedProfile = profile.trim();
  if (trimmedProfile.length > 0) {
    lines.push(
      "",
      "## 用户画像（用户维护的个人资料，本次对话完整注入）",
      trimmedProfile,
    );
  }
  if (enabledTools.has("search_memory")) {
    lines.push(
      "",
      "## 长期记忆使用准则（两阶段召回）",
      "- 当前用户消息末尾可能附带「相关长期记忆（自动召回，可能过时）」；若与当前问题无关，直接忽略，绝不强行关联。",
      "- 若记忆与用户当前说法冲突，以用户当前说法为准。",
      "- 当需要了解用户过去的偏好、忌讳、经历或背景而当前上下文未涵盖时，主动调用 `search_memory` 检索；若首轮关键词未命中，可换用更宽泛的同义词再检索一次。",
      "- 不要向用户暴露记忆 ID、相似度分数或工具名。",
    );
  }
  lines.push(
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
  );
  return lines.join("\n");
}
