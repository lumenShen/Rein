// 工具栏：左侧动作 + 标题 + 右侧动作；桌面端只占主内容列，与左一栏/左二栏标题区等高。
// 「每视图显示哪些控件」由 ../toolbar 的纯规则决定，这里只负责把结果画出来。

import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { Icon } from "./Icon";
import { GlassSurface } from "./GlassSurface";
import { METRICS, focusRing, inputThemeColors, palette } from "../theme";
import type { Palette } from "../theme";
import type {
  ToolbarButtonView,
  ToolbarSearchView,
  ToolbarSegmentedView,
  ToolbarView,
} from "../view";

const BACK_LABEL_SPACE = 32;
const NARROW_TITLE_SIZE = 17;
const KEY_GAP = 8;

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
  readonly iconOnly?: boolean;
  readonly narrow: boolean;
  readonly onPress: (id: string) => void;
}) {
  const c = () => palette();
  const button = () => props.button();
  const pressed = () => button().pressed === true;
  const disabled = () => button().disabled === true;
  const variant = () => button().variant;

  // 主体色只用带强调色的圆键「借」一下色相：普通键保持中性玻璃，
  // 否则一串按钮会各带一点颜色，看起来像五种材质（见 glass.ts 的 tint 注释）。
  const accentTint = () => (variant() === "back" || variant() === "primary" ? c().iosAccent : null);

  const style = () => {
    if (props.narrow) {
      // 窄屏顶栏只有一种键尺寸：38pt 圆键（见 METRICS.narrowKey 的注释）。
      // 图标 17 + 左右各 10 的内边距 = 37 < 38，所以图标恰好落在标准圆的正中；
      // 带文案的返回胶囊同高（38），整行只有一个高度，标题才不会被高低不齐的键顶歪。
      const surface = {
        height: METRICS.narrowKey,
        minWidth: METRICS.narrowKey,
        borderRadius: METRICS.narrowKeyRadius,
        gap: 3,
        paddingLeft: 10,
        paddingRight: 10,
        color: c().label1,
      };
      if (variant() === "back") {
        if (props.iconOnly) return { ...surface, gap: 0, color: c().iosAccent };
        return {
          ...surface,
          maxWidth: METRICS.narrowKey + BACK_LABEL_SPACE,
          paddingLeft: 8,
          paddingRight: 12,
          color: c().iosAccent,
        };
      }
      if (variant() === "primary") {
        return { ...surface, color: disabled() ? c().label3 : c().iosAccent };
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
    if (pressed()) return { ...base, backgroundColor: c().accentSoft, color: c().accentText };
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
    <GlassSurface
      sharedBackdrop
      kind="key"
      enabled={props.narrow}
      pressed={pressed()}
      tint={accentTint()}
      testID={`tb-${button().id}`}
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
      focusVisibleStyle={focusRing()}
      hoverStyle={stateStyle()}
      activeStyle={stateStyle()}
    >
      {button().icon ? (
        <Icon
          name={button().icon!}
          size={props.narrow ? 17 : METRICS.tbIcon}
          color={iconColor()}
          strokeWidth={props.narrow && variant() === "back" ? 2.4 : 1.7}
        />
      ) : null}
      {button().label && (!props.narrow || (variant() === "back" && !props.iconOnly)) ? (
        <Text
          class={props.narrow ? "truncate" : ""}
          style={{
            minWidth: 0,
            flexShrink: props.narrow ? 1 : 0,
            color: iconColor(),
            fontSize: props.narrow ? 15 : METRICS.tbFont,
            fontWeight: props.narrow ? 500 : variant() === "primary" ? 500 : 400,
          }}
        >
          {button().label}
        </Text>
      ) : null}
    </GlassSurface>
  );
}

function ToolbarSegmented(props: {
  readonly seg: ToolbarSegmentedView;
  readonly narrow: boolean;
  readonly onPress: (id: string) => void;
}) {
  const c = () => palette();
  return (
    <GlassSurface
      sharedBackdrop
      kind="bar"
      enabled={props.narrow}
      class="flex-row items-center"
      accessibilityLabel={props.seg.ariaLabel}
      style={
        props.narrow
          ? {
              height: METRICS.narrowKey,
              padding: 3,
              borderRadius: METRICS.narrowKeyRadius,
              gap: 2,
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
                    height: 30,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderRadius: 15,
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
            focusVisibleStyle={focusRing()}
            hoverStyle={{ opacity: 0.85 }}
          >
            <Text
              style={{
                fontSize: props.narrow ? 13 : METRICS.tbFont,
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
    </GlassSurface>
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
    <GlassSurface
      sharedBackdrop
      kind="bar"
      enabled={props.narrow}
      class="flex-row items-center"
      style={
        props.narrow
          ? {
              height: METRICS.narrowKey,
              minWidth: METRICS.narrowKey,
              width: open() ? undefined : METRICS.narrowKey,
              flexGrow: open() ? 1 : 0,
              flexShrink: open() ? 1 : 0,
              justifyContent: open() ? "flex-start" : "center",
              gap: 6,
              paddingLeft: open() ? 12 : 0,
              paddingRight: open() ? 4 : 0,
              borderRadius: METRICS.narrowKeyRadius,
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
      <Icon name="search" size={props.narrow ? 17 : 13} color={props.narrow ? c().label1 : c().label2} />
      {props.narrow && !open() ? null : (
        <Input
          class="flex-1"
          style={{
            height: props.narrow ? 30 : METRICS.searchH,
            fontSize: props.narrow ? 15 : METRICS.tbFont,
            ...inputThemeColors(props.narrow ? "glass" : "solid", props.narrow),
            backgroundColor: "transparent",
          }}
          value={props.search.value}
          placeholder={props.search.placeholder}
          accessibilityLabel={props.search.placeholder}
          onChange={({ value }) => props.onChange(value)}
        />
      )}
      {open() ? (
        <View hitSlop={7}
          role="button"
          accessibilityLabel="关闭搜索"
          onPress={props.onClose}
          class="items-center justify-center"
          style={{ width: 30, height: 30, borderRadius: 15 }}
          focusVisibleStyle={focusRing()}
          hoverStyle={{ backgroundColor: c().iosSel }}
        >
          <Icon name="x" size={15} color={c().label1} />
        </View>
      ) : null}
    </GlassSurface>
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
  const centered = () => narrow() && !view().search?.open;
  // 两侧按按钮较多的一边等宽留位。返回胶囊可额外用两个字的宽度，
  // 但先给中间留出四字标题；空间不足时收起返回文案，保留箭头。
  const titleGap = () => props.availableWidth <= 340 ? 6 : 10;
  const keysWidth = (count: number) => count * METRICS.narrowKey + Math.max(0, count - 1) * KEY_GAP;
  const hideBackLabel = () => centered() &&
    keysWidth(view().lead.length) + BACK_LABEL_SPACE > (props.availableWidth - 4 * NARROW_TITLE_SIZE) / 2 - METRICS.gutterNarrow - titleGap();
  const sideWidth = () => {
    const { lead, tools } = view();
    const extra = lead.some((button) => button.variant === "back") && !hideBackLabel() ? BACK_LABEL_SPACE : 0;
    return Math.max(keysWidth(lead.length) + extra, keysWidth(tools.length));
  };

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
              gap: centered() ? titleGap() : 10,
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
      <View
        class="flex-row items-center"
        style={{
          width: centered() ? sideWidth() : undefined,
          flexShrink: centered() ? 0 : undefined,
          gap: narrow() ? KEY_GAP : 2,
          pointerEvents: "auto",
        }}
      >
        <Each of={view().lead}>
          {(button) => (
            <ToolbarButton button={button} narrow={narrow()} iconOnly={hideBackLabel()} onPress={props.onAction} />
          )}
        </Each>
        {view().leadSegments ? (
          <ToolbarSegmented seg={view().leadSegments!} narrow={narrow()} onPress={props.onSegment} />
        ) : null}
      </View>

      <Text
        testID="shell-toolbar-title"
        class="truncate"
        style={{
          width: 0,
          flexGrow: 1,
          flexShrink: 1,
          minWidth: centered() ? 0 : 56,
          overflow: "hidden",
          textAlign: narrow() ? "center" : "left",
          fontSize: narrow() ? NARROW_TITLE_SIZE : 13,
          fontWeight: 600,
          color: c().label1,
        }}
      >
        {view().title}
      </Text>

      <View
        class="flex-row items-center"
        style={{
          width: centered() ? sideWidth() : undefined,
          justifyContent: centered() ? "flex-end" : "flex-start",
          gap: KEY_GAP,
          minWidth: 0,
          flexShrink: centered() ? 0 : 1,
          pointerEvents: "auto",
        }}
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
