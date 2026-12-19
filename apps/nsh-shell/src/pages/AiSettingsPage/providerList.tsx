// 「模型与服务商」分段：页首摘要、当前生效模型、渠道清单，以及新建 / 编辑 / 详情子视图。
//
// 从 `AiSettingsPage.tsx`（2244 行）按顶层声明机械切出，约 940 行。
// 内部按 `subview()` 分成「列表」与「表单 / 详情」两条路径；这两条路径的字面边界
// 与 JSX 闭合交错（`<If>` 与 `<View>` 互相包夹），自动切分会让标签配错位，
// 所以暂不拆——**拆之前必须手工确认每个 `<If>` 的闭合行**。


import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../../host/http";
import { glass } from "../../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { Signal } from "nsh";
import { ProviderAvatar, groupStyle } from "./shared";

/**
 * 「模型与服务商」的列表路径（`subview() === "list"`）。
 *
 * 从 `providers.tsx`（977 行）拆出。涵盖页首摘要、当前生效模型、警告与空态、
 * 渠道清单。只读 `view` / `activeModel`，唯一的写入口是 `onOpenDetail`
 * 与 `onOpenModelPicker`——列表本身不修改任何服务商状态。
 *
 * 边界取自 `<If when={subview() === "list"}>` 的第 220 行与其闭合的第 498 行
 * （`grep -n "<If|</If>"` 人工核对所得）。
 */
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

/** 列表路径内部用的子视图联合，与父组件保持一致。 */
type Subview = "list" | "detail" | "create" | "edit";

export function ProviderListView(props: ProviderListViewProps) {
  const c = () => palette();
  const { narrow, view, subview, activeModel, activeProvider, onOpenDetail, onOpenCreateForm, onOpenModelPicker } = props;
  return (
      <If when={subview() === "list"}>

      {/* 页首摘要：渠道数与真正的可用数；与下方的当前模型卡一起回答"现在是什么状态" */}
      <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4 }}>
        {view() === undefined ? "正在读取服务商…" : providerCountLabel(view())}
      </Text>

      {/* 当前生效模型：点一下打开模型选择 Sheet */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label3, fontSize: 11 }}>当前生效模型</Text>
        <If
          when={view() !== undefined}
          else={
            <Text style={{ color: c().label3, fontSize: 12 }}>正在读取模型配置…</Text>
          }
        >
          <If
            when={view()?.configured === true}
            else={
              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: c().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}>
                  还没有配置模型
                </Text>
                <Text style={{ color: c().label2, fontSize: 12 }}>
                  当前使用本机离线助手处理日程、专注与笔记指令。添加一个 OpenAI 兼容服务商，填入地址与密钥后即可启用真实模型与工具调用。
                </Text>
              </View>
            }
          >
            <View focusVisibleStyle={focusRing()}
              role="button"
              disabled={props.onOpenModelPicker === undefined}
              onPress={() => props.onOpenModelPicker?.()}
              class="flex-row items-center"
              style={{
                gap: 8,
                minHeight: narrow() ? 46 : 38,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 12,
                backgroundColor: c().fill2,
              }}
              hoverStyle={{ backgroundColor: c().fill3 }}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  flexShrink: 0,
                  backgroundColor:
                    (view()?.warnings.length ?? 0) > 0 || view()?.active?.requested_missing
                      ? c().warning
                      : c().success,
                }}
              />
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text
                  class="truncate"
                  style={{ color: c().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}
                >
                  {activeModel()?.display_name || view()?.active?.model || "未选择模型"}
                </Text>
                <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                  {activeProvider()?.name || activeProvider()?.id || ""}
                </Text>
              </View>
              <Icon name="chevR" size={14} color={c().label3} />
            </View>

            <View class="flex-row flex-wrap items-center" style={{ gap: 6 }}>
              <If when={activeModel() !== undefined}>
                <View
                  style={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 999,
                    backgroundColor: c().fill3,
                  }}
                >
                  <Text style={{ color: c().label2, fontSize: 11 }}>
                    {`${formatTokenCount(activeModel()?.max_tokens ?? null)} 上下文`}
                  </Text>
                </View>
              </If>
              {(activeModel()?.capabilities ?? []).map((cap) => (
                <View
                  style={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 999,
                    backgroundColor: cap === "fc" ? c().accentSoft : c().fill3,
                  }}
                >
                  <Text style={{ color: cap === "fc" ? c().accentText : c().label2, fontSize: 11 }}>
                    {capabilityLabel(cap)}
                  </Text>
                </View>
              ))}
            </View>
            <Text style={{ color: c().label3, fontSize: 10.5 }}>
              新消息将使用这个模型；切换后只影响之后的生成。
            </Text>
          </If>
        </If>

        <If when={view()?.active?.requested_missing !== null && view()?.active?.requested_missing !== undefined}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12 }}>
              {`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不在可用清单中，系统已退回使用 ${activeModel()?.display_name || view()?.active?.model || ""}。`}
            </Text>
          </View>
        </If>

        <If when={(view()?.warnings.length ?? 0) > 0}>
          <View
            class="flex-col"
            style={{
              gap: 4,
              padding: 10,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12, fontWeight: 600 }}>
              {`以下 ${view()?.warnings.length ?? 0} 条配置被忽略`}
            </Text>
            {(view()?.warnings ?? []).map((warning) => (
              <Text style={{ color: c().label1, fontSize: 11 }}>{`• ${warning}`}</Text>
            ))}
          </View>
        </If>
      </View>

      <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
        服务商
      </Text>

      {/* 渠道清单：只展示摘要，点进去才是连接、模型与删除 */}
      <View style={{ ...groupStyle(narrow()) }}>
        <If when={(view()?.providers.length ?? 0) === 0}>
          <Text
            style={{
              color: c().label3,
              fontSize: 12,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 12,
              paddingBottom: 6,
            }}
          >
            还没有服务商。可以从下方添加一个 OpenAI 兼容服务商。
          </Text>
        </If>
        <If when={(view()?.providers.length ?? 0) > 0}>
          <View class="flex-col">
            {(view()?.providers ?? []).map((provider) => {
              const active = () => view()?.active?.provider === provider.id;
              const usable = () => providerIsUsable(provider);
              return (
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`服务商 ${provider.name || provider.id}`}
                  onPress={() => onOpenDetail(provider)}
                  class="flex-row items-center"
                  style={{
                    minHeight: narrow() ? 62 : 48,
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 8,
                    paddingBottom: 8,
                  }}
                  hoverStyle={{ backgroundColor: c().fill2 }}
                >
                  <ProviderAvatar provider={provider} size={narrow() ? 38 : 32} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
                      <Text
                        class="truncate"
                        style={{
                          color: c().label1,
                          fontSize: narrow() ? 14.5 : 13,
                          fontWeight: 600,
                          minWidth: 0,
                        }}
                      >
                        {provider.name || provider.id}
                      </Text>
                      <If when={active()}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: c().successSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Text style={{ color: c().successText, fontSize: 9.5 }}>使用中</Text>
                        </View>
                      </If>
                    </View>
                    <Text
                      class="truncate"
                      style={{ color: c().label2, fontSize: narrow() ? 11.5 : 10.5 }}
                    >
                      {`${provider.models.length} 个模型 · ${provider.has_key ? provider.api_key : "未填写 API Key"}`}
                    </Text>
                  </View>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 3.5,
                      backgroundColor: usable() ? c().success : c().label3,
                      flexShrink: 0,
                    }}
                  />
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
              );
            })}
          </View>
        </If>
        <View focusVisibleStyle={focusRing()}
          role="button"
          onPress={onOpenCreateForm}
          class="flex-row items-center"
          style={{
            minHeight: narrow() ? 56 : 46,
            gap: 10,
            paddingLeft: 14,
            paddingRight: 14,
            paddingTop: 6,
            paddingBottom: 6,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: narrow() ? 38 : 32,
              height: narrow() ? 38 : 32,
              borderRadius: narrow() ? 19 : 16,
              backgroundColor: c().fill3,
              flexShrink: 0,
            }}
          >
            <Icon name="plus" size={16} color={c().accent} />
          </View>
          <Text style={{ color: c().accentText, fontSize: narrow() ? 14 : 13, fontWeight: 500 }}>
            添加服务商
          </Text>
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
