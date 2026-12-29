// 「连接器」分段：读取失败横幅、连接器库导入与 Apple 自适应开关。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import type { ConnectorsResponse } from "../../host/http";
import { palette } from "../../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleToggle,
  IosBadge,
  type Ios27BadgeTone,
} from "../../ui/controls";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";
import { connectorIcon } from "./shared";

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
  const riskMeta = (risk: string): { readonly label: string; readonly tone: Ios27BadgeTone } => {
    if (risk === "read_only") return { label: "只读", tone: "neutral" };
    if (risk === "destructive") return { label: "不可逆，需确认", tone: "danger" };
    return { label: "会改数据，需确认", tone: "warning" };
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
          <IosBadge
            label={`已启用 ${enabledCount()} · 已导入 ${installedCount()}`}
            tone="accent"
            variant="soft"
            size="compact"
          />
          <AppleButton
            label="刷新"
            icon="sync"
            accessibilityLabel="刷新连接器"
            narrow={narrow()}
            size="small"
            onPress={() => props.onRefresh()}
          />
        </View>
        <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
          {props.view?.config_path || ""}
        </Text>
      </View>

      <If when={props.notice !== null && props.notice !== undefined}>
        <AppleNoticeBanner
          tone={props.notice!.ok ? "success" : "danger"}
          text={props.notice!.text}
          narrow={narrow()}
        />
      </If>

      {/* 连接器读取失败与自动放行列表同一套错误横幅 + 重试入口。 */}
      <If when={(props.error ?? "") !== ""}>
        <AppleNoticeBanner
          tone="danger"
          text={`读取连接器列表失败：${props.error ?? ""}`}
          narrow={narrow()}
          action={
            <AppleButton
              label="重试"
              narrow={narrow()}
              size="small"
              onPress={props.onRefresh}
            />
          }
        />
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
                        <IosBadge
                          label="loop"
                          tone="accent"
                          variant="soft"
                          size="micro"
                        />
                      </If>
                    </View>
                    <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 16 }}>
                      {connector.description}
                    </Text>
                  </View>
                  <If when={!connector.installed}>
                    <AppleButton
                      label="导入"
                      icon="plus"
                      accessibilityLabel={`从连接器库导入${connector.name}`}
                      narrow={narrow()}
                      size="small"
                      tone="primary"
                      disabled={props.busy}
                      onPress={() => void patch(connector.id, { installed: true })}
                      style={{ flexShrink: 0 }}
                    />
                  </If>
                  <If when={connector.installed}>
                    <AppleToggle
                      checked={active}
                      narrow={narrow()}
                      disabled={props.busy}
                      accessibilityLabel={`${connector.name}连接器开关`}
                      onChange={(next) => void patch(connector.id, { enabled: next })}
                    />
                  </If>
                </View>

                <View class="flex-col" style={{ gap: 5 }}>
                  {connector.tools.map((entry) => {
                    const risk = riskMeta(entry.risk);
                    return (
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
                        <IosBadge
                          label={risk.label}
                          tone={risk.tone}
                          variant="soft"
                          size="micro"
                        />
                      </View>
                    );
                  })}
                </View>

                <If when={connector.installed}>
                  <View
                    class="flex-row items-center"
                    style={{ gap: 8, justifyContent: "space-between" }}
                  >
                    <Text style={{ color: c().label3, fontSize: 10.5 }}>
                      {active ? "已启用，模型可以使用这些工具" : "已导入但已关闭，模型看不到这些工具"}
                    </Text>
                    <AppleButton
                      label="移除"
                      accessibilityLabel={`移除${connector.name}连接器`}
                      narrow={narrow()}
                      size="small"
                      disabled={props.busy}
                      onPress={() => void patch(connector.id, { installed: false })}
                    />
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
