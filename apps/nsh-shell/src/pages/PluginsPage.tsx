// 插件页：四态展示 + 能力清单 + Host API 鉴权演示。
// 只渲染宿主传入的视图模型：四态、已授予能力与调用日志都由宿主判定与投影，
// 壳不执行插件代码、不判定四态、不缓存授权结果；点击只把动作上抛。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { METRICS, palette } from "../theme";

export type PluginStateKey = "installed" | "enabled" | "entitled" | "supported";

export interface PluginStateView {
  readonly key: PluginStateKey;
  readonly label: string;
  readonly on: boolean;
}

export interface PluginCapabilityView {
  readonly label: string;
  readonly granted: boolean;
}

export interface PluginDetailView {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** 四态全满足才为 true；由宿主判定，壳不自行计算 */
  readonly active: boolean;
  readonly states: readonly PluginStateView[];
  readonly capabilities: readonly PluginCapabilityView[];
  /**
   * 这个来源实际产生了什么。
   *
   * 删掉假数据后这块是空的，插件页看起来像没做完（用户 2026-12-11 指着空白问）。
   * 这里的每一项都能从条目本身算出来。
   */
  readonly usage: readonly { readonly label: string; readonly value: string }[];
}

export interface HostApiCallView {
  readonly id: string;
  readonly label: string;
}

export interface HostApiDemoView {
  readonly title: string;
  readonly note: string;
  readonly calls: readonly HostApiCallView[];
  readonly log: string;
}

export interface PluginsPageProps {
  readonly detail: PluginDetailView;
  readonly hostApiDemo?: HostApiDemoView;
  readonly footnote?: string;
  /**
   * 可选：没有它就不渲染「启用/停用」「授予/撤销授权」两个按钮。
   *
   * 服务端目前没有插件启用状态与授权的持久化，传进来一个空实现的回调
   * 等于给用户一个点了没反应的按钮——那比不显示更糟。
   */
  readonly onToggleState?: (pluginId: string, key: "enabled" | "entitled") => void;
  readonly onHostApiCall?: (id: string) => void;
  /** 窄窗口：卡片变玻璃材质，标题/徽标/按钮放大 */
  readonly narrow?: boolean;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";
/** 原型 --font-mono；Windows 上会落到 Cascadia Mono / monospace。 */
const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

/** `.rein-card`：桌面是淡填充 + 0.5px 描边；窄窗口换成玻璃材质卡片。 */
function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: 14,
        borderRadius: 16,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 12,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** `.rein-btn`（本页面只有默认变体）。 */
function buttonStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 44 : 28,
    paddingLeft: narrow ? 16 : 12,
    paddingRight: narrow ? 16 : 12,
    gap: 6,
    borderRadius: narrow ? 22 : METRICS.radiusCtl,
    backgroundColor: c.ctlBg,
    boxShadow: c.ctlShadow,
  };
}

/** `.rein-badge[data-tone]`：活跃 = accent，未激活 = warn。 */
function badgeStyle(active: boolean, narrow: boolean): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 22 : 16,
    paddingLeft: narrow ? 9 : 6,
    paddingRight: narrow ? 9 : 6,
    borderRadius: 999,
    flexShrink: 0,
    backgroundColor: active ? c.accentSoft : c.warningSoft,
  };
}

/** 插件页：四态展示 + 能力清单 + Host API 鉴权演示。 */
export function PluginsPage(props: PluginsPageProps) {
  const narrow = () => props.narrow === true;
  const detail = () => props.detail;

  return (
    <View
      class="flex-col"
      accessibilityLabel="插件"
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      <View style={cardStyle(narrow())}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 8 }}>
          <Text
            style={{
              color: palette().label1,
              fontSize: narrow() ? 15 : 13,
              fontWeight: 600,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {detail().name}{" "}
            <Text style={{ color: palette().label2, fontSize: 11 }}>
              {`${detail().id} · v${detail().version}`}
            </Text>
          </Text>
          <View class="flex-row items-center" style={badgeStyle(detail().active, narrow())}>
            <Text
              style={{
                color: detail().active ? palette().accent : palette().warning,
                fontSize: narrow() ? 12 : 10,
              }}
            >
              {detail().active ? "活跃" : "未激活"}
            </Text>
          </View>
        </View>

        <View
          class="flex-row"
          style={{ flexWrap: "wrap", gap: 4, marginTop: 8, marginBottom: 8 }}
        >
          <Each of={detail().states} key={(state) => state.key}>
            {(state) => (
              <View
                style={{
                  paddingLeft: 8,
                  paddingRight: 8,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderRadius: 6,
                  backgroundColor: state().on ? palette().successSoft : palette().dangerSoft,
                }}
              >
                <Text
                  style={{
                    color: state().on ? palette().success : palette().danger,
                    fontSize: 11,
                  }}
                >
                  {`${state().label} ${state().on ? "✓" : "✕"}`}
                </Text>
              </View>
            )}
          </Each>
        </View>

        <View class="flex-row" style={{ flexWrap: "wrap", gap: 4 }}>
          {detail().usage.length === 0 ? null : (
            <View class="flex-col" style={{ gap: 6 }}>
              <Text style={{ color: palette().label3, fontSize: 11 }}>使用情况</Text>
              <Each of={detail().usage} key={(row) => row.label}>
                {(row) => (
                  <View class="flex-row" style={{ gap: 10 }}>
                    <Text style={{ color: palette().label3, fontSize: 12, width: 72 }}>
                      {row().label}
                    </Text>
                    <Text style={{ color: palette().label1, fontSize: 12, flex: 1 }}>
                      {row().value}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          )}

          <Each of={detail().capabilities} key={(capability) => capability.label}>
            {(capability) => (
              <View
                style={{
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderRadius: 6,
                  backgroundColor: palette().fill3,
                  opacity: capability().granted ? 1 : 0.5,
                }}
              >
                <Text
                  style={{
                    color: palette().label2,
                    fontSize: 11,
                    fontFamily: MONO_FONT,
                    textDecorationLine: capability().granted ? "none" : "line-through",
                  }}
                >
                  {capability().label}
                </Text>
              </View>
            )}
          </Each>
        </View>

      {props.onToggleState ? (
        <View class="flex-row" style={{ flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          <View
            role="button"
            accessibilityLabel={detail().states.find((state) => state.key === "enabled")?.on ? "停用" : "启用"}
            onPress={() => props.onToggleState?.(detail().id, "enabled")}
            class="flex-row items-center justify-center"
            style={buttonStyle(narrow())}
            hoverStyle={{ backgroundColor: palette().fill2 }}
          >
            <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 12 }}>
              {detail().states.find((state) => state.key === "enabled")?.on ? "停用" : "启用"}
            </Text>
          </View>
          <View
            role="button"
            accessibilityLabel={
              detail().states.find((state) => state.key === "entitled")?.on ? "撤销账号授权" : "授予账号授权"
            }
            onPress={() => props.onToggleState?.(detail().id, "entitled")}
            class="flex-row items-center justify-center"
            style={buttonStyle(narrow())}
            hoverStyle={{ backgroundColor: palette().fill2 }}
          >
            <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 12 }}>
              {detail().states.find((state) => state.key === "entitled")?.on ? "撤销账号授权" : "授予账号授权"}
            </Text>
          </View>
        </View>
      ) : null}
      </View>

      <If when={props.hostApiDemo}>
        {(demo) => (
          <View style={cardStyle(narrow())}>
            <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 8 }}>
              <Text
                style={{
                  color: palette().label1,
                  fontSize: narrow() ? 15 : 13,
                  fontWeight: 600,
                  flexShrink: 1,
                  minWidth: 0,
                }}
              >
                {demo().title}
              </Text>
              <Text style={{ color: palette().label2, fontSize: 11, flexShrink: 0 }}>
                {demo().note}
              </Text>
            </View>
            <View class="flex-row" style={{ flexWrap: "wrap", gap: 8 }}>
              <Each of={demo().calls} key={(call) => call.id}>
                {(call) => (
                  <View
                    role="button"
                    accessibilityLabel={call().label}
                    onPress={() => props.onHostApiCall?.(call().id)}
                    class="flex-row items-center justify-center"
                    style={buttonStyle(narrow())}
                    hoverStyle={{ backgroundColor: palette().fill2 }}
                  >
                    <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 12 }}>
                      {call().label}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
            <View
              style={{
                marginTop: 8,
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 8,
                paddingBottom: 8,
                borderRadius: 8,
                backgroundColor: palette().fill3,
              }}
            >
              <View class="flex-col" style={{ gap: 2 }}>
                <Each of={String(demo().log).split("\n")}>
                  {(line) => (
                    <Text style={{ color: palette().label1, fontSize: 11, fontFamily: MONO_FONT }}>
                      {line()}
                    </Text>
                  )}
                </Each>
              </View>
            </View>
          </View>
        )}
      </If>

      <If when={props.footnote}>
        {(footnote) => (
          <Text
            // 原型里这是段落元素，保留 UA 默认的 1em（11px）上下外边距
            style={{
              color: palette().label2,
              fontSize: 11,
              marginTop: 11,
              marginBottom: 11,
            }}
          >
            {footnote()}
          </Text>
        )}
      </If>
    </View>
  );
}
