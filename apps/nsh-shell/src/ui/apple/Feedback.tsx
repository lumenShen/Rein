// Apple 统一反馈与容器组件：
// - `AppleNoticeBanner`: 统一成功 / 错误 / 警告 / 信息横幅（替代各页重复自写的 NoticeBanner 与内联错误条）；
// - `AppleCardHead` / `AppleCardFootnote` / `AppleSectionCard`: 统一正文卡片头、脚注与容器；
// - `AppleSwitchRow`: 统一「说明 + 开关」设置行（桌面 macOS 27 蓝色开关 / 窄屏 iOS 27 绿色开关）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { focusRing, palette } from "../../theme";
import { cardStyle } from "../surfaces";
import { AppleButton } from "./Button";
import { AppleToggle } from "./FormControls";

export type AppleNoticeTone = "success" | "danger" | "warning" | "info";

export interface AppleNoticeBannerProps {
  readonly tone: AppleNoticeTone;
  readonly title?: string;
  readonly text: string;
  readonly narrow?: boolean;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly action?: JSX.Element;
  readonly onDismiss?: () => void;
  readonly dismissLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function AppleNoticeBanner(props: AppleNoticeBannerProps): JSX.Element {
  const c = () => palette();
  const colors = () => {
    switch (props.tone) {
      case "success":
        return { bg: c().successSoft, fg: c().successText, dot: c().success };
      case "warning":
        return { bg: c().warningSoft, fg: c().warningText, dot: c().warning };
      case "info":
        return { bg: c().accentSoft, fg: c().accentText, dot: c().accent };
      case "danger":
        return { bg: c().dangerSoft, fg: c().dangerText, dot: c().danger };
    }
  };

  return (
    <View
      testID={props.testID}
      role={props.tone === "danger" ? "alert" : undefined}
      class="flex-row items-center justify-between"
      style={{
        gap: 10,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 9,
        paddingBottom: 9,
        borderRadius: 12,
        backgroundColor: colors().bg,
        ...props.style,
      }}
    >
      <View class="flex-row items-center" style={{ gap: 8, flex: 1, minWidth: 0 }}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: colors().dot,
            flexShrink: 0,
          }}
        />
        <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
          <If when={(props.title ?? "").length > 0}>
            <Text style={{ color: colors().fg, fontSize: 12, fontWeight: "600" }}>
              {props.title ?? ""}
            </Text>
          </If>
          <Text style={{ color: colors().fg, fontSize: 12, lineHeight: 17 }}>
            {props.text}
          </Text>
        </View>
      </View>

      {props.action ?? null}

      <If when={props.action === undefined && props.actionLabel !== undefined && props.onAction !== undefined}>
        <AppleButton
          label={props.actionLabel}
          narrow={props.narrow}
          size="small"
          tone="default"
          onPress={props.onAction}
        />
      </If>

      <If when={props.onDismiss !== undefined}>
        <View
          role="button"
          hitSlop={12}
          accessibilityLabel={props.dismissLabel ?? "关闭提示"}
          focusVisibleStyle={focusRing()}
          onPress={props.onDismiss}
          class="items-center justify-center"
          style={{ width: 22, height: 22, borderRadius: 11, flexShrink: 0 }}
          hoverStyle={{ backgroundColor: c().fill3 }}
        >
          <Icon name="x" size={12} color={colors().dot} />
        </View>
      </If>
    </View>
  );
}

export interface AppleCardHeadProps {
  readonly title: string;
  readonly note?: string;
  readonly narrow: boolean;
  readonly rightAction?: {
    readonly label: string;
    readonly onPress: () => void;
    readonly disabled?: boolean;
  };
  readonly style?: ViewStyle;
}

export function AppleCardHead(props: AppleCardHeadProps): JSX.Element {
  const c = () => palette();
  return (
    <View
      class="flex-row items-center justify-between"
      style={{ gap: 8, marginBottom: 10, ...props.style }}
    >
      <View class="flex-col" style={{ gap: 2, minWidth: 0, flexShrink: 1 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: props.narrow ? 15 : 13,
            fontWeight: "600",
          }}
        >
          {props.title}
        </Text>
        {props.note ? (
          <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>{props.note}</Text>
        ) : null}
      </View>
      {props.rightAction ? (
        <AppleButton
          label={props.rightAction.label}
          accessibilityLabel={props.rightAction.label}
          narrow={props.narrow}
          size="small"
          tone="default"
          disabled={props.rightAction.disabled === true}
          onPress={props.rightAction.onPress}
          style={{ flexShrink: 0 }}
        />
      ) : null}
    </View>
  );
}

export function AppleCardFootnote(props: { readonly text?: string; readonly style?: ViewStyle }): JSX.Element {
  return (
    <If when={props.text}>
      {(text) => (
        <Text style={{ color: palette().label2, fontSize: 11, marginTop: 10, ...props.style }}>
          {text()}
        </Text>
      )}
    </If>
  );
}

export interface AppleSectionCardProps {
  readonly title?: string;
  readonly note?: string;
  readonly footnote?: string;
  readonly narrow: boolean;
  readonly gap?: number;
  readonly rightAction?: AppleCardHeadProps["rightAction"];
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly children?: JSX.Element;
}

export function AppleSectionCard(props: AppleSectionCardProps): JSX.Element {
  return (
    <View
      testID={props.testID}
      class="flex-col"
      style={{
        ...cardStyle(props.narrow),
        gap: props.gap ?? 10,
        ...props.style,
      }}
    >
      <If when={(props.title ?? "").length > 0}>
        <AppleCardHead
          title={props.title ?? ""}
          note={props.note}
          narrow={props.narrow}
          rightAction={props.rightAction}
          style={{ marginBottom: 0 }}
        />
      </If>
      {props.children}
      <AppleCardFootnote text={props.footnote} style={{ marginTop: 0 }} />
    </View>
  );
}

export interface AppleSwitchRowProps {
  readonly label: string;
  readonly hint?: string;
  readonly checked: boolean;
  readonly narrow?: boolean;
  readonly disabled?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly onChange: (checked: boolean) => void;
}

export function AppleSwitchRow(props: AppleSwitchRowProps): JSX.Element {
  const c = () => palette();
  return (
    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: c().label1, fontSize: 13, fontWeight: "500" }}>{props.label}</Text>
        <If when={(props.hint ?? "").length > 0}>
          <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>{props.hint ?? ""}</Text>
        </If>
      </View>
      <AppleToggle
        testID={props.testID}
        checked={props.checked}
        narrow={props.narrow}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        onChange={props.onChange}
      />
    </View>
  );
}
