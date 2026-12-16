// 课表设置的二级页：账号与个人信息、时间校准、学期、日程同步策略。
//
// 为什么要独立一页，而不是继续挤在课表页顶部：
// - 手机端那条教务摘要卡（学校 · 学期 / 学生 · 上次同步）占了整屏宽的一整行，
//   每天都在看，却只在「换账号 / 看同步时间」时才用得上；课表页的空间应该留给格子。
// - 退出登录原先只挂在桌面左二栏里，手机上根本走不到——账号区搬到这里之后，
//   手机也有了完整的账号生命周期（登录 → 同步 → 退出）。
//
// 桌面端的左二栏（`TimetableListPane`）保持不变：它本来就是账号与周次的常驻列。

import { Text, View, signal } from "nsh";
import type { JSX } from "nsh";
import { Switch } from "nsh/base";
import { Icon } from "../components/Icon";
import {
  TIMETABLE_TIME_OFFSET_MAX,
  TIMETABLE_TIME_OFFSET_MIN,
  getSchoolSystem,
  type TimetableAccount,
  type TimetableSemester,
  type TimetableSettings,
} from "../lib/timetable";
import { focusRing, METRICS, palette } from "../theme";
import { formatSyncTime } from "./timetable/palette";
import type { TimetableNotice } from "./TimetablePage";

export interface TimetableSettingsPageProps {
  readonly narrow: boolean;
  readonly account: TimetableAccount | null;
  readonly semesters: readonly TimetableSemester[];
  readonly activeSemester: TimetableSemester | null;
  readonly settings: TimetableSettings;
  readonly autoProjectToAgenda: boolean;
  /** 用户从日程里删掉、当前不再投影的条目数（可一键恢复）。 */
  readonly hiddenProjectionCount: number;
  readonly syncing: boolean;
  readonly lastSyncedAt: number | null;
  readonly notice: TimetableNotice | null;
  readonly today?: Date;
  /** 时间校准：按分钟步进（正数 = 往后推迟）。 */
  readonly onStepOffset: (delta: number) => void;
  readonly onSetOffset: (minutes: number) => void;
  readonly onToggleAutoSync: (enabled: boolean) => void;
  readonly onToggleAutoProject: (enabled: boolean) => void;
  readonly onSyncNow: () => void;
  readonly onOpenLogin: () => void;
  readonly onLogout: (clearSyncedData: boolean) => void;
  readonly onRestoreHidden: () => void;
  readonly onSelectSemester: (semesterId: string) => void;
  readonly onDismissNotice: () => void;
}

/** 卡片：标题 + 可选说明 + 内容。整页的视觉单元。 */
function Card(props: {
  readonly title: string;
  readonly hint?: string;
  readonly children?: JSX.Element;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-col"
      style={{
        gap: 10,
        padding: 14,
        borderRadius: METRICS.cardRadiusNarrow,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
      }}
    >
      <View class="flex-col" style={{ gap: 2 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>{props.title}</Text>
        {props.hint ? (
          <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 17 }}>{props.hint}</Text>
        ) : null}
      </View>
      {props.children}
    </View>
  );
}

/** 一行「左说明 + 右开关」。 */
function SwitchRow(props: {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const c = () => palette();
  return (
    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>{props.label}</Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.hint}</Text>
      </View>
      <Switch
        checked={props.checked}
        accessibilityLabel={props.label}
        onChange={({ checked }) => props.onChange(checked)}
        style={{
          width: 44,
          height: 26,
          padding: 2,
          borderRadius: 13,
          backgroundColor: c().fill5,
          flexShrink: 0,
        }}
        checkedStyle={{ backgroundColor: c().accent }}
        thumbStyle={{
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: "#ffffff",
          transform: props.checked ? "translateX(18px)" : "translateX(0px)",
        }}
      />
    </View>
  );
}

/** 一个小胶囊按钮。 */
function PillButton(props: {
  readonly label: string;
  readonly icon?: "sync" | "user" | "x";
  readonly tone?: "plain" | "accent" | "danger";
  readonly disabled?: boolean;
  readonly grow?: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const bg = () =>
    props.tone === "accent" ? c().accent : props.tone === "danger" ? c().dangerSoft : c().fill2;
  const fg = () =>
    props.tone === "accent" ? c().accentContrast : props.tone === "danger" ? c().danger : c().label1;
  return (
    <View hitSlop={5} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.label}
      disabled={props.disabled === true}
      onPress={props.disabled === true ? undefined : props.onPress}
      class="flex-row items-center justify-center"
      style={{
        height: 34,
        gap: 5,
        flexGrow: props.grow === true ? 1 : 0,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 9,
        backgroundColor: bg(),
        boxShadow: props.tone === undefined ? `0 0 0 0.5px ${c().separator}` : undefined,
        opacity: props.disabled === true ? 0.5 : 1,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
    >
      {props.icon ? <Icon name={props.icon} size={13} color={fg()} /> : null}
      <Text style={{ color: fg(), fontSize: 12.5, fontWeight: 600 }}>{props.label}</Text>
    </View>
  );
}

export function TimetableSettingsPage(props: TimetableSettingsPageProps) {
  const c = () => palette();
  const schoolLabel = () =>
    props.account
      ? (getSchoolSystem(props.account.systemKind)?.shortName ?? props.account.systemKind)
      : null;
  /** 退出登录两步确认：教务账号退出后本地课表可能被清空，一次点击不能承担这个后果。 */
  const confirmLogout = signal(false);
  const clearDataOnLogout = signal(false);
  const offset = () => props.settings.timeOffsetMin;
  const offsetLabel = () =>
    offset() === 0 ? "未校准" : offset() > 0 ? `推迟 ${offset()} 分钟` : `提前 ${-offset()} 分钟`;

  return (
    <View
      class="flex-col"
      accessibilityLabel="课表设置"
      style={{
        width: "100%",
        maxWidth: 760,
        alignSelf: "center",
        gap: props.narrow ? 10 : 12,
        paddingBottom: props.narrow ? 0 : 72,
      }}
    >
      {props.notice ? (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="关闭课表提示"
          onPress={props.onDismissNotice}
          class="flex-row items-center justify-between"
          style={{
            gap: 8,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 9,
            paddingBottom: 9,
            borderRadius: 9,
            backgroundColor: props.notice.ok ? c().successSoft : c().dangerSoft,
          }}
        >
          <Text style={{ color: props.notice.ok ? c().successText : c().dangerText, fontSize: 12.5, flex: 1 }}>
            {props.notice.text}
          </Text>
          <Icon name="x" size={12} color={props.notice.ok ? c().success : c().danger} />
        </View>
      ) : null}

      {/* 个人信息（原先在课表页顶部的那条摘要卡，搬到这里） */}
      <Card
        title="教务账号"
        hint="个人信息来自教务系统，登录后自动同步；换学校或换账号都在这里。"
      >
        <View class="flex-col" style={{ gap: 2 }}>
          <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
            {schoolLabel()
              ? `${schoolLabel()} · ${props.activeSemester?.name ?? "课表"}`
              : "尚未绑定教务系统"}
          </Text>
          <Text class="truncate" style={{ color: c().label2, fontSize: 11.5 }}>
            {props.account
              ? [
                  props.account.studentName ?? props.account.username,
                  props.account.major,
                  props.account.adminclass,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "登录教务自动导入本学期课程与考试"}
          </Text>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            {props.account
              ? `${props.account.username} · ${formatSyncTime(props.lastSyncedAt)}`
              : "还没有登录记录"}
          </Text>
        </View>

        <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <If when={props.account !== null}>
            <PillButton
              label={props.syncing ? "同步中…" : "立即同步"}
              icon="sync"
              tone="accent"
              disabled={props.syncing}
              onPress={props.onSyncNow}
            />
          </If>
          <If when={props.account !== null}>
            <PillButton label="重新登录" icon="user" onPress={props.onOpenLogin} />
          </If>
          <If when={props.account === null}>
            <PillButton label="教务登录" icon="user" tone="accent" onPress={props.onOpenLogin} />
          </If>
        </View>

        {/* 退出登录（两步确认）——手机端原先没有这个入口 */}
        <If when={props.account !== null}>
          <View
            class="flex-col"
            style={{
              gap: 8,
              paddingTop: 10,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
            }}
          >
            <View hitSlop={13} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="退出时同时清除本地同步的课程与考试"
              onPress={() => clearDataOnLogout.set(!clearDataOnLogout())}
              class="flex-row items-center"
              style={{ gap: 8 }}
            >
              <View
                class="items-center justify-center"
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 5,
                  backgroundColor: clearDataOnLogout() ? c().danger : "transparent",
                  boxShadow: `0 0 0 1px ${clearDataOnLogout() ? c().danger : c().separator}`,
                }}
              >
                <If when={clearDataOnLogout()}>
                  <Icon name="check" size={11} color={c().accentContrast} />
                </If>
              </View>
              <Text style={{ color: c().label2, fontSize: 11.5 }}>同时清除本地同步的课程与考试</Text>
            </View>
            <View hitSlop={5} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={confirmLogout() ? "确认退出教务账号" : "退出教务账号"}
              onPress={() => {
                if (confirmLogout()) {
                  confirmLogout.set(false);
                  props.onLogout(clearDataOnLogout());
                  clearDataOnLogout.set(false);
                } else {
                  confirmLogout.set(true);
                }
              }}
              class="flex-row items-center justify-center"
              style={{
                height: 34,
                borderRadius: 9,
                backgroundColor: confirmLogout() ? c().danger : c().dangerSoft,
              }}
            >
              <Text
                style={{
                  color: confirmLogout() ? c().accentContrast : c().dangerText,
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                {confirmLogout() ? "再次点击确认退出" : "退出教务账号"}
              </Text>
            </View>
          </View>
        </If>
      </Card>

      {/* 时间校准 */}
      <Card
        title="时间校准"
        hint="教室墙上的钟比标准时间快、或者打铃总比时刻表晚几分钟时，用这里把整张课表往后推。课表时间轴与日程投影会一起偏移，详情里的原始时刻不变。"
      >
        <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
          <View class="flex-col" style={{ flex: 1, gap: 1 }}>
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>{offsetLabel()}</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {`范围 ${TIMETABLE_TIME_OFFSET_MIN} ~ +${TIMETABLE_TIME_OFFSET_MAX} 分钟 · 仅影响显示与日程`}
            </Text>
          </View>
          <View class="flex-row items-center" style={{ gap: 6 }}>
            <PillButton
              label="−5"
              disabled={offset() <= TIMETABLE_TIME_OFFSET_MIN}
              onPress={() => props.onStepOffset(-5)}
            />
            <PillButton
              label="+5"
              disabled={offset() >= TIMETABLE_TIME_OFFSET_MAX}
              onPress={() => props.onStepOffset(5)}
            />
          </View>
        </View>
        <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
          <Each of={[0, 5, 10, 15, 30]}>
            {(minutes) => (
              <View hitSlop={9} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={minutes() === 0 ? "不校准" : `推迟 ${minutes()} 分钟`}
                accessibilityState={{ selected: offset() === minutes() }}
                onPress={() => props.onSetOffset(minutes())}
                class="items-center justify-center"
                style={{
                  height: 26,
                  paddingLeft: 10,
                  paddingRight: 10,
                  borderRadius: 13,
                  backgroundColor: offset() === minutes() ? c().accentSoft : c().fill3,
                }}
              >
                <Text
                  style={{
                    color: offset() === minutes() ? c().accentText : c().label2,
                    fontSize: 11.5,
                    fontWeight: offset() === minutes() ? 600 : 400,
                  }}
                >
                  {minutes() === 0 ? "不校准" : `+${minutes()}`}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </Card>

      {/* 学期 */}
      <Card
        title="学期"
        hint={
          props.semesters.length > 1
            ? "课表与日程投影只覆盖当前学期；换学期后日程会立即重建。"
            : "当前只有这一个学期。登录教务后会自动带出全部学期。"
        }
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <If when={props.semesters.length === 0}>
            <Text style={{ color: c().label3, fontSize: 12 }}>
              还没有学期：登录教务或手动添加课程后自动创建。
            </Text>
          </If>
          <Each of={props.semesters}>
            {(semester) => (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={`切换到 ${semester().name}`}
                accessibilityState={{ selected: semester().id === props.activeSemester?.id }}
                onPress={() => props.onSelectSemester(semester().id)}
                class="flex-row items-center justify-between"
                style={{
                  gap: 8,
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderRadius: 9,
                  backgroundColor:
                    semester().id === props.activeSemester?.id ? c().accentSoft : c().fill2,
                }}
              >
                <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, flex: 1 }}>
                  {semester().name}
                </Text>
                <Text
                  style={{
                    color: semester().id === props.activeSemester?.id ? c().accentText : c().label3,
                    fontSize: 11,
                  }}
                >
                  {`${semester().totalWeeks} 周${semester().id === props.activeSemester?.id ? " · 当前" : ""}`}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </Card>

      {/* 日程 */}
      <Card title="日程" hint="课表投影成日程后，上课与考试会出现在日程的时间轴上。">
        <SwitchRow
          label="启动时自动同步"
          hint="每次打开应用后台拉一次教务并更新日程，改课、调教室都能跟上"
          checked={props.settings.autoSyncOnStart}
          onChange={props.onToggleAutoSync}
        />
        <View style={{ height: 0.5, backgroundColor: c().separator }} />
        <SwitchRow
          label="同步后自动写入日程"
          hint="课程按教学周展开，考试标为高优先级；关闭后不再新增/更新投影"
          checked={props.autoProjectToAgenda}
          onChange={props.onToggleAutoProject}
        />
        <If when={props.hiddenProjectionCount > 0}>
          <View style={{ height: 0.5, backgroundColor: c().separator }} />
        </If>
        <If when={props.hiddenProjectionCount > 0}>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <View class="flex-col" style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>
                {`已从日程移除 ${props.hiddenProjectionCount} 条`}
              </Text>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                这些课次不会在同步时自动写回；恢复后下一次投影会重新出现。
              </Text>
            </View>
            <PillButton label="恢复" onPress={props.onRestoreHidden} />
          </View>
        </If>
      </Card>
    </View>
  );
}
