// Apple iOS 27 手机端模拟状态栏（仅在无系统状态栏的桌面 / 网页预览时渲染）。
// 1:1 对照 `Apple iOS 27 UI Kit.sketch` · `Status Bars/iPhone 18 Pro`：
// - 左侧 16pt Semibold 等宽时间（9:41 / 实时时钟）；
// - 中央动态灵动岛胶囊（仅当桌面窗口控制区不挤压中线时出现）；
// - 右侧信号 / Wi-Fi / 电量图标组自动避让 Windows 标题栏按钮（`titleBar().right`），绝不重叠。

import { Text, View, colorScheme, windowSize } from "nsh";
import type { JSX } from "nsh";
import { titleBar } from "nsh/desktop";
import { METRICS, palette } from "../../theme";
import { statusBarTrailingPadding } from "./layout.ts";

export interface MobileStatusBarProps {
  readonly timeLabel: string;
  /** 装饰图标（Canvas 由上层传入，确保无障碍树隐藏约束集中可检）。 */
  readonly icons: JSX.Element;
}

export function MobileStatusBar(props: MobileStatusBarProps): JSX.Element {
  const c = () => palette();
  const dark = () => colorScheme() === "dark";
  const rightInset = () => {
    try {
      return titleBar().right ?? 0;
    } catch {
      return 0;
    }
  };
  const trailingPad = () => statusBarTrailingPadding(rightInset());
  // Windows 桌面窗口右上角带三键（约 138px）时，灵动岛只在不挤压时钟与信号组时渲染。
  const showDynamicIsland = () => rightInset() === 0 && windowSize().width >= 360;

  return (
    <View
      testID="mobile-status-bar"
      class="flex-row items-center justify-between"
      style={{
        height: METRICS.statusBarH,
        paddingLeft: 26,
        paddingRight: trailingPad(),
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: c().label1,
          fontSize: 16,
          lineHeight: 20,
          fontWeight: "600",
          letterSpacing: -0.2,
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.timeLabel}
      </Text>

      <If when={showDynamicIsland()}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            left: "50%",
            top: 11,
            width: 96,
            height: 30,
            marginLeft: -48,
            borderRadius: 15,
            backgroundColor: "#000000",
            boxShadow: dark() ? "0 0 0 0.5px rgba(255,255,255,0.14)" : undefined,
            pointerEvents: "none",
          }}
        />
      </If>

      <View class="flex-row items-center" style={{ flexShrink: 0 }}>
        {props.icons}
      </View>
    </View>
  );
}
