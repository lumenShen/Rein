// 左一栏：主导航。折叠后只剩图标（品牌文字、导航文字、徽标与账号文案隐藏）。
// 视图项、徽标与账号文案都由宿主投影后传入。

import { Scroll, Text, View } from "nsh";
import { titleBar } from "nsh/desktop";
import { Icon } from "./Icon";
import { glassBackdrop } from "../lib/glassRuntime";
import { METRICS, focusRing, palette } from "../theme";
import type { RailAccountView, RailGroupView } from "../view";

export interface RailProps {
  readonly groups: readonly RailGroupView[];
  readonly activeId: string;
  readonly account: RailAccountView;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onNavigate: (id: string) => void;
  readonly onOpenAccount?: () => void;
}

export function Rail(props: RailProps) {
  const c = () => palette();
  const collapsed = props.collapsed;
  return (
    <View
      class="flex-col"
      accessibilityLabel="主导航"
      style={{
        width: collapsed ? METRICS.railCollapsedW : METRICS.railW,
        backgroundColor: c().sidebarBg,
        borderRightWidth: 1,
        borderRightColor: c().separator,
        // 左一栏的底色是布局的一部分（三栏关系），只让滤镜跟着档位走。
        backdropFilter: glassBackdrop(20),
      }}
    >
      <View
        class={collapsed ? "flex-row items-center justify-center" : "flex-row items-center"}
        style={{
          height: METRICS.headH,
          paddingLeft: collapsed ? 4 : 12 + titleBar().left,
          paddingRight: collapsed ? 4 : 8,
        }}
        desktop={{ windowDrag: true }}
      >
        <View hitSlop={7}
          role="button"
          accessibilityLabel="折叠或展开侧栏"
          tooltip="折叠 / 展开侧栏（Ctrl+B）"
          onPress={props.onToggleCollapsed}
          class="items-center justify-center"
          style={{ width: 30, height: 30, borderRadius: METRICS.radiusCtl }}
          focusVisibleStyle={focusRing()}
          hoverStyle={{ backgroundColor: c().fill3 }}
          activeStyle={{ backgroundColor: c().fill4 }}
        >
          <Icon name="sidebar" size={16} color={c().label1} />
        </View>
      </View>

      <Scroll class="flex-1">
        <View
          class="flex-col"
          style={{
            minHeight: "100%",
            paddingLeft: collapsed ? 6 : 8,
            paddingRight: collapsed ? 6 : 8,
            paddingBottom: 10,
          }}
        >
          <View
            class={collapsed ? "flex-row items-center justify-center" : "flex-row items-center"}
            style={{ gap: 8, paddingLeft: collapsed ? 0 : 8, paddingTop: 2 }}
          >
            <View
              class="items-center justify-center"
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                backgroundImage: c().brandGrad,
                boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
              }}
            >
              <Text style={{ color: c().onBrand, fontSize: 12, fontWeight: 700 }}>R</Text>
            </View>
            {collapsed ? null : (
              <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>Rein</Text>
            )}
          </View>

          <View class="flex-col" style={{ gap: 14, marginTop: 14 }}>
            <Each of={props.groups}>
              {(group) => (
                <View class="flex-col" style={{ gap: 1 }}>
                  {collapsed ? null : (
                    <Text
                      style={{
                        color: c().label3,
                        fontSize: 11,
                        fontWeight: 600,
                        paddingLeft: 8,
                        paddingBottom: 4,
                      }}
                    >
                      {group().title}
                    </Text>
                  )}
                  <Each of={group().items}>
                    {(item) => {
                      const active = () => props.activeId === item().id;
                      return (
                        <View
                          role="button"
                          accessibilityLabel={item().label}
                          accessibilityState={{ selected: active() }}
                          tooltip={item().label}
                          onPress={() => props.onNavigate(item().id)}
                          class={collapsed ? "flex-row items-center justify-center" : "flex-row items-center"}
                          style={{
                            height: METRICS.rowH,
                            gap: 8,
                            paddingLeft: collapsed ? 0 : 8,
                            paddingRight: collapsed ? 0 : 8,
                            borderRadius: METRICS.radiusRow,
                            backgroundColor: active() ? c().fillSel : "transparent",
                          }}
                          focusVisibleStyle={focusRing()}
                          hoverStyle={{ backgroundColor: active() ? c().fillSel : c().fill3 }}
                        >
                          <Icon name={item().icon} size={18} color={c().accent} />
                          {collapsed ? null : (
                            <Text
                              style={{
                                color: c().label1,
                                fontSize: 13,
                                fontWeight: active() ? 500 : 400,
                              }}
                            >
                              {item().label}
                            </Text>
                          )}
                          {collapsed || !item().badgeLabel ? null : (
                            <Text style={{ color: c().label2, fontSize: 11, marginLeft: "auto" }}>
                              {item().badgeLabel}
                            </Text>
                          )}
                          {collapsed || !item().live ? null : (
                            <View
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 4,
                                marginLeft: "auto",
                                backgroundColor: c().success,
                              }}
                            />
                          )}
                        </View>
                      );
                    }}
                  </Each>
                </View>
              )}
            </Each>
          </View>

          <View hitSlop={8}
            role="button"
            accessibilityLabel="我的账号与服务器"
            accessibilityState={{ selected: props.activeId === "settings" }}
            tooltip={
              props.account.serverLabel
                ? `我的账号 · ${props.account.serverLabel}`
                : "我的账号与服务器连接"
            }
            onPress={() => (props.onOpenAccount ? props.onOpenAccount() : props.onNavigate("settings"))}
            class={collapsed ? "flex-row items-center justify-center" : "flex-row items-center"}
            style={{
              marginTop: "auto",
              gap: 8,
              padding: 8,
              borderRadius: METRICS.radiusRow,
              backgroundColor: props.activeId === "settings" ? c().fillSel : "transparent",
            }}
            focusVisibleStyle={focusRing()}
            hoverStyle={{ backgroundColor: props.activeId === "settings" ? c().fillSel : c().fill3 }}
            activeStyle={{ backgroundColor: c().fill4 }}
          >
            <View style={{ position: "relative", flexShrink: 0 }}>
              <View
                class="items-center justify-center"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 14,
                  backgroundImage: c().avatarGrad,
                }}
              >
                <Text style={{ color: c().onBrand, fontSize: 11, fontWeight: 600 }}>
                  {props.account.avatarLabel}
                </Text>
              </View>
              <View
                style={{
                  position: "absolute",
                  right: -1,
                  bottom: -1,
                  width: 9,
                  height: 9,
                  borderRadius: 5,
                  backgroundColor: props.account.connected ? c().success : c().warning,
                  boxShadow: `0 0 0 1.5px ${c().ctlBg}`,
                }}
              />
            </View>
            {collapsed ? null : (
              <View class="flex-col" style={{ minWidth: 0, flex: 1 }}>
                <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
                  {props.account.nameLabel}
                </Text>
                <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                  {props.account.serverLabel
                    ? `${props.account.serverLabel} · ${props.account.connected ? "在线" : "未连接"}`
                    : props.account.subLabel}
                </Text>
              </View>
            )}
          </View>
        </View>
      </Scroll>
    </View>
  );
}
