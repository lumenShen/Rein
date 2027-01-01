// 「选用模型」页（1:1 对齐 AI-Bulter `ModelConfigPage`）：
// 思考摘要模型配置（摘要策略 / 摘要模型跟随或固定 / 结束后常驻摘要行）
// 与记忆模型（委托 `MemoryModelSection` 的本地内置 / 在线服务商切换与选择器）。

import { Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { ModelPickerSheet } from "../../components/ModelPickerSheet";
import { Icon } from "../../components/Icon";
import { ModelPickerCard } from "../../components/ModelCard";
import { MemoryModelSection } from "../../components/model-config/MemoryModelSection";
import {
  AppleNoticeBanner,
  AppleToggle,
  IosSegmentedControl,
} from "../../ui/controls";
import { palette } from "../../theme";
import { cardStyle } from "../../ui/surfaces";
import type {
  ChatProcessSettingsView,
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProvidersResponse,
} from "../../host/http";
import { providerConfigsFromResponse } from "../../lib/modelConfig.ts";
import type { AiSettingsNotice } from "./types";

const STRATEGY_ITEMS = [
  { id: "none", label: "不摘要，仅显示正在思考" },
  { id: "end_only", label: "仅结束时完整摘要" },
  { id: "realtime", label: "实时摘要过长思考" },
] as const;

const SUMMARY_MODE_ITEMS = [
  { id: "follow", label: "跟随聊天模型" },
  { id: "fixed", label: "固定默认" },
] as const;

export interface SelectionTabProps {
  readonly narrow: boolean;
  readonly view?: ProvidersResponse;
  readonly processSettings?: ChatProcessSettingsView;
  readonly processSettingsBusy?: boolean;
  readonly processSettingsError?: string | null;
  readonly processSettingsNotice?: AiSettingsNotice | null;
  readonly onSaveProcessSettings?: (
    settings: Partial<ChatProcessSettingsView>,
  ) => Promise<boolean>;
  readonly embeddingStatus?: MemoryEmbeddingStatusView;
  readonly embeddingBusy?: boolean;
  readonly embeddingError?: string | null;
  readonly embeddingNotice?: AiSettingsNotice | null;
  readonly onSaveEmbedding?: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocalEmbedding?: () => Promise<boolean>;
  readonly onImportLocalEmbedding?: (path: string) => Promise<boolean>;
  readonly onTestEmbedding?: (
    input: MemoryEmbeddingConfigInput,
  ) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onRebuildEmbeddings?: () => Promise<boolean>;
  readonly onRefreshEmbedding?: () => void;
}

function resolveSummaryEntry(
  view: ProvidersResponse | undefined,
  configId: string | null | undefined,
  modelId: string | null | undefined,
): { readonly provider?: ProvidersResponse["providers"][number]; readonly modelId: string | null } {
  const providers = view?.providers ?? [];
  const exact = configId ? providers.find((provider) => provider.id === configId) : undefined;
  if (exact && modelId && exact.models.some((model) => model.id === modelId)) {
    return { provider: exact, modelId };
  }
  const fallback =
    providers.find((provider) => provider.id === view?.active?.provider) ?? providers[0];
  if (!fallback) return { modelId: null };
  const fallbackModel =
    modelId && fallback.models.some((model) => model.id === modelId)
      ? modelId
      : (fallback.models.find((model) => model.enabled !== false)?.id ??
        fallback.models[0]?.id ??
        null);
  return { provider: fallback, modelId: fallbackModel };
}

export function SelectionTab(props: SelectionTabProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow;

  const settings = signal<ChatProcessSettingsView>({
    summary_model_config_id: null,
    summary_model: null,
    thinking_summary_strategy: "realtime",
    thinking_summary_interval_ms: 3000,
    thinking_summary_window_ms: 8000,
    min_summary_show_ms: 300,
    hide_summary_immediately_on_round_end: false,
    keep_summary_bar_after_round_end: true,
  });
  const wantsFixed = signal(false);
  const pickerOpen = signal(false);
  const saving = signal(false);

  effect(() => {
    if (props.processSettings) settings.set(props.processSettings);
  });

  const hasSavedSummary = () =>
    Boolean(settings().summary_model_config_id && settings().summary_model);
  const summaryMode = () => (hasSavedSummary() || wantsFixed() ? "fixed" : "follow");
  const resolvedSummary = () =>
    resolveSummaryEntry(props.view, settings().summary_model_config_id, settings().summary_model);

  const persist = async (patch: Partial<ChatProcessSettingsView>): Promise<void> => {
    if (saving() || !props.onSaveProcessSettings) return;
    const previous = settings();
    settings.set({ ...previous, ...patch });
    saving.set(true);
    try {
      const ok = await props.onSaveProcessSettings(patch);
      if (!ok) settings.set(previous);
    } finally {
      saving.set(false);
    }
  };

  const summarySelection = () => {
    const resolved = resolvedSummary();
    return {
      config_id: resolved.provider?.id ?? null,
      model: resolved.modelId,
      reasoning_effort: null,
    };
  };

  return (
    <View class="flex-col" style={{ gap: 18 }}>
      <If when={props.processSettingsError !== null && props.processSettingsError !== undefined}>
        <AppleNoticeBanner tone="danger" text={props.processSettingsError!} narrow={narrow()} />
      </If>
      <If when={props.processSettingsNotice !== null && props.processSettingsNotice !== undefined}>
        <AppleNoticeBanner
          tone={props.processSettingsNotice!.ok ? "success" : "danger"}
          text={props.processSettingsNotice!.text}
          narrow={narrow()}
        />
      </If>

      <View class="flex-col" style={{ gap: 8 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
          思考摘要模型配置
        </Text>
        <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 12 }}>
          <View class="flex-col" style={{ gap: 8 }}>
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
                摘要策略
              </Text>
              <View tooltip="使用思考摘要，可以提升模型思考过程的等待体验">
                <Icon name="help" size={15} color={c().label3} />
              </View>
            </View>
            <IosSegmentedControl
              items={STRATEGY_ITEMS.map((item) => ({ id: item.id, label: item.label }))}
              activeId={settings().thinking_summary_strategy}
              onChange={(id) =>
                void persist({
                  thinking_summary_strategy:
                    id as ChatProcessSettingsView["thinking_summary_strategy"],
                })
              }
              size={narrow() ? "compact" : "small"}
              variant="surface"
              accessibilityLabel="思考摘要策略"
              style={{ width: "100%" }}
            />
          </View>

          <If when={settings().thinking_summary_strategy !== "none"}>
            <View
              class="flex-col"
              style={{
                gap: 10,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: c().separator,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
                摘要模型
              </Text>
              <IosSegmentedControl
                items={SUMMARY_MODE_ITEMS.map((item) => ({ id: item.id, label: item.label }))}
                activeId={summaryMode()}
                onChange={(id) => {
                  if (id === "follow") {
                    wantsFixed.set(false);
                    void persist({ summary_model_config_id: null, summary_model: null });
                    return;
                  }
                  const resolved = resolvedSummary();
                  if (resolved.provider && resolved.modelId) {
                    wantsFixed.set(false);
                    void persist({
                      summary_model_config_id: resolved.provider.id,
                      summary_model: resolved.modelId,
                    });
                  } else {
                    wantsFixed.set(true);
                  }
                }}
                size="small"
                variant="surface"
                accessibilityLabel="摘要模型来源"
                style={{ width: "100%" }}
              />
              <Text style={{ color: c().label2, fontSize: 12, lineHeight: 17 }}>
                建议使用价格实惠的模型，以减少成本开销。
              </Text>
              <If when={summaryMode() === "fixed"}>
                <ModelPickerCard
                  loading={props.view === undefined}
                  model={
                    resolvedSummary().provider && resolvedSummary().modelId
                      ? resolvedSummary().provider!.models.find(
                          (model) => model.id === resolvedSummary().modelId,
                        )
                      : undefined
                  }
                  fallbackModelId={resolvedSummary().modelId ?? undefined}
                  providerName={resolvedSummary().provider?.name ?? ""}
                  providerId={resolvedSummary().provider?.id}
                  providerBaseUrl={resolvedSummary().provider?.base_url}
                  emptyTitle="尚未配置模型"
                  emptyHint="可前往「模型与服务商」添加服务商"
                  disabled={props.onSaveProcessSettings === undefined}
                  onPress={() => pickerOpen.set(true)}
                />
              </If>
            </View>
          </If>

          <View
            class="flex-row items-center justify-between"
            style={{
              gap: 12,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: c().separator,
            }}
          >
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: c().label1, fontSize: 13.5, fontWeight: "500" }}>
                结束后常驻显示摘要行
              </Text>
              <Text style={{ color: c().label2, fontSize: 12, lineHeight: 17 }}>
                开启后，回复结束仍保留本轮整体行动意图，点击可查看过程。
              </Text>
            </View>
            <AppleToggle
              checked={settings().keep_summary_bar_after_round_end}
              narrow={narrow()}
              accessibilityLabel="结束后常驻显示摘要行"
              onChange={(checked) => void persist({ keep_summary_bar_after_round_end: checked })}
            />
          </View>
        </View>
      </View>

      <MemoryModelSection
        narrow={narrow()}
        providers={props.view?.providers ?? []}
        status={props.embeddingStatus}
        busy={props.embeddingBusy === true}
        error={props.embeddingError}
        notice={props.embeddingNotice}
        onSave={props.onSaveEmbedding}
        onLoadLocal={props.onLoadLocalEmbedding}
        onImportLocal={props.onImportLocalEmbedding}
        onTest={props.onTestEmbedding}
        onRebuild={props.onRebuildEmbeddings}
        onRefresh={props.onRefreshEmbedding}
      />

      <ModelPickerSheet
        open={pickerOpen()}
        narrow={narrow()}
        providers={providerConfigsFromResponse(props.view)}
        selection={summarySelection()}
        error={null}
        warnings={[]}
        requestedMissing={null}
        showReasoning={false}
        showManage={false}
        onSelectModel={(modelId, providerId) => {
          void persist({ summary_model_config_id: providerId, summary_model: modelId });
          pickerOpen.set(false);
        }}
        onClose={() => pickerOpen.set(false)}
        testID="summary-model-picker-sheet"
      />
    </View>
  );
}
