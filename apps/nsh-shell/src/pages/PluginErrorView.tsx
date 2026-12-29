// 插件错误视图：只展示宿主给出的失败原因与详情，不执行插件代码、不自行判断是否可重试。

import { Text, View } from "nsh";
import { palette } from "../theme";
import { AppleButton } from "../ui/controls";
import { cardStyle, MONO_FONT } from "../ui/surfaces";

export interface PluginErrorViewProps {
  readonly pluginLabel: string;
  readonly reason: string;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly onRetry?: () => void;
  /** 窄窗口：卡片变玻璃材质，标题与按钮放大 */
  readonly narrow?: boolean;
}

/**
 * 插件错误视图。插件异常、签名校验失败、版本不兼容或权限拒绝都应进入这里，
 * 主壳保持可用；是否重试由宿主依据错误类型决定，本组件不自行判断。
 */
export function PluginErrorView(props: PluginErrorViewProps) {
  const narrow = () => props.narrow === true;
  const canRetry = () => props.retryable && props.onRetry !== undefined;

  return (
    <View
      class="flex-col"
      role="alert"
      accessibilityLabel="插件不可用"
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      <View
        class={narrow() ? "flex-col items-start" : "flex-row items-baseline justify-between"}
        style={{ gap: narrow() ? 2 : 8, flexWrap: narrow() ? "nowrap" : "wrap" }}
      >
        <Text
          style={{
            color: palette().label1,
            fontSize: narrow() ? 22 : 20,
            fontWeight: narrow() ? 700 : 600,
            letterSpacing: 0.2,
          }}
        >
          插件不可用
        </Text>
        <Text style={{ color: palette().label2, fontSize: 11 }}>{props.pluginLabel}</Text>
      </View>

      <View style={cardStyle(narrow())}>
        {/* 原型里这是段落元素，保留 UA 默认的 1em（13px）上下外边距 */}
        <Text
          style={{
            color: palette().label2,
            fontSize: 13,
            marginTop: 13,
            marginBottom: 13,
          }}
        >
          {props.reason}
        </Text>

        <If when={props.detail}>
          {(detail) => (
            <View
              // 原型里这是预格式化块，保留 UA 默认的 1em（11px）上下外边距
              style={{
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 8,
                paddingBottom: 8,
                borderRadius: 8,
                backgroundColor: palette().fill3,
                marginTop: 11,
                marginBottom: 11,
              }}
            >
              <View class="flex-col" style={{ gap: 2 }}>
                <Each of={String(detail()).split("\n")}>
                  {(line) => (
                    <Text style={{ color: palette().label1, fontSize: 11, fontFamily: MONO_FONT }}>
                      {line()}
                    </Text>
                  )}
                </Each>
              </View>
            </View>
          )}
        </If>

        <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 8 }}>
          <AppleButton
            label="重试"
            accessibilityLabel="重试"
            accessibilityState={{ disabled: !canRetry() }}
            disabled={!canRetry()}
            narrow={narrow()}
            onPress={() => props.onRetry?.()}
          />
          <Text style={{ color: palette().label2, fontSize: 11 }}>
            {props.retryable ? "可重试，失败不会影响其他页面。" : "当前错误不可重试，请返回日程。"}
          </Text>
        </View>
      </View>
    </View>
  );
}
