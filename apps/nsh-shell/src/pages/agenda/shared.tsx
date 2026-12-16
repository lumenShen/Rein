// 日程子视图共用的样式与小组件。只依赖 NSH 与壳的 token，不含数据逻辑。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import type { AgendaChipView } from "./types";
import { glass } from "../../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, palette, sourceColor } from "../../theme";
import { readableOn } from "../../lib/contrast";

export const MONO_FONT = "SF Mono, Cascadia Mono, Consolas, monospace";

/** NSH 的长度只接受 `number | \`${number}%\``，把布局换算出的百分比写成字符串。 */
export function percent(value: number): `${number}%` {
  return `${value}%` as `${number}%`;
}

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `.rein-card`：桌面是 panelBg 纸面 + 发丝描边，窄容器是标准材质 glass("panel")。 */
export function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

/** `.rein-item .rein-flag`：冲突 / 建议 角标。 */
export function ItemFlag(props: {
  readonly tone: "danger" | "accent";
  readonly color: () => string;
  readonly label: string;
  readonly pushRight: boolean;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-center"
      style={{
        height: 14,
        paddingLeft: 5,
        paddingRight: 5,
        borderRadius: 4,
        flexShrink: 0,
        marginLeft: props.pushRight ? "auto" : 0,
        backgroundColor: props.tone === "danger" ? c().danger : props.color(),
      }}
    >
      <Text style={{ color: props.tone === "danger" ? c().dangerContrast : readableOn(props.color()), fontSize: 9, fontWeight: 600 }}>
        {props.label}
      </Text>
    </View>
  );
}

/** `.rein-badge` + `.rein-swatch`：来源 / 冲突 / 建议 胶囊。 */
export function AgendaChip(props: {
  readonly chip: () => AgendaChipView;
  readonly narrow: () => boolean;
  /** 给了就能点：月历里整天的事项只以胶囊形式出现，没有它就只能看、不能打开。 */
  readonly onPress?: () => void;
}) {
  const c = () => palette();
  const chip = () => props.chip();
  const colors = () => {
    const tone = chip().tone;
    if (tone === "danger") return { bg: c().dangerSoft, fg: c().dangerText };
    if (tone === "accent") return { bg: c().accentSoft, fg: c().accentText };
    if (tone === "warn") return { bg: c().warningSoft, fg: c().warningText };
    return { bg: c().fill4, fg: c().label2 };
  };
  return (
    <View
      role={props.onPress ? "button" : undefined}
      onPress={props.onPress}
      class="flex-row items-center"
      style={{
        height: props.narrow() ? 22 : 16,
        gap: 5,
        paddingLeft: props.narrow() ? 9 : 6,
        paddingRight: props.narrow() ? 9 : 6,
        borderRadius: 999,
        backgroundColor: colors().bg,
      }}
      activeStyle={props.onPress ? { opacity: 0.6 } : undefined}
    >
      {chip().sourceId ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            flexShrink: 0,
            backgroundColor: sourceColor(chip().sourceId!, c()),
          }}
        />
      ) : null}
      <Text style={{ color: colors().fg, fontSize: props.narrow() ? 12 : 10 }}>{chip().label}</Text>
    </View>
  );
}

/** 来源小圆点。 */
export function SourceDot(props: { readonly sourceId: string; readonly size?: number }) {
  const c = () => palette();
  const size = props.size ?? 6;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        flexShrink: 0,
        backgroundColor: sourceColor(props.sourceId, c()),
      }}
    />
  );
}

/** 空态文案。 */
export function EmptyHint(props: { readonly text: string; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View
      style={{
        paddingTop: props.narrow ? 24 : 18,
        paddingBottom: props.narrow ? 24 : 18,
        paddingLeft: 12,
        paddingRight: 12,
      }}
    >
      <Text
        style={{
          color: c().label2,
          fontSize: props.narrow ? 13 : 12,
          textAlign: "center",
        }}
      >
        {props.text}
      </Text>
    </View>
  );
}

/** 胶囊按钮：视角与布局切换共用。 */
export function PillButton(props: {
  readonly label: string;
  readonly active: boolean;
  readonly narrow: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityState={{ pressed: props.active }}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{
        height: props.narrow ? 28 : 24,
        paddingLeft: props.narrow ? 11 : 9,
        paddingRight: props.narrow ? 11 : 9,
        borderRadius: 999,
        backgroundColor: props.active ? c().ctlBg : "transparent",
        boxShadow: props.active ? c().ctlShadow : undefined,
      }}
      hoverStyle={{ backgroundColor: props.active ? c().ctlBg : c().fill3 }}
    >
      <Text
        style={{
          color: props.active ? c().label1 : c().label2,
          fontSize: props.narrow ? 12 : 11,
          fontWeight: props.active ? 600 : 400,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/**
 * 面板里的操作键：46pt 高、按下即反馈。
 *
 * 原来的详情浮层用的是 28px 的小按钮，手机上够不着也容易误触；破坏性操作单独用
 * 红色调，和「编辑」「完成」在颜色上就分得开。桌面端用同一套。
 */
export function SheetButton(props: {
  readonly label: string;
  readonly tone?: "primary" | "tinted" | "danger";
  readonly disabled?: boolean;
  /** 在一行里平分宽度；不传就按文字宽度。 */
  readonly grow?: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const colors = () => {
    if (props.tone === "primary") return { bg: c().accent, fg: c().accentContrast };
    if (props.tone === "danger") return { bg: c().dangerSoft, fg: c().dangerText };
    return { bg: c().accentSoft, fg: c().accentText };
  };
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityState={{ disabled: props.disabled === true }}
      onPress={props.disabled === true ? undefined : props.onPress}
      class="items-center justify-center"
      style={{
        height: 46,
        minWidth: 0,
        flexGrow: props.grow ? 1 : 0,
        flexShrink: 1,
        flexBasis: props.grow ? 0 : undefined,
        paddingLeft: 14,
        paddingRight: 14,
        borderRadius: 14,
        backgroundColor: colors().bg,
        opacity: props.disabled === true ? 0.5 : 1,
      }}
      activeStyle={{ opacity: 0.65 }}
    >
      <Text style={{ color: colors().fg, fontSize: 16, fontWeight: 600 }}>{props.label}</Text>
    </View>
  );
}

/** 面板里的一行表单：左边标签，右边控件。 */
export function FieldRow(props: {
  readonly label: string;
  readonly children?: JSX.Element;
  /** 最后一行不画分隔线。 */
  readonly last?: boolean;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-center"
      style={{
        minHeight: 52,
        gap: 12,
        paddingLeft: 14,
        paddingRight: 14,
        boxShadow: props.last ? undefined : `0 0.5px 0 ${c().separator}`,
      }}
    >
      <Text style={{ color: c().label1, fontSize: 15, width: 56, flexShrink: 0 }}>{props.label}</Text>
      <View
        class="flex-row items-center"
        style={{ flex: 1, minWidth: 0, gap: 6, justifyContent: "flex-end" }}
      >
        {props.children}
      </View>
    </View>
  );
}

/** 面板里的「标签：值」一行，只读。 */
export function InfoRow(props: { readonly label: string; readonly value: string }) {
  const c = () => palette();
  return (
    <View class="flex-row items-start" style={{ gap: 12, minHeight: 26 }}>
      <Text style={{ color: c().label3, fontSize: 13, width: 56, flexShrink: 0 }}>{props.label}</Text>
      <Text style={{ color: c().label1, fontSize: 13, flex: 1, minWidth: 0 }}>{props.value}</Text>
    </View>
  );
}
