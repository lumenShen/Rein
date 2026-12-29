// Apple iOS 27 UI Kit · Lists（1:1 对照 `Lists` 117 个 Symbol）。
// 包含：`IosListGroup`（r=26 分组卡片）、`IosListHeader`（Nested 42 / Prominent 45 / ExtraProminent 48）、
// `IosListFooter`（13/16）、`IosListRow`（Default 52 / Large 68 + 全部前后缀附件）与 `IosListButton`（52pt）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { cardOutline, focusRing, palette } from "../../theme";
import { createDisclosureMotion, pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface Ios27ListGroupProps {
  readonly narrow?: boolean;
  readonly header?: JSX.Element;
  readonly footer?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly children?: JSX.Element;
}

/** 分组列表容器（iOS 27 Grouped Table View：窄屏 r=26，桌面 r=12，发丝描边）。 */
export function IosListGroup(props: Ios27ListGroupProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow !== false;
  return (
    <View testID={props.testID} class="flex-col" style={{ gap: 0, ...props.style }}>
      {props.header ?? null}
      <View
        class="flex-col"
        style={{
          borderRadius: narrow() ? IOS27_METRICS.listGroupRadius : 12,
          backgroundColor: c().panelBg,
          boxShadow: cardOutline(),
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
      <If when={(props.footer ?? "").length > 0}>
        <IosListFooter text={props.footer ?? ""} />
      </If>
    </View>
  );
}

export interface Ios27ListHeaderProps {
  readonly title: string;
  readonly supertitle?: string;
  readonly subtitle?: string;
  readonly variant?: "nested" | "prominent" | "extraProminent";
  readonly trailingLabel?: string;
  readonly onTrailingPress?: () => void;
  readonly style?: ViewStyle;
}

export function IosListHeader(props: Ios27ListHeaderProps): JSX.Element {
  const c = () => palette();
  const variant = () => props.variant ?? "nested";
  const titleFont = () => {
    if (variant() === "extraProminent") return { fontSize: 22, lineHeight: 28, fontWeight: "700" as const };
    if (variant() === "prominent") return { fontSize: 20, lineHeight: 25, fontWeight: "700" as const };
    return { fontSize: 15, lineHeight: 20, fontWeight: "600" as const };
  };

  return (
    <View
      class="flex-row items-end justify-between"
      style={{
        minHeight: variant() === "extraProminent" ? 48 : variant() === "prominent" ? 45 : 36,
        paddingLeft: IOS27_METRICS.listInsetX,
        paddingRight: IOS27_METRICS.listInsetX,
        paddingTop: 10,
        paddingBottom: 8,
        gap: 10,
        ...props.style,
      }}
    >
      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <If when={(props.supertitle ?? "").length > 0}>
          <Text style={{ color: c().label2, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>
            {props.supertitle ?? ""}
          </Text>
        </If>
        <Text style={{ color: variant() === "nested" ? c().label2 : c().label1, ...titleFont() }}>
          {props.title}
        </Text>
        <If when={(props.subtitle ?? "").length > 0}>
          <Text style={{ color: c().label2, fontSize: 13, lineHeight: 18 }}>
            {props.subtitle ?? ""}
          </Text>
        </If>
      </View>

      <If when={props.trailingLabel !== undefined && props.onTrailingPress !== undefined}>
        <View
          role="button"
          hitSlop={10}
          accessibilityLabel={props.trailingLabel}
          focusVisibleStyle={focusRing()}
          onPress={props.onTrailingPress}
        >
          <Text style={{ color: c().accentText, fontSize: 15, lineHeight: 20, fontWeight: "500" }}>
            {props.trailingLabel ?? ""}
          </Text>
        </View>
      </If>
    </View>
  );
}

export function IosListFooter(props: { readonly text: string; readonly style?: ViewStyle }): JSX.Element {
  const c = () => palette();
  return (
    <Text
      style={{
        color: c().label2,
        fontSize: 13,
        lineHeight: 16,
        paddingLeft: IOS27_METRICS.listInsetX,
        paddingRight: IOS27_METRICS.listInsetX,
        paddingTop: 8,
        paddingBottom: 4,
        ...props.style,
      }}
    >
      {props.text}
    </Text>
  );
}

export type Ios27RowAccessory =
  | "none"
  | "drillIn"
  | "disclosureCollapsed"
  | "disclosureExpanded"
  | "checkmark"
  | "info";

export interface Ios27ListRowProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly detail?: string;
  readonly leadingIcon?: IconName;
  readonly leadingIconColor?: string;
  readonly leading?: JSX.Element;
  readonly trailing?: JSX.Element;
  readonly accessory?: Ios27RowAccessory;
  readonly size?: "default" | "large";
  readonly last?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly onPress?: () => void;
  readonly style?: ViewStyle;
}

export function IosListRow(props: Ios27ListRowProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const interactive = () => props.onPress !== undefined && props.disabled !== true;
  const minH = () =>
    props.size === "large" || (props.subtitle ?? "").length > 0
      ? IOS27_METRICS.listRowLargeH
      : IOS27_METRICS.listRowH;
  const acc = () => props.accessory ?? "none";
  const disclosure = createDisclosureMotion(() => acc() === "disclosureExpanded");
  const isDisclosure = () => acc() === "disclosureCollapsed" || acc() === "disclosureExpanded";
  const rowPress = () => pressStyle("row");
  const rowActive = () => ({ ...rowPress().activeStyle, backgroundColor: c().fill3 });

  return (
    <View
      testID={props.testID}
      role={props.onPress !== undefined ? "button" : undefined}
      disabled={props.disabled === true}
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityState={props.onPress !== undefined ? { selected: props.selected === true, disabled: props.disabled === true } : undefined}
      focusVisibleStyle={props.onPress !== undefined ? focusRing() : undefined}
      onPress={interactive() ? props.onPress : undefined}
      class="flex-row items-center"
      style={{
        minHeight: minH(), paddingLeft: IOS27_METRICS.listInsetX, paddingRight: IOS27_METRICS.listInsetX, gap: 12,
        backgroundColor: props.selected === true ? c().iosSel : "transparent",
        opacity: props.disabled === true ? 0.48 : 1,
        ...rowPress().transitionStyle,
        ...props.style,
      }}
      hoverStyle={interactive() ? { backgroundColor: c().fill2 } : undefined}
      activeStyle={interactive() ? rowActive() : undefined}
    >
      <If when={props.leading !== undefined}>
        <View style={{ flexShrink: 0 }}>{props.leading}</View>
      </If>

      <If when={props.leading === undefined && props.leadingIcon !== undefined}>
        <View class="items-center justify-center" style={{ width: 28, height: 28, flexShrink: 0 }}>
          <Icon name={props.leadingIcon!} size={20} color={props.leadingIconColor ?? c().accent} />
        </View>
      </If>

      {/* 内容与内缩分隔线 */}
      <View
        class="flex-row items-center"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: minH(),
          paddingTop: 10,
          paddingBottom: 10,
          gap: 10,
          borderBottomWidth: props.last === true ? 0 : 0.5,
          borderBottomColor: k().separators.nonOpaque,
        }}
      >
        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: c().label1, fontSize: 16, lineHeight: 21, fontWeight: "400" }}>
            {props.title}
          </Text>
          <If when={(props.subtitle ?? "").length > 0}>
            <Text style={{ color: c().label2, fontSize: 13.5, lineHeight: 18 }}>
              {props.subtitle ?? ""}
            </Text>
          </If>
        </View>

        <If when={(props.detail ?? "").length > 0}>
          <Text
            class="truncate"
            style={{ color: c().label2, fontSize: 15, lineHeight: 20, maxWidth: "46%", flexShrink: 1 }}
          >
            {props.detail ?? ""}
          </Text>
        </If>

        {props.trailing ?? null}

        <If when={acc() === "drillIn"}>
          <Icon name="chevR" size={14} strokeWidth={2.2} color={c().label3} />
        </If>
        <If when={isDisclosure()}>
          <View testID={props.testID ? `${props.testID}-chevron` : undefined} style={disclosure.style()}>
            <Icon name="chevR" size={14} strokeWidth={2.2} color={c().accent} />
          </View>
        </If>
        <If when={acc() === "checkmark"}>
          <Icon name="check" size={16} strokeWidth={2.2} color={c().accent} />
        </If>
        <If when={acc() === "info"}>
          <Icon name="info" size={18} color={c().accent} />
        </If>
      </View>
    </View>
  );
}

export interface Ios27ListButtonProps {
  readonly label: string;
  readonly role?: "default" | "destructive";
  readonly disabled?: boolean;
  readonly last?: boolean;
  readonly centered?: boolean;
  readonly testID?: string;
  readonly onPress: () => void;
}

/** 列表内操作行（Sketch `Lists/Buttons`: 52pt，Default / Destructive / Disabled）。 */
export function IosListButton(props: Ios27ListButtonProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const disabled = () => props.disabled === true;
  const fg = () => (disabled() ? c().label3 : props.role === "destructive" ? c().dangerText : c().accentText);
  const rowPress = () => pressStyle("row");
  return (
    <View
      testID={props.testID}
      role="button"
      disabled={disabled()}
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: disabled() }}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : props.onPress}
      class={props.centered === true ? "flex-row items-center justify-center" : "flex-row items-center"}
      style={{
        minHeight: IOS27_METRICS.listRowH, paddingLeft: IOS27_METRICS.listInsetX, paddingRight: IOS27_METRICS.listInsetX,
        borderBottomWidth: props.last === true ? 0 : 0.5, borderBottomColor: k().separators.nonOpaque,
        ...rowPress().transitionStyle,
      }}
      hoverStyle={disabled() ? undefined : { backgroundColor: c().fill2 }}
      activeStyle={disabled() ? undefined : { ...rowPress().activeStyle, backgroundColor: c().fill3 }}
    >
      <Text style={{ color: fg(), fontSize: 17, lineHeight: 22, fontWeight: "400" }}>{props.label}</Text>
    </View>
  );
}
