// 工具栏：左侧动作 + 标题 + 右侧动作；桌面端只占主内容列，与左一栏/左二栏标题区等高。
// 「每视图显示哪些控件」由 ../toolbar 的纯规则决定，这里只负责把结果画出来。

import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { Icon } from "./Icon";
import { glass } from "../lib/glassRuntime";
import { METRICS, palette } from "../theme";
import type { Palette } from "../theme";
import type {
  ToolbarButtonView,
  ToolbarSearchView,
  ToolbarSegmentedView,
  ToolbarView,
} from "../view";

export interface ToolbarProps {
  readonly view: ToolbarView;
  /** 主内容列的可用宽度；偏窄时隐藏同步胶囊，把宽度让给标题 */
  readonly availableWidth: number;
  /** 窄窗口：悬浮导航键形态（玻璃材质圆键 / 胶囊） */
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly onSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
}

function ToolbarButton(props: {
  readonly button: () => ToolbarButtonView;
  readonly narrow: boolean;
  readonly onPress: (id: string) => void;
}) {
  const c = () => palette();
  const button = () => props.button();
  const pressed = () => button().pressed === true;
  const disabled = () => button().disabled === true;
  const variant = () => button().variant;

  const style = () => {
    if (props.narrow) {
      // 主体色只用问强调色的圆键「借」一下色相：普通键保持中性玻璃，
      // 否则一串按钮会各带一点颜色，看起来像五种材质（见 glass.ts 的 tint 注释）。
      const accentTint = () => (variant() === "back" || variant() === "primary" ? c().iosAccent : null);
      const surface = {
        ...glass("key", { pressed: pressed(), tint: accentTint() }),
        height: METRICS.navKey,
        minWidth: METRICS.navKey,
        borderRadius: METRICS.navKeyRadius,
        gap: 6,
        paddingLeft: 12,
        paddingRight: 12,
        color: c().label1,
      };
      if (variant() === "back") {
        return { ...surface, paddingLeft: 10, paddingRight: 16, gap: 3, color: c().iosAccent };
      }
      if (variant() === "primary") {
        return { ...surface, paddingLeft: 14, paddingRight: 14, color: disabled() ? c().label3 : c().iosAccent };
      }
      return surface;
    }
    const base = {
      height: METRICS.tbBtnH,
      minWidth: METRICS.tbBtnMinW,
      borderRadius: METRICS.radiusCtl,
      gap: 6,
      paddingLeft: 7,
      paddingRight: 7,
      color: c().label1,
    };
    if (variant() === "primary") {
      return {
        ...base,
        paddingLeft: 10,
        paddingRight: 10,
        backgroundColor: c().accent,
        color: c().accentContrast,
      };
    }
    if (pressed()) return { ...base, backgroundColor: c().accentSoft, color: c().accent };
    return base;
  };

  const stateStyle = () => {
    if (props.narrow) return { backgroundColor: c().iosSel };
    if (variant() === "primary") return { filter: "brightness(0.88)" };
    return { backgroundColor: pressed() ? c().accentSoft : c().fill3 };
  };

  const iconColor = () => {
    if (props.narrow) {
      if (variant() === "back" || variant() === "primary") {
        return disabled() ? c().label3 : c().iosAccent;
      }
      return c().label1;
    }
    if (variant() === "primary") return c().accentContrast;
    return pressed() ? c().accent : c().label1;
  };

  return (
    <View
      role="button"
      accessibilityLabel={button().ariaLabel ?? button().label}
      accessibilityState={{ pressed: pressed(), disabled: disabled() }}
      tooltip={button().title}
      disabled={disabled()}
      onPress={() => props.onPress(button().id)}
      class="flex-row items-center justify-center"
      style={{
        ...style(),
        flexShrink: 0,
        opacity: disabled() && !(props.narrow && variant() === "primary") ? 0.4 : 1,
      }}
      hoverStyle={stateStyle()}
      activeStyle={stateStyle()}
    >
      {button().icon ? (
        <Icon
          name={button().icon!}
          size={props.narrow ? 19 : METRICS.tbIcon}
          color={iconColor()}
          strokeWidth={props.narrow && variant() === "back" ? 2.4 : 1.7}
        />
      ) : null}
      {button().label && (!props.narrow || variant() === "back") ? (
        <Text
          style={{
            color: iconColor(),
            fontSize: props.narrow ? 15 : METRICS.tbFont,
            fontWeight: props.narrow ? 500 : variant() === "primary" ? 500 : 400,
          }}
        >
          {button().label}
        </Text>
      ) : null}
    </View>
  );
}

function ToolbarSegmented(props: {
  readonly seg: ToolbarSegmentedView;
  readonly narrow: boolean;
  readonly onPress: (id: string) => void;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-center"
      accessibilityLabel={props.seg.ariaLabel}
      style={
        props.narrow
          ? {
              height: METRICS.navKey,
              padding: 4,
              borderRadius: METRICS.navKeyRadius,
              gap: 2,
              ...glass("bar"),
            }
          : {
              padding: METRICS.segPad,
              borderRadius: METRICS.segRadius,
              gap: 2,
              flexShrink: 0,
              backgroundColor: c().fill3,
            }
      }
    >
      <Each of={props.seg.items}>
        {(item) => (
          <View
            role="button"
            accessibilityState={{ pressed: item().pressed === true, disabled: item().disabled === true }}
            tooltip={item().title}
            disabled={item().disabled === true}
            onPress={() => props.onPress(item().id)}
            class="items-center justify-center"
            style={
              props.narrow
                ? {
                    height: 40,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: 20,
                    backgroundColor: item().pressed ? c().iosSel : "transparent",
                  }
                : {
                    height: METRICS.segBtnH,
                    paddingLeft: 10,
                    paddingRight: 10,
                    borderRadius: METRICS.segBtnRadius,
                    backgroundColor: item().pressed ? c().ctlBg : "transparent",
                    ...(item().pressed ? { boxShadow: c().ctlShadow } : {}),
                  }
            }
            hoverStyle={{ opacity: 0.85 }}
          >
            <Text
              style={{
                fontSize: props.narrow ? 14 : METRICS.tbFont,
                fontWeight: item().pressed ? (props.narrow ? 600 : 500) : 400,
                color: item().disabled
                  ? c().label3
                  : props.narrow || item().pressed
                    ? c().label1
                    : c().label2,
              }}
            >
              {item().label}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}

function ToolbarSearch(props: {
  readonly search: ToolbarSearchView;
  readonly narrow: boolean;
  readonly onChange: (value: string) => void;
  readonly onClose: () => void;
}) {
  const c = () => palette();
  const open = () => props.search.open === true;
  return (
    <View
      class="flex-row items-center"
      style={
        props.narrow
          ? {
              height: METRICS.navKey,
              minWidth: METRICS.navKey,
              width: open() ? undefined : METRICS.navKey,
              flexGrow: open() ? 1 : 0,
              flexShrink: open() ? 1 : 0,
              justifyContent: open() ? "flex-start" : "center",
              gap: 8,
              paddingLeft: open() ? 14 : 0,
              paddingRight: open() ? 6 : 0,
              borderRadius: METRICS.navKeyRadius,
              ...glass("bar"),
            }
          : {
              height: METRICS.searchH,
              minWidth: 76,
              width: 150,
              flexShrink: 1,
              overflow: "hidden",
              gap: 6,
              paddingLeft: 8,
              paddingRight: 8,
              borderRadius: METRICS.searchRadius,
              backgroundColor: c().fill3,
            }
      }
    >
      <Icon name="search" size={props.narrow ? 19 : 13} color={props.narrow ? c().label1 : c().label2} />
      {props.narrow && !open() ? null : (
        <Input
          class="flex-1"
          style={{
            height: props.narrow ? 44 : METRICS.searchH,
            fontSize: props.narrow ? 15 : METRICS.tbFont,
            color: c().label1,
            backgroundColor: "transparent",
          }}
          value={props.search.value}
          placeholder={props.search.placeholder}
          accessibilityLabel={props.search.placeholder}
          onChange={({ value }) => props.onChange(value)}
        />
      )}
      {open() ? (
        <View
          role="button"
          accessibilityLabel="关闭搜索"
          onPress={props.onClose}
          class="items-center justify-center"
          style={{ width: 36, height: 36, borderRadius: 18 }}
          hoverStyle={{ backgroundColor: c().iosSel }}
        >
          <Icon name="x" size={17} color={c().label1} />
        </View>
      ) : null}
    </View>
  );
}

function pillColors(c: Palette, state: string): { bg: string; fg: string; dot: string } {
  // 本机模式是**正常状态**：用中性色，不用警示色（那里没有故障，只是还没连服务器）。
  if (state === "local") return { bg: c.fill3, fg: c.label2, dot: c.label3 };
  if (state === "offline") return { bg: c.warningSoft, fg: c.warning, dot: c.warning };
  if (state === "syncing") return { bg: c.accentSoft, fg: c.accent, dot: c.accent };
  return { bg: c.fill3, fg: c.label2, dot: c.success };
}

function Pill(props: { readonly label: string; readonly state: string }) {
  const c = () => palette();
  const tone = () => pillColors(c(), props.state);
  return (
    <View
      class="flex-row items-center"
      style={{
        height: 22,
        flexShrink: 0,
        gap: 6,
        paddingLeft: 9,
        paddingRight: 9,
        borderRadius: 11,
        backgroundColor: tone().bg,
      }}
    >
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone().dot }} />
      <Text style={{ color: tone().fg, fontSize: 11 }}>{props.label}</Text>
    </View>
  );
}

/** 工具栏：桌面端固定 52px；窄窗口变成浮在内容之上的导航键行。 */
export function Toolbar(props: ToolbarProps) {
  const c = () => palette();
  const view = () => props.view;
  const narrow = () => props.narrow;

  return (
    <View
      testID="shell-toolbar"
      class="flex-row items-center"
      style={
        narrow()
          ? {
              position: "absolute",
              left: 0,
              right: 0,
              // 相对**页面区**定位：页面区顶部已经让出系统状态栏，
              // 这里再加一次状态栏高度，就是状态栏下面空出一整条的那种空白。
              top: 0,
              zIndex: 5,
              gap: 10,
              // 对齐线：悬浮导航键行与页面卡片 / Tab Bar 同一条竖线。
              paddingLeft: METRICS.gutterNarrow,
              paddingRight: METRICS.gutterNarrow,
              paddingTop: 8,
              pointerEvents: "none",
            }
          : {
              width: "100%",
              height: METRICS.headH,
              gap: 8,
              paddingLeft: 12,
              paddingRight: 12 + titleBar().right,
              borderBottomWidth: 1,
              borderBottomColor: c().separator,
              boxSizing: "border-box",
            }
      }
    >
      <View class="flex-row items-center" style={{ gap: narrow() ? 8 : 2, pointerEvents: "auto" }}>
        <Each of={view().lead}>
          {(button) => (
            <ToolbarButton button={button} narrow={narrow()} onPress={props.onAction} />
          )}
        </Each>
        {view().leadSegments ? (
          <ToolbarSegmented seg={view().leadSegments!} narrow={narrow()} onPress={props.onSegment} />
        ) : null}
      </View>

      <Text
        class="truncate"
        style={{
          width: 0,
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 56,
          overflow: "hidden",
          textAlign: narrow() ? "center" : "left",
          fontSize: narrow() ? 17 : 13,
          fontWeight: 600,
          color: c().label1,
        }}
      >
        {view().title}
      </Text>

      <View
        class="flex-row items-center"
        style={{ gap: 8, minWidth: 0, flexShrink: 1, pointerEvents: "auto" }}
      >
        {!narrow() && props.availableWidth >= 720 && view().sync ? (
          <Pill label={view().sync!.label} state={view().sync!.state} />
        ) : null}
        {!narrow() && props.availableWidth >= 720 && view().pills ? (
          <Each of={view().pills}>{(pill) => <Pill label={pill().label} state="online" />}</Each>
        ) : null}
        {view().toolSegments ? (
          <ToolbarSegmented seg={view().toolSegments!} narrow={narrow()} onPress={props.onSegment} />
        ) : null}
        {view().search ? (
          <ToolbarSearch
            search={view().search!}
            narrow={narrow()}
            onChange={props.onSearchChange}
            onClose={() => props.onAction("closeSearch")}
          />
        ) : null}
        <Each of={view().tools}>
          {(button) => <ToolbarButton button={button} narrow={narrow()} onPress={props.onAction} />}
        </Each>
      </View>
    </View>
  );
}
