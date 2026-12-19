// 编辑表单：顶栏（取消 / 保存）+ 基础字段 + 重复规则 + 附件。
//
// 从 `ItemSheet.tsx` 拆出。**本文件仍是全文件里最大的一块（约 590 行）**，
// 下一个拆分点是「基础字段 / 重复规则 / 附件编辑器」三段各自独立成组件；
// 它们目前共用 8 个闭包（palette、draft、onChange 派生的 setter），
// 拆的时候要么把这些闭包改成参数，要么一并搬进子组件，不能只搬 JSX。

import { Scroll, Text, View } from "nsh";
import { Input, Switch, TimeField } from "nsh/base";
import { addDays, parseDateKey } from "../../../agenda/model";
import { Icon } from "../../../components/Icon";
import {
  JS_DOW_LABEL,
  draftToRule,
  toggleWeekday,
  withMode,
} from "../../../lib/agendaRecurrence";
import { focusRing, inputThemeColors, palette } from "../../../theme";
import { FieldRow, SheetButton, pad2 } from "../shared";
import type { AgendaAttachmentDraft, AgendaSheetDraft } from "../types";
import { PRIORITY_LABEL } from "../../../lib/agendaPriority";
import { describeRecurrence } from "../../../lib/agendaRecurrence";
import { LockedRow, ToggleButton } from "./cards";
import {
  PRIORITIES,
  RECURRENCE_MODES,
  dateLabel,
  fieldValue,
  minuteLabel,
  parseMinute,
  relativeLabel,
  shortDateLabel,
} from "./shared";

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

