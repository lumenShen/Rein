// 周期切换：上一段 / 下一段 / 日周月四象限浏览 / 回到今天。
//
// 两种形态：
//   - inline（缺省）：桌面内容列偏窄时放在页面顶部，替工具栏分段承担视角切换。
//   - floating：窄屏放在底部 Tab Bar 之上的一行。视角切换是日程页最高频的操作，
//     放顶部拇指够不到；放到底部后页面顶部只留标题与新建。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { palette } from "../../theme";
import { GLASS_BLUR } from "./shared";
import type { AgendaScale } from "./types";

export interface PeriodSwitchProps {
  readonly view: AgendaScale;
  readonly onViewChange: (view: AgendaScale) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onToday: () => void;
  /** floating = 底部悬浮玻璃条；缺省是页面内联形态。 */
  readonly variant?: "inline" | "floating";
}

const ITEMS: readonly { readonly id: AgendaScale; readonly label: string }[] = [
  { id: "day", label: "日" },
  { id: "week", label: "周" },
  { id: "month", label: "月" },
  { id: "quadrant", label: "四象限" },
  { id: "browse", label: "浏览" },
];

/** 三字标签（四象限 / 浏览）在窄槽位里要小一号，否则挤掉相邻分段。 */
function labelSize(id: AgendaScale, base: number): number {
  return id === "quadrant" || id === "browse" ? base - 1 : base;
}

function GlassKey(props: {
  readonly label?: string;
  readonly icon?: "chevL" | "chevR";
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View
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
        backgroundColor: c().glassBg,
        boxShadow: c().glassShadow,
        backdropFilter: GLASS_BLUR,
      }}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      {props.icon ? (
        <Icon name={props.icon} size={15} color={c().label1} strokeWidth={1.8} />
      ) : (
        <Text style={{ color: c().label1, fontSize: 11, fontWeight: 500 }}>{props.label}</Text>
      )}
    </View>
  );
}

/** 页面内联形态：四块并列（上一段 / 下一段 / 分段 / 今天）。 */
function InlineSwitch(props: PeriodSwitchProps) {
  const c = () => palette();
  return (
    <View class="flex-row items-center" style={{ gap: 6 }}>
      <GlassKey icon="chevL" onPress={props.onPrev} />
      <GlassKey icon="chevR" onPress={props.onNext} />

      <View
        class="flex-row items-center"
        role="group"
        accessibilityLabel="日程视角"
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
        {ITEMS.map((item) => {
          const active = () => props.view === item.id;
          return (
            <View
              role="button"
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
                  fontSize: labelSize(item.id, 12),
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

      <GlassKey label="今天" onPress={props.onToday} />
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
    <View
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
function FloatingSwitch(props: PeriodSwitchProps) {
  const c = () => palette();
  return (
    <View class="flex-row items-center" style={{ gap: 8, pointerEvents: "auto" }}>
      <View
        class="flex-row items-center"
        role="group"
        accessibilityLabel="日程视角"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          height: 44,
          padding: 4,
          gap: 2,
          borderRadius: 22,
          backgroundColor: c().glassBg,
          boxShadow: c().glassShadow,
          backdropFilter: GLASS_BLUR,
        }}
      >
        <RoundKey icon="chevL" label="上一段" onPress={props.onPrev} />

        {ITEMS.map((item) => {
          const active = () => props.view === item.id;
          return (
            <View
              role="button"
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
                  fontSize: labelSize(item.id, 13),
                  fontWeight: active() ? 600 : 400,
                  numberOfLines: 1,
                }}
              >
                {item.label}
              </Text>
            </View>
          );
        })}

        <RoundKey icon="chevR" label="下一段" onPress={props.onNext} />
      </View>

      <View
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
          backgroundColor: c().glassBg,
          boxShadow: c().glassShadow,
          backdropFilter: GLASS_BLUR,
        }}
        hoverStyle={{ backgroundColor: c().iosSel }}
      >
        <Text style={{ color: c().iosAccent, fontSize: 13, fontWeight: 600 }}>今天</Text>
      </View>
    </View>
  );
}

export function PeriodSwitch(props: PeriodSwitchProps) {
  if (props.variant === "floating") return <FloatingSwitch {...props} />;
  return <InlineSwitch {...props} />;
}
