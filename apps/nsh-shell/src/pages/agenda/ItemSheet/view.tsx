// 只读视图：头部 + 详情卡 + 底部操作区（编辑 / 完成 / 删除）。
//
// 从 `ItemSheet.tsx` 拆出。

import { Scroll, Text, View } from "nsh";
import { Sheet } from "nsh/base";
import { Icon } from "../../../components/Icon";
import { homeBarSlot } from "../../../lib/systemBars";
import { focusRing, palette } from "../../../theme";
import { PRIORITY_LABEL, priorityNeedsMark } from "../../../lib/agendaPriority";
import { AgendaChip, InfoRow, SheetButton, SourceDot } from "../shared";
import {
  AttachmentRows,
  BindingCard,
  CheckInCard,
  DetailCard,
  LockedRow,
  SlotFields,
} from "./cards";
import {
  STATUS_LABEL,
  dateLabel,
  durationLabel,
  minuteLabel,
  relativeLabel,
  shortDateLabel,
} from "./shared";
import type { AgendaSheetItem } from "../types";

export function ViewBody(props: {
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
export function ViewActions(props: {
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
