// 全局统一的模型选择抽屉（视觉对齐 AI-Bulter `features/chat/model_selector.tsx`）：
// - 一级 Sheet「选择模型」：供应商入口行 + 2/3 列模型卡网格（限高滚动）+ 思考深度分段 + 底部居中管理入口；
// - 二级 Sheet「选择供应商」：默认徽章 + 选中 accent 实底 + 拖拽把手与手势条；
// - 桌面端居中悬浮卡片（一级 520px，二级 440px），窄屏底部工作表；
// - 同时服务根壳（ProvidersResponse）与输入条选择器（ProviderConfigLike），不保留第二套抽屉样式；
// - 保留 Rein 透明信息：读取失败横幅 / warnings / requested_missing。

import { Scroll, Text, View, effect, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import type { ProvidersResponse } from "../host/http";
import type { ChatModelSelection } from "../lib/chatDomain.ts";
import { allowsKeylessBaseUrl } from "../lib/aiModel";
import type { ProviderConfigLike } from "../lib/modelSelectorModel.ts";
import { focusRing, METRICS, palette, withAlpha } from "../theme";
import { FloatingSheet } from "./FloatingSheet";
import { Icon } from "./Icon";
import { ProviderBrandIcon } from "./ModelBrandIcon";
import {
  ManageActionButton,
  ModelGridCard,
  ReasoningDepthSection,
} from "./model-selector/ModelSelectorParts";

export interface ModelPickerSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  /** 服务商全量视图；与 `providers` 二选一（根壳走这份）。 */
  readonly view?: ProvidersResponse;
  /** 归一化服务商清单；与 `view` 二选一（输入条选择器走这份）。 */
  readonly providers?: readonly ProviderConfigLike[];
  /** 会话级模型选择（含思考强度）；缺省时从 `view.active` 推导。 */
  readonly selection?: ChatModelSelection;
  /** 根壳没有会话选择时，单独受控思考强度。 */
  readonly reasoningEffort?: string | null;
  /** 正在读取服务商（`view` / `providers` 都还没到）。 */
  readonly loading?: boolean;
  /** 读取失败的原因（与旧清单可同时存在：旧清单仍在，但这次刷新失败）。 */
  readonly error?: string | null;
  readonly warnings?: readonly string[];
  readonly requestedMissing?: string | null;
  readonly busy?: boolean;
  readonly showReasoning?: boolean;
  readonly showManage?: boolean;
  /** 模型显示名解析（输入条选择器叠加本机别名缓存）。 */
  readonly modelLabel?: (provider: ProviderConfigLike, modelId: string) => string;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort?: (providerId: string, modelId: string, level: string | null) => void;
  readonly onManage?: () => void;
  readonly onRefresh?: () => void;
  readonly onLongPressModel?: (provider: ProviderConfigLike, modelId: string) => void;
  readonly onClose: () => void;
  readonly testID?: string;
  readonly providerSheetTestID?: string;
}

export function ModelPickerSheet(props: ModelPickerSheetProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;
  const providers = (): readonly ProviderConfigLike[] => {
    if (props.providers !== undefined) return props.providers;
    const current = view();
    if (!current) return [];
    const defaultId = current.active?.provider ?? "";
    return current.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      base_url: provider.base_url,
      enabled: provider.enabled,
      isDefault: provider.id === defaultId,
      has_key: provider.has_key,
      is_local: provider.is_local,
      models: provider.models,
    }));
  };
  const loading = () =>
    props.loading === true ||
    (props.view === undefined &&
      props.providers === undefined &&
      (props.error === null || props.error === undefined));
  const warnings = () => props.warnings ?? view()?.warnings ?? [];
  const requestedMissing = () =>
    props.requestedMissing !== undefined
      ? props.requestedMissing
      : (view()?.active?.requested_missing ?? null);
  const activeProviderId = () => props.selection?.config_id ?? view()?.active?.provider ?? "";
  const activeModelId = () => props.selection?.model ?? view()?.active?.model ?? "";
  const currentEffort = () =>
    props.selection !== undefined
      ? props.selection.reasoning_effort
      : (props.reasoningEffort ?? null);
  const showManage = () => props.showManage !== false && props.onManage !== undefined;

  const pickedProviderId = signal<string | null>(null);
  const providerSheetOpen = signal(false);
  const gridWidth = signal(0);

  effect(() => {
    if (!props.open) {
      providerSheetOpen.set(false);
      pickedProviderId.set(null);
    }
  });

  const shownProvider = () => {
    const list = providers();
    const chosen = list.find((provider) => provider.id === pickedProviderId());
    if (chosen) return chosen;
    const active = list.find((provider) => provider.id === activeProviderId());
    return active ?? list[0];
  };
  const browsingModelId = () => {
    const provider = shownProvider();
    if (!provider) return null;
    if (activeProviderId() !== provider.id) return null;
    const modelId = activeModelId();
    if (modelId.length === 0) return null;
    return provider.models.some((model) => model.id === modelId) ? modelId : null;
  };
  const isDefaultProvider = (provider: ProviderConfigLike) =>
    provider.isDefault === true ||
    (provider.isDefault === undefined && activeProviderId() === provider.id);
  const providerSubtext = (provider: ProviderConfigLike) => {
    const countText =
      provider.models.length > 0 ? `${provider.models.length} 个模型` : "尚未添加模型";
    const missingKey =
      provider.has_key === false &&
      provider.is_local !== true &&
      !allowsKeylessBaseUrl(provider.base_url ?? "");
    return missingKey ? `${countText} · 未配置密钥` : countText;
  };
  const labelFor = (provider: ProviderConfigLike, modelId: string) => {
    if (props.modelLabel) return props.modelLabel(provider, modelId);
    const model = provider.models.find((item) => item.id === modelId);
    return model?.display_name || modelId;
  };
  const activeModelLabel = () => {
    const activeProvider = providers().find((provider) => provider.id === activeProviderId());
    return activeProvider ? labelFor(activeProvider, activeModelId()) : activeModelId();
  };

  const columns = () => (narrow() ? 2 : 3);
  const gridTotalWidth = () => {
    if (gridWidth() > 0) return gridWidth();
    const sheetWidth = narrow()
      ? windowSize().width
      : Math.min(520, Math.max(300, windowSize().width - 48));
    return Math.max(160, sheetWidth - 32);
  };
  const cardWidth = () =>
    Math.max(88, Math.floor((gridTotalWidth() - (columns() - 1) * 8) / columns()));
  const gridMaxHeight = () =>
    Math.min(268, Math.max(140, Math.round(windowSize().height * 0.36)));

  const chooseModel = (provider: ProviderConfigLike, modelId: string) => {
    if (props.busy === true) return;
    props.onSelectModel(modelId, provider.id);
  };
  const chooseEffort = (level: string | null) => {
    const provider = shownProvider();
    const modelId = browsingModelId();
    if (!provider || modelId === null) return;
    props.onSelectEffort?.(provider.id, modelId, level);
  };
  const selectProvider = (providerId: string) => {
    pickedProviderId.set(providerId);
    providerSheetOpen.set(false);
  };
  const close = () => {
    providerSheetOpen.set(false);
    pickedProviderId.set(null);
    props.onClose();
  };
  const manage = () => {
    providerSheetOpen.set(false);
    pickedProviderId.set(null);
    props.onManage?.();
  };

  return (
    <>
      {/* 一级工作表：模型选择器主面板（桌面 max-w 520px） */}
      <FloatingSheet
        open={props.open}
        narrow={narrow()}
        title="选择模型"
        desktopMaxWidth={Math.max(METRICS.sheetWidth, 520)}
        testID={props.testID ?? "model-picker-sheet"}
        onClose={close}
      >
        <View
          class="flex-col"
          style={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: 14,
            gap: 16,
            flexShrink: 1,
            minHeight: 0,
          }}
        >
          {/* 读取失败横幅 */}
          <If when={props.error !== null && props.error !== undefined}>
            <View
              class="flex-col"
              style={{
                gap: 6,
                padding: 12,
                borderRadius: 14,
                backgroundColor: c().dangerSoft,
              }}
            >
              <Text style={{ color: c().dangerText, fontSize: 12 }}>
                {`读取服务商失败：${props.error ?? ""}`}
              </Text>
              <If when={props.onRefresh !== undefined}>
                <View
                  hitSlop={8}
                  focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => props.onRefresh?.()}
                  class="items-center justify-center"
                  style={{
                    alignSelf: "flex-start",
                    height: 28,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderRadius: 14,
                    backgroundColor: c().danger,
                  }}
                >
                  <Text style={{ color: c().dangerContrast, fontSize: 11, fontWeight: "600" }}>
                    重试
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* 透明告警与回退说明（保留 Rein 自证信息） */}
          <If when={warnings().length > 0}>
            <View
              class="flex-col"
              style={{
                gap: 3,
                padding: 10,
                borderRadius: 11,
                backgroundColor: c().warningSoft,
              }}
            >
              <Text style={{ color: c().warningText, fontSize: 11.5, fontWeight: "600" }}>
                {`${warnings().length} 条配置被忽略`}
              </Text>
              {warnings().map((warning) => (
                <Text style={{ color: c().label2, fontSize: 11 }}>{`• ${warning}`}</Text>
              ))}
            </View>
          </If>

          <If when={requestedMissing() !== null && requestedMissing() !== undefined}>
            <Text style={{ color: c().warningText, fontSize: 11.5 }}>
              {`你指定的模型 ${requestedMissing() ?? ""} 不存在，当前退回使用 ${activeModelLabel()}`}
            </Text>
          </If>

          <If
            when={providers().length > 0}
            else={
              <View
                class="flex-col items-center justify-center"
                style={{ gap: 8, paddingTop: 28, paddingBottom: 20 }}
              >
                <Text style={{ color: c().label1, fontSize: 14.5, fontWeight: "600" }}>
                  {loading() ? "正在读取服务商…" : "还没有配置模型服务商"}
                </Text>
                <If when={!loading()}>
                  <Text style={{ color: c().label3, fontSize: 12.5, textAlign: "center" }}>
                    请先添加供应商与 API Key
                  </Text>
                </If>
              </View>
            }
          >
            {/* 1. 供应商区块（点击滑出二级堆叠工作表） */}
            <View class="flex-col" style={{ gap: 6, flexShrink: 0 }}>
              <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>供应商</Text>
              <View
                role="button"
                focusVisibleStyle={focusRing()}
                accessibilityLabel="选择供应商"
                onPress={() => providerSheetOpen.set(true)}
                class="flex-row items-center"
                style={{
                  minHeight: 46,
                  paddingLeft: 14,
                  paddingRight: 12,
                  paddingTop: 9,
                  paddingBottom: 9,
                  gap: 10,
                  borderRadius: 11,
                  backgroundColor: c().fill3,
                }}
                hoverStyle={{ backgroundColor: c().fill4 }}
                activeStyle={{ transform: [{ scale: 0.99 }] }}
              >
                <ProviderBrandIcon
                  name={shownProvider()?.name}
                  id={shownProvider()?.id}
                  baseUrl={shownProvider()?.base_url}
                  size={20}
                />
                <Text
                  class="truncate"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: c().label1,
                    fontSize: 14.5,
                    fontWeight: "500",
                  }}
                >
                  {shownProvider()?.name || shownProvider()?.id || "选择供应商"}
                </Text>
                <Icon name="chevR" size={16} color={c().label3} />
              </View>
            </View>

            {/* 2. 模型 Grid（限高滚动，不把思考深度挤出去） */}
            <View class="flex-col" style={{ gap: 6, minHeight: 0, flexShrink: 1 }}>
              <View class="flex-row items-center justify-between">
                <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>模型</Text>
                <If when={(shownProvider()?.models.length ?? 0) > 0}>
                  <Text style={{ color: c().label3, fontSize: 11.5 }}>
                    {`${shownProvider()?.models.length ?? 0} 个`}
                  </Text>
                </If>
              </View>

              <If
                when={(shownProvider()?.models.length ?? 0) > 0}
                else={
                  <View
                    style={{
                      borderRadius: 11,
                      paddingLeft: 12,
                      paddingRight: 12,
                      paddingTop: 10,
                      paddingBottom: 10,
                      backgroundColor: c().fill2,
                    }}
                  >
                    <Text style={{ color: c().label3, fontSize: 12.5 }}>
                      {`「${shownProvider()?.name || shownProvider()?.id || ""}」还没有模型，可在设置 → 模型配置中添加`}
                    </Text>
                  </View>
                }
              >
                <Scroll horizontal={false} style={{ maxHeight: gridMaxHeight() }}>
                  <View
                    class="flex-row flex-wrap"
                    style={{ gap: 8, width: "100%" }}
                    onLayout={(event) => {
                      const w = event.bounds.size.width;
                      if (w > 0) gridWidth.set(w);
                    }}
                  >
                    <Each of={shownProvider()?.models ?? []}>
                      {(model) => {
                        const provider = shownProvider()!;
                        const modelId = () => model().id;
                        const isCommitted = () =>
                          activeProviderId() === provider.id && activeModelId() === modelId();
                        const enabled = () =>
                          model().enabled !== false && provider.enabled !== false;
                        const longPress = props.onLongPressModel;
                        return (
                          <ModelGridCard
                            provider={provider}
                            model={model()}
                            displayName={labelFor(provider, modelId())}
                            width={cardWidth()}
                            isCommitted={isCommitted()}
                            enabled={enabled()}
                            busy={props.busy === true}
                            onSelect={() => chooseModel(provider, modelId())}
                            onLongPress={
                              longPress
                                ? () => longPress(provider, modelId())
                                : undefined
                            }
                          />
                        );
                      }}
                    </Each>
                  </View>
                </Scroll>
              </If>
            </View>

            {/* 3. 思考深度（分段胶囊） */}
            <If when={props.showReasoning !== false}>
              <ReasoningDepthSection
                provider={shownProvider()}
                modelId={browsingModelId()}
                current={currentEffort()}
                onSelect={chooseEffort}
              />
            </If>
          </If>

          {/* 4. 底部居中 accent 色操作按钮 */}
          <If when={showManage()}>
            <ManageActionButton
              label="管理模型配置"
              onPress={manage}
            />
          </If>
        </View>
      </FloatingSheet>

      {/* 二级堆叠工作表：供应商列表（桌面 max-w 440px，自动缩放压暗一级 Sheet） */}
      <FloatingSheet
        open={props.open && providerSheetOpen()}
        narrow={narrow()}
        title="选择供应商"
        desktopMaxWidth={Math.max(METRICS.sheetWidth, 440)}
        testID={props.providerSheetTestID ?? "provider-picker-sheet"}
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
          <Each of={providers()}>
            {(provider) => {
              const selected = () => shownProvider()?.id === provider().id;
              return (
                <View
                  role="button"
                  focusVisibleStyle={focusRing()}
                  accessibilityLabel={provider().name || provider().id}
                  accessibilityState={{ selected: selected() }}
                  onPress={() => selectProvider(provider().id)}
                  class="flex-row items-center"
                  style={{
                    minHeight: 50,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                    gap: 12,
                    borderRadius: 11,
                    backgroundColor: selected() ? c().accent : c().fill3,
                    boxShadow: selected()
                      ? `0 2px 10px -3px ${withAlpha(c().accent, 0.55)}`
                      : undefined,
                  }}
                  hoverStyle={{
                    backgroundColor: selected() ? c().accent : c().fill4,
                  }}
                  activeStyle={{ transform: [{ scale: 0.98 }] }}
                >
                  <ProviderBrandIcon
                    name={provider().name}
                    id={provider().id}
                    baseUrl={provider().base_url}
                    size={20}
                    mono={selected()}
                  />

                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
                      <Text
                        class="truncate"
                        style={{
                          color: selected() ? c().accentContrast : c().label1,
                          fontSize: 14.5,
                          fontWeight: "500",
                        }}
                      >
                        {provider().name || provider().id}
                      </Text>
                      <If when={isDefaultProvider(provider())}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 2,
                            paddingBottom: 2,
                            borderRadius: 999,
                            backgroundColor: selected()
                              ? c().onAccentBadge
                              : c().accentSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Text
                            style={{
                              color: selected() ? c().accentContrast : c().accentText,
                              fontSize: 10,
                              fontWeight: "500",
                            }}
                          >
                            默认
                          </Text>
                        </View>
                      </If>
                    </View>
                    <Text
                      class="truncate"
                      style={{
                        color: selected() ? c().onAccentMuted : c().label3,
                        fontSize: 12,
                      }}
                    >
                      {providerSubtext(provider())}
                    </Text>
                  </View>

                  <View
                    class="items-center justify-center"
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      backgroundColor: selected() ? c().onAccentBadge : "transparent",
                      flexShrink: 0,
                    }}
                  >
                    <If when={selected()}>
                      <Icon name="check" size={12} strokeWidth={3} color={c().accentContrast} />
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>

          {/* 底部驻留：管理供应商 > */}
          <If when={showManage()}>
            <View style={{ paddingTop: 6 }}>
              <ManageActionButton label="管理供应商" onPress={manage} />
            </View>
          </If>
        </Scroll>
      </FloatingSheet>
    </>
  );
}
