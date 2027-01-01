// Apple iOS 27 UI Kit · Text Field & Search Field（1:1 对照 `Text Fields` 与 `Toolbars/Search`）。
// TextField: 52pt 高度、16pt 左右内边距、r=26 全胶囊（或 compact 38pt），17pt Medium，
// 蓝色光标 + 非空一键清除圆键；SearchField: 44/48pt 液态玻璃或填充胶囊搜索栏。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { focusRing, inputThemeColors, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27 } from "./theme";

export interface Ios27TextFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: () => void;
  readonly placeholder?: string;
  readonly accessibilityLabel?: string;
  readonly leadingIcon?: IconName;
  readonly size?: "regular" | "compact";
  /** `pill` 独立胶囊（r=26）；`grouped` 嵌套在分组列表/双输入框内（无独立底色与圆角）。 */
  readonly variant?: "pill" | "grouped" | "filled";
  readonly clearable?: boolean;
  readonly secure?: boolean;
  readonly masked?: boolean;
  readonly readonly?: boolean;
  readonly multiline?: boolean;
  readonly disabled?: boolean;
  readonly errorText?: string | null;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

/** 通用输入框容器配方（R2 规则允许定义于 `src/ui/**`）。 */
export function inputFieldStyle(
  size: "regular" | "compact" = "compact",
  variant: "pill" | "grouped" | "filled" = "filled",
): ViewStyle {
  const k = ios27();
  const h = size === "regular" ? IOS27_METRICS.textFieldH : IOS27_METRICS.textFieldCompactH;
  if (variant === "grouped") {
    return {
      minHeight: h,
      paddingLeft: IOS27_METRICS.textFieldPadX,
      paddingRight: IOS27_METRICS.textFieldPadX,
      backgroundColor: "transparent",
    };
  }
  return {
    minHeight: h,
    paddingLeft: size === "regular" ? IOS27_METRICS.textFieldPadX : 12,
    paddingRight: size === "regular" ? IOS27_METRICS.textFieldPadX : 10,
    borderRadius: variant === "pill" ? h / 2 : 12,
    backgroundColor: k.fills.tertiary,
  };
}

export function IosTextField(props: Ios27TextFieldProps): JSX.Element {
  const c = () => palette();
  const size = () => props.size ?? "regular";
  const variant = () => props.variant ?? "pill";
  const h = () => (size() === "regular" ? IOS27_METRICS.textFieldH : IOS27_METRICS.textFieldCompactH);
  const showClear = () =>
    props.clearable !== false &&
    props.disabled !== true &&
    props.multiline !== true &&
    props.value.length > 0;

  return (
    <View class="flex-col" style={{ gap: 4, flexShrink: 1 }}>
      <View
        testID={props.testID}
        class="flex-row items-center"
        style={{
          ...inputFieldStyle(size(), variant()),
          gap: 8,
          opacity: props.disabled === true ? 0.5 : 1,
          ...props.style,
        }}
      >
        <If when={props.leadingIcon !== undefined}>
          <Icon name={props.leadingIcon!} size={size() === "regular" ? 18 : 15} color={c().label2} />
        </If>

        <Input
          class="flex-1"
          value={props.value}
          placeholder={props.placeholder}
          accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
          masked={props.masked === true || props.secure === true}
          readonly={props.readonly === true}
          disabled={props.disabled === true}
          multiline={props.multiline === true}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={props.onSubmit}
          style={{
            height: props.multiline === true ? undefined : h(),
            minHeight: props.multiline === true ? h() : undefined,
            fontSize: size() === "regular" ? 17 : 14,
            fontWeight: size() === "regular" ? "500" : "400",
            ...inputThemeColors("solid", size() === "regular"),
            backgroundColor: "transparent",
          }}
        />

        <If when={showClear()}>
          <View
            role="button"
            hitSlop={10}
            accessibilityLabel="清空输入"
            focusVisibleStyle={focusRing()}
            onPress={() => props.onChange("")}
            class="items-center justify-center"
            style={{
              width: 22,
              height: 22,
              borderRadius: 11,
              backgroundColor: c().fill4,
              flexShrink: 0,
            }}
            hoverStyle={{ backgroundColor: c().fill5 }}
          >
            <Icon name="x" size={12} strokeWidth={2.2} color={c().label2} />
          </View>
        </If>
      </View>

      <If when={props.errorText !== undefined && props.errorText !== null && props.errorText.length > 0}>
        <Text style={{ color: c().dangerText, fontSize: 12, paddingLeft: 12 }}>
          {props.errorText ?? ""}
        </Text>
      </If>
    </View>
  );
}

export interface Ios27SearchFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onClose?: () => void;
  readonly placeholder?: string;
  readonly accessibilityLabel?: string;
  readonly autoFocus?: boolean;
  /** `glass`: iOS 27 液态玻璃胶囊（44/48pt）；`filled`: 侧栏/列表内实底胶囊。 */
  readonly variant?: "glass" | "filled";
  readonly height?: number;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosSearchField(props: Ios27SearchFieldProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const variant = () => props.variant ?? "filled";
  const h = () => props.height ?? IOS27_METRICS.searchFieldH;
  const r = () => h() / 2;
  const showTrailingClear = () => props.value.length > 0 || props.onClose !== undefined;

  const inner = (
    <>
      <Icon name="search" size={h() >= 40 ? 17 : 13} color={c().label2} />
      <Input
        class="flex-1"
        value={props.value}
        placeholder={props.placeholder ?? "搜索"}
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder ?? "搜索"}
        autoFocus={props.autoFocus}
        onChange={({ value }) => props.onChange(value)}
        style={{
          height: Math.max(24, h() - 6),
          fontSize: h() >= 40 ? 16 : 13,
          ...inputThemeColors(variant() === "glass" ? "glass" : "solid", h() >= 40),
          backgroundColor: "transparent",
        }}
      />
      <If when={showTrailingClear()}>
        <View
          role="button"
          hitSlop={7}
          accessibilityLabel={props.value.length > 0 ? "清空搜索" : "关闭搜索"}
          focusVisibleStyle={focusRing()}
          onPress={() => {
            if (props.value.length > 0) {
              props.onChange("");
            } else {
              props.onClose?.();
            }
          }}
          class="items-center justify-center"
          style={{
            width: Math.min(30, h() - 6),
            height: Math.min(30, h() - 6),
            borderRadius: 15,
            flexShrink: 0,
          }}
          hoverStyle={{ backgroundColor: c().iosSel }}
        >
          <Icon name="x" size={h() >= 40 ? 15 : 13} color={c().label2} />
        </View>
      </If>
    </>
  );

  if (variant() === "glass") {
    return (
      <GlassSurface
        testID={props.testID}
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        kind="bar"
        class="flex-row items-center"
        style={{
          height: h(),
          borderRadius: r(),
          gap: 8,
          paddingLeft: 12,
          paddingRight: 6,
          ...props.style,
        }}
      >
        {inner}
      </GlassSurface>
    );
  }

  return (
    <View
      testID={props.testID}
      class="flex-row items-center"
      style={{
        height: h(),
        borderRadius: r(),
        gap: 6,
        paddingLeft: h() >= 40 ? 12 : 10,
        paddingRight: h() >= 40 ? 6 : 6,
        backgroundColor: k().fills.tertiary,
        ...props.style,
      }}
    >
      {inner}
    </View>
  );
}
