// 底部标签栏：iOS 27 悬浮式（主胶囊 + 独立搜索圆键），只在窄窗口出现。
// 容量规则由 ../nav 的 splitTabs 决定：主胶囊固定 5 槽，溢出项收进「更多」键。

import { Scroll, Text, View } from "nsh";
import { Icon } from "./Icon";
import { splitTabs, overflowCurrent } from "../nav";
import type { ShellNavItem } from "../nav";
import { METRICS, palette } from "../theme";
import { homeBarSlot } from "../lib/systemBars";
import type { TabBarView } from "../view";

export interface TabBarProps {
  readonly view: TabBarView;
  readonly moreOpen: boolean;
  /** AI 页自带历史搜索，壳隐藏通用搜索键 */
  readonly showSearchKey: boolean;
  readonly onNavigate: (id: string) => void;
  readonly onToggleMore: () => void;
  readonly onToggleSearch: () => void;
}

export interface MorePanelProps {
  readonly items: readonly ShellNavItem[];
  readonly activeId: string;
  readonly open: boolean;
  /** 常驻输入区的高度：面板底边落在输入框之上 8px */
  readonly dockHeight: number;
  /** 面板右边缘到窗口右边缘的距离：与「更多」键右边缘对齐 */
  readonly rightInset: number;
  readonly onNavigate: (id: string) => void;
  readonly onClose: () => void;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";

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
      <View
        class="flex-row items-center"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          height: METRICS.tabMainH,
          paddingLeft: 6,
          paddingRight: 6,
          paddingTop: 4,
          paddingBottom: 4,
          borderRadius: METRICS.tabMainRadius,
          backgroundColor: c().glassBg,
          boxShadow: c().glassShadow,
          backdropFilter: GLASS_BLUR,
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
            current={() => overflowActive() !== undefined}
            dots={overflowActive() === undefined}
            onPress={props.onToggleMore}
          />
        ) : null}
      </View>

      {props.showSearchKey ? (
        <View
          role="button"
          accessibilityLabel={props.view.searchKeyLabel}
          accessibilityState={{ pressed: props.view.searchKeyPressed === true }}
          onPress={props.onToggleSearch}
          class="items-center justify-center"
          style={{
            width: METRICS.tabKey,
            height: METRICS.tabKey,
            borderRadius: METRICS.tabKey / 2,
            backgroundColor: props.view.searchKeyPressed ? c().iosSel : c().glassBg,
            boxShadow: c().glassKeyShadow,
            backdropFilter: GLASS_BLUR,
            pointerEvents: "auto",
          }}
          hoverStyle={{ backgroundColor: c().iosSel }}
        >
          <Icon name="search" size={22} color={c().label1} />
        </View>
      ) : null}
    </View>
  );
}

/** 收纳面板：右边缘对齐「更多」键，底边落在常驻输入框之上 8px。 */
export function MorePanel(props: MorePanelProps) {
  const c = () => palette();
  const overflow = () => splitTabs(props.items).overflow;

  return (
    <If when={props.open}>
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
      <View
        class="flex-col"
        style={{
          position: "absolute",
          right: props.rightInset,
          bottom: METRICS.tabBarH + homeBarSlot() + props.dockHeight + 8,
          zIndex: 8,
          width: METRICS.moreW,
          maxHeight: "70%",
          padding: METRICS.morePad,
          boxSizing: "border-box",
          borderRadius: METRICS.moreRadius,
          backgroundColor: c().glassBg,
          boxShadow: c().glassKeyShadow,
          backdropFilter: "saturate(180%) blur(30px)",
        }}
      >
        <Scroll>
          <View class="flex-col" style={{ gap: 2 }}>
            <Each of={overflow()}>
              {(item) => (
                <View
                  role="button"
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
                  hoverStyle={{ backgroundColor: c().iosSel }}
                >
                  <Icon name={item().icon} size={METRICS.moreIcon} color={c().label1} />
                  <Text style={{ color: c().label1, fontSize: METRICS.moreFont }}>{item().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </View>
    </If>
  );
}
