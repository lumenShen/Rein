// 周期切换：上一段 / 下一段 / 视角分段 / 回到今天。
//
// 两种形态：
//   - inline（缺省）：桌面内容列偏窄时放在页面顶部，替工具栏分段承担视角切换。
//   - floating：窄屏放在底部 Tab Bar 之上的一行。视角切换是日程页最高频的操作，
//     放顶部拇指够不到；放到底部后页面顶部只留标题与新建。
//
// 视角列表由调用方传入：日程是「日周月四象限浏览」，健身历史统计是「日周月年总」。
// 同一个组件、同一套材质，避免两页各写一个长得像但不一致的切换条。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { GlassSurface } from "../../components/GlassSurface";
import { focusRing, palette } from "../../theme";
import type { AgendaScale } from "./types";

export interface PeriodSwitchItem<T extends string> {
  readonly id: T;
  readonly label: string;
}

export interface PeriodSwitchProps<T extends string = AgendaScale> {
  readonly view: T;
  readonly onViewChange: (view: T) => void;
  /** 视角分段。至少两项；顺序即显示顺序。 */
  readonly items: readonly PeriodSwitchItem<T>[];
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onToday: () => void;
  /** floating = 底部悬浮玻璃条；缺省是页面内联形态。 */
  readonly variant?: "inline" | "floating";
  /** 「总」这类没有前后可翻的视角：隐藏两个翻页键，而不是留一个点了没反应的按钮。 */
  readonly steppable?: boolean;
  /** 同上：总视图里没有「今天」可回（它不属于某一天）。 */
  readonly showToday?: boolean;
}

/** 日程页的五个视角。导出是为了让调用方不必再抄一份文案。 */
export const AGENDA_PERIOD_ITEMS: readonly PeriodSwitchItem<AgendaScale>[] = [
  { id: "day", label: "日" },
  { id: "week", label: "周" },
  { id: "month", label: "月" },
  { id: "quadrant", label: "四象限" },
  { id: "browse", label: "浏览" },
];

/**
 * 桌面的四个视角：浏览已经常驻左二栏，不再占工具栏与页内分段的一个位置。
 * 窄屏仍用五个（浏览是主内容区的一个视角）。
 */
export const AGENDA_DESKTOP_PERIOD_ITEMS: readonly PeriodSwitchItem<AgendaScale>[] =
  AGENDA_PERIOD_ITEMS.filter((item) => item.id !== "browse");

/** 两字以上的标签（四象限 / 浏览）在窄槽位里要小一号，否则挤掉相邻分段。 */
function labelSize(label: string, base: number): number {
  return label.length > 1 ? base - 1 : base;
}

function GlassKey(props: {
  readonly label?: string;
  readonly icon?: "chevL" | "chevR";
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <GlassSurface sharedBackdrop focusVisibleStyle={focusRing()}
      kind="key"
      role="button"
      accessibilityLabel={props.label ?? (props.icon === "chevL" ? "上一段" : "下一段")}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{
        height: 34,
        minWidth: 34,
        paddingLeft: props.label ? 8 : 0,
        paddingRight: props.label ? 8 : 0,
        borderRadius: 17,
      }}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      {props.icon ? (
        <Icon name={props.icon} size={15} color={c().label1} strokeWidth={1.8} />
      ) : (
        <Text style={{ color: c().label1, fontSize: 11, fontWeight: 500 }}>{props.label}</Text>
      )}
    </GlassSurface>
  );
}

/** 页面内联形态：四块并列（上一段 / 下一段 / 分段 / 今天）。 */
function InlineSwitch<T extends string>(props: PeriodSwitchProps<T>) {
  const c = () => palette();
  const steppable = () => props.steppable !== false;
  const showToday = () => props.showToday !== false;
  return (
    <View class="flex-row items-center" style={{ gap: 6 }}>
      {steppable() ? <GlassKey icon="chevL" onPress={props.onPrev} /> : null}
      {steppable() ? <GlassKey icon="chevR" onPress={props.onNext} /> : null}

      <View
        class="flex-row items-center"
        role="group"
        accessibilityLabel="周期视角"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          gap: 1,
          padding: 2,
          height: 34,
          borderRadius: 17,
          backgroundColor: c().fill3,
        }}
      >
        {props.items.map((item) => {
          const active = () => props.view === item.id;
          return (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={item.label}
              accessibilityState={{ pressed: active() }}
              onPress={() => props.onViewChange(item.id)}
              class="items-center justify-center"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                height: 30,
                borderRadius: 15,
                backgroundColor: active() ? c().ctlBg : "transparent",
                boxShadow: active() ? c().ctlShadow : undefined,
              }}
              hoverStyle={{ backgroundColor: active() ? c().ctlBg : c().fill4 }}
            >
              <Text
                style={{
                  color: active() ? c().label1 : c().label2,
                  fontSize: labelSize(item.label, 12),
                  fontWeight: active() ? 600 : 400,
                  numberOfLines: 1,
                }}
              >
                {item.label}
              </Text>
            </View>
          );
        })}
      </View>

      {showToday() ? <GlassKey label="今天" onPress={props.onToday} /> : null}
    </View>
  );
}

/** 悬浮形态里的圆形翻页键：并进主胶囊，不再单独占一块玻璃。 */
function RoundKey(props: {
  readonly icon: "chevL" | "chevR";
  readonly label: string;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View hitSlop={4} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 18 }}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      <Icon name={props.icon} size={16} color={c().label1} strokeWidth={1.9} />
    </View>
  );
}

/**
 * 底部悬浮形态：一颗主胶囊（上一段 + 五视角 + 下一段）+ 一颗「今天」键。
 *
 * 只有两块：四块并列在 390px 上会挤成碎片，也是「丑」的主要来源。
 * 材质与 Tab Bar 对齐（同一套玻璃底 + 落影），半径 22 与主胶囊同高。
 */
function FloatingSwitch<T extends string>(props: PeriodSwitchProps<T>) {
  const c = () => palette();
  const steppable = () => props.steppable !== false;
  const showToday = () => props.showToday !== false;
  return (
    <View class="flex-row items-center" style={{ gap: 8, pointerEvents: "auto" }}>
      <GlassSurface
        sharedBackdrop
        kind="bar"
        class="flex-row items-center"
        role="group"
        accessibilityLabel="周期视角"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          height: 44,
          padding: 4,
          gap: 2,
          borderRadius: 22,
        }}
      >
        {steppable() ? <RoundKey icon="chevL" label="上一段" onPress={props.onPrev} /> : null}

        {props.items.map((item) => {
          const active = () => props.view === item.id;
          return (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={item.label}
              accessibilityState={{ pressed: active() }}
              onPress={() => props.onViewChange(item.id)}
              class="items-center justify-center"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                height: 36,
                borderRadius: 18,
                // 选中态与 Tab Bar 的选中键同一套（iosSel + label1）：两条底栏挨着放，
                // 一个白药丸一个灰底会像两套控件；玻璃底上的白药丸还会糊成一片。
                backgroundColor: active() ? c().iosSel : "transparent",
              }}
              hoverStyle={{ backgroundColor: active() ? c().iosSel : c().fill4 }}
            >
              <Text
                style={{
                  color: active() ? c().label1 : c().label2,
                  fontSize: labelSize(item.label, 13),
                  fontWeight: active() ? 600 : 400,
                  numberOfLines: 1,
                }}
              >
                {item.label}
              </Text>
            </View>
          );
        })}

        {steppable() ? <RoundKey icon="chevR" label="下一段" onPress={props.onNext} /> : null}
      </GlassSurface>

      {showToday() ? (
        <GlassSurface sharedBackdrop focusVisibleStyle={focusRing()}
          kind="bar"
          role="button"
          accessibilityLabel="今天"
          onPress={props.onToday}
          class="items-center justify-center"
          style={{
            height: 44,
            flexShrink: 0,
            paddingLeft: 14,
            paddingRight: 14,
            borderRadius: 22,
          }}
          hoverStyle={{ backgroundColor: c().iosSel }}
        >
          <Text style={{ color: c().iosAccent, fontSize: 13, fontWeight: 600 }}>今天</Text>
        </GlassSurface>
      ) : null}
    </View>
  );
}

export function PeriodSwitch<T extends string>(props: PeriodSwitchProps<T>) {
  if (props.variant === "floating") return <FloatingSwitch {...props} />;
  return <InlineSwitch {...props} />;
}
