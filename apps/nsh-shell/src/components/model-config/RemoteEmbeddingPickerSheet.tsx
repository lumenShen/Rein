// 在线词嵌入模型选择器（两级堆叠 Sheet，对齐 AI-Bulter `RemoteEmbeddingPickerSheet`）：
// 一级选择服务商与词嵌入模型（支持手动输入模型 ID、即时测试与维度提示）；
// 二级堆叠 Sheet 切换服务商。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { ModelBrandIcon, ProviderBrandIcon } from "../ModelBrandIcon";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleTextField,
  IosActivityIndicator,
} from "../../ui/controls";
import { focusRing, palette } from "../../theme";
import type {
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProviderView,
} from "../../host/http";
import { isLikelyEmbeddingModel } from "../../lib/embeddingStatus.ts";

export interface RemoteEmbeddingPickerSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly providers: readonly ProviderView[];
  readonly status?: MemoryEmbeddingStatusView;
  readonly busy: boolean;
  readonly onTest: (
    input: MemoryEmbeddingConfigInput,
  ) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onSave: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onClose: () => void;
}

export function RemoteEmbeddingPickerSheet(props: RemoteEmbeddingPickerSheetProps): JSX.Element {
  const c = () => palette();
  const selectedProviderId = signal<string | null>(null);
  const modelInput = signal("");
  const providerSheetOpen = signal(false);
  const testResult = signal<MemoryEmbeddingTestResult | null>(null);
  const saving = signal(false);
  const testing = signal(false);
  let initialized = false;

  const currentProvider = (): ProviderView | undefined =>
    props.providers.find((item) => item.id === selectedProviderId()) ??
    props.providers.find((item) => item.id === props.status?.provider_id) ??
    props.providers[0];

  effect(() => {
    if (!props.open) {
      providerSheetOpen.set(false);
      initialized = false;
      return;
    }
    if (initialized) return;
    initialized = true;
    const matched =
      props.providers.find((item) => item.id === props.status?.provider_id) ??
      props.providers[0];
    selectedProviderId.set(matched?.id ?? null);
    if (props.status?.source === "remote" && (props.status.model ?? "").length > 0) {
      modelInput.set(props.status.model);
    } else if (matched) {
      const candidate = matched.models.find((model) => isLikelyEmbeddingModel(model.id));
      modelInput.set(candidate?.id ?? "");
    } else {
      modelInput.set("");
    }
    testResult.set(null);
  });

  const sortedModels = (): readonly ProviderView["models"][number][] => {
    const provider = currentProvider();
    if (!provider) return [];
    const embedding = provider.models.filter((model) => isLikelyEmbeddingModel(model.id));
    const others = provider.models.filter((model) => !isLikelyEmbeddingModel(model.id));
    return [...embedding, ...others];
  };

  const trimmedModel = () => modelInput().trim();
  const canSubmit = () => currentProvider() !== undefined && trimmedModel().length > 0 && !props.busy;

  const handleTest = async (): Promise<void> => {
    const provider = currentProvider();
    if (!provider || trimmedModel().length === 0 || testing()) return;
    testing.set(true);
    testResult.set(null);
    try {
      const result = await props.onTest({
        source: "remote",
        provider_id: provider.id,
        model: trimmedModel(),
      });
      if (result) testResult.set(result);
    } finally {
      testing.set(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    const provider = currentProvider();
    if (!provider || trimmedModel().length === 0 || saving()) return;
    saving.set(true);
    try {
      const ok = await props.onSave({
        source: "remote",
        provider_id: provider.id,
        model: trimmedModel(),
      });
      if (ok) props.onClose();
    } finally {
      saving.set(false);
    }
  };

  return (
    <>
      <FloatingSheet
        open={props.open}
        narrow={props.narrow}
        title="选择记忆模型"
        desktopMaxWidth={520}
        testID="remote-embedding-sheet"
        primaryAction={{
          label: saving() ? "保存中…" : "保存",
          disabled: !canSubmit() || saving(),
          onPress: () => void handleSave(),
        }}
        onClose={props.onClose}
      >
        <Scroll
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: 18,
            gap: 16,
          }}
        >
          <If
            when={props.providers.length > 0}
            else={
              <View
                class="flex-col items-center justify-center"
                style={{ gap: 8, paddingTop: 36, paddingBottom: 36 }}
              >
                <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                  还没有可用的服务商配置
                </Text>
                <Text style={{ color: c().label3, fontSize: 12.5 }}>
                  请先添加支持 /embeddings 接口的服务商
                </Text>
              </View>
            }
          >
            <View class="flex-col" style={{ gap: 6 }}>
              <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>供应商</Text>
              <View
                role="button"
                accessibilityLabel="选择词嵌入服务商"
                focusVisibleStyle={focusRing()}
                onPress={() => providerSheetOpen.set(true)}
                class="flex-row items-center"
                style={{
                  minHeight: 46,
                  paddingLeft: 12,
                  paddingRight: 10,
                  paddingTop: 10,
                  paddingBottom: 10,
                  gap: 10,
                  borderRadius: 11,
                  backgroundColor: c().fill3,
                }}
                hoverStyle={{ backgroundColor: c().fill4 }}
                activeStyle={{ transform: [{ scale: 0.99 }] }}
              >
                <ProviderBrandIcon
                  name={currentProvider()?.name}
                  id={currentProvider()?.id}
                  baseUrl={currentProvider()?.base_url}
                  size={20}
                />
                <Text
                  class="truncate"
                  style={{ flex: 1, minWidth: 0, color: c().label1, fontSize: 14.5, fontWeight: "500" }}
                >
                  {currentProvider()?.name || currentProvider()?.id || "选择供应商"}
                </Text>
                <Icon name="chevR" size={16} color={c().label3} />
              </View>
            </View>

            <View class="flex-col" style={{ gap: 6 }}>
              <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
                词嵌入模型 ID
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <AppleTextField
                  grow
                  mono
                  narrow={props.narrow}
                  variant="filled"
                  size="compact"
                  value={modelInput()}
                  placeholder="例如 text-embedding-3-small、BAAI/bge-m3"
                  accessibilityLabel="词嵌入模型 ID"
                  clearable={false}
                  onChange={(value) => {
                    modelInput.set(value);
                    if (testResult() !== null) testResult.set(null);
                  }}
                />
                <AppleButton
                  label={testing() ? "测试中…" : "测试"}
                  icon="plug"
                  accessibilityLabel="测试词嵌入接口"
                  narrow={props.narrow}
                  size="small"
                  disabled={!canSubmit() || testing()}
                  onPress={() => void handleTest()}
                />
              </View>
              <Text style={{ color: c().label3, fontSize: 11.5 }}>
                可直接填写服务商支持的 Embedding 模型名，或从下方列表点选。
              </Text>
            </View>

            <If when={testResult() !== null}>
              <AppleNoticeBanner
                tone={testResult()!.ok ? "success" : "danger"}
                text={`${testResult()!.message}${testResult()!.latency_ms > 0 ? `（${testResult()!.latency_ms}ms）` : ""}`}
                narrow={props.narrow}
              />
            </If>

            <If when={sortedModels().length > 0}>
              <View class="flex-col" style={{ gap: 8 }}>
                <View class="flex-row items-center justify-between">
                  <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>
                    供应商已有模型
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 11.5 }}>
                    {`${sortedModels().length} 个`}
                  </Text>
                </View>
                <View class="flex-col" style={{ gap: 6 }}>
                  {sortedModels().map((model) => {
                    const selected = () => trimmedModel() === model.id;
                    const embed = isLikelyEmbeddingModel(model.id);
                    return (
                      <View
                        role="button"
                        accessibilityLabel={model.id}
                        accessibilityState={{ selected: selected() }}
                        focusVisibleStyle={focusRing()}
                        onPress={() => {
                          modelInput.set(model.id);
                          testResult.set(null);
                        }}
                        class="flex-row items-center"
                        style={{
                          gap: 8,
                          paddingLeft: 12,
                          paddingRight: 10,
                          paddingTop: 10,
                          paddingBottom: 10,
                          borderRadius: 11,
                          backgroundColor: selected() ? c().accent : c().fill3,
                        }}
                        hoverStyle={{ backgroundColor: selected() ? c().accent : c().fill4 }}
                        activeStyle={{ transform: [{ scale: 0.99 }] }}
                      >
                        <ModelBrandIcon modelId={model.id} size={16} mono={selected()} />
                        <Text
                          class="truncate"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            color: selected() ? c().accentContrast : c().label1,
                            fontSize: 13,
                            fontWeight: "500",
                          }}
                        >
                          {model.id}
                        </Text>
                        <If when={embed}>
                          <View
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 2,
                              paddingBottom: 2,
                              borderRadius: 999,
                              backgroundColor: selected() ? c().onAccentBadge : c().accentSoft,
                            }}
                          >
                            <Text
                              style={{
                                color: selected() ? c().accentContrast : c().accentText,
                                fontSize: 10,
                                fontWeight: "500",
                              }}
                            >
                              推荐
                            </Text>
                          </View>
                        </If>
                      </View>
                    );
                  })}
                </View>
              </View>
            </If>
          </If>

          <If when={props.busy || saving()}>
            <View class="flex-row items-center justify-center" style={{ gap: 6 }}>
              <IosActivityIndicator size="small" />
              <Text style={{ color: c().label2, fontSize: 12 }}>正在保存…</Text>
            </View>
          </If>
        </Scroll>
      </FloatingSheet>

      <FloatingSheet
        open={props.open && providerSheetOpen()}
        narrow={props.narrow}
        title="选择供应商"
        desktopMaxWidth={440}
        testID="remote-embedding-provider-sheet"
        onClose={() => providerSheetOpen.set(false)}
      >
        <Scroll
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: 14,
            gap: 8,
          }}
        >
          {props.providers.map((provider) => {
            const selected = () => currentProvider()?.id === provider.id;
            return (
              <View
                role="button"
                accessibilityLabel={provider.name || provider.id}
                accessibilityState={{ selected: selected() }}
                focusVisibleStyle={focusRing()}
                onPress={() => {
                  selectedProviderId.set(provider.id);
                  providerSheetOpen.set(false);
                  if (!isLikelyEmbeddingModel(modelInput())) {
                    const candidate = provider.models.find((model) =>
                      isLikelyEmbeddingModel(model.id),
                    );
                    modelInput.set(candidate?.id ?? "");
                  }
                }}
                class="flex-row items-center"
                style={{
                  minHeight: 52,
                  paddingLeft: 14,
                  paddingRight: 14,
                  paddingTop: 10,
                  paddingBottom: 10,
                  gap: 12,
                  borderRadius: 11,
                  backgroundColor: selected() ? c().accent : c().fill3,
                }}
                hoverStyle={{ backgroundColor: selected() ? c().accent : c().fill4 }}
                activeStyle={{ transform: [{ scale: 0.98 }] }}
              >
                <ProviderBrandIcon
                  name={provider.name}
                  id={provider.id}
                  baseUrl={provider.base_url}
                  size={20}
                  mono={selected()}
                />
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    class="truncate"
                    style={{
                      color: selected() ? c().accentContrast : c().label1,
                      fontSize: 14,
                      fontWeight: "500",
                    }}
                  >
                    {provider.name || provider.id}
                  </Text>
                  <Text
                    class="truncate"
                    style={{
                      color: selected() ? c().onAccentMuted : c().label3,
                      fontSize: 11.5,
                    }}
                  >
                    {`${provider.models.length} 个模型`}
                  </Text>
                </View>
                <If when={selected()}>
                  <View
                    class="items-center justify-center"
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      backgroundColor: c().onAccentBadge,
                    }}
                  >
                    <Icon name="check" size={12} strokeWidth={3} color={c().accentContrast} />
                  </View>
                </If>
              </View>
            );
          })}
        </Scroll>
      </FloatingSheet>
    </>
  );
}
