// 底部标签栏：Apple iOS 27 悬浮液态玻璃（主胶囊 62pt + 独立常驻圆键 62×62），只在窄窗口出现。
// 1:1 对照 `Apple iOS 27 UI Kit.sketch` · `Tab Bars`：
// - 主胶囊内边距 4pt、内槽高 54pt（r=27 选中胶囊底 `fills.secondary`）；
// - 激活页签图标与文字均走系统蓝 `iosAccent`（浅 #0088ff / 深 #0091ff），未激活走 `glassPrimary`；
// - 10pt Semibold（-0.1 字距）紧凑标签 + 20pt 光学图标；容量规则由 ../nav 的 splitTabs 决定。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { Icon } from "./Icon";
import { splitTabs, overflowCurrent } from "../nav";
import type { ShellNavItem } from "../nav";
import { GlassSurface } from "./GlassSurface";
import { PillTrack } from "./PillTrack";
import { METRICS, focusRing, palette } from "../theme";
import { homeBarSlot } from "../lib/systemBars";
import { IosMenu, ios27 } from "../ui/ios27";
import type { TabBarView } from "../view";

export interface TabBarProps {
  readonly view: TabBarView;
  readonly moreOpen: boolean;
  readonly onNavigate: (id: string) => void;
  readonly onToggleMore: () => void;
  /** 壳挂在 presence 层上的进出场样式（只写 opacity / transform / transformOrigin 等）。 */
  readonly style?: ViewStyle;
  /** 退场期间禁用底栏上的所有点击（与 presence.closing 同步）。 */
  readonly disabled?: boolean;
}

export interface MorePanelProps {
  readonly items: readonly ShellNavItem[];
  readonly activeId: string;
  readonly open: boolean;
  /** 面板右边缘到窗口右边缘的距离：与「更多」键右边缘对齐 */
  readonly rightInset: number;
  readonly onNavigate: (id: string) => void;
  readonly onClose: () => void;
}

function TabKey(props: {
  readonly item: () => ShellNavItem;
  readonly current: () => boolean;
  readonly dots?: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const k = () => ios27();
  const fg = () => (props.current() ? c().iosAccent : k().labels.glassPrimary);

  return (
    <View
      role="button"
      accessibilityLabel={props.item().label}
      accessibilityState={{ selected: props.current() }}
      onPress={props.onPress}
      class="flex-col items-center justify-center"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
        height: METRICS.tabH,
        gap: 2,
        borderRadius: METRICS.tabRadius,
        backgroundColor: "transparent",
      }}
      focusVisibleStyle={focusRing()}
      activeStyle={{ transform: [{ scale: 0.94 }] }}
    >
      <Icon
        name={props.dots ? "more" : props.item().icon}
        size={METRICS.tabIcon}
        color={fg()}
        strokeWidth={props.dots ? 2.6 : props.current() ? 2.1 : 1.75}
      />
      <Text
        style={{
          color: fg(),
          fontSize: METRICS.tabFont,
          lineHeight: 12,
          fontWeight: "600",
          letterSpacing: -0.1,
        }}
      >
        {props.dots ? "更多" : props.item().shortLabel}
      </Text>
    </View>
  );
}

export function TabBar(props: TabBarProps) {
  const c = () => palette();
  const k = () => ios27();
  const split = () => splitTabs(props.view.items);
  const overflowActive = () => overflowCurrent(split().overflow, props.view.activeId);
  const homeActive = () => props.view.homeActive === true;

  return (
    <View
      testID="tabbar"
      class="flex-row items-center"
      disabled={props.disabled}
      style={[
        {
          position: "absolute",
          left: 0,
          right: 0,
          // 让出手势条 / 导航栏：玻璃条压在系统横条上既难看也不好按。
          bottom: homeBarSlot(),
          zIndex: 6,
          gap: METRICS.tabGap,
          paddingLeft: METRICS.tabMarginX,
          paddingRight: METRICS.tabMarginX,
          paddingTop: 8,
          paddingBottom: 10,
          pointerEvents: "none",
        },
        props.style,
      ]}
    >
      {/* 主胶囊：4pt 精确内边距 + 54pt 内槽（r=27），严格对齐 Sketch `Horizontal/Tabs` 62pt 高度。 */}
      <PillTrack
        testID="tabbar-main"
        variant="glass"
        sharedBackdrop
        padding={4}
        borderRadius={METRICS.tabMainRadius}
        items={
          split().overflow.length > 0
            ? [
                ...split().direct,
                overflowActive() ?? {
                  id: "more",
                  label: "更多",
                  shortLabel: "更多",
                  icon: "grid" as const,
                },
              ]
            : split().direct
        }
        activeId={
          overflowActive() !== undefined
            ? overflowActive()!.id
            : props.moreOpen
              ? "more"
              : props.view.activeId
        }
        onSelect={(id) => {
          if (id === "more" || overflowActive()?.id === id) {
            props.onToggleMore();
          } else {
            props.onNavigate(id);
          }
        }}
        style={{
          height: METRICS.tabMainH,
        }}
        renderItem={(item, active) => (
          <TabKey
            item={item}
            current={active}
            dots={item().id === "more"}
            onPress={() => {
              if (item().id === "more" || overflowActive()?.id === item().id) {
                props.onToggleMore();
              } else {
                props.onNavigate(item().id);
              }
            }}
          />
        )}
      />

      {/* 常驻独立圆键：主页（62×62 液态玻璃圆键，着色透明度 0.44 与左侧主胶囊完全一致）。 */}
      <GlassSurface
        sharedBackdrop
        emitLight
        lightIntensity={0.9}
        lightRimRadius={180}
        testID="tabbar-home"
        kind="key"
        tintAlpha={0.44}
        pressed={false}
        activeStyle={{ transform: [{ scale: 0.92 }] }}
        style={{
          width: METRICS.tabKey,
          height: METRICS.tabKey,
          borderRadius: METRICS.tabKey / 2,
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "auto",
        }}
        role="button"
        accessibilityLabel={props.view.homeLabel}
        accessibilityState={{ selected: homeActive() }}
        focusVisibleStyle={focusRing()}
        onPress={() => props.onNavigate("home")}
      >
        <If when={homeActive()}>
          <View
            style={{
              position: "absolute",
              left: 4,
              top: 4,
              width: METRICS.tabH,
              height: METRICS.tabH,
              borderRadius: METRICS.tabRadius,
              backgroundColor: k().fills.secondary,
              pointerEvents: "none",
            }}
          />
        </If>
        <Icon
          name="home"
          size={22}
          strokeWidth={homeActive() ? 2.1 : 1.75}
          color={homeActive() ? c().iosAccent : k().labels.glassPrimary}
        />
      </GlassSurface>
    </View>
  );
}

/**
 * 收纳面板：统一委托至 Apple iOS 27 `IosMenu`（r=32 液态玻璃浮层菜单），
 * 层级抬至 zIndex 12（高于底栏与常驻输入条），右边缘对齐「更多」键、底边贴 Tab Bar 上沿 + 8pt。
 */
export function MorePanel(props: MorePanelProps) {
  const overflow = () => splitTabs(props.items).overflow;
  return (
    <IosMenu
      testID="tabbar-more-menu"
      open={props.open}
      density="phone"
      anchor="bottom-right"
      zIndex={12}
      width={METRICS.moreW}
      anchorStyle={{
        right: props.rightInset,
        bottom: METRICS.tabBarH + homeBarSlot() + 8,
      }}
      onClose={props.onClose}
      sections={[
        {
          items: overflow().map((item) => ({
            id: item.id,
            label: item.label,
            icon: item.icon,
            selected: props.activeId === item.id,
            onPress: () => props.onNavigate(item.id),
          })),
        },
      ]}
    />
  );
}
