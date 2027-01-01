// Apple 跨端菜单的行与快捷操作：iOS 27（42/60pt 行）与 macOS 27（24pt 行、
// #0069f9 悬停蓝底白字、r=8 高亮）两套密度共用同一份渲染逻辑。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "../../components/Icon";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import type { Ios27MenuDensity, Ios27MenuItem, Ios27MenuQuickAction } from "./Menu";

export function IosMenuQuickActionRow(props: {
  readonly act: Ios27MenuQuickAction;
  readonly density: Ios27MenuDensity;
}): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const desktop = () => props.density === "desktop";
  const phone = () => props.density === "phone";
  const act = () => props.act;
  const fg = () =>
    act().disabled
      ? c().label3
      : act().role === "destructive"
        ? desktop()
          ? m().system.red
          : c().dangerText
        : desktop()
          ? m().labels.primary
          : c().label1;
  return (
    <View
      role="button"
      disabled={act().disabled === true}
      accessibilityLabel={act().label}
      accessibilityState={{ disabled: act().disabled === true }}
      focusVisibleStyle={focusRing()}
      onPress={act().disabled === true ? undefined : act().onPress}
      class="flex-col items-center justify-center"
      style={{
        flexGrow: 1,
        flexBasis: 0,
        height: phone()
          ? IOS27_METRICS.menuQuickActionPhoneH
          : IOS27_METRICS.menuQuickActionPadH,
        gap: 4,
        borderRadius: desktop() ? 8 : 18,
        opacity: act().disabled === true ? 0.5 : 1,
        ...pressStyle("button").transitionStyle,
      }}
      hoverStyle={
        act().disabled
          ? undefined
          : { backgroundColor: desktop() ? m().materials.menuHoverBg : c().iosSel }
      }
      activeStyle={act().disabled ? undefined : pressStyle("button").activeStyle}
    >
      <Icon name={act().icon} size={desktop() ? 16 : 18} color={fg()} />
      <Text
        class="truncate"
        style={{
          color: fg(),
          fontSize: desktop() ? 11.5 : 12,
          lineHeight: 14,
          fontWeight: "500",
        }}
      >
        {act().label}
      </Text>
    </View>
  );
}

export function IosMenuItemRow(props: {
  readonly item: Ios27MenuItem;
  readonly density: Ios27MenuDensity;
  readonly hasSelectable: boolean;
  readonly hovered: boolean;
  readonly onHover: (id: string | null) => void;
}): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const m = () => macos27();
  const desktop = () => props.density === "desktop";
  const phone = () => props.density === "phone";
  const item = () => props.item;
  const hovered = () =>
    desktop() && props.hovered && item().disabled !== true;
  const hasSub = () => (item().subtitle ?? "").length > 0;
  const rowH = () => {
    if (desktop()) return hasSub() ? 40 : MACOS27_METRICS.menuRowRegularH;
    return phone()
      ? hasSub()
        ? IOS27_METRICS.menuPhoneSubRowH
        : IOS27_METRICS.menuPhoneRowH
      : hasSub()
        ? IOS27_METRICS.menuPadSubRowH
        : IOS27_METRICS.menuPadRowH;
  };
  const fg = () => {
    if (hovered()) return "#ffffff";
    if (item().disabled === true) return desktop() ? m().labels.tertiary : c().label3;
    if (item().role === "destructive") return desktop() ? m().system.red : c().dangerText;
    return desktop() ? m().labels.primary : c().label1;
  };
  const secondary = () => {
    if (hovered()) return "rgba(255,255,255,0.82)";
    if (item().disabled === true) return desktop() ? m().labels.tertiary : c().label3;
    return desktop() ? m().labels.secondary : c().label2;
  };
  const background = () => {
    if (hovered()) return m().materials.menuHoverBg;
    if (item().selected === true) return desktop() ? m().fills.selected : c().iosSel;
    return "transparent";
  };
  const trailingColor = () =>
    hovered() ? "#ffffff" : desktop() ? m().labels.secondary : c().label3;

  return (
    <View
      testID={item().testID}
      role="button"
      disabled={item().disabled === true}
      accessibilityLabel={item().accessibilityLabel ?? item().label}
      accessibilityState={{
        selected: item().selected === true,
        disabled: item().disabled === true,
      }}
      focusVisibleStyle={focusRing()}
      onPress={item().disabled === true ? undefined : item().onPress}
      onMouseEnter={
        desktop() && item().disabled !== true
          ? () => props.onHover(item().id)
          : undefined
      }
      onMouseLeave={desktop() ? () => props.onHover(null) : undefined}
      class="flex-row items-center"
      style={{
        minHeight: rowH(),
        gap: desktop() ? 8 : 10,
        paddingLeft: desktop() ? 10 : 12,
        paddingRight: desktop() ? 10 : 12,
        paddingTop: desktop() ? 0 : 6,
        paddingBottom: desktop() ? 0 : 6,
        borderRadius: desktop() ? MACOS27_METRICS.menuHoverRadius : 18,
        opacity: item().disabled === true ? 0.5 : 1,
        backgroundColor: background(),
        ...pressStyle("row").transitionStyle,
      }}
      hoverStyle={
        item().disabled || desktop() ? undefined : { backgroundColor: c().iosSel }
      }
      activeStyle={
        item().disabled
          ? undefined
          : desktop()
            ? { filter: "brightness(0.96)" }
            : pressStyle("row").activeStyle
      }
    >
      <If when={props.hasSelectable}>
        <View
          class="items-center justify-center"
          style={{ width: desktop() ? 12 : 14, flexShrink: 0 }}
        >
          {item().selected === true ? (
            <Icon
              name="check"
              size={desktop() ? 12 : 14}
              strokeWidth={2.2}
              color={fg()}
            />
          ) : null}
        </View>
      </If>

      <If when={item().icon !== undefined}>
        <View
          class="items-center justify-center"
          style={{ width: desktop() ? 18 : 22, flexShrink: 0 }}
        >
          <Icon
            name={item().icon!}
            size={desktop() ? 15 : phone() ? 19 : 17}
            color={fg()}
          />
        </View>
      </If>

      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: desktop() ? 1 : 2 }}>
        <Text
          class="truncate"
          style={{
            color: fg(),
            fontSize: desktop() ? 13 : phone() ? 17 : 15,
            lineHeight: desktop() ? 16 : 20,
            fontWeight: desktop() ? "500" : "400",
          }}
        >
          {item().label}
        </Text>
        <If when={hasSub()}>
          <Text
            class="truncate"
            style={{
              color: secondary(),
              fontSize: desktop() ? 11 : 13,
              lineHeight: desktop() ? 14 : 16,
            }}
          >
            {item().subtitle ?? ""}
          </Text>
        </If>
      </View>

      <If when={(item().shortcut ?? "").length > 0}>
        <Text
          style={{
            color: hovered() ? "rgba(255,255,255,0.86)" : desktop() ? m().labels.secondary : c().label3,
            fontSize: 13,
            lineHeight: 16,
            fontWeight: "500",
          }}
        >
          {item().shortcut ?? ""}
        </Text>
      </If>

      <If when={item().submenu === true}>
        <Icon
          name="chevR"
          size={desktop() ? 11 : 13}
          strokeWidth={2.2}
          color={trailingColor()}
        />
      </If>
    </View>
  );
}
