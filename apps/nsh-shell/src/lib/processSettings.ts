// 聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）的归一化与前后端字段映射。
//
// 服务端 / 本机存储用 snake_case（与 `/v1/ai/process-settings` 同形），
// 对话 UI 用 `ChatProcessSettings`（camelCase，1:1 对齐 AI-Bulter）。

import type { ChatProcessSettingsView } from "../host/http";
import type { ChatProcessSettings } from "./chatDomain.ts";

export const DEFAULT_CHAT_PROCESS_SETTINGS_VIEW: ChatProcessSettingsView = {
  summary_model_config_id: null,
  summary_model: null,
  thinking_summary_strategy: "realtime",
  thinking_summary_interval_ms: 3000,
  thinking_summary_window_ms: 8000,
  min_summary_show_ms: 300,
  hide_summary_immediately_on_round_end: false,
  keep_summary_bar_after_round_end: true,
};

function clampSetting(value: unknown, fallback: number, lo: number, hi: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(hi, Math.max(lo, Math.round(value)))
    : fallback;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** 归一化聊天过程配置：缺字段沿用默认，枚举/数值收敛到服务端同一口径。 */
export function normalizeProcessSettings(raw: unknown): ChatProcessSettingsView {
  const source =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const strategy =
    source.thinking_summary_strategy === "none" || source.thinking_summary_strategy === "end_only"
      ? source.thinking_summary_strategy
      : "realtime";
  return {
    summary_model_config_id: optionalString(source.summary_model_config_id),
    summary_model: optionalString(source.summary_model),
    thinking_summary_strategy: strategy,
    thinking_summary_interval_ms: clampSetting(
      source.thinking_summary_interval_ms,
      DEFAULT_CHAT_PROCESS_SETTINGS_VIEW.thinking_summary_interval_ms,
      2_000,
      60_000,
    ),
    thinking_summary_window_ms: clampSetting(
      source.thinking_summary_window_ms,
      DEFAULT_CHAT_PROCESS_SETTINGS_VIEW.thinking_summary_window_ms,
      1_000,
      60_000,
    ),
    min_summary_show_ms: clampSetting(
      source.min_summary_show_ms,
      DEFAULT_CHAT_PROCESS_SETTINGS_VIEW.min_summary_show_ms,
      0,
      300,
    ),
    hide_summary_immediately_on_round_end: source.hide_summary_immediately_on_round_end === true,
    keep_summary_bar_after_round_end: source.keep_summary_bar_after_round_end !== false,
  };
}

/** 服务端视图 → 对话 UI 设置（camelCase）。 */
export function toChatProcessSettings(view: ChatProcessSettingsView): ChatProcessSettings {
  return {
    summaryModelConfigId: view.summary_model_config_id,
    summaryModel: view.summary_model,
    thinkingSummaryStrategy: view.thinking_summary_strategy,
    thinkingSummaryIntervalMs: view.thinking_summary_interval_ms,
    thinkingSummaryWindowMs: view.thinking_summary_window_ms,
    minSummaryShowMs: view.min_summary_show_ms,
    hideSummaryImmediatelyOnRoundEnd: view.hide_summary_immediately_on_round_end,
    keepSummaryBarAfterRoundEnd: view.keep_summary_bar_after_round_end,
  };
}

/** 对话 UI 设置（camelCase）→ 服务端视图。 */
export function fromChatProcessSettings(settings: ChatProcessSettings): ChatProcessSettingsView {
  return normalizeProcessSettings({
    summary_model_config_id: settings.summaryModelConfigId,
    summary_model: settings.summaryModel,
    thinking_summary_strategy: settings.thinkingSummaryStrategy,
    thinking_summary_interval_ms: settings.thinkingSummaryIntervalMs,
    thinking_summary_window_ms: settings.thinkingSummaryWindowMs,
    min_summary_show_ms: settings.minSummaryShowMs,
    hide_summary_immediately_on_round_end: settings.hideSummaryImmediatelyOnRoundEnd,
    keep_summary_bar_after_round_end: settings.keepSummaryBarAfterRoundEnd,
  });
}
