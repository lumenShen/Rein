// 底部标签栏：iOS 27 悬浮式（主胶囊 + 独立的常驻圆键），只在窄窗口出现。
// 容量规则由 ../nav 的 splitTabs 决定：主胶囊固定 5 槽，溢出项收进「更多」键。

import { Scroll, Text, View } from "nsh";
import { Icon } from "./Icon";
import { splitTabs, overflowCurrent } from "../nav";
import type { ShellNavItem } from "../nav";
import { GlassSurface } from "./GlassSurface";
import { createPresence } from "../lib/motionRuntime";
import { METRICS, focusRing, palette } from "../theme";
import { homeBarSlot } from "../lib/systemBars";
import type { TabBarView } from "../view";

export interface TabBarProps {
  readonly view: TabBarView;
  readonly moreOpen: boolean;
  readonly onNavigate: (id: string) => void;
  readonly onToggleMore: () => void;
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
        gap: 3,
        borderRadius: METRICS.tabRadius,
        backgroundColor: props.current() ? c().iosSel : "transparent",
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      <Icon
        name={props.dots ? "more" : props.item().icon}
        size={METRICS.tabIcon}
        color={c().label1}
        strokeWidth={props.dots ? 3 : 1.7}
      />
      <Text style={{ color: c().label1, fontSize: METRICS.tabFont }}>
        {props.dots ? "更多" : props.item().shortLabel}
      </Text>
    </View>
  );
}

export function TabBar(props: TabBarProps) {
  const c = () => palette();
  const split = () => splitTabs(props.view.items);
  const overflowActive = () => overflowCurrent(split().overflow, props.view.activeId);

  return (
    <View
      testID="tabbar"
      class="flex-row items-center"
      style={{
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
      }}
    >
      {/* 主胶囊用搜索胶囊材质（`glassPill.ts`）：恒定染色 + 1px 方向性高光 +
          深色不投外影。几何不变，仍是 `tabMainH=62 / tabMainRadius=31`。 */}
      <GlassSurface
        sharedBackdrop
        testID="tabbar-main"
        kind="pill"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          height: METRICS.tabMainH,
          paddingLeft: 6,
          paddingRight: 6,
          paddingTop: 4,
          paddingBottom: 4,
          borderRadius: METRICS.tabMainRadius,
          pointerEvents: "auto",
        }}
      >
        <Each of={split().direct}>
          {(item) => (
            <TabKey
              item={item}
              current={() => props.view.activeId === item().id}
              onPress={() => props.onNavigate(item().id)}
            />
          )}
        </Each>
        {split().overflow.length > 0 ? (
          <TabKey
            item={() =>
              overflowActive() ?? {
                id: "more",
                label: "更多",
                shortLabel: "更多",
                icon: "more",
              }
            }
            // 菜单开着时键本身也亮着：与参考里「被点的那一行保持高亮」一致，
            // 让人看得出这一层是从哪儿长出来的。
            current={() => overflowActive() !== undefined || props.moreOpen}
            dots={overflowActive() === undefined}
            onPress={props.onToggleMore}
          />
        ) : null}
      </GlassSurface>

      {/*
        常驻圆键：主页（占位）。
        与主胶囊并排、宽度恒定——它是底栏几何的一部分，不随页面显隐，
        否则每次切页主胶囊都会变宽，底栏看起来一直在动。
      */}
      <GlassSurface
        sharedBackdrop
        testID="tabbar-home"
        kind="key"
        pressed={props.view.homeActive === true}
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
        accessibilityState={{ selected: props.view.homeActive === true }}
        focusVisibleStyle={focusRing()}
        onPress={() => props.onNavigate("home")}
      >
        <Icon
          name="home"
          size={22}
          color={props.view.homeActive === true ? c().iosAccent : c().label1}
        />
      </GlassSurface>
    </View>
  );
}

/**
 * 收纳面板：右边缘对齐「更多」键，底边落在 Tab Bar 之上 8px。
 *
 * 以前底边跟着常驻输入框走（`dockHeight + 8`），菜单浮在输入框上方、离「更多」键
 * 整整 70pt：点完按钮菜单出现在离手指很远的地方。现在贴着 Tab Bar，菜单就从「更多」
 * 键上方长出来（缩放锚点是同一个角）——与设置页那种「菜单长在被点的这一行旁边」一致。
 */
export function MorePanel(props: MorePanelProps) {
  const c = () => palette();
  const overflow = () => splitTabs(props.items).overflow;
  // 从「更多」键那个角长出来（`menu` 层）：这是「点按钮唤出菜单」的标准形态。
  const presence = createPresence({ open: () => props.open, kind: "menu", anchor: "bottom-right" });

  return (
    <If when={presence.mounted()}>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 7,
        }}
        onPress={props.onClose}
      />
      <GlassSurface
        kind="sheet"
        class="flex-col"
        style={{
          position: "absolute",
          right: props.rightInset,
          // Tab Bar 自身的高度 + 底部让位，再留 8pt 缝：菜单紧贴「更多」键的上沿。
          bottom: METRICS.tabBarH + homeBarSlot() + 8,
          zIndex: 8,
          width: METRICS.moreW,
          maxHeight: "70%",
          padding: METRICS.morePad,
          boxSizing: "border-box",
          borderRadius: METRICS.moreRadius,
          ...presence.panelStyle(),
        }}
      >
        <Scroll>
          <View class="flex-col" style={{ gap: 2 }}>
            <Each of={overflow()}>
              {(item) => (
                <View
                  role="button"
                  accessibilityLabel={item().label}
                  accessibilityState={{ selected: props.activeId === item().id }}
                  onPress={() => props.onNavigate(item().id)}
                  class="flex-row items-center"
                  style={{
                    height: METRICS.moreRowH,
                    gap: 12,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: METRICS.moreRowRadius,
                    backgroundColor: props.activeId === item().id ? c().iosSel : "transparent",
                  }}
                  focusVisibleStyle={focusRing()}
                  hoverStyle={{ backgroundColor: c().iosSel }}
                >
                  <Icon name={item().icon} size={METRICS.moreIcon} color={c().label1} />
                  <Text style={{ color: c().label1, fontSize: METRICS.moreFont }}>{item().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </GlassSurface>
    </If>
  );
}
