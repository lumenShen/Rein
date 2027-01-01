// 「可用模型」抽屉（对齐 AI-Bulter `available_models_sheet.tsx`）：
// 向 `{baseUrl}/models` 拉取候选模型，支持搜索、多选、能力徽章与上下文胶囊；
// 保存后由父级按「保留自定义模型 + 按勾选同步」合并进编辑器状态。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { ModelBrandIcon } from "../ModelBrandIcon";
import { AppleButton, AppleNoticeBanner, AppleTextField, IosActivityIndicator } from "../../ui/controls";
import { focusRing, palette } from "../../theme";
import type { ProviderCustomHeader, RemoteProviderModel } from "../../host/http";
import { formatContextTierPill, inferModelDefaults } from "../../lib/modelConfig.ts";

export interface AvailableModelsSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly baseUrl: string;
  readonly apiKey?: string | null;
  readonly configId?: string | null;
  readonly customHeaders: readonly ProviderCustomHeader[];
  readonly existingModels: readonly string[];
  readonly onFetch: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }) => Promise<RemoteProviderModel[]>;
  readonly onSave: (
    fetched: readonly RemoteProviderModel[],
    selectedIds: readonly string[],
  ) => void;
  readonly onClose: () => void;
}

function CapabilityDot(props: {
  readonly icon: "eye" | "video" | "audio" | "brain";
  readonly tooltip: string;
  readonly checked: boolean;
}): JSX.Element {
  const c = () => palette();
  return (
    <View
      tooltip={props.tooltip}
      class="items-center justify-center"
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        backgroundColor: props.checked ? c().onAccentBadge : c().fill3,
      }}
    >
      <Icon
        name={props.icon}
        size={12.5}
        strokeWidth={2.1}
        color={props.checked ? c().accentContrast : c().label2}
      />
    </View>
  );
}

export function AvailableModelsSheet(props: AvailableModelsSheetProps): JSX.Element {
  const c = () => palette();
  const infos = signal<readonly RemoteProviderModel[]>([]);
  const selected = signal<readonly string[]>([]);
  const query = signal("");
  const loading = signal(false);
  const error = signal<string | null>(null);
  let loadToken = 0;

  const loadModels = async (): Promise<void> => {
    const token = ++loadToken;
    const baseUrl = props.baseUrl.trim();
    if (baseUrl.length === 0) {
      error.set("请先填写 Base URL");
      infos.set([]);
      loading.set(false);
      return;
    }
    loading.set(true);
    error.set(null);
    try {
      const fetched = await props.onFetch({
        ...(props.configId ? { id: props.configId } : {}),
        baseUrl,
        ...(props.apiKey && props.apiKey.trim().length > 0 ? { apiKey: props.apiKey.trim() } : {}),
        customHeaders: props.customHeaders,
      });
      if (token !== loadToken) return;
      infos.set(fetched);
      const existing = new Set(props.existingModels);
      selected.set(fetched.filter((info) => existing.has(info.id)).map((info) => info.id));
      loading.set(false);
    } catch (err: unknown) {
      if (token !== loadToken) return;
      error.set(err instanceof Error ? err.message : "拉取可用模型失败");
      loading.set(false);
    }
  };

  effect(() => {
    if (!props.open) return;
    query.set("");
    infos.set([]);
    selected.set([]);
    error.set(null);
    void loadModels();
  });

  const filtered = () => {
    const keyword = query().trim().toLowerCase();
    const list = infos();
    if (keyword.length === 0) return list;
    return list.filter((info) => info.id.toLowerCase().includes(keyword));
  };

  const toggleModel = (modelId: string): void => {
    const current = selected();
    selected.set(
      current.includes(modelId)
        ? current.filter((item) => item !== modelId)
        : [...current, modelId],
    );
  };

  const handleSave = (): void => {
    props.onSave(infos(), selected());
    props.onClose();
  };

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="可用模型"
      desktopMaxWidth={540}
      testID="available-models-sheet"
      onClose={props.onClose}
    >
      <View
        class="flex-col"
        style={{
          flexShrink: 1,
          minHeight: 0,
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: 16,
          paddingTop: 2,
          gap: 10,
        }}
      >
        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
          <AppleTextField
            grow
            narrow={props.narrow}
            variant="filled"
            size="compact"
            leadingIcon="search"
            value={query()}
            placeholder="搜索模型名称"
            accessibilityLabel="搜索可用模型"
            onChange={(value) => query.set(value)}
          />
          <AppleButton
            label="保存"
            accessibilityLabel="保存可用模型选择"
            narrow={props.narrow}
            size="small"
            tone="primary"
            disabled={loading() || error() !== null}
            onPress={handleSave}
          />
        </View>

        <View style={{ flexShrink: 1, minHeight: 180 }}>
          <If
            when={loading()}
            else={
              <If when={error() !== null}>
                <View
                  class="flex-col"
                  style={{
                    gap: 8,
                    padding: 14,
                    borderRadius: 12,
                    backgroundColor: c().dangerSoft,
                  }}
                >
                  <AppleNoticeBanner tone="danger" text={error() ?? ""} narrow={props.narrow} />
                  <View class="flex-row">
                    <AppleButton
                      label="重试"
                      narrow={props.narrow}
                      size="small"
                      onPress={() => void loadModels()}
                    />
                  </View>
                </View>
              </If>
            }
          >
            <View class="flex-col items-center justify-center" style={{ gap: 8, paddingTop: 42, paddingBottom: 42 }}>
              <IosActivityIndicator size="regular" />
              <Text style={{ color: c().label2, fontSize: 13 }}>正在拉取模型列表…</Text>
            </View>
          </If>

          <If when={!loading() && error() === null}>
            <Scroll
              horizontal={false}
              contentStyle={{ gap: 8, paddingRight: 2 }}
              style={{ maxHeight: 420 }}
            >
              <If
                when={filtered().length === 0}
                else={filtered().map((info) => {
                  const checked = () => selected().includes(info.id);
                  const inferred = inferModelDefaults(info.id);
                  const contextWindow = info.context_window ?? inferred.contextWindow;
                  const contextPill = formatContextTierPill(contextWindow);
                  const hasVision = inferred.inputTypes.includes("image");
                  const hasVideo = inferred.inputTypes.includes("video");
                  const hasAudio = inferred.inputTypes.includes("audio");
                  const hasReasoning = inferred.supportsReasoning;
                  return (
                    <View
                      role="checkbox"
                      accessibilityLabel={info.id}
                      accessibilityState={{ checked: checked() }}
                      focusVisibleStyle={focusRing()}
                      onPress={() => toggleModel(info.id)}
                      class="flex-row items-center"
                      style={{
                        gap: 10,
                        padding: 12,
                        borderRadius: 12,
                        backgroundColor: checked() ? c().accent : c().fill3,
                      }}
                      hoverStyle={{ backgroundColor: checked() ? c().accent : c().fill4 }}
                      activeStyle={{ transform: [{ scale: 0.99 }] }}
                    >
                      <View
                        class="items-center justify-center"
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: 5,
                          flexShrink: 0,
                          borderWidth: checked() ? 0 : 1,
                          borderColor: c().fill5,
                          backgroundColor: checked() ? c().onAccentBadge : "transparent",
                        }}
                      >
                        <If when={checked()}>
                          <Icon name="check" size={11} strokeWidth={3} color={c().accentContrast} />
                        </If>
                      </View>

                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 7 }}>
                        <View class="flex-row items-center" style={{ gap: 7, minWidth: 0 }}>
                          <ModelBrandIcon modelId={info.id} size={17} mono={checked()} />
                          <Text
                            class="truncate"
                            style={{
                              flex: 1,
                              minWidth: 0,
                              color: checked() ? c().accentContrast : c().label1,
                              fontSize: 13.5,
                              fontWeight: "500",
                            }}
                          >
                            {info.id}
                          </Text>
                        </View>
                        <View class="flex-row items-center" style={{ gap: 6, minHeight: 20, flexWrap: "wrap" }}>
                          <If when={hasVision}>
                            <CapabilityDot icon="eye" tooltip="支持视觉输入" checked={checked()} />
                          </If>
                          <If when={hasVideo}>
                            <CapabilityDot icon="video" tooltip="支持视频输入" checked={checked()} />
                          </If>
                          <If when={hasAudio}>
                            <CapabilityDot icon="audio" tooltip="支持语音输入" checked={checked()} />
                          </If>
                          <If when={hasReasoning}>
                            <CapabilityDot icon="brain" tooltip="支持深度思考" checked={checked()} />
                          </If>
                          <If when={contextPill.length > 0}>
                            <View
                              tooltip={`上下文窗口 ${contextWindow ?? ""}`}
                              class="items-center justify-center"
                              style={{
                                height: 20,
                                paddingLeft: 6,
                                paddingRight: 6,
                                borderRadius: 10,
                                backgroundColor: checked() ? c().onAccentBadge : c().fill3,
                              }}
                            >
                              <Text
                                style={{
                                  color: checked() ? c().accentContrast : c().label2,
                                  fontSize: 10.5,
                                  fontWeight: "500",
                                }}
                              >
                                {contextPill}
                              </Text>
                            </View>
                          </If>
                        </View>
                      </View>
                    </View>
                  );
                })}
              >
                <Text
                  style={{
                    color: c().label3,
                    fontSize: 13,
                    textAlign: "center",
                    paddingTop: 36,
                    paddingBottom: 36,
                  }}
                >
                  {infos().length === 0 ? "服务端未返回可用模型" : "未找到匹配的模型"}
                </Text>
              </If>
            </Scroll>
          </If>
        </View>
      </View>
    </FloatingSheet>
  );
}
