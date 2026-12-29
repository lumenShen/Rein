// 「模型与服务商」的新建 / 编辑表单（`subview() !== "list" && formOpen()`）。
//
// 所有输入控件、协议/推理分段按钮、快速模板与主动作按钮均统一委托至 Apple Design 原语。

import { Text, View, signal } from "nsh";
import type { Signal } from "nsh";
import type { RemoteProviderModel } from "../../host/http";
import { allowsKeylessBaseUrl, mergeFetchedModels } from "../../lib/aiModel";
import { METRICS, palette } from "../../theme";
import { AppleButton, AppleNoticeBanner, AppleTextField } from "../../ui/controls";
import { groupedSurfaceStyle } from "../../ui/surfaces";
import { PROVIDER_PRESETS } from "./constants";

type ProviderPreset = (typeof PROVIDER_PRESETS)[number];

export interface ProviderEditorViewProps {
  readonly narrow: () => boolean;
  readonly busy: boolean;
  readonly formOpen: () => boolean;
  readonly subview: Signal<"list" | "detail" | "create" | "edit">;
  readonly maskedKeyHint: Signal<string | null>;
  readonly formError: Signal<string | null>;
  readonly editingId: Signal<string | null>;
  readonly draftId: Signal<string>;
  readonly draftName: Signal<string>;
  readonly draftBaseUrl: Signal<string>;
  readonly draftApiKey: Signal<string>;
  readonly draftModelList: Signal<string>;
  readonly draftApiFormat: Signal<string>;
  readonly draftReasoningDialect: Signal<string>;
  readonly draftReasoningEffort: Signal<string>;
  readonly onFetchProviderModels?: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
  }) => Promise<RemoteProviderModel[]>;
  readonly onApplyPreset: (preset: ProviderPreset) => void;
  readonly onSubmitForm: () => void;
  readonly onCancelForm: () => void;
}

export function ProviderEditorView(props: ProviderEditorViewProps) {
  const c = () => palette();
  const {
    narrow,
    formOpen,
    subview,
    maskedKeyHint,
    formError,
    editingId,
    draftId,
    draftName,
    draftBaseUrl,
    draftApiKey,
    draftModelList,
    draftApiFormat,
    draftReasoningDialect,
    draftReasoningEffort,
    onApplyPreset,
    onSubmitForm,
    onCancelForm,
  } = props;
  const fetchingModels = signal(false);
  const fetchModelsMessage = signal<{ ok: boolean; text: string } | null>(null);
  const keylessHint = () => allowsKeylessBaseUrl(draftBaseUrl());

  const fetchModels = async () => {
    const fetchFn = props.onFetchProviderModels;
    if (!fetchFn || fetchingModels()) return;
    fetchingModels.set(true);
    fetchModelsMessage.set(null);
    try {
      const models = await fetchFn({
        ...(editingId() ? { id: editingId() ?? undefined } : {}),
        baseUrl: draftBaseUrl().trim(),
        ...(draftApiKey().trim() ? { apiKey: draftApiKey().trim() } : {}),
      });
      if (models.length === 0) {
        fetchModelsMessage.set({ ok: false, text: "上游 /models 没有返回可用模型，可手动在下方填写。" });
        return;
      }
      draftModelList.set(mergeFetchedModels(draftModelList(), models));
      fetchModelsMessage.set({ ok: true, text: `已拉取并合并 ${models.length} 个模型，点击保存生效。` });
    } catch (error: unknown) {
      fetchModelsMessage.set({ ok: false, text: String(error instanceof Error ? error.message : error) });
    } finally {
      fetchingModels.set(false);
    }
  };

  return (
    <If when={formOpen()}>
      <If when={subview() === "create"}>
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
            快速模板
          </Text>
          <View class="flex-row flex-wrap" style={{ gap: 6 }}>
            {PROVIDER_PRESETS.map((preset) => (
              <AppleButton
                label={preset.label}
                narrow={narrow()}
                size="small"
                tone="tinted"
                onPress={() => onApplyPreset(preset)}
              />
            ))}
          </View>
        </View>
      </If>

      <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
        连接
      </Text>
      <View
        style={{
          ...groupedSurfaceStyle(narrow()),
          padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad,
          gap: 12,
        }}
      >
        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            服务商标识（小写字母、数字、- 或 _）
          </Text>
          <AppleTextField
            value={draftId()}
            placeholder="例如 deepseek 或 opencode"
            accessibilityLabel="服务商标识"
            narrow={narrow()}
            disabled={editingId() !== null}
            onChange={(value) => draftId.set(value)}
          />
        </View>

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>显示名称（可选）</Text>
          <AppleTextField
            value={draftName()}
            placeholder="例如 DeepSeek 官方"
            accessibilityLabel="服务商显示名称"
            narrow={narrow()}
            onChange={(value) => draftName.set(value)}
          />
        </View>

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>API 基址</Text>
          <AppleTextField
            value={draftBaseUrl()}
            placeholder="https://api.deepseek.com/v1"
            accessibilityLabel="API 基址"
            narrow={narrow()}
            mono
            onChange={(value) => draftBaseUrl.set(value)}
          />
          <Text style={{ color: c().label3, fontSize: 10.5 }}>
            填到 /v1 这一层，不要填 /chat/completions 或 /responses。
          </Text>
        </View>

        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>接口协议</Text>
          <View class="flex-row" style={{ gap: 8 }}>
            {(["chat", "responses"] as const).map((format) => (
              <AppleButton
                label={format === "chat" ? "Chat Completions" : "Responses"}
                accessibilityLabel={format === "chat" ? "Chat Completions 协议" : "Responses 协议"}
                narrow={narrow()}
                size="small"
                selected={draftApiFormat() === format}
                onPress={() => draftApiFormat.set(format)}
              />
            ))}
          </View>
        </View>

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>API Key</Text>
          <AppleTextField
            value={draftApiKey()}
            placeholder={
              keylessHint()
                ? "本机/局域网模型可留空免 Key"
                : editingId()
                  ? "留空不修改已有密钥"
                  : "sk-..."
            }
            accessibilityLabel="API Key"
            narrow={narrow()}
            mono
            onChange={(value) => draftApiKey.set(value)}
          />
          <If when={maskedKeyHint() !== null && !keylessHint()}>
            <Text style={{ color: c().label3, fontSize: 10.5 }}>
              {`已保存，留空则不修改 · 当前：${maskedKeyHint() ?? ""}`}
            </Text>
          </If>
          <If when={keylessHint()}>
            <Text style={{ color: c().successText, fontSize: 10.5 }}>
              检测到本机或局域网地址：Ollama / LM Studio / vLLM 等无需 API Key 也可保存与连接。
            </Text>
          </If>
        </View>

        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>推理参数（可选）</Text>
          <View class="flex-row flex-wrap" style={{ gap: 6 }}>
            {(
              [
                ["none", "默认不发"],
                ["openai", "OpenAI"],
                ["deepseek", "DeepSeek"],
              ] as const
            ).map(([dialect, label]) => (
              <AppleButton
                label={label}
                accessibilityLabel={`推理方言 ${label}`}
                narrow={narrow()}
                size="small"
                selected={draftReasoningDialect() === dialect}
                onPress={() => draftReasoningDialect.set(dialect)}
              />
            ))}
          </View>
          <View class="flex-row flex-wrap items-center" style={{ gap: 6 }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>档位：</Text>
            {(["off", "low", "medium", "high"] as const).map((effort) => (
              <AppleButton
                label={effort}
                accessibilityLabel={`推理档位 ${effort}`}
                narrow={narrow()}
                size="small"
                selected={draftReasoningEffort() === effort}
                onPress={() => draftReasoningEffort.set(effort)}
              />
            ))}
          </View>
        </View>
      </View>

      <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
        模型
      </Text>
      <View
        style={{
          ...groupedSurfaceStyle(narrow()),
          padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad,
          gap: 8,
        }}
      >
        <If when={props.onFetchProviderModels !== undefined}>
          <View class="flex-row items-center" style={{ gap: 10, flexWrap: "wrap" }}>
            <AppleButton
              label={fetchingModels() ? "拉取中…" : "从上游拉取模型列表"}
              accessibilityLabel="拉取模型列表"
              narrow={narrow()}
              size="small"
              tone="tinted"
              disabled={fetchingModels()}
              onPress={() => void fetchModels()}
            />
            <If when={fetchModelsMessage() !== null}>
              <Text
                class="flex-1"
                style={{
                  color: fetchModelsMessage()?.ok ? c().successText : c().dangerText,
                  fontSize: 11,
                }}
              >
                {fetchModelsMessage()?.text ?? ""}
              </Text>
            </If>
          </View>
        </If>
        <AppleTextField
          value={draftModelList()}
          placeholder="-all,+deepseek-v4.1-flash=DeepSeek V4 Flash<1048576:fc:reasoning>"
          accessibilityLabel="模型列表"
          narrow={narrow()}
          mono
          onChange={(value) => draftModelList.set(value)}
        />
        <Text style={{ color: c().label3, fontSize: 10.5 }}>
          兼容 LobeHub 语法：-all,+模型ID=显示名&lt;上下文:fc:vision:reasoning&gt;
        </Text>
      </View>

      <If when={formError() !== null}>
        <AppleNoticeBanner
          tone="danger"
          text={formError() ?? ""}
          narrow={narrow()}
        />
      </If>

      <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
        <AppleButton
          label={props.busy ? "保存中…" : "保存并生效"}
          accessibilityLabel="保存服务商"
          narrow={narrow()}
          tone="primary"
          size="large"
          grow
          disabled={props.busy}
          onPress={onSubmitForm}
        />
        <AppleButton
          label="取消"
          narrow={narrow()}
          size="large"
          onPress={onCancelForm}
        />
      </View>
    </If>
  );
}
