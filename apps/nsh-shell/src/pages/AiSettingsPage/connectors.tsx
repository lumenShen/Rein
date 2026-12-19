// 「连接器」分段：读取失败横幅、自动放行列表与重试入口。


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
import { NoticeBanner, buttonStyle, connectorIcon } from "./shared";

export function ConnectorsTab(props: {
  readonly view?: ConnectorsResponse;
  readonly error?: string | null;
  readonly notice?: AiSettingsNotice | null;
  readonly busy: boolean;
  readonly onPatchConnector: (
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ) => Promise<boolean>;
  readonly onRefresh: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const connectors = () => props.view?.connectors ?? [];
  const enabledCount = () => connectors().filter((item) => item.installed && item.enabled).length;
  const installedCount = () => connectors().filter((item) => item.installed).length;
  const ordered = () => [
    ...connectors().filter((item) => item.installed),
    ...connectors().filter((item) => !item.installed),
  ];
  const riskLabel = (risk: string) => {
    if (risk === "read_only") return "只读";
    if (risk === "destructive") return "不可逆，需确认";
    return "会改数据，需确认";
  };
  const patch = async (
    id: string,
    change: { installed?: boolean; enabled?: boolean },
  ) => {
    if (props.busy) return;
    await props.onPatchConnector(id, change);
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 700 }}>
          连接器库
        </Text>
        <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 17 }}>
          连接器 = 一组工具。从库里「导入」后即可一键开关；关闭会立刻从模型的可用工具里移除，
          不需要改配置。每次聊天模型看到的工具清单就是这里启用的那些。
        </Text>
        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View
            style={{
              paddingLeft: 9,
              paddingRight: 9,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 999,
              backgroundColor: c().accentSoft,
            }}
          >
            <Text style={{ color: c().accentText, fontSize: 11 }}>
              {`已启用 ${enabledCount()} · 已导入 ${installedCount()}`}
            </Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="刷新连接器"
            onPress={() => props.onRefresh()}
            class="flex-row items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Icon name="sync" size={12} color={c().label1} />
            <Text style={{ color: c().label1, fontSize: 11.5 }}>刷新</Text>
          </View>
        </View>
        <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
          {props.view?.config_path || ""}
        </Text>
      </View>

      <If when={props.notice !== null && props.notice !== undefined}>
        <NoticeBanner notice={props.notice!} />
      </If>
      {/* 连接器读取失败与自动放行列表同一套错误横幅 + 重试入口。 */}
      <If when={(props.error ?? "") !== ""}>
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
            {`读取连接器列表失败：${props.error ?? ""}`}
          </Text>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            onPress={props.onRefresh}
            class="items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>重试</Text>
          </View>
        </View>
      </If>

      <If
        when={connectors().length > 0}
        else={
          <Text style={{ color: c().label2, fontSize: 12 }}>
            暂无连接器。连上宿主后这里会出现可导入的工具库。
          </Text>
        }
      >
        <View class="flex-col" style={{ gap: 10 }}>
          {ordered().map((connector) => {
            const active = connector.installed && connector.enabled;
            return (
              <View
                class="flex-col"
                style={{ ...cardStyle(narrow()), gap: 10 }}
              >
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: active ? c().accentSoft : c().fill3,
                      flexShrink: 0,
                    }}
                  >
                    <Icon
                      name={connectorIcon(connector.icon)}
                      size={17}
                      color={active ? c().accent : c().label2}
                    />
                  </View>
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
                        {connector.name}
                      </Text>
                      <Text style={{ color: c().label3, fontSize: 10, fontFamily: MONO_FONT }}>
                        {connector.id}
                      </Text>
                      <If when={connector.is_loop}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: c().accentSoft,
                          }}
                        >
                          <Text style={{ color: c().accentText, fontSize: 9.5 }}>loop</Text>
                        </View>
                      </If>
                    </View>
                    <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 16 }}>
                      {connector.description}
                    </Text>
                  </View>
                  <If when={!connector.installed}>
                    <View hitSlop={10} focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`从连接器库导入${connector.name}`}
                      onPress={() => void patch(connector.id, { installed: true })}
                      class="flex-row items-center justify-center"
                      style={{
                        ...buttonStyle(narrow(), true),
                        opacity: props.busy ? 0.5 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <Icon name="plus" size={12} color={c().accentContrast} />
                      <Text style={{ color: c().accentContrast, fontSize: 11.5 }}>
                        导入
                      </Text>
                    </View>
                  </If>
                  <If when={connector.installed}>
                    <View hitSlop={10} focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`${connector.name}连接器开关`}
                      accessibilityState={{ checked: active }}
                      onPress={() =>
                        void patch(connector.id, { enabled: !connector.enabled })
                      }
                      class="flex-row items-center"
                      style={{
                        width: 42,
                        height: 25,
                        padding: 3,
                        borderRadius: 13,
                        backgroundColor: active ? c().accent : c().fill3,
                        opacity: props.busy ? 0.5 : 1,
                        justifyContent: active ? "flex-end" : "flex-start",
                        flexShrink: 0,
                      }}
                    >
                      <View
                        style={{
                          width: 19,
                          height: 19,
                          borderRadius: 10,
                          backgroundColor: "#ffffff",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.18)",
                        }}
                      />
                    </View>
                  </If>
                </View>

                <View class="flex-col" style={{ gap: 5 }}>
                  {connector.tools.map((entry) => (
                    <View
                      class="flex-row items-center justify-between"
                      style={{ gap: 8 }}
                    >
                      <View class="flex-col" style={{ gap: 1, flex: 1, minWidth: 0 }}>
                        <Text style={{ color: c().label1, fontSize: 11.5, fontFamily: MONO_FONT }}>
                          {entry.name}
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 10.5 }}>
                          {entry.summary}
                        </Text>
                      </View>
                      <Text
                        style={{
                          color:
                            entry.risk === "read_only" ? c().label2 : c().warning,
                          fontSize: 10,
                          flexShrink: 0,
                        }}
                      >
                        {riskLabel(entry.risk)}
                      </Text>
                    </View>
                  ))}
                </View>

                <If when={connector.installed}>
                  <View
                    class="flex-row items-center"
                    style={{ gap: 8, justifyContent: "space-between" }}
                  >
                    <Text style={{ color: c().label3, fontSize: 10.5 }}>
                      {active ? "已启用，模型可以使用这些工具" : "已导入但已关闭，模型看不到这些工具"}
                    </Text>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`移除${connector.name}连接器`}
                      onPress={() => void patch(connector.id, { installed: false })}
                      class="flex-row items-center justify-center"
                      style={{
                        ...buttonStyle(narrow()),
                        opacity: props.busy ? 0.5 : 1,
                      }}
                    >
                      <Text style={{ color: c().label2, fontSize: 11 }}>移除</Text>
                    </View>
                  </View>
                </If>
              </View>
            );
          })}
        </View>
      </If>
    </View>
  );
}

/** AI 控制中心页（模型服务商 / 记忆与每日 Reflect / 自动放行权限 / AI 连接器）。 */
