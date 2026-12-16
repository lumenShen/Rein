// 模型选择 Sheet：点输入条上的模型芯片、或控制中心的「当前生效模型」打开。
//
// 参考 DSH Go 的模型选择面板：服务商分页签、模型清单、能力/上下文摘要、管理入口。
// 但这里只展示 Rein 真正有的数据（服务商、模型、上下文、能力、警告）；
// 思考深度/余额/登录这类 DSH 有而 Rein 后端没有的东西不画。
//
// 用 NSH 的 Sheet（窄屏底部、桌面右侧）而不是自绘浮层：与日程详情、教务登录
// 保持同一套抽屉物理与返回手势。

import { Scroll, Text, View, signal } from "nsh";
import { Sheet } from "nsh/base";
import type { ProvidersResponse } from "../host/http";
import { Icon } from "./Icon";
import { focusRing, METRICS, palette } from "../theme";
import { homeBarSlot } from "../lib/systemBars";
import {
  activeModelPair,
  modelMeta,
  providerCountLabel,
  providerIsUsable,
} from "../lib/aiModel";

/** 底部 Sheet 顶部把手：`Sheet.grabber` 默认无尺寸无颜色，必须显式给样式。 */
function sheetGrabberStyle() {
  const c = palette();
  return {
    width: 36,
    height: 5,
    borderRadius: 3,
    backgroundColor: c.sheetGrabber,
    alignSelf: "center" as const,
    marginTop: 8,
    marginBottom: 4,
  };
}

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
    pickedProviderId.set(null);
    props.onClose();
  };
  const manage = () => {
    pickedProviderId.set(null);
    props.onManage();
  };

  const closeButton = (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel="关闭模型选择"
      hitSlop={8}
      onPress={close}
      class="items-center justify-center"
      style={{
        width: 32,
        height: 32,
        borderRadius: 16,
        backgroundColor: c().fill3,
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: c().fill4 }}
    >
      <Icon name="x" size={15} color={c().label2} />
    </View>
  );

  return (
    <Sheet
      open={props.open}
      side={narrow() ? "bottom" : "right"}
      detents={narrow() ? ["medium", "large"] : undefined}
      grabber={narrow()}
      grabberStyle={narrow() ? sheetGrabberStyle() : undefined}
      closeOnSwipe={narrow()}
      accessibilityLabel="选择模型"
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
      popupStyle={{
        backgroundColor: c().sheetBg,
        ...(narrow()
          ? {
              borderTopLeftRadius: METRICS.sheetRadius,
              borderTopRightRadius: METRICS.sheetRadius,
            }
          : { width: METRICS.sheetWidth }),
      }}
      backdropStyle={{ backgroundColor: c().sheetScrim }}
    >
      <View
        class="flex-col"
        style={{ flex: 1, minHeight: 0, paddingTop: narrow() ? 0 : 52 }}
      >
        <View
          class="flex-row items-center justify-between"
          style={{
            gap: 10,
            paddingLeft: 18,
            paddingRight: 14,
            paddingTop: narrow() ? 4 : 14,
            paddingBottom: 10,
            flexShrink: 0,
          }}
        >
          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <Text
              style={{ color: c().label1, fontSize: narrow() ? 18 : 16, fontWeight: 700 }}
            >
              选择模型
            </Text>
            <Text style={{ color: c().label2, fontSize: 11.5 }}>
              {props.busy === true
                ? "正在切换…"
                : view() === undefined
                  ? "正在读取服务商…"
                  : providerCountLabel(view())}
            </Text>
          </View>
          {closeButton}
        </View>

        <Scroll
          class="flex-1"
          contentStyle={{
            paddingLeft: 14,
            paddingRight: 14,
            paddingTop: 4,
            paddingBottom: narrow() ? homeBarSlot() + 18 : 18,
            gap: 12,
          }}
        >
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
                <View hitSlop={8} focusVisibleStyle={focusRing()}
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
                  <Text style={{ color: c().dangerContrast, fontSize: 11, fontWeight: 600 }}>重试</Text>
                </View>
              </If>
            </View>
          </If>

          <If
            when={providers().length > 0}
            else={
              <View class="flex-col" style={{ gap: 10, paddingTop: 4 }}>
                <If when={props.error === null || props.error === undefined}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
                      {view() === undefined ? "正在读取服务商…" : "还没有配置模型"}
                    </Text>
                    <Text style={{ color: c().label2, fontSize: 12 }}>
                      {view() === undefined
                        ? ""
                        : "在控制中心添加一个 OpenAI 兼容服务商，填入地址与密钥后就能在这里切换模型。"
                      }
                    </Text>
                  </View>
                </If>
                <If when={view() !== undefined}>
                  <View hitSlop={5} focusVisibleStyle={focusRing()}
                    role="button"
                    onPress={manage}
                    class="items-center justify-center"
                    style={{
                      height: 42,
                      borderRadius: 21,
                      backgroundColor: c().accent,
                    }}
                  >
                    <Text style={{ color: c().accentContrast, fontSize: 13, fontWeight: 600 }}>
                      去添加服务商
                    </Text>
                  </View>
                </If>
              </View>
            }
          >
            <If when={providers().length > 1}>
              <View class="flex-row flex-wrap" style={{ gap: 6 }}>
                {providers().map((provider) => {
                  const selected = () => shownProvider()?.id === provider.id;
                  return (
                    <View hitSlop={5} focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityState={{ selected: selected() }}
                      onPress={() => pickedProviderId.set(provider.id)}
                      class="flex-row items-center"
                      style={{
                        height: 34,
                        paddingLeft: 12,
                        paddingRight: 12,
                        gap: 6,
                        borderRadius: 17,
                        backgroundColor: selected() ? c().accentSoft : c().fill2,
                        boxShadow: selected() ? `0 0 0 1px ${c().accent}` : undefined,
                      }}
                    >
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: providerIsUsable(provider)
                            ? c().success
                            : c().label3,
                        }}
                      />
                      <Text
                        style={{
                          color: selected() ? c().accentText : c().label1,
                          fontSize: 12,
                          fontWeight: selected() ? 600 : 400,
                        }}
                      >
                        {provider.name || provider.id}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </If>

            <If when={(view()?.warnings.length ?? 0) > 0}>
              <View
                class="flex-col"
                style={{
                  gap: 3,
                  padding: 10,
                  borderRadius: 12,
                  backgroundColor: c().warningSoft,
                }}
              >
                <Text style={{ color: c().warningText, fontSize: 11, fontWeight: 600 }}>
                  {`${view()?.warnings.length ?? 0} 条配置被忽略`}
                </Text>
                {(view()?.warnings ?? []).map((warning) => (
                  <Text style={{ color: c().label2, fontSize: 10.5 }}>{`• ${warning}`}</Text>
                ))}
              </View>
            </If>

            <If when={view()?.active?.requested_missing !== null && view()?.active?.requested_missing !== undefined}>
              <Text style={{ color: c().warningText, fontSize: 11 }}>
                {`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不存在，当前退回使用 ${activeModelPair(view()).model?.display_name || view()?.active?.model || ""}`}
              </Text>
            </If>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label3, fontSize: 11 }}>
                {shownProvider()?.name || shownProvider()?.id || ""}
              </Text>
              <If
                when={(shownProvider()?.models.length ?? 0) > 0}
                else={
                  <Text style={{ color: c().label3, fontSize: 12 }}>
                    这个服务商还没有声明模型。到控制中心编辑渠道补上模型列表。
                  </Text>
                }
              >
                <View class="flex-col" style={{ gap: 6 }}>
                  {(shownProvider()?.models ?? []).map((model) => {
                    const active = () => isActive(shownProvider()?.id ?? "", model.id);
                    return (
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityState={{ selected: active() }}
                        disabled={props.busy === true}
                        onPress={() => props.onSelectModel(model.id)}
                        class="flex-row items-center"
                        style={{
                          gap: 10,
                          minHeight: 56,
                          paddingLeft: 12,
                          paddingRight: 10,
                          paddingTop: 9,
                          paddingBottom: 9,
                          borderRadius: 14,
                          backgroundColor: active() ? c().accentSoft : c().fill1,
                          boxShadow: active() ? `0 0 0 1px ${c().accent}` : undefined,
                          opacity: props.busy === true ? 0.6 : 1,
                        }}
                        hoverStyle={{ backgroundColor: active() ? c().accentSoft : c().fill2 }}
                      >
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 15,
                            flexShrink: 0,
                            backgroundColor: active() ? c().accent : c().fill3,
                          }}
                        >
                          <Icon
                            name="spark"
                            size={15}
                            color={active() ? c().accentContrast : c().label2}
                          />
                        </View>
                        <View
                          class="flex-col"
                          style={{ flex: 1, minWidth: 0, gap: 2 }}
                        >
                          <Text
                            class="truncate"
                            style={{
                              color: active() ? c().accentText : c().label1,
                              fontSize: 13.5,
                              fontWeight: 600,
                            }}
                          >
                            {model.display_name || model.id}
                          </Text>
                          <Text
                            class="truncate"
                            style={{ color: c().label2, fontSize: 11 }}
                          >
                            {modelMeta(model)}
                          </Text>
                        </View>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 11,
                            borderWidth: active() ? 0 : 1,
                            borderColor: c().label4,
                            backgroundColor: active() ? c().accent : "transparent",
                            flexShrink: 0,
                          }}
                        >
                          <If when={active()}>
                            <Icon name="check" size={13} color={c().accentContrast} />
                          </If>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </If>
            </View>

            <View focusVisibleStyle={focusRing()}
              role="button"
              onPress={manage}
              class="flex-row items-center justify-center"
              style={{
                height: 42,
                gap: 4,
                borderRadius: 12,
                backgroundColor: c().fill1,
              }}
            >
              <Text style={{ color: c().accentText, fontSize: 13, fontWeight: 600 }}>
                管理服务商
              </Text>
              <Icon name="chevR" size={13} color={c().accent} />
            </View>
          </If>
        </Scroll>
      </View>
    </Sheet>
  );
}
