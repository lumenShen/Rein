// 详情卡：位置 / 重复 / 打卡 / 备注 / 附件 / 插件插槽，以及只读的键值行。
//
// 从 `ItemSheet.tsx` 拆出。每张卡都只吃 view 投影，不发命令。

import { Text, View } from "nsh";
import { Icon } from "../../../components/Icon";
import { PRIORITY_LABEL, priorityNeedsMark } from "../../../lib/agendaPriority";
import type { AgendaPriority } from "../../../lib/agendaPriority";
import { describeRecurrence } from "../../../lib/agendaRecurrence";
import { focusRing, inputThemeColors, palette } from "../../../theme";
import { FieldRow, InfoRow, SheetButton, SourceDot, pad2 } from "../shared";
import type {
  AgendaBindingView,
  AgendaCheckInView,
  AgendaDetailFieldView,
  AgendaSheetItem,
} from "../types";

export function DetailCard(props: {
  readonly icon: "pin" | "repeat" | "clip" | "note" | "link" | "spark" | "hand";
  readonly title: string;
  readonly tone?: "normal" | "accent" | "warn" | "danger";
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly children?: unknown;
}) {
  const c = () => palette();
  const tint = () => {
    if (props.tone === "danger") return c().danger;
    if (props.tone === "warn") return c().warning;
    if (props.tone === "accent") return c().accent;
    return c().label2;
  };
  return (
    <View class="flex-col" style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: c().fill2 }}>
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name={props.icon} size={14} color={tint()} />
        <Text style={{ color: c().label3, fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
          {props.title}
        </Text>
        <View style={{ flex: 1 }} />
        {props.action ? (
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={props.action.label}
            onPress={props.action.onPress}
            class="items-center justify-center"
            style={{ minHeight: 26, paddingLeft: 8, paddingRight: 8, borderRadius: 8 }}
            activeStyle={{ backgroundColor: c().fill4 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 600 }}>
              {props.action.label}
            </Text>
          </View>
        ) : null}
      </View>
      {props.children as never}
    </View>
  );
}

/** 打卡卡：进度 + 「打卡」按钮。 */
export function CheckInCard(props: {
  readonly checkIn: () => AgendaCheckInView;
  readonly editable: () => boolean;
  readonly onCheckIn: () => void;
}) {
  const c = () => palette();
  const checkIn = () => props.checkIn();
  const percent = () => {
    const { done, need } = checkIn();
    if (need <= 0) return 0;
    return Math.min(100, Math.round((done / need) * 100));
  };
  const done = () => checkIn().done >= checkIn().need;
  return (
    <DetailCard
      icon="hand"
      title="打卡"
      tone={done() ? "accent" : "normal"}
      action={
        props.editable() && !done() ? { label: "打卡", onPress: props.onCheckIn } : undefined
      }
    >
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <Text
          style={{
            color: done() ? c().accentText : c().label1,
            fontSize: 17,
            fontWeight: 700,
            fontVariant: ["tabular-nums"],
          }}
        >
          {`${checkIn().done}/${checkIn().need}`}
        </Text>
        <Text style={{ color: c().label2, fontSize: 12 }}>
          {done() ? "已达成" : `还差 ${Math.max(0, checkIn().need - checkIn().done)} 次`}
        </Text>
        <View style={{ flex: 1 }} />
        <If when={checkIn().streak !== undefined}>
          <Text style={{ color: c().label3, fontSize: 12 }}>{`连续 ${checkIn().streak} 天`}</Text>
        </If>
      </View>
      <View style={{ height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: c().fill4 }}>
        <View
          style={{
            width: `${percent()}%`,
            height: 6,
            borderRadius: 3,
            backgroundColor: done() ? c().accent : c().accentSoft,
          }}
        />
      </View>
      <If when={checkIn().lastLabel !== undefined}>
        <Text style={{ color: c().label3, fontSize: 11 }}>{checkIn().lastLabel}</Text>
      </If>
    </DetailCard>
  );
}

/** 附件行：名称 + 大小 + 点开。 */
export function AttachmentRows(props: {
  readonly attachments: () => NonNullable<AgendaSheetItem["attachments"]>;
  readonly onOpen: (uri: string) => void;
}) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 2 }}>
      {props.attachments().map((attachment) => (
        <View focusVisibleStyle={focusRing()}
         
          role="button"
          accessibilityLabel={`打开附件 ${attachment.name}`}
          onPress={() => props.onOpen(attachment.uri)}
          class="flex-row items-center"
          style={{ gap: 8, minHeight: 30, borderRadius: 8, paddingRight: 4 }}
          activeStyle={{ opacity: 0.6 }}
        >
          <Icon name="clip" size={13} color={c().label2} />
          <Text class="truncate" style={{ color: c().label1, fontSize: 13, flex: 1, minWidth: 0 }}>
            {attachment.name}
          </Text>
          <If when={attachment.sizeLabel !== undefined}>
            <Text style={{ color: c().label3, fontSize: 11 }}>{attachment.sizeLabel}</Text>
          </If>
        </View>
      ))}
    </View>
  );
}

/** 来源绑定卡：谁拥有这条投影、能改什么、怎么跳回来源。 */
export function BindingCard(props: {
  readonly binding: () => AgendaBindingView;
  readonly onOpen: (route: string | undefined, label: string) => void;
}) {
  const c = () => palette();
  const binding = () => props.binding();
  const modeLabel = () => {
    const mode = binding().mode;
    if (mode === "local") return "本地条目";
    if (mode === "shared") return "插件投影 · 可备注";
    return "插件投影 · 只读";
  };
  const modeTone = () => (binding().mode === "plugin" ? c().warning : c().label3);
  return (
    <DetailCard
      icon="link"
      title="来源与绑定"
      action={
        binding().route !== undefined
          ? { label: "打开来源", onPress: () => props.onOpen(binding().route, binding().pluginLabel) }
          : undefined
      }
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <SourceDot sourceId={binding().pluginId} size={7} />
        <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
          {binding().pluginLabel}
        </Text>
        <Text style={{ color: modeTone(), fontSize: 11 }}>{modeLabel()}</Text>
      </View>
      <If when={!binding().businessEditable}>
        <Text style={{ color: c().label2, fontSize: 12, lineHeight: 18 }}>
          {`标题、时间与重复由 ${binding().pluginLabel} 管理；在这里改会在下一次同步时被覆盖。备注、打卡与附件仍可在这里记。`}
        </Text>
      </If>
      <If when={binding().links.length > 0}>
        <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
          {binding().links.map((link) => (
            <View focusVisibleStyle={focusRing()}
             
              role="button"
              accessibilityLabel={link.label}
              onPress={() => props.onOpen(link.route, link.label)}
              class="items-center justify-center"
              style={{
                minHeight: 28,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 9,
                backgroundColor: c().accentSoft,
              }}
              activeStyle={{ opacity: 0.6 }}
            >
              <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 600 }}>{link.label}</Text>
            </View>
          ))}
        </View>
      </If>
    </DetailCard>
  );
}

/** 插件插槽：来源插件填的只读字段，壳只按顺序画。 */
export function SlotFields(props: { readonly fields: () => readonly AgendaDetailFieldView[] }) {
  const c = () => palette();
  const toneColor = (tone: string | undefined) => {
    if (tone === "danger") return c().danger;
    if (tone === "warn") return c().warning;
    if (tone === "accent") return c().accent;
    return c().label1;
  };
  return (
    <View class="flex-col" style={{ gap: 6 }}>
      {props.fields().map((field) => (
        <View class="flex-row items-start" style={{ gap: 10, minHeight: 22 }}>
          <Text style={{ color: c().label3, fontSize: 12, width: 64, flexShrink: 0 }}>
            {field.label}
          </Text>
          <Text style={{ color: toneColor(field.tone), fontSize: 13, flex: 1, minWidth: 0 }}>
            {field.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** 分段里的一格：优先级、重复模式共用。 */
export function ToggleButton(props: {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View hitSlop={6} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{
        flex: 1,
        height: 32,
        borderRadius: 8,
        backgroundColor: props.active ? c().ctlBg : "transparent",
        boxShadow: props.active ? c().ctlShadow : undefined,
      }}
      activeStyle={{ opacity: 0.7 }}
    >
      <Text
        style={{
          color: props.active ? c().label1 : c().label2,
          fontSize: 14,
          fontWeight: props.active ? 600 : 400,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}


export function LockedRow(props: { readonly label: string; readonly value: string; readonly last?: boolean }) {
  const c = () => palette();
  return (
    <FieldRow label={props.label} last={props.last}>
      <Text class="truncate" style={{ color: c().label2, fontSize: 14, flexShrink: 1, minWidth: 0 }}>
        {props.value}
      </Text>
      <Icon name="lock" size={12} color={c().label3} />
    </FieldRow>
  );
}

