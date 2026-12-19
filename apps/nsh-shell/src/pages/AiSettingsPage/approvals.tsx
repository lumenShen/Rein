// 「工具放行」分段：已放行工具列表与服务端已注册工具一览。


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
import type { AiSettingsNotice } from "./types";
import { NoticeBanner, buttonStyle, formatDate, riskBadge } from "./shared";

export function ApprovalsTab(props: {
  readonly view?: StandingApprovalsResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onRevoke: (toolName: string) => void;
  readonly onRefresh: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const standing = () => props.view?.standing ?? [];
  const tools = () => props.view?.tools ?? [];

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <If when={props.error}>
        <View
          class="flex-row items-center justify-between"
          style={{
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().dangerSoft,
          }}
        >
          <Text style={{ color: c().dangerText, fontSize: 12, flex: 1 }}>
            {`读取自动放行列表失败：${props.error ?? ""}`}
          </Text>
          <View focusVisibleStyle={focusRing()}
            role="button"
            onPress={props.onRefresh}
            class="items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>重试</Text>
          </View>
        </View>
      </If>

      <If when={props.notice !== null && props.notice !== undefined}>
        <NoticeBanner notice={props.notice!} />
      </If>

      {/* 已放行工具列表 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-col" style={{ gap: 3 }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已设「以后都不用问」的工具（${standing().length}）`}
          </Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            这些工具在你的账号下会自动执行（不区分参数，跨会话、跨重启生效）。点击「撤销」后，下次调用会重新弹窗向你确认。
          </Text>
        </View>

        <If
          when={standing().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 4, paddingBottom: 4 }}>
              目前没有任何工具被设为自动放行。每次 AI 需要写入或修改你的数据时，都会先弹窗征求同意。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {standing().map((item) => {
              const badge = riskBadge(item.risk);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 8,
                    paddingBottom: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                        {item.title}
                      </Text>
                      <View
                        style={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 1,
                          paddingBottom: 1,
                          borderRadius: 999,
                          backgroundColor: badge.bg,
                        }}
                      >
                        <Text style={{ color: badge.color, fontSize: 10 }}>{badge.label}</Text>
                      </View>
                    </View>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {`${item.tool}${item.created_at_ms > 0 ? ` · 放行于 ${formatDate(item.created_at_ms)}` : ""}`}
                    </Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`撤销 ${item.tool} 自动放行`}
                    disabled={props.busy}
                    onPress={() => props.onRevoke(item.tool)}
                    class="items-center justify-center"
                    style={{ ...buttonStyle(narrow()), opacity: props.busy ? 0.5 : 1 }}
                  >
                    <Text style={{ color: c().dangerText, fontSize: 12 }}>撤销放行</Text>
                  </View>
                </View>
              );
            })}
          </View>
        </If>
      </View>

      {/* 服务端已注册工具一览 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
          {`AI 可用工具清单（${tools().length}）`}
        </Text>
        <If
          when={tools().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12 }}>
              暂未获取到服务端已注册的工具清单。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {tools().map((tool) => {
              const badge = riskBadge(tool.risk);
              const isStanding = standing().some((s) => s.tool === tool.name);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>{tool.summary}</Text>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {tool.name}
                    </Text>
                  </View>
                  <View class="flex-row items-center" style={{ gap: 6 }}>
                    <If when={isStanding}>
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 999,
                          backgroundColor: c().accentSoft,
                        }}
                      >
                        <Text style={{ color: c().accentText, fontSize: 10 }}>已自动放行</Text>
                      </View>
                    </If>
                    <View
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 999,
                        backgroundColor: badge.bg,
                      }}
                    >
                      <Text style={{ color: badge.color, fontSize: 10 }}>{badge.label}</Text>
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        </If>
      </View>
    </View>
  );
}

/** AI 连接器：把工具按能力分组，从库里导入、一键开关。 */
