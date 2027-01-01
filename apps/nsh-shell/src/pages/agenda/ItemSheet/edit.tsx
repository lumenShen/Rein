// 编辑表单：顶栏（取消 / 保存）+ 基础字段 + 重复规则 + 附件。
// 开关、步进器、分段控件、输入框与动作按钮统一委托至 Apple Design 原语（零原始 `<Switch>`）。

import { Scroll, Text, View } from "nsh";
import { TimeField } from "nsh/base";
import { parseDateKey } from "../../../agenda/model";
import { DateField } from "../../../components/picker";
import { Icon } from "../../../components/Icon";
import { PRIORITY_LABEL } from "../../../lib/agendaPriority";
import {
  JS_DOW_LABEL,
  describeRecurrence,
  draftToRule,
  toggleWeekday,
  withMode,
} from "../../../lib/agendaRecurrence";
import { focusRing, palette } from "../../../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleStepper,
  AppleTextField,
  IosSegmentedControl,
  IosToggle,
} from "../../../ui/controls";
import { FieldRow } from "../shared";
import type { AgendaAttachmentDraft, AgendaSheetDraft } from "../types";
import { LockedRow } from "./cards";
import {
  PRIORITIES,
  RECURRENCE_MODES,
  dateLabel,
  fieldValue,
  minuteLabel,
  parseMinute,
  relativeLabel,
} from "./shared";

const PRIORITY_ITEMS = PRIORITIES.map((value) => ({
  id: value,
  label: PRIORITY_LABEL[value],
}));

const RECURRENCE_ITEMS = RECURRENCE_MODES.map((entry) => ({
  id: entry.mode,
  label: entry.label,
}));

export function EditBody(props: {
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
  const weekdayOrder = [1, 2, 3, 4, 5, 6, 0] as const;
  const fallbackDay = () => parseDateKey(draft().dateKey).getDay();
  const setAttachments = (next: readonly AgendaAttachmentDraft[]) =>
    props.onChange({ attachments: next });
  const patchAttachment = (index: number, patch: Partial<AgendaAttachmentDraft>) =>
    setAttachments(
      draft().attachments.map((attachment, current) =>
        current === index ? { ...attachment, ...patch } : attachment,
      ),
    );
  return (
    <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
      {/* 顶栏：取消 / 标题 / 保存。保存键一直在拇指够得到的位置。 */}
      <View class="flex-row items-center" style={{ height: 52, paddingLeft: 8, paddingRight: 8 }}>
        <View
          focusVisibleStyle={focusRing()}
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
        <View
          focusVisibleStyle={focusRing()}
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
        <AppleNoticeBanner
          tone="danger"
          text={props.error() ?? ""}
          style={{ marginLeft: 16, marginRight: 16, marginBottom: 8 }}
        />
      </If>

      <Scroll
        class="flex-col"
        style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
        contentStyle={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}
      >
        <View class="flex-col" style={card()}>
          <AppleTextField
            variant="grouped"
            value={draft().title}
            placeholder="标题"
            accessibilityLabel="标题"
            autoFocus={draft().mode === "create"}
            readonly={!business()}
            onChange={(value) => props.onChange({ title: value })}
            style={{ minHeight: 50 }}
            inputStyle={{ height: 50, fontSize: 17 }}
          />
        </View>

        {/* 业务字段：插件拥有时整体换成只读行 + 一句原因 */}
        <If when={business()}>
          <View class="flex-col" style={card()}>
            <FieldRow label="日期">
              <DateField
                value={draft().dateKey}
                onChange={(next) => {
                  if (next !== null) props.onChange({ dateKey: next });
                }}
                accessibilityLabel="日程日期"
                format={dateLabel}
              />
              <If when={relativeLabel(draft().dateKey, props.todayKey()) !== null}>
                <Text style={{ color: c().label3, fontSize: 11 }}>
                  {relativeLabel(draft().dateKey, props.todayKey())}
                </Text>
              </If>
            </FieldRow>
            <FieldRow label="全天">
              <IosToggle
                checked={draft().allDay}
                accessibilityLabel="全天"
                onChange={(checked) => props.onChange({ allDay: checked })}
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
            <IosSegmentedControl
              items={PRIORITY_ITEMS}
              activeId={draft().priority}
              size="small"
              variant="surface"
              accessibilityLabel="优先级"
              style={{ flex: 1 }}
              onChange={(next) => props.onChange({ priority: next as AgendaSheetDraft["priority"] })}
            />
          </FieldRow>
        </View>

        {/* 位置：注解字段，插件投影也能改。 */}
        <View class="flex-col" style={card()}>
          <FieldRow label="位置" last>
            <AppleTextField
              grow
              variant="filled"
              value={draft().location}
              placeholder="教室 / 房间 / 线上会议"
              accessibilityLabel="位置"
              readonly={!annotations()}
              onChange={(value) => props.onChange({ location: value })}
              style={{ minHeight: 40, backgroundColor: c().fill4 }}
              inputStyle={{ height: 40, fontSize: 15 }}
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
            <View style={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 12 }}>
              <IosSegmentedControl
                items={RECURRENCE_ITEMS}
                activeId={draft().recurrence.mode}
                size="small"
                variant="surface"
                accessibilityLabel="重复频率"
                onChange={(next) =>
                  props.onChange({
                    recurrence: withMode(
                      draft().recurrence,
                      next as AgendaSheetDraft["recurrence"]["mode"],
                    ),
                  })
                }
              />
            </View>
            <If when={draft().recurrence.mode === "weekly"}>
              <View class="flex-col" style={{ gap: 10, paddingLeft: 12, paddingRight: 12, paddingBottom: 12 }}>
                <View class="flex-row" style={{ gap: 6 }}>
                  {weekdayOrder.map((day) => {
                    const active = () => draft().recurrence.weekdays.includes(day);
                    return (
                      <AppleButton
                        label={JS_DOW_LABEL[day].slice(1)}
                        accessibilityLabel={`选择${JS_DOW_LABEL[day]}`}
                        size="small"
                        tone={active() ? "primary" : "default"}
                        selected={active()}
                        grow
                        onPress={() =>
                          props.onChange({
                            recurrence: toggleWeekday(draft().recurrence, day, fallbackDay()),
                          })
                        }
                        style={{ height: 32, borderRadius: 9, paddingLeft: 0, paddingRight: 0 }}
                      />
                    );
                  })}
                </View>
                <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                  <Text style={{ color: c().label2, fontSize: 13 }}>间隔</Text>
                  <AppleStepper
                    value={draft().recurrence.intervalWeeks}
                    valueText={`每 ${draft().recurrence.intervalWeeks} 周`}
                    min={1}
                    max={52}
                    step={1}
                    accessibilityLabel="重复间隔周数"
                    decrementLabel="减少间隔"
                    incrementLabel="增加间隔"
                    onChange={(next) =>
                      props.onChange({
                        recurrence: {
                          ...draft().recurrence,
                          mode: "weekly",
                          intervalWeeks: Math.max(1, next),
                        },
                      })
                    }
                  />
                </View>
              </View>
            </If>
            <View
              class="flex-row items-center"
              style={{ gap: 6, paddingLeft: 12, paddingRight: 12, paddingBottom: 12 }}
            >
              <Text style={{ color: c().label2, fontSize: 13 }}>截止</Text>
              <DateField
                value={draft().recurrence.untilKey}
                onChange={(next) =>
                  props.onChange({ recurrence: { ...draft().recurrence, untilKey: next } })
                }
                accessibilityLabel="重复截止日期"
                placeholder="不设截止"
                cleanable
              />
            </View>
          </View>
        </If>

        {/* 打卡：注解字段 */}
        <If when={annotations()}>
          <View class="flex-col" style={card()}>
            <FieldRow label="打卡">
              <IosToggle
                checked={draft().checkIn.enabled}
                accessibilityLabel="打卡"
                onChange={(checked) =>
                  props.onChange({
                    checkIn: { enabled: checked, need: Math.max(1, draft().checkIn.need) },
                  })
                }
              />
            </FieldRow>
            <If when={draft().checkIn.enabled}>
              <FieldRow label="目标" last>
                <AppleStepper
                  value={draft().checkIn.need}
                  valueText={`${draft().checkIn.need} 次`}
                  min={1}
                  max={999}
                  step={1}
                  accessibilityLabel="打卡目标次数"
                  decrementLabel="减少目标次数"
                  incrementLabel="增加目标次数"
                  onChange={(next) =>
                    props.onChange({
                      checkIn: { ...draft().checkIn, need: Math.max(1, Math.min(999, next)) },
                    })
                  }
                />
              </FieldRow>
            </If>
          </View>
        </If>

        <View class="flex-col" style={card()}>
          <AppleTextField
            variant="grouped"
            multiline
            value={draft().note}
            placeholder="备注"
            accessibilityLabel="备注"
            readonly={!annotations()}
            onChange={(value) => props.onChange({ note: value })}
            inputStyle={{ minHeight: 76, paddingTop: 12, paddingBottom: 12, fontSize: 15 }}
          />
        </View>

        {/* 附件：名称 + 地址 */}
        <If when={annotations()}>
          <View class="flex-col" style={card()}>
            <View class="flex-row items-center" style={{ gap: 6, padding: 12 }}>
              <Icon name="clip" size={13} color={c().label2} />
              <Text style={{ color: c().label3, fontSize: 11, fontWeight: 600 }}>
                {`附件 · ${String(draft().attachments.length)}`}
              </Text>
              <View style={{ flex: 1 }} />
              <AppleButton
                label="添加"
                icon="plus"
                accessibilityLabel="添加附件"
                size="small"
                tone="tinted"
                onPress={() =>
                  setAttachments([
                    ...draft().attachments,
                    {
                      id: `att-${String(Date.now())}-${String(draft().attachments.length)}`,
                      name: "",
                      uri: "",
                    },
                  ])
                }
              />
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
                  <AppleTextField
                    grow
                    variant="filled"
                    size="compact"
                    value={attachment.name}
                    placeholder="名称（必填）"
                    accessibilityLabel={`附件名称 ${String(index + 1)}`}
                    onChange={(value) => patchAttachment(index, { name: value })}
                    style={{ backgroundColor: c().fill4 }}
                  />
                  <AppleButton
                    icon="x"
                    accessibilityLabel={`删除附件 ${String(index + 1)}`}
                    tone="danger"
                    size="small"
                    onPress={() =>
                      setAttachments(draft().attachments.filter((_, current) => current !== index))
                    }
                  />
                </View>
                <AppleTextField
                  variant="filled"
                  size="compact"
                  value={attachment.uri}
                  placeholder="链接（https:// / file:// / 插件路由）"
                  accessibilityLabel={`附件地址 ${String(index + 1)}`}
                  onChange={(value) => patchAttachment(index, { uri: value })}
                  style={{ backgroundColor: c().fill4 }}
                  inputStyle={{ color: c().label2 }}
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
