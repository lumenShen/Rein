// 「模型与服务商」的列表路径（1:1 复刻 AI-Bulter `ModelConfigPage` + `ProviderCard` 视觉）：
// - 顶部「当前生效模型」使用 `ModelPickerCard`（能力圆徽章 + 上下文档位胶囊 + MarqueeText + `>` 箭头）；
// - 「服务商」列表使用 AI-Bulter `ProviderCard` 徽章语言（`N 个模型` / `已保存 Key` / `未配置 Key` / `使用中`）；
// - 完整保留 Rein 的配置自证（warnings / requested_missing / config_path）。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { Icon } from "../../components/Icon";
import { ModelPickerCard } from "../../components/ModelCard";
import type { ProviderView, ProvidersResponse } from "../../host/http";
import { providerCountLabel, providerIsUsable } from "../../lib/aiModel";
import { focusRing, palette } from "../../theme";
import { AppleNoticeBanner, IosBadge } from "../../ui/controls";
import { cardStyle, groupedSurfaceStyle, MONO_FONT } from "../../ui/surfaces";
import { ProviderAvatar } from "./shared";

export interface ProviderListViewProps {
  readonly narrow: () => boolean;
  readonly view: () => ProvidersResponse | undefined;
  readonly subview: Signal<Subview>;
  readonly activeModel: () => ProviderView["models"][number] | undefined;
  readonly activeProvider: () => ProviderView | undefined;
  readonly onOpenDetail: (provider: ProviderView) => void;
  readonly onOpenCreateForm: () => void;
  readonly onOpenModelPicker?: () => void;
}

type Subview = "list" | "detail" | "create" | "edit";

export function ProviderListView(props: ProviderListViewProps) {
  const c = () => palette();
  const {
    narrow,
    view,
    subview,
    activeModel,
    activeProvider,
    onOpenDetail,
    onOpenCreateForm,
    onOpenModelPicker,
  } = props;

  return (
    <If when={subview() === "list"}>
      {/* 页首摘要 */}
      <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4 }}>
        {view() === undefined ? "正在读取服务商…" : providerCountLabel(view())}
      </Text>

      {/* 当前生效模型（1:1 AI-Bulter GroupLabel + Surface + ModelPickerCard） */}
      <View class="flex-col" style={{ gap: 6 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
          当前生效模型
        </Text>
        <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
          <ModelPickerCard
            loading={view() === undefined}
            model={view()?.configured === true ? activeModel() : undefined}
            fallbackModelId={view()?.configured === true ? (view()?.active?.model ?? undefined) : undefined}
            providerName={activeProvider()?.name || activeProvider()?.id || ""}
            emptyTitle="还没有配置模型"
            emptyHint="在下方添加一个 OpenAI 兼容服务商，填入地址与密钥后即可启用真实模型与工具调用。"
            disabled={onOpenModelPicker === undefined || view()?.configured !== true}
            onPress={() => onOpenModelPicker?.()}
          />

          <If when={view()?.configured === true}>
            <Text style={{ color: c().label3, fontSize: 11, paddingLeft: 2 }}>
              新消息将使用这个模型；点击卡片可随时切换或查看全部模型。
            </Text>
          </If>

          <If
            when={
              view()?.active?.requested_missing !== null &&
              view()?.active?.requested_missing !== undefined
            }
          >
            <AppleNoticeBanner
              tone="warning"
              text={`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不在可用清单中，系统已退回使用 ${activeModel()?.display_name || view()?.active?.model || ""}。`}
              narrow={narrow()}
            />
          </If>

          <If when={(view()?.warnings.length ?? 0) > 0}>
            <View
              class="flex-col"
              style={{
                gap: 4,
                padding: 10,
                borderRadius: 10,
                backgroundColor: c().warningSoft,
              }}
            >
              <Text style={{ color: c().warningText, fontSize: 12, fontWeight: 600 }}>
                {`以下 ${view()?.warnings.length ?? 0} 条配置被忽略`}
              </Text>
              {(view()?.warnings ?? []).map((warning) => (
                <Text style={{ color: c().label1, fontSize: 11.5 }}>{`• ${warning}`}</Text>
              ))}
            </View>
          </If>
        </View>
      </View>

      {/* 供应商列表（1:1 AI-Bulter ProviderCard 视觉徽章语言） */}
      <View class="flex-col" style={{ gap: 6 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
          服务商
        </Text>

        <View style={{ ...groupedSurfaceStyle(narrow()) }}>
          <If when={(view()?.providers.length ?? 0) === 0}>
            <Text
              style={{
                color: c().label3,
                fontSize: 12.5,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 14,
                paddingBottom: 8,
              }}
            >
              还没有服务商。可以从下方添加一个 OpenAI 兼容服务商。
            </Text>
          </If>

          <If when={(view()?.providers.length ?? 0) > 0}>
            <View class="flex-col">
              {(view()?.providers ?? []).map((provider, idx) => {
                const active = () => view()?.active?.provider === provider.id;
                const usable = () => providerIsUsable(provider);
                const isLast = () => idx === (view()?.providers.length ?? 0) - 1;
                return (
                  <View
                    focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`服务商 ${provider.name || provider.id}`}
                    onPress={() => onOpenDetail(provider)}
                    class="flex-row items-center"
                    style={{
                      minHeight: narrow() ? 66 : 56,
                      gap: 10,
                      paddingLeft: 14,
                      paddingRight: 14,
                      paddingTop: 10,
                      paddingBottom: 10,
                      borderBottomWidth: isLast() ? 0 : 1,
                      borderBottomColor: c().separator,
                    }}
                    hoverStyle={{ backgroundColor: c().fill2 }}
                    activeStyle={{ transform: [{ scale: 0.99 }] }}
                  >
                    <ProviderAvatar provider={provider} size={narrow() ? 38 : 34} />
                    <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
                      <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                        <Text
                          class="truncate"
                          style={{
                            color: c().label1,
                            fontSize: narrow() ? 15 : 14,
                            fontWeight: 600,
                            minWidth: 0,
                          }}
                        >
                          {provider.name || provider.id}
                        </Text>
                        <If when={active()}>
                          <IosBadge
                            label="使用中"
                            tone="accent"
                            variant="solid"
                            size="micro"
                          />
                        </If>
                      </View>

                      {/* AI-Bulter ProviderCard 胶囊徽章行：模型数量 + Key 状态 */}
                      <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                        <IosBadge
                          label={`${provider.models.length} 个模型`}
                          tone="neutral"
                          variant="soft"
                          size="compact"
                        />
                        <IosBadge
                          label={provider.has_key ? "已保存 Key" : "未配置 Key"}
                          tone={usable() ? "accent" : "danger"}
                          variant="soft"
                          size="compact"
                        />
                      </View>
                    </View>
                    <Icon name="chevR" size={15} color={c().label3} />
                  </View>
                );
              })}
            </View>
          </If>

          {/* 添加服务商入口 */}
          <View
            focusVisibleStyle={focusRing()}
            role="button"
            onPress={onOpenCreateForm}
            class="flex-row items-center"
            style={{
              minHeight: narrow() ? 56 : 48,
              gap: 10,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 8,
              paddingBottom: 8,
              borderTopWidth: (view()?.providers.length ?? 0) > 0 ? 1 : 0,
              borderTopColor: c().separator,
            }}
            hoverStyle={{ backgroundColor: c().fill2 }}
            activeStyle={{ transform: [{ scale: 0.99 }] }}
          >
            <View
              class="items-center justify-center"
              style={{
                width: narrow() ? 38 : 34,
                height: narrow() ? 38 : 34,
                borderRadius: narrow() ? 19 : 17,
                backgroundColor: c().accentSoft,
                flexShrink: 0,
              }}
            >
              <Icon name="plus" size={16} color={c().accent} />
            </View>
            <Text style={{ color: c().accentText, fontSize: narrow() ? 14 : 13.5, fontWeight: 600 }}>
              添加服务商
            </Text>
          </View>
        </View>
      </View>

      <If when={(view()?.config_path ?? "").length > 0}>
        <View class="flex-col" style={{ gap: 2, paddingLeft: 4, paddingRight: 4 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>配置文件</Text>
          <Text style={{ color: c().label2, fontSize: 10.5, fontFamily: MONO_FONT }}>
            {view()?.config_path ?? ""}
          </Text>
        </View>
      </If>
    </If>
  );
}
