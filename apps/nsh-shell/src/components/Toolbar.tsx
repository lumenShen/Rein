// 工具栏：桌面端保持 macOS 27 52pt 顶栏（左侧动作 + 标题 + 右侧动作）；
// 窄窗口委托至 `src/shell/mobile/MobileNavBar.tsx`（iOS 27 44pt 液态玻璃顶栏与大标题滚缩）。
// 「每视图显示哪些控件」由 ../toolbar 的纯规则决定，这里只负责把结果画出来。

import { Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { Icon } from "./Icon";
import { METRICS, focusRing, palette } from "../theme";
import type { Palette } from "../theme";
import { pressStyle } from "../lib/componentMotionRuntime";
import { measureMotionRect } from "../lib/containerMotionRuntime";
import type { MotionRect } from "../ui/containerMotionTokens";
import { IosBadge, IosSearchField, IosSegmentedControl } from "../ui/ios27";
import { MACOS27_CONTROL_SIZES } from "../ui/macos27/metrics.ts";
import { MobileNavBar } from "../shell/mobile/MobileNavBar";
import type {
  ToolbarButtonView,
  ToolbarSearchView,
  ToolbarSegmentedView,
  ToolbarView,
} from "../view";

const KEY_GAP = 8;

export interface ToolbarProps {
  readonly view: ToolbarView;
  /** 主内容列的可用宽度；偏窄时隐藏同步胶囊，把宽度让给标题 */
  readonly availableWidth: number;
  /** 窄窗口：委托至 iOS 27 悬浮液态玻璃导航栏 */
  readonly narrow: boolean;
  /** 窄屏大标题模式下行内居中标题的渐显透明度（0..1） */
  readonly inlineTitleOpacity?: number;
  readonly onAction: (id: string, origin?: MotionRect | null) => void;
  readonly onSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
}

function DesktopToolbarButton(props: {
  readonly button: () => ToolbarButtonView;
  readonly onPress: (id: string, origin?: MotionRect | null) => void;
}) {
  const c = () => palette();
  let buttonRef: ViewRef | undefined;
  const handlePress = (): void => {
    const id = button().id;
    const node = buttonRef;
    if (node === undefined) {
      props.onPress(id);
      return;
    }
    void measureMotionRect(node).then(
      (origin) => props.onPress(id, origin),
      () => props.onPress(id),
    );
  };
  const button = () => props.button();
  const pressed = () => button().pressed === true;
  const disabled = () => button().disabled === true;
  const variant = () => button().variant;

  const press = () => pressStyle("icon");

  const style = () => {
    const base = {
      height: METRICS.tbBtnH,
      minWidth: METRICS.tbBtnMinW,
      borderRadius: MACOS27_CONTROL_SIZES.regular.buttonRadius,
      gap: 6,
      paddingLeft: 7,
      paddingRight: 7,
      color: c().label1,
      ...press().transitionStyle,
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
    if (variant() === "primary") return { filter: "brightness(0.88)" };
    return { backgroundColor: pressed() ? c().accentSoft : c().fill3 };
  };

  const iconColor = () => {
    if (variant() === "primary") return c().accentContrast;
    return pressed() ? c().accent : c().label1;
  };

  return (
    <View
      ref={(node: ViewRef | null) => {
        buttonRef = node ?? undefined;
      }}
      testID={button().testID ?? `tb-${button().id}`}
      role="button"
      accessibilityLabel={button().ariaLabel ?? button().label}
      accessibilityState={{ pressed: pressed(), disabled: disabled() }}
      tooltip={button().title}
      disabled={disabled()}
      onPress={handlePress}
      class="flex-row items-center justify-center"
      style={{
        ...style(),
        flexShrink: 0,
        opacity: disabled() ? 0.4 : 1,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={disabled() ? undefined : stateStyle()}
      activeStyle={disabled() ? undefined : { ...stateStyle(), ...press().activeStyle }}
    >
      {button().icon ? (
        <Icon name={button().icon!} size={METRICS.tbIcon} color={iconColor()} strokeWidth={1.7} />
      ) : null}
      {button().label ? (
        <Text
          style={{
            minWidth: 0,
            flexShrink: 0,
            color: iconColor(),
            fontSize: METRICS.tbFont,
            fontWeight: variant() === "primary" ? 500 : 400,
          }}
        >
          {button().label}
        </Text>
      ) : null}
    </View>
  );
}

function DesktopToolbarSegmented(props: {
  readonly seg: ToolbarSegmentedView;
  readonly onPress: (id: string) => void;
}) {
  const activeId = () =>
    props.seg.items.find((it) => it.pressed === true)?.id ?? props.seg.items[0]?.id ?? "";
  return (
    <IosSegmentedControl
      size="small"
      variant="surface"
      accessibilityLabel={props.seg.ariaLabel}
      items={props.seg.items.map((it) => ({
        id: it.id,
        label: it.label,
        disabled: it.disabled,
      }))}
      activeId={activeId()}
      onChange={props.onPress}
      style={{ flexShrink: 0 }}
    />
  );
}

function DesktopToolbarSearch(props: {
  readonly search: ToolbarSearchView;
  readonly onChange: (value: string) => void;
}) {
  return (
    <IosSearchField
      variant="filled"
      height={METRICS.searchH}
      value={props.search.value}
      placeholder={props.search.placeholder}
      accessibilityLabel={props.search.placeholder}
      onChange={props.onChange}
      style={{ minWidth: 76, width: 150, flexShrink: 1 }}
    />
  );
}

function pillDot(c: Palette, state: string): string {
  if (state === "local") return c.label3;
  if (state === "offline") return c.warning;
  if (state === "syncing") return c.accent;
  return c.success;
}

function pillTone(state: string): "neutral" | "warning" | "accent" {
  if (state === "offline") return "warning";
  if (state === "syncing") return "accent";
  return "neutral";
}

function Pill(props: { readonly label: string; readonly state: string }) {
  const c = () => palette();
  return (
    <IosBadge
      label={props.label}
      variant="soft"
      size="compact"
      tone={pillTone(props.state)}
      dotColor={pillDot(c(), props.state)}
      style={{ height: 22 }}
    />
  );
}

/** 工具栏：桌面端固定 52px；窄窗口委托至 iOS 27 `MobileNavBar`。 */
export function Toolbar(props: ToolbarProps) {
  const c = () => palette();
  const view = () => props.view;

  return (
    <If
      when={!props.narrow}
      else={
        <MobileNavBar
          view={props.view}
          availableWidth={props.availableWidth}
          inlineTitleOpacity={props.inlineTitleOpacity}
          onAction={props.onAction}
          onSearchChange={props.onSearchChange}
        />
      }
    >
      <View
        testID="shell-toolbar"
        class="flex-row items-center"
        style={{
          width: "100%",
          height: METRICS.headH,
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12 + titleBar().right,
          borderBottomWidth: 1,
          borderBottomColor: c().separator,
          boxSizing: "border-box",
        }}
      >
        <View class="flex-row items-center" style={{ gap: 2, pointerEvents: "auto" }}>
          <Each of={view().lead}>
            {(button) => <DesktopToolbarButton button={button} onPress={props.onAction} />}
          </Each>
          {view().leadSegments ? (
            <DesktopToolbarSegmented seg={view().leadSegments!} onPress={props.onSegment} />
          ) : null}
        </View>

        <Text
          testID="shell-toolbar-title"
          class="truncate"
          style={{
            width: 0,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 56,
            overflow: "hidden",
            textAlign: "left",
            fontSize: 13,
            fontWeight: 600,
            color: c().label1,
          }}
        >
          {view().title}
        </Text>

        <View
          class="flex-row items-center"
          style={{
            justifyContent: "flex-start",
            gap: KEY_GAP,
            minWidth: 0,
            flexShrink: 1,
            pointerEvents: "auto",
          }}
        >
          {props.availableWidth >= 720 && view().sync ? (
            <Pill label={view().sync!.label} state={view().sync!.state} />
          ) : null}
          {props.availableWidth >= 720 && view().pills ? (
            <Each of={view().pills}>{(pill) => <Pill label={pill().label} state="online" />}</Each>
          ) : null}
          {view().toolSegments ? (
            <DesktopToolbarSegmented seg={view().toolSegments!} onPress={props.onSegment} />
          ) : null}
          {view().search ? (
            <DesktopToolbarSearch search={view().search!} onChange={props.onSearchChange} />
          ) : null}
          <Each of={view().tools}>
            {(button) => <DesktopToolbarButton button={button} onPress={props.onAction} />}
          </Each>
        </View>
      </View>
    </If>
  );
}
