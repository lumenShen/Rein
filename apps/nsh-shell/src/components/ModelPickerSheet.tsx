// 模型选择 Sheet（1:1 复刻 AI-Bulter `ModelSelector` 居中悬浮工作表 + 二级堆叠供应商列表）：
// - 桌面端：居中悬浮液态玻璃卡片（一级 `520px`，二级 `440px`），堆叠时下层自动缩放出暗幕；
// - 窄屏端：底部圆角悬浮工作表；
// 1. 供应商区块：全宽圆角胶囊行，点击滑出二级堆叠工作表（选择供应商）；
// 2. 模型 Grid：多列 SelectableModelGridCard，支持 MarqueeText、能力圆徽章、上下文档位胶囊；
// 3. 保留 Rein 透明信息：warnings 与 requested_missing 提示；
// 4. 底部居中 accent 色操作钮：「管理模型配置 >」（未配置时「添加模型配置 >」）。

import { Scroll, Text, View, signal } from "nsh";
import type { ProvidersResponse } from "../host/http";
import { FloatingSheet } from "./FloatingSheet";
import { Icon } from "./Icon";
import { ModelCardContent } from "./ModelCard";
import { homeBarSlot } from "../lib/systemBars";
import { focusRing, METRICS, palette } from "../theme";
import { sheetGrabberStyle } from "../ui/surfaces";
import {
  activeModelPair,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../lib/aiModel";

export interface ModelPickerSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  /** 服务商全量视图；undefined 表示还在读。 */
  readonly view?: ProvidersResponse;
  /** 读取失败的原因（与 `view` 可同时存在：旧的清单仍在，但这次刷新失败了）。 */
  readonly error?: string | null;
  readonly busy?: boolean;
  readonly onSelectModel: (modelId: string) => void;
  readonly onManage: () => void;
  readonly onRefresh?: () => void;
  readonly onClose: () => void;
}

export function ModelPickerSheet(props: ModelPickerSheetProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;
  const providers = () => view()?.providers ?? [];
  const pickedProviderId = signal<string | null>(null);
  const providerSheetOpen = signal(false);

  const shownProvider = () => {
    const list = providers();
    const chosen = list.find((provider) => provider.id === pickedProviderId());
    if (chosen) return chosen;
    return activeModelPair(view()).provider ?? list[0];
  };
  const activeModelId = () => view()?.active?.model ?? "";
  const activeProviderId = () => view()?.active?.provider ?? "";
  const isActive = (providerId: string, modelId: string) =>
    activeProviderId() === providerId && activeModelId() === modelId;

  const close = () => {
    providerSheetOpen.set(false);
    pickedProviderId.set(null);
    props.onClose();
  };
  const manage = () => {
    providerSheetOpen.set(false);
    pickedProviderId.set(null);
    props.onManage();
  };

  return (
    <>
      {/* 一级居中悬浮工作表：模型选择器主面板（桌面 max-w 520px） */}
      <FloatingSheet
        open={props.open}
        narrow={narrow()}
        title="选择模型"
        subtitle={
          props.busy === true
            ? "正在切换…"
            : view() === undefined
              ? "正在读取服务商…"
              : providerCountLabel(view())
        }
        desktopMaxWidth={Math.max(METRICS.sheetWidth, 520)}
        popupStyle={{ backgroundColor: c().sheetBg }}
        backdropColor={c().sheetScrim}
        grabberStyle={narrow() ? sheetGrabberStyle() : undefined}
        testID="model-picker-sheet"
        onClose={close}
      >
        <Scroll
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: narrow() ? homeBarSlot() + 16 : 16,
            gap: 16,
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
                  <Text style={{ color: c().dangerContrast, fontSize: 11, fontWeight: 600 }}>
                    重试
                  </Text>
                </View>
              </If>
            </View>
          </If>

          <If
            when={providers().length > 0}
            else={
              <View
                class="flex-col items-center justify-center"
                style={{ gap: 8, paddingTop: 28, paddingBottom: 20 }}
              >
                <If when={props.error === null || props.error === undefined}>
                  <Text style={{ color: c().label1, fontSize: 14.5, fontWeight: 600 }}>
                    {view() === undefined ? "正在读取服务商…" : "还没有可用的模型配置"}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 12.5, textAlign: "center" }}>
                    {view() === undefined ? "" : "请先添加供应商与 API Key"}
                  </Text>
                </If>
                <If when={view() !== undefined}>
                  <View
                    hitSlop={5}
                    focusVisibleStyle={focusRing()}
                    role="button"
                    onPress={manage}
                    class="items-center justify-center"
                    style={{
                      marginTop: 8,
                      height: 44,
                      paddingLeft: 24,
                      paddingRight: 24,
                      borderRadius: 22,
                      backgroundColor: c().accent,
                    }}
                    activeStyle={{ transform: [{ scale: 0.97 }] }}
                  >
                    <Text style={{ color: c().accentContrast, fontSize: 13.5, fontWeight: 600 }}>
                      去添加服务商
                    </Text>
                  </View>
                </If>
              </View>
            }
          >
            {/* 1. 供应商区块（点击滑出二级堆叠工作表） */}
            <View class="flex-col" style={{ gap: 6 }}>
              <Text style={{ color: c().label3, fontSize: 12, fontWeight: 500 }}>供应商</Text>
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
                  backgroundColor: c().fill2,
                }}
                hoverStyle={{ backgroundColor: c().fill3 }}
                activeStyle={{ transform: [{ scale: 0.99 }] }}
              >
                <View
                  class="items-center justify-center"
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 12,
                    backgroundColor:
                      shownProvider() && providerIsUsable(shownProvider()!)
                        ? c().accentSoft
                        : c().fill3,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      color:
                        shownProvider() && providerIsUsable(shownProvider()!)
                          ? c().accentText
                          : c().label2,
                      fontSize: 11.5,
                      fontWeight: 700,
                    }}
                  >
                    {shownProvider() ? providerInitial(shownProvider()!) : "?"}
                  </Text>
                </View>
                <Text
                  class="truncate"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: c().label1,
                    fontSize: 14.5,
                    fontWeight: 600,
                  }}
                >
                  {shownProvider()?.name || shownProvider()?.id || "选择供应商"}
                </Text>
                <If when={providers().length > 1}>
                  <Text style={{ color: c().label3, fontSize: 11.5 }}>
                    {`${providers().length} 个`}
                  </Text>
                </If>
                <Icon name="chevR" size={16} color={c().label3} />
              </View>
            </View>

            {/* 透明告警与回退说明 */}
            <If when={(view()?.warnings.length ?? 0) > 0}>
              <View
                class="flex-col"
                style={{
                  gap: 3,
                  padding: 10,
                  borderRadius: 11,
                  backgroundColor: c().warningSoft,
                }}
              >
                <Text style={{ color: c().warningText, fontSize: 11.5, fontWeight: 600 }}>
                  {`${view()?.warnings.length ?? 0} 条配置被忽略`}
                </Text>
                {(view()?.warnings ?? []).map((warning) => (
                  <Text style={{ color: c().label2, fontSize: 11 }}>{`• ${warning}`}</Text>
                ))}
              </View>
            </If>

            <If
              when={
                view()?.active?.requested_missing !== null &&
                view()?.active?.requested_missing !== undefined
              }
            >
              <Text style={{ color: c().warningText, fontSize: 11.5 }}>
                {`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不存在，当前退回使用 ${activeModelPair(view()).model?.display_name || view()?.active?.model || ""}`}
              </Text>
            </If>

            {/* 2. 模型 Grid（1:1 AI-Bulter 卡片网格） */}
            <View class="flex-col" style={{ gap: 6 }}>
              <View class="flex-row items-center justify-between">
                <Text style={{ color: c().label3, fontSize: 12, fontWeight: 500 }}>模型</Text>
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
                      padding: 12,
                      backgroundColor: c().fill2,
                    }}
                  >
                    <Text style={{ color: c().label3, fontSize: 12.5 }}>
                      {`「${shownProvider()?.name || shownProvider()?.id || ""}」还没有模型，可在设置 → 模型配置中添加`}
                    </Text>
                  </View>
                }
              >
                <View class="flex-row flex-wrap" style={{ gap: 8 }}>
                  {(shownProvider()?.models ?? []).map((model) => {
                    const active = () => isActive(shownProvider()?.id ?? "", model.id);
                    return (
                      <View
                        role="button"
                        focusVisibleStyle={focusRing()}
                        accessibilityState={{ selected: active() }}
                        disabled={props.busy === true}
                        onPress={() => props.onSelectModel(model.id)}
                        class="flex-col"
                        style={{
                          width: narrow() ? "48%" : "31%",
                          flexGrow: 1,
                          minWidth: 148,
                          borderRadius: 12,
                          padding: 10,
                          backgroundColor: active() ? c().accent : c().fill2,
                          opacity: props.busy === true ? 0.6 : 1,
                        }}
                        hoverStyle={{
                          backgroundColor: active() ? c().accent : c().fill3,
                        }}
                        activeStyle={{ transform: [{ scale: 0.97 }] }}
                      >
                        <ModelCardContent
                          model={model}
                          isCommitted={active()}
                          trailing={
                            <View
                              class="items-center justify-center"
                              style={{
                                width: 17,
                                height: 17,
                                borderRadius: 5,
                                flexShrink: 0,
                                backgroundColor: active() ? c().onBrand : "transparent",
                                borderWidth: active() ? 0 : 1,
                                borderColor: c().separator,
                              }}
                            >
                              <If when={active()}>
                                <Icon name="check" size={11} color={c().accent} />
                              </If>
                            </View>
                          }
                        />
                      </View>
                    );
                  })}
                </View>
              </If>
            </View>
          </If>

          {/* 3. 底部居中 accent 色操作按钮 */}
          <View class="items-center justify-center" style={{ paddingTop: 4 }}>
            <View
              role="button"
              focusVisibleStyle={focusRing()}
              onPress={manage}
              class="flex-row items-center justify-center"
              style={{
                minHeight: 40,
                paddingLeft: 14,
                paddingRight: 14,
                gap: 6,
                borderRadius: 20,
              }}
              hoverStyle={{ backgroundColor: c().accentSoft }}
              activeStyle={{ transform: [{ scale: 0.96 }] }}
            >
              <Icon name="gear" size={15} color={c().accent} />
              <Text style={{ color: c().accentText, fontSize: 13.5, fontWeight: 600 }}>
                {providers().length === 0 ? "添加模型配置" : "管理模型配置"}
              </Text>
              <Icon name="chevR" size={15} color={c().accent} />
            </View>
          </View>
        </Scroll>
      </FloatingSheet>

      {/* 二级堆叠居中悬浮工作表：供应商列表（桌面 max-w 440px，自动缩放压暗一级 Sheet） */}
      <FloatingSheet
        open={props.open && providerSheetOpen()}
        narrow={narrow()}
        title="选择供应商"
        desktopMaxWidth={Math.max(METRICS.sheetWidth, 440)}
        popupStyle={{ backgroundColor: c().sheetBg }}
        backdropColor={c().sheetScrim}
        grabberStyle={narrow() ? sheetGrabberStyle() : undefined}
        testID="provider-picker-sheet"
        onClose={() => providerSheetOpen.set(false)}
      >
        <Scroll
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: 16,
            gap: 8,
          }}
        >
          {providers().map((provider) => {
            const selected = () => shownProvider()?.id === provider.id;
            const usable = () => providerIsUsable(provider);
            return (
              <View
                role="button"
                focusVisibleStyle={focusRing()}
                accessibilityState={{ selected: selected() }}
                onPress={() => {
                  pickedProviderId.set(provider.id);
                  providerSheetOpen.set(false);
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
                  backgroundColor: selected() ? c().accent : c().fill2,
                }}
                hoverStyle={{ backgroundColor: selected() ? c().accent : c().fill3 }}
                activeStyle={{ transform: [{ scale: 0.98 }] }}
              >
                <View
                  class="items-center justify-center"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    backgroundColor: selected()
                      ? c().onBrand
                      : usable()
                        ? c().accentSoft
                        : c().fill3,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      color: selected()
                        ? c().accent
                        : usable()
                          ? c().accentText
                          : c().label2,
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {providerInitial(provider)}
                  </Text>
                </View>

                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View class="flex-row items-center" style={{ gap: 6 }}>
                    <Text
                      class="truncate"
                      style={{
                        color: selected() ? c().accentContrast : c().label1,
                        fontSize: 14.5,
                        fontWeight: 600,
                      }}
                    >
                      {provider.name || provider.id}
                    </Text>
                    <If when={activeProviderId() === provider.id}>
                      <View
                        style={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 1,
                          paddingBottom: 1,
                          borderRadius: 999,
                          borderWidth: selected() ? 0.5 : 0,
                          borderColor: selected() ? c().onAccentBadge : undefined,
                          backgroundColor: selected() ? "transparent" : c().accentSoft,
                        }}
                      >
                        <Text
                          style={{
                            color: selected() ? c().accentContrast : c().accentText,
                            fontSize: 10,
                            fontWeight: 600,
                          }}
                        >
                          使用中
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
                    {provider.models.length > 0
                      ? `${provider.models.length} 个模型${usable() ? "" : " · 未配置密钥"}`
                      : "尚未添加模型"}
                  </Text>
                </View>

                <View
                  class="items-center justify-center"
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 10,
                    backgroundColor: selected() ? c().onBrand : "transparent",
                  }}
                >
                  <If when={selected()}>
                    <Icon name="check" size={12} color={c().accent} />
                  </If>
                </View>
              </View>
            );
          })}

          {/* 底部驻留：管理供应商 > */}
          <View class="items-center justify-center" style={{ paddingTop: 10 }}>
            <View
              role="button"
              focusVisibleStyle={focusRing()}
              onPress={manage}
              class="flex-row items-center justify-center"
              style={{
                minHeight: 40,
                paddingLeft: 14,
                paddingRight: 14,
                gap: 6,
                borderRadius: 20,
              }}
              hoverStyle={{ backgroundColor: c().accentSoft }}
              activeStyle={{ transform: [{ scale: 0.96 }] }}
            >
              <Icon name="gear" size={15} color={c().accent} />
              <Text style={{ color: c().accentText, fontSize: 13.5, fontWeight: 600 }}>
                管理供应商
              </Text>
              <Icon name="chevR" size={15} color={c().accent} />
            </View>
          </View>
        </Scroll>
      </FloatingSheet>
    </>
  );
}
