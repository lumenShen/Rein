// 日程详情面板：点条目先「看」，再决定「改」还是「删」；新建与编辑共用同一张表单。
//
// 窄屏从底部升起（可下拉关闭、可上拉到全高），桌面从右侧滑出：同一份内容，两端共用。
// 草稿由宿主持有（`draft` 访问器），组件不存业务状态，只负责画与上抛。
//
// 结构上分成三层，改动时不要把它们混在一起：
//
// 1. **头**：来源、标题、时间、状态徽标 —— 一眼回答「这是什么」；
// 2. **详情卡**：位置 / 重复 / 打卡 / 备注 / 附件 / 插件插槽 —— 回答「具体消息」。
//    插件不认识的字段不进这里，它们只能出现在 `detailFields`（来源插件自己填的插槽）
//    或「更多信息」的诊断行里；壳不猜「教室」和「签到码」长得一样；
// 3. **操作区**（`Sheet.footer`）：编辑 / 完成 / 删除，贴在看得到的面板底部。

import { Scroll, Text, View, signal } from "nsh";
import { Input, Sheet, Switch, TimeField } from "nsh/base";
import { addDays, parseDateKey } from "../../agenda/model";
import { Icon } from "../../components/Icon";
import { PRIORITY_LABEL, priorityNeedsMark } from "../../lib/agendaPriority";
import type { AgendaPriority } from "../../lib/agendaPriority";
import {
  JS_DOW_LABEL,
  draftToRule,
  describeRecurrence,
  toggleWeekday,
  withMode,
} from "../../lib/agendaRecurrence";
import type { AgendaRecurrenceMode } from "../../lib/agendaRecurrence";
import { homeBarSlot } from "../../lib/systemBars";
import { focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { AgendaChip, FieldRow, InfoRow, SheetButton, SourceDot, pad2 } from "./shared";
import type {
  AgendaAttachmentDraft,
  AgendaBindingView,
  AgendaCheckInView,
  AgendaDetailFieldView,
  AgendaSheetDraft,
  AgendaSheetItem,
} from "./types";

const WEEKDAY_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const PRIORITIES: readonly AgendaPriority[] = ["low", "normal", "high", "urgent"];
const STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  proposed: "AI 建议",
  in_progress: "进行中",
  completed: "已完成",
};
/** 重复模式的四个入口。顺序固定：不重复 → 每天 → 工作日 → 每周（越来越具体）。 */
const RECURRENCE_MODES: readonly { readonly mode: AgendaRecurrenceMode; readonly label: string }[] = [
  { mode: "none", label: "不重复" },
  { mode: "daily", label: "每天" },
  { mode: "workdays", label: "工作日" },
  { mode: "weekly", label: "每周" },
];

export interface AgendaItemSheetProps {
  /** 草稿访问器；null = 面板关闭。 */
  readonly draft: () => AgendaSheetDraft | null;
  /** 查看模式下的条目（标签已翻译成文案）；null = 条目已不在。 */
  readonly item: () => AgendaSheetItem | null;
  readonly narrow: () => boolean;
  /** 今天（YYYY-MM-DD），日期步进器用它提示「今天 / 明天」。 */
  readonly todayKey: () => string;
  /** 最近一次写入失败的原因；null = 没有。草稿会保留，用户可以直接重试。 */
  readonly error: () => string | null;
  readonly onChange: (patch: Partial<AgendaSheetDraft>) => void;
  readonly onEdit: () => void;
  /** 编辑中途取消：回到查看模式；新建时直接关闭。 */
  readonly onCancelEdit: () => void;
  readonly onClose: () => void;
  readonly onSave: () => void;
  readonly onDelete: () => void;
  readonly onToggleDone: () => void;
  /** 接受 AI 建议：把状态从 proposed 改成 confirmed。 */
  readonly onAccept: () => void;
  /** 打卡一次（只在条目支持打卡时出现）。 */
  readonly onCheckIn: () => void;
  /** 打开来源插件的页面；`route` 为空时由宿主提示「没有可打开的页面」。 */
  readonly onOpenSource: (route: string | undefined, label: string) => void;
}

function minuteLabel(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, minute));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

/** 时间输入框只认 00:00–23:59；跨零点的结束时间显示成 23:59。 */
function fieldValue(minute: number): string {
  return minuteLabel(Math.min(minute, 1439));
}

function parseMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute >= 0 && minute <= 1439 ? minute : null;
}

function dateLabel(dateKey: string | undefined): string {
  if (!dateKey) return "";
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_LABEL[date.getDay()]}`;
}

function shortDateLabel(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function relativeLabel(dateKey: string, todayKey: string): string | null {
  const delta = Math.round(
    (parseDateKey(dateKey).getTime() - parseDateKey(todayKey).getTime()) / 86_400_000,
  );
  if (delta === 0) return "今天";
  if (delta === 1) return "明天";
  if (delta === -1) return "昨天";
  return null;
}

function durationLabel(item: AgendaSheetItem): string | null {
  if (item.allDay) return null;
  const minutes = item.endMinute - item.startMinute;
  if (minutes <= 0) return null;
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} 小时` : `${hours.toFixed(1)} 小时`;
}

/** 一张详情卡：图标 + 标题 + 内容（可带一个右侧小动作）。 */
function DetailCard(props: {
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
function CheckInCard(props: {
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
function AttachmentRows(props: {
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
function BindingCard(props: {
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
function SlotFields(props: { readonly fields: () => readonly AgendaDetailFieldView[] }) {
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
function ToggleButton(props: {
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

function ViewBody(props: {
  readonly item: () => AgendaSheetItem | null;
  readonly more: () => boolean;
  readonly onToggleMore: () => void;
  readonly onClose: () => void;
  readonly onCheckIn: () => void;
  readonly onOpenSource: (route: string | undefined, label: string) => void;
}) {
  const c = () => palette();
  const item = () => props.item();
  const time = () => {
    const current = item();
    if (!current) return "";
    if (current.allDay) return "全天";
    return `${minuteLabel(current.startMinute)}–${minuteLabel(current.endMinute)}`;
  };
  const proposed = () => item()?.status === "proposed";
  const completed = () => item()?.status === "completed";
  const attachments = () => item()?.attachments ?? [];
  const detailFields = () => item()?.detailFields ?? [];
  const binding = () => item()?.binding;
  const checkIn = () => item()?.checkIn;
  /** 「更多信息」里的只读行：手机上看一眼就够，不占主视图。 */
  const infoRows = () => {
    const current = item();
    if (!current) return [];
    const rows: [string, string][] = [
      ["状态", STATUS_LABEL[current.status ?? "confirmed"] ?? "已确认"],
      ["优先级", PRIORITY_LABEL[current.priority ?? "normal"]],
      ["来源", current.sourceLabel],
    ];
    if (current.categoryLabel) rows.push(["分类", current.categoryLabel]);
    if (current.relatedTitle) rows.push(["关联", current.relatedTitle]);
    if (current.quadrantLabel) rows.push(["象限", current.quadrantLabel]);
    if (current.plates) rows.push(["配重", current.plates]);
    if (current.timeZone) rows.push(["时区", current.timeZone]);
    if (current.recurrence?.seriesLabel) rows.push(["系列", current.recurrence.seriesLabel]);
    const currentBinding = binding();
    if (currentBinding?.entityId) rows.push(["来源实体", currentBinding.entityId]);
    if (currentBinding?.revision !== undefined) {
      rows.push(["版本", `第 ${String(currentBinding.revision)} 版`]);
    }
    return rows;
  };
  return (
    <Scroll
      class="flex-col"
      style={{ flex: 1, minHeight: 0 }}
      contentStyle={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingTop: 4, paddingBottom: 12 }}
    >
      <View class="flex-col" style={{ gap: 12 }}>
        <View class="flex-row items-center" style={{ gap: 8, minHeight: 40 }}>
          <SourceDot sourceId={item()?.sourceId ?? ""} size={8} />
          <Text style={{ color: c().label2, fontSize: 13 }}>{item()?.sourceLabel}</Text>
          <If when={binding() !== undefined && !binding()!.businessEditable}>
            <AgendaChip chip={() => ({ id: "binding", label: "来自插件" })} narrow={() => true} />
          </If>
          <View style={{ flex: 1 }} />
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="关闭"
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 40, height: 40, marginRight: -8, borderRadius: 20 }}
            activeStyle={{ backgroundColor: c().fill4 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Icon name="x" size={16} color={c().label2} />
          </View>
        </View>

        <Text style={{ color: c().label1, fontSize: 22, fontWeight: 700, lineHeight: 28 }}>
          {item()?.title}
        </Text>

        <If when={(item()?.detailSummary ?? "").length > 0}>
          <Text style={{ color: c().label2, fontSize: 13, lineHeight: 19 }}>
            {item()?.detailSummary}
          </Text>
        </If>

        <View class="flex-row items-center" style={{ gap: 6 }}>
          <Icon name="calendar" size={15} color={c().label2} />
          <Text style={{ color: c().label1, fontSize: 15 }}>
            {`${dateLabel(item()?.dateKey)} · ${time()}`}
          </Text>
          <If when={item() !== null && durationLabel(item()!) !== null}>
            <Text style={{ color: c().label3, fontSize: 13 }}>{durationLabel(item()!)}</Text>
          </If>
        </View>

        <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
          <If when={proposed()}>
            <AgendaChip chip={() => ({ id: "proposed", label: "AI 建议", tone: "accent" })} narrow={() => true} />
          </If>
          <If when={completed()}>
            <AgendaChip chip={() => ({ id: "completed", label: "已完成" })} narrow={() => true} />
          </If>
          <If when={item()?.status === "in_progress"}>
            <AgendaChip chip={() => ({ id: "in_progress", label: "进行中", tone: "warn" })} narrow={() => true} />
          </If>
          <If when={item()?.conflict === true}>
            <AgendaChip chip={() => ({ id: "conflict", label: "时间冲突", tone: "danger" })} narrow={() => true} />
          </If>
          <If when={item()?.priority !== undefined && priorityNeedsMark(item()!.priority!)}>
            <AgendaChip
              chip={() => ({
                id: "priority",
                label: `${PRIORITY_LABEL[item()!.priority!]}优先级`,
                tone: item()!.priority === "urgent" ? "danger" : "accent",
              })}
              narrow={() => true}
            />
          </If>
        </View>

        {/* ── 详情卡：位置 / 重复 / 打卡 / 备注 / 附件 / 插件字段 / 绑定 ── */}
        <If when={(item()?.location ?? "").length > 0}>
          <DetailCard icon="pin" title="位置">
            <Text style={{ color: c().label1, fontSize: 14, lineHeight: 20 }}>{item()?.location}</Text>
          </DetailCard>
        </If>

        <If when={item()?.recurrence !== undefined}>
          <DetailCard icon="repeat" title="重复">
            <Text style={{ color: c().label1, fontSize: 14 }}>{item()?.recurrence?.ruleLabel}</Text>
            <If when={(item()?.recurrence?.untilLabel ?? "").length > 0}>
              <Text style={{ color: c().label3, fontSize: 12 }}>
                {`${item()?.recurrence?.untilLabel}，之后不再重复`}
              </Text>
            </If>
          </DetailCard>
        </If>

        <If when={checkIn() !== undefined}>
          <CheckInCard
            checkIn={() => checkIn()!}
            editable={() => binding()?.annotationsEditable ?? false}
            onCheckIn={props.onCheckIn}
          />
        </If>

        <If when={(item()?.note ?? "").length > 0}>
          <DetailCard icon="note" title="备注">
            <Text style={{ color: c().label1, fontSize: 14, lineHeight: 21 }}>{item()?.note}</Text>
          </DetailCard>
        </If>

        <If when={attachments().length > 0}>
          <DetailCard icon="clip" title={`附件 · ${String(attachments().length)}`}>
            <AttachmentRows
              attachments={attachments}
              onOpen={(uri) => props.onOpenSource(uri, "附件")}
            />
          </DetailCard>
        </If>

        <If when={detailFields().length > 0}>
          <DetailCard icon="spark" title={`来自 ${item()?.sourceLabel ?? "来源"}`}>
            <SlotFields fields={detailFields} />
          </DetailCard>
        </If>

        <If when={binding() !== undefined}>
          <BindingCard binding={() => binding()!} onOpen={props.onOpenSource} />
        </If>

        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityState={{ expanded: props.more() }}
          onPress={props.onToggleMore}
          class="flex-row items-center"
          style={{ gap: 4, height: 40, alignSelf: "flex-start" }}
          activeStyle={{ opacity: 0.6 }}
        >
          <Text style={{ color: c().accentText, fontSize: 13 }}>
            {props.more() ? "收起更多信息" : "更多信息"}
          </Text>
          <View style={{ transform: props.more() ? "rotate(180deg)" : "rotate(0deg)" }}>
            <Icon name="chevD" size={12} color={c().accent} />
          </View>
        </View>
        <If when={props.more()}>
          <View class="flex-col" style={{ gap: 4 }}>
            {infoRows().map((row) => (
              <InfoRow label={row[0]} value={row[1]} />
            ))}
          </View>
        </If>
      </View>
    </Scroll>
  );
}

/**
 * 查看模式的操作区。交给 `Sheet` 的 `footer`：它贴在看得到的那部分面板底部，
 * 不管面板停在哪一档、也不管正被手指拖到哪一档——按钮始终在最下面，
 * 不会被长备注顶出屏幕。
 */
function ViewActions(props: {
  readonly item: () => AgendaSheetItem | null;
  readonly error: () => string | null;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onToggleDone: () => void;
  readonly onAccept: () => void;
}) {
  const c = () => palette();
  const proposed = () => props.item()?.status === "proposed";
  const completed = () => props.item()?.status === "completed";
  return (
    <View
      class="flex-col"
      style={{
        gap: 10,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 10,
        paddingBottom: 16 + homeBarSlot(),
        boxShadow: `0 -0.5px 0 ${c().separator}`,
        backgroundColor: c().panelBg,
      }}
    >
      <If when={(props.error() ?? "").length > 0}>
        <Text style={{ color: c().dangerText, fontSize: 13 }}>{props.error()}</Text>
      </If>
      <If when={proposed()}>
        <View class="flex-row" style={{ gap: 10 }}>
          <SheetButton label="接受建议" tone="primary" grow onPress={props.onAccept} />
          <SheetButton label="忽略" tone="danger" grow onPress={props.onDelete} />
        </View>
      </If>
      <If when={!proposed()}>
        <View class="flex-row" style={{ gap: 10 }}>
          <SheetButton label="编辑" tone="primary" grow onPress={props.onEdit} />
          <SheetButton
            label={completed() ? "取消完成" : "标记完成"}
            grow
            onPress={props.onToggleDone}
          />
        </View>
        <SheetButton label="删除日程" tone="danger" grow onPress={props.onDelete} />
      </If>
    </View>
  );
}

/** 编辑表单里的一行只读值：插件拥有业务字段时，用它代替输入框并说明原因。 */
function LockedRow(props: { readonly label: string; readonly value: string; readonly last?: boolean }) {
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

function EditBody(props: {
  readonly draft: () => AgendaSheetDraft;
  readonly todayKey: () => string;
  readonly error: () => string | null;
  readonly onChange: (patch: Partial<AgendaSheetDraft>) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const c = () => palette();
  const draft = () => props.draft();
  const card = () => ({ borderRadius: 14, backgroundColor: c().fill2, overflow: "hidden" as const });
  const business = () => draft().businessEditable;
  const annotations = () => draft().annotationsEditable;
  const stepKey = (key: "chevL" | "chevR", label: string, delta: number) => (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={label}
      onPress={() => props.onChange({ dateKey: addDays(draft().dateKey, delta) })}
      class="items-center justify-center"
      style={{ width: 40, height: 40, borderRadius: 20 }}
      activeStyle={{ backgroundColor: c().fill4 }}
      hoverStyle={{ backgroundColor: c().fill3 }}
    >
      <Icon name={key} size={16} color={c().label1} />
    </View>
  );
  /** 星期几的显示顺序是周一到周日，但点击值仍是 JS 0..6。 */
  const weekdayOrder = [1, 2, 3, 4, 5, 6, 0] as const;
  const fallbackDay = () => parseDateKey(draft().dateKey).getDay();
  const intervalStep = (delta: number) =>
    props.onChange({
      recurrence: {
        ...draft().recurrence,
        mode: "weekly",
        intervalWeeks: Math.max(1, draft().recurrence.intervalWeeks + delta),
      },
    });
  const setAttachments = (next: readonly AgendaAttachmentDraft[]) =>
    props.onChange({ attachments: next });
  const patchAttachment = (index: number, patch: Partial<AgendaAttachmentDraft>) =>
    setAttachments(
      draft().attachments.map((attachment, current) =>
        current === index ? { ...attachment, ...patch } : attachment,
      ),
    );
  return (
    <View class="flex-col" style={{ flex: 1, minHeight: 0 }}>
      {/* 顶栏：取消 / 标题 / 保存。保存键一直在拇指够得到的位置。 */}
      <View class="flex-row items-center" style={{ height: 52, paddingLeft: 8, paddingRight: 8 }}>
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="取消"
          onPress={props.onCancel}
          class="items-center justify-center"
          style={{ height: 44, minWidth: 64, paddingLeft: 12, paddingRight: 12 }}
          activeStyle={{ opacity: 0.6 }}
        >
          <Text style={{ color: c().label2, fontSize: 16 }}>取消</Text>
        </View>
        <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600, flex: 1, textAlign: "center" }}>
          {draft().mode === "create" ? "新建日程" : "编辑日程"}
        </Text>
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="保存"
          accessibilityState={{ disabled: draft().saving }}
          onPress={draft().saving ? undefined : props.onSave}
          class="items-center justify-center"
          style={{
            height: 44,
            minWidth: 64,
            paddingLeft: 12,
            paddingRight: 12,
            opacity: draft().saving ? 0.5 : 1,
          }}
          activeStyle={{ opacity: 0.6 }}
        >
          <Text style={{ color: c().accentText, fontSize: 16, fontWeight: 600 }}>
            {draft().saving ? "保存中…" : "保存"}
          </Text>
        </View>
      </View>

      <If when={(props.error() ?? "").length > 0}>
        <Text style={{ color: c().dangerText, fontSize: 13, paddingLeft: 16, paddingRight: 16, paddingBottom: 8 }}>
          {props.error()}
        </Text>
      </If>

      <Scroll
        class="flex-col"
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}
      >
        <View class="flex-col" style={card()}>
          <Input
            value={draft().title}
            placeholder="标题"
            accessibilityLabel="标题"
            autoFocus={draft().mode === "create"}
            readonly={!business()}
            onChange={(event) => props.onChange({ title: event.value })}
            style={{ height: 50, paddingLeft: 14, paddingRight: 14, fontSize: 17, ...inputThemeColors("solid", false) }}
          />
        </View>

        {/* 业务字段：插件拥有时整体换成只读行 + 一句原因，而不是让用户白改一次。 */}
        <If when={business()}>
          <View class="flex-col" style={card()}>
            <FieldRow label="日期">
              {stepKey("chevL", "前一天", -1)}
              <View class="flex-col items-center" style={{ minWidth: 120 }}>
                <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                  {dateLabel(draft().dateKey)}
                </Text>
                <If when={relativeLabel(draft().dateKey, props.todayKey()) !== null}>
                  <Text style={{ color: c().label3, fontSize: 11 }}>
                    {relativeLabel(draft().dateKey, props.todayKey())}
                  </Text>
                </If>
              </View>
              {stepKey("chevR", "后一天", 1)}
            </FieldRow>
            <FieldRow label="全天">
              <Switch
                checked={draft().allDay}
                accessibilityLabel="全天"
                onChange={({ checked }) => props.onChange({ allDay: checked })}
                style={{ width: 44, height: 26, padding: 2, borderRadius: 13, backgroundColor: c().fill5 }}
                checkedStyle={{ backgroundColor: c().accent }}
                thumbStyle={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  backgroundColor: "#ffffff",
                  // 滑块位置跟着 `checked` 走：组件本身不替我们挪，得自己给。
                  transform: draft().allDay ? "translateX(18px)" : "translateX(0px)",
                }}
              />
            </FieldRow>
            <If when={!draft().allDay}>
              <View class="flex-col">
                <FieldRow label="开始">
                  <TimeField
                    value={fieldValue(draft().startMinute)}
                    accessibilityLabel="开始时间"
                    onChange={({ value }) => {
                      const start = parseMinute(value);
                      if (start === null) return;
                      // 改开始时间时保持时长不变；顶到当天末尾时至少留 15 分钟。
                      const duration = Math.max(15, draft().endMinute - draft().startMinute);
                      props.onChange({ startMinute: start, endMinute: Math.min(1440, start + duration) });
                    }}
                    style={{ height: 36, paddingLeft: 8, paddingRight: 8, borderRadius: 8, backgroundColor: c().fill4 }}
                    segmentStyle={{ color: c().label1, fontSize: 17, fontWeight: 600, fontVariant: ["tabular-nums"] }}
                    separatorStyle={{ color: c().label2, fontSize: 17 }}
                  />
                </FieldRow>
                <FieldRow label="结束" last>
                  <TimeField
                    value={fieldValue(draft().endMinute)}
                    accessibilityLabel="结束时间"
                    onChange={({ value }) => {
                      const end = parseMinute(value);
                      if (end === null) return;
                      // 结束不能早于开始：夹到开始之后 15 分钟。
                      props.onChange({ endMinute: Math.max(end, draft().startMinute + 15) });
                    }}
                    style={{ height: 36, paddingLeft: 8, paddingRight: 8, borderRadius: 8, backgroundColor: c().fill4 }}
                    segmentStyle={{ color: c().label1, fontSize: 17, fontWeight: 600, fontVariant: ["tabular-nums"] }}
                    separatorStyle={{ color: c().label2, fontSize: 17 }}
                  />
                </FieldRow>
              </View>
            </If>
          </View>
        </If>

        <If when={!business()}>
          <View class="flex-col" style={card()}>
            <LockedRow
              label="日期"
              value={`${dateLabel(draft().dateKey)} · ${
                draft().allDay
                  ? "全天"
                  : `${minuteLabel(draft().startMinute)}–${minuteLabel(draft().endMinute)}`
              }`}
            />
            <LockedRow
              label="重复"
              value={describeRecurrence(draftToRule(draft().recurrence, null, fallbackDay()))}
              last
            />
          </View>
          <Text style={{ color: c().label3, fontSize: 12, lineHeight: 18 }}>
            标题、日期与重复由来源插件管理，壳不会覆盖它们；备注、位置、打卡与附件仍然可以在这里改。
          </Text>
        </If>

        <View class="flex-col" style={card()}>
          <FieldRow label="优先级" last>
            <View
              class="flex-row"
              style={{ flex: 1, gap: 2, padding: 2, borderRadius: 10, backgroundColor: c().fill4 }}
            >
              {PRIORITIES.map((value) => (
                <ToggleButton
                  label={PRIORITY_LABEL[value]}
                  active={draft().priority === value}
                  onPress={() => props.onChange({ priority: value })}
                />
              ))}
            </View>
          </FieldRow>
        </View>

        {/* 位置：注解字段，插件投影也能改。 */}
        <View class="flex-col" style={card()}>
          <FieldRow label="位置" last>
            <Input
              value={draft().location}
              placeholder="教室 / 房间 / 线上会议"
              accessibilityLabel="位置"
              readonly={!annotations()}
              onChange={(event) => props.onChange({ location: event.value })}
              style={{
                height: 40,
                flex: 1,
                minWidth: 0,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 8,
                backgroundColor: c().fill4,
                fontSize: 15,
                ...inputThemeColors("solid", false),
              }}
            />
          </FieldRow>
        </View>

        {/* 重复：只在业务字段可写时出现。 */}
        <If when={business()}>
          <View class="flex-col" style={card()}>
            <View class="flex-row items-center" style={{ gap: 6, padding: 12 }}>
              <Icon name="repeat" size={13} color={c().label2} />
              <Text style={{ color: c().label3, fontSize: 11, fontWeight: 600 }}>重复</Text>
            </View>
            <View
              class="flex-row"
              style={{ gap: 2, margin: 12, marginTop: 0, padding: 2, borderRadius: 10, backgroundColor: c().fill4 }}
            >
              {RECURRENCE_MODES.map((entry) => (
                <ToggleButton
                  label={entry.label}
                  active={draft().recurrence.mode === entry.mode}
                  onPress={() =>
                    props.onChange({ recurrence: withMode(draft().recurrence, entry.mode) })
                  }
                />
              ))}
            </View>
            <If when={draft().recurrence.mode === "weekly"}>
              <View class="flex-col" style={{ gap: 10, paddingLeft: 12, paddingRight: 12, paddingBottom: 12 }}>
                <View class="flex-row" style={{ gap: 6 }}>
                  {weekdayOrder.map((day) => {
                    const active = () => draft().recurrence.weekdays.includes(day);
                    return (
                      <View hitSlop={6} focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`选择${JS_DOW_LABEL[day]}`}
                        accessibilityState={{ selected: active() }}
                        onPress={() =>
                          props.onChange({
                            recurrence: toggleWeekday(draft().recurrence, day, fallbackDay()),
                          })
                        }
                        class="items-center justify-center"
                        style={{
                          flex: 1,
                          height: 32,
                          borderRadius: 9,
                          backgroundColor: active() ? c().accent : c().fill4,
                        }}
                        activeStyle={{ opacity: 0.7 }}
                      >
                        <Text
                          style={{
                            color: active() ? c().accentContrast : c().label2,
                            fontSize: 13,
                            fontWeight: active() ? 600 : 400,
                          }}
                        >
                          {JS_DOW_LABEL[day].slice(1)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                <View class="flex-row items-center" style={{ gap: 8 }}>
                  <Text style={{ color: c().label2, fontSize: 13 }}>间隔</Text>
                  <View hitSlop={6} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="减少间隔"
                    accessibilityState={{ disabled: draft().recurrence.intervalWeeks <= 1 }}
                    onPress={draft().recurrence.intervalWeeks <= 1 ? undefined : () => intervalStep(-1)}
                    class="items-center justify-center"
                    style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c().fill4 }}
                    activeStyle={{ opacity: 0.6 }}
                  >
                    <Icon name="chevL" size={13} color={c().label1} />
                  </View>
                  <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600, minWidth: 56, textAlign: "center" }}>
                    {`每 ${draft().recurrence.intervalWeeks} 周`}
                  </Text>
                  <View hitSlop={6} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="增加间隔"
                    onPress={() => intervalStep(1)}
                    class="items-center justify-center"
                    style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c().fill4 }}
                    activeStyle={{ opacity: 0.6 }}
                  >
                    <Icon name="chevR" size={13} color={c().label1} />
                  </View>
                  <View style={{ flex: 1 }} />
                </View>
              </View>
            </If>
            <View
              class="flex-row items-center"
              style={{ gap: 6, paddingLeft: 12, paddingRight: 12, paddingBottom: 12 }}
            >
              <Text style={{ color: c().label2, fontSize: 13 }}>截止</Text>
              <If when={draft().recurrence.untilKey === null}>
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="设置截止日期"
                  onPress={() =>
                    props.onChange({
                      recurrence: { ...draft().recurrence, untilKey: addDays(draft().dateKey, 28) },
                    })
                  }
                  class="items-center justify-center"
                  style={{ height: 28, paddingLeft: 10, paddingRight: 10, borderRadius: 8, backgroundColor: c().fill4 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 600 }}>不设截止</Text>
                </View>
              </If>
              <If when={draft().recurrence.untilKey !== null}>
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="提前一天截止"
                  onPress={() =>
                    props.onChange({
                      recurrence: {
                        ...draft().recurrence,
                        untilKey: addDays(draft().recurrence.untilKey!, -1),
                      },
                    })
                  }
                  class="items-center justify-center"
                  style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill4 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Icon name="chevL" size={12} color={c().label1} />
                </View>
                <Text style={{ color: c().label1, fontSize: 13, minWidth: 90, textAlign: "center" }}>
                  {shortDateLabel(draft().recurrence.untilKey!)}
                </Text>
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="延后一天截止"
                  onPress={() =>
                    props.onChange({
                      recurrence: {
                        ...draft().recurrence,
                        untilKey: addDays(draft().recurrence.untilKey!, 1),
                      },
                    })
                  }
                  class="items-center justify-center"
                  style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill4 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Icon name="chevR" size={12} color={c().label1} />
                </View>
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="清除截止日期"
                  onPress={() =>
                    props.onChange({ recurrence: { ...draft().recurrence, untilKey: null } })
                  }
                  class="items-center justify-center"
                  style={{ height: 28, paddingLeft: 8, paddingRight: 8, borderRadius: 8 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Text style={{ color: c().label2, fontSize: 12 }}>清除</Text>
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* 打卡：注解字段。目标次数可调，已打卡次数只能靠「打卡」按钮累加。 */}
        <If when={annotations()}>
          <View class="flex-col" style={card()}>
            <FieldRow label="打卡">
              <Switch
                checked={draft().checkIn.enabled}
                accessibilityLabel="打卡"
                onChange={({ checked }) =>
                  props.onChange({
                    checkIn: { enabled: checked, need: Math.max(1, draft().checkIn.need) },
                  })
                }
                style={{ width: 44, height: 26, padding: 2, borderRadius: 13, backgroundColor: c().fill5 }}
                checkedStyle={{ backgroundColor: c().accent }}
                thumbStyle={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  backgroundColor: "#ffffff",
                  transform: draft().checkIn.enabled ? "translateX(18px)" : "translateX(0px)",
                }}
              />
            </FieldRow>
            <If when={draft().checkIn.enabled}>
              <FieldRow label="目标" last>
                <View hitSlop={6} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="减少目标次数"
                  accessibilityState={{ disabled: draft().checkIn.need <= 1 }}
                  onPress={
                    draft().checkIn.need <= 1
                      ? undefined
                      : () =>
                          props.onChange({
                            checkIn: { ...draft().checkIn, need: draft().checkIn.need - 1 },
                          })
                  }
                  class="items-center justify-center"
                  style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c().fill4 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Icon name="chevL" size={13} color={c().label1} />
                </View>
                <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600, minWidth: 72, textAlign: "center" }}>
                  {`${draft().checkIn.need} 次`}
                </Text>
                <View hitSlop={6} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="增加目标次数"
                  onPress={() =>
                    props.onChange({
                      checkIn: { ...draft().checkIn, need: Math.min(999, draft().checkIn.need + 1) },
                    })
                  }
                  class="items-center justify-center"
                  style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c().fill4 }}
                  activeStyle={{ opacity: 0.6 }}
                >
                  <Icon name="chevR" size={13} color={c().label1} />
                </View>
              </FieldRow>
            </If>
          </View>
        </If>

        <View class="flex-col" style={card()}>
          <Input
            multiline
            value={draft().note}
            placeholder="备注"
            accessibilityLabel="备注"
            readonly={!annotations()}
            onChange={(event) => props.onChange({ note: event.value })}
            style={{ minHeight: 76, padding: 14, fontSize: 15, ...inputThemeColors("solid", false) }}
          />
        </View>

        {/* 附件：名称 + 地址。内容不进日程，只存「怎么找到它」。 */}
        <If when={annotations()}>
          <View class="flex-col" style={card()}>
            <View class="flex-row items-center" style={{ gap: 6, padding: 12 }}>
              <Icon name="clip" size={13} color={c().label2} />
              <Text style={{ color: c().label3, fontSize: 11, fontWeight: 600 }}>
                {`附件 · ${String(draft().attachments.length)}`}
              </Text>
              <View style={{ flex: 1 }} />
              <View hitSlop={8} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="添加附件"
                onPress={() =>
                  setAttachments([
                    ...draft().attachments,
                    {
                      // 用时间戳派生一个本地 id：写进服务端后它就是稳定键，
                      // 重复点「添加」不会互相覆盖。
                      id: `att-${String(Date.now())}-${String(draft().attachments.length)}`,
                      name: "",
                      uri: "",
                    },
                  ])
                }
                class="flex-row items-center justify-center"
                style={{
                  height: 28,
                  gap: 4,
                  paddingLeft: 10,
                  paddingRight: 10,
                  borderRadius: 8,
                  backgroundColor: c().accentSoft,
                }}
                activeStyle={{ opacity: 0.6 }}
              >
                <Icon name="plus" size={11} color={c().accent} />
                <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 600 }}>添加</Text>
              </View>
            </View>
            {draft().attachments.map((attachment, index) => (
              <View
                class="flex-col"
                style={{
                  gap: 6,
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 10,
                  paddingBottom: 10,
                  boxShadow: `0 -0.5px 0 ${c().separator}`,
                }}
              >
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <Input
                    value={attachment.name}
                    placeholder="名称（必填）"
                    accessibilityLabel={`附件名称 ${String(index + 1)}`}
                    onChange={(event) => patchAttachment(index, { name: event.value })}
                    style={{
                      flex: 1,
                      height: 34,
                      minWidth: 0,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 7,
                      backgroundColor: c().fill4,
                      fontSize: 14,
                      ...inputThemeColors("solid", false),
                    }}
                  />
                  <View hitSlop={6} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`删除附件 ${String(index + 1)}`}
                    onPress={() =>
                      setAttachments(draft().attachments.filter((_, current) => current !== index))
                    }
                    class="items-center justify-center"
                    style={{ width: 32, height: 32, borderRadius: 16 }}
                    activeStyle={{ backgroundColor: c().fill4 }}
                  >
                    <Icon name="x" size={13} color={c().danger} />
                  </View>
                </View>
                <Input
                  value={attachment.uri}
                  placeholder="链接（https:// / file:// / 插件路由）"
                  accessibilityLabel={`附件地址 ${String(index + 1)}`}
                  onChange={(event) => patchAttachment(index, { uri: event.value })}
                  style={{
                    height: 34,
                    paddingLeft: 8,
                    paddingRight: 8,
                    borderRadius: 7,
                    backgroundColor: c().fill4,
                    fontSize: 13,
                    ...inputThemeColors("solid", false),
                    color: c().label2,
                  }}
                />
              </View>
            ))}
            <If when={draft().attachments.length === 0}>
              <Text style={{ color: c().label3, fontSize: 12, paddingLeft: 12, paddingBottom: 12 }}>
                还没有附件。附件的文件内容不存进日程，只保存打开地址。
              </Text>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}

export function AgendaItemSheet(props: AgendaItemSheetProps) {
  const c = () => palette();
  const draft = () => props.draft();
  const item = () => props.item();
  const narrow = () => props.narrow();
  const editing = () => draft() !== null && draft()!.mode !== "view";
  /** 「更多信息」按条目 id 记：换一条就自动收起。 */
  const expandedId = signal<string | null>(null);
  const more = () => expandedId() !== null && expandedId() === item()?.id;
  return (
    <Sheet
      open={draft() !== null}
      side={narrow() ? "bottom" : "right"}
      // 看的时候是半高的「瞄一眼」，改的时候直接铺满：表单要键盘和更多行。
      detents={narrow() ? (editing() ? ["large"] : ["medium", "large"]) : undefined}
      grabber={narrow()}
      footer={
        !editing() && draft() !== null ? (
          <ViewActions
            item={item}
            error={props.error}
            onEdit={props.onEdit}
            onDelete={props.onDelete}
            onToggleDone={props.onToggleDone}
            onAccept={props.onAccept}
          />
        ) : undefined
      }
      accessibilityLabel={
        draft()?.mode === "create" ? "新建日程" : draft()?.mode === "edit" ? "编辑日程" : "日程详情"
      }
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
      popupStyle={{ backgroundColor: c().sheetBg, width: narrow() ? undefined : METRICS.sheetWidth }}
      backdropStyle={{ backgroundColor: c().sheetScrim }}
    >
      <If when={draft() !== null}>
        {/* 桌面右侧面板从窗口顶边开始：先让出标题栏那一行，别和窗口按钮叠在一起。 */}
        <View class="flex-col" style={{ flex: 1, minHeight: 0, paddingTop: narrow() ? 0 : 52 }}>
          <If when={!editing()}>
            <ViewBody
              item={item}
              more={more}
              onToggleMore={() => expandedId.set(more() ? null : (item()?.id ?? null))}
              onClose={props.onClose}
              onCheckIn={props.onCheckIn}
              onOpenSource={props.onOpenSource}
            />
          </If>
          <If when={editing()}>
            <EditBody
              draft={() => draft()!}
              todayKey={props.todayKey}
              error={props.error}
              onChange={props.onChange}
              onCancel={props.onCancelEdit}
              onSave={props.onSave}
            />
          </If>
        </View>
      </If>
    </Sheet>
  );
}
