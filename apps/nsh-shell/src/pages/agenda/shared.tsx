// 日程子视图共用的样式与小组件。只依赖 NSH 与壳的 token，不含数据逻辑。
//
// 卡片配方 / 等宽字体 / 两位补零 / 百分比桥接从 v0.21 起都不在本文件定义，
// 而是从 `src/ui/` 转出（全仓唯一来源，见 scripts/check-modularity.mjs 的 R2 / R5）。
// 保留同名导出，是为了让六处 `from "./shared"` 的下游 import 不用改。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import type { AgendaChipView } from "./types";
import { focusRing, palette, sourceColor } from "../../theme";
import { readableOn } from "../../lib/contrast";
import { IosBadge, IosButton, IosEmptyState } from "../../ui/ios27";

export { cardStyle, MONO_FONT } from "../../ui/surfaces";
export { pad2, percent } from "../../ui/format";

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

/** `.rein-badge` + `.rein-swatch`：来源 / 冲突 / 建议 胶囊（统一委托至 iOS 27 `IosBadge`）。 */
export function AgendaChip(props: {
  readonly chip: () => AgendaChipView;
  readonly narrow: () => boolean;
  /** 给了就能点：月历里整天的事项只以胶囊形式出现，没有它就只能看、不能打开。 */
  readonly onPress?: () => void;
}) {
  const c = () => palette();
  const chip = () => props.chip();
  const badgeTone = () => {
    const tone = chip().tone;
    if (tone === "danger") return "danger" as const;
    if (tone === "accent") return "accent" as const;
    if (tone === "warn") return "warning" as const;
    return "neutral" as const;
  };
  const badge = () => (
    <IosBadge
      label={chip().label}
      variant="soft"
      size="compact"
      tone={badgeTone()}
      dotColor={chip().sourceId ? sourceColor(chip().sourceId!, c()) : undefined}
      style={{
        height: props.narrow() ? 22 : 16,
        minWidth: props.narrow() ? 22 : 16,
        paddingLeft: props.narrow() ? 9 : 6,
        paddingRight: props.narrow() ? 9 : 6,
      }}
    />
  );
  if (!props.onPress) return badge();
  return (
    <View
      role="button"
      focusVisibleStyle={focusRing()}
      accessibilityLabel={chip().label}
      onPress={props.onPress}
      style={{ borderRadius: 999 }}
      activeStyle={{ opacity: 0.6 }}
    >
      {badge()}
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

/** 空态文案（统一委托至 iOS 27 `IosEmptyState`）。 */
export function EmptyHint(props: { readonly text: string; readonly narrow: boolean }) {
  return (
    <IosEmptyState
      title={props.text}
      variant="titleOnly"
      density="inline"
      style={{
        paddingTop: props.narrow ? 24 : 18,
        paddingBottom: props.narrow ? 24 : 18,
      }}
    />
  );
}

/** 胶囊按钮：视角与布局切换共用（统一委托至 iOS 27 `IosButton`）。 */
export function PillButton(props: {
  readonly label: string;
  readonly active: boolean;
  readonly narrow: boolean;
  readonly onPress: () => void;
}) {
  return (
    <IosButton
      label={props.label}
      size="small"
      variant={props.active ? "bordered" : "borderless"}
      selected={props.active}
      onPress={props.onPress}
      style={{
        height: props.narrow ? 28 : 24,
        paddingLeft: props.narrow ? 11 : 9,
        paddingRight: props.narrow ? 11 : 9,
      }}
    />
  );
}

/**
 * 面板里的操作键：统一委托至 iOS 27 `IosButton`（46pt/50pt 大胶囊）。
 */
export function SheetButton(props: {
  readonly label: string;
  readonly tone?: "primary" | "tinted" | "danger";
  readonly disabled?: boolean;
  /** 在一行里平分宽度；不传就按文字宽度。 */
  readonly grow?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <IosButton
      label={props.label}
      size="large"
      variant={props.tone === "primary" ? "borderedProminent" : "bordered"}
      role={props.tone === "danger" ? "destructive" : "default"}
      disabled={props.disabled === true}
      grow={props.grow === true}
      onPress={props.onPress}
      style={{ height: 46, borderRadius: 23 }}
    />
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
