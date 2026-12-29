// 详情卡：位置 / 重复 / 打卡 / 备注 / 附件 / 插件插槽，以及只读的键值行。
//
// 从 `ItemSheet.tsx` 拆出。每张卡都只吃 view 投影，不发命令。

import { Text, View } from "nsh";
import { Icon } from "../../../components/Icon";
import { focusRing, palette } from "../../../theme";
import { IosButton, IosProgressBar } from "../../../ui/ios27";
import { FieldRow, SourceDot } from "../shared";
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
          <IosButton
            label={props.action.label}
            accessibilityLabel={props.action.label}
            size="small"
            variant="borderless"
            onPress={props.action.onPress}
            style={{ height: 26, borderRadius: 13 }}
          />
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
      <IosProgressBar
        progress={percent() / 100}
        height={6}
        color={done() ? c().accent : c().accentSoft}
        trackColor={c().fill4}
        accessibilityLabel="打卡进度"
      />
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
  const modeTone = () => (binding().mode === "plugin" ? c().warningText : c().label3);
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
            <IosButton
              label={link.label}
              accessibilityLabel={link.label}
              size="small"
              variant="bordered"
              onPress={() => props.onOpen(link.route, link.label)}
            />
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
    if (tone === "danger") return c().dangerText;
    if (tone === "warn") return c().warningText;
    if (tone === "accent") return c().accentText;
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

