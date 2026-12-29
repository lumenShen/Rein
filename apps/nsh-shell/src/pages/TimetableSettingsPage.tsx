// 课表设置的二级页：账号与个人信息、时间校准、学期、日程同步策略。
//
// 所有卡片、横幅、开关行、复选框、步进器与胶囊按钮均统一委托至 Apple Design 原语。

import { Text, View, signal } from "nsh";
import {
  TIMETABLE_TIME_OFFSET_MAX,
  TIMETABLE_TIME_OFFSET_MIN,
  getSchoolSystem,
  type TimetableAccount,
  type TimetableSemester,
  type TimetableSettings,
} from "../lib/timetable";
import { focusRing, METRICS, palette } from "../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleSectionCard,
  AppleSwitchRow,
  IosStepper,
  MacCheckbox,
} from "../ui/controls";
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

export function TimetableSettingsPage(props: TimetableSettingsPageProps) {
  const c = () => palette();
  const schoolLabel = () =>
    props.account
      ? (getSchoolSystem(props.account.systemKind)?.shortName ?? props.account.systemKind)
      : null;
  const confirmLogout = signal(false);
  const clearDataOnLogout = signal(false);
  const offset = () => props.settings.timeOffsetMin;
  const offsetLabel = () =>
    offset() === 0 ? "未校准" : offset() > 0 ? `推迟 ${offset()} 分钟` : `提前 ${-offset()} 分钟`;
  const cardRadiusStyle = () => ({ borderRadius: METRICS.cardRadiusNarrow });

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
        <AppleNoticeBanner
          tone={props.notice.ok ? "success" : "danger"}
          text={props.notice.text}
          narrow={props.narrow}
          onDismiss={props.onDismissNotice}
          dismissLabel="关闭课表提示"
        />
      ) : null}

      {/* 个人信息 */}
      <AppleSectionCard
        title="教务账号"
        note="个人信息来自教务系统，登录后自动同步；换学校或换账号都在这里。"
        narrow={props.narrow}
        style={cardRadiusStyle()}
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
            <AppleButton
              label={props.syncing ? "同步中…" : "立即同步"}
              icon="sync"
              narrow={props.narrow}
              tone="primary"
              disabled={props.syncing}
              onPress={props.onSyncNow}
            />
          </If>
          <If when={props.account !== null}>
            <AppleButton
              label="重新登录"
              icon="user"
              narrow={props.narrow}
              onPress={props.onOpenLogin}
            />
          </If>
          <If when={props.account === null}>
            <AppleButton
              label="教务登录"
              icon="user"
              narrow={props.narrow}
              tone="primary"
              onPress={props.onOpenLogin}
            />
          </If>
        </View>

        {/* 退出登录（两步确认） */}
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
            <MacCheckbox
              checked={clearDataOnLogout()}
              label="同时清除本地同步的课程与考试"
              accessibilityLabel="退出时同时清除本地同步的课程与考试"
              tone="danger"
              size="large"
              onChange={(next) => clearDataOnLogout.set(next)}
            />
            <AppleButton
              label={confirmLogout() ? "再次点击确认退出" : "退出教务账号"}
              accessibilityLabel={confirmLogout() ? "确认退出教务账号" : "退出教务账号"}
              narrow={props.narrow}
              tone={confirmLogout() ? "dangerSolid" : "danger"}
              fullWidth
              onPress={() => {
                if (confirmLogout()) {
                  confirmLogout.set(false);
                  props.onLogout(clearDataOnLogout());
                  clearDataOnLogout.set(false);
                } else {
                  confirmLogout.set(true);
                }
              }}
            />
          </View>
        </If>
      </AppleSectionCard>

      {/* 时间校准 */}
      <AppleSectionCard
        title="时间校准"
        note="教室墙上的钟比标准时间快、或者打铃总比时刻表晚几分钟时，用这里把整张课表往后推。课表时间轴与日程投影会一起偏移，详情里的原始时刻不变。"
        narrow={props.narrow}
        style={cardRadiusStyle()}
      >
        <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
          <View class="flex-col" style={{ flex: 1, gap: 1 }}>
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>{offsetLabel()}</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {`范围 ${TIMETABLE_TIME_OFFSET_MIN} ~ +${TIMETABLE_TIME_OFFSET_MAX} 分钟 · 仅影响显示与日程`}
            </Text>
          </View>
          <IosStepper
            value={offset()}
            min={TIMETABLE_TIME_OFFSET_MIN}
            max={TIMETABLE_TIME_OFFSET_MAX}
            step={5}
            accessibilityLabel="时间校准步进"
            decrementLabel="−5"
            incrementLabel="+5"
            onChange={(next) => props.onStepOffset(next - offset())}
          />
        </View>
        <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
          <Each of={[0, 5, 10, 15, 30]}>
            {(minutes) => (
              <AppleButton
                label={minutes() === 0 ? "不校准" : `+${minutes()}`}
                accessibilityLabel={minutes() === 0 ? "不校准" : `推迟 ${minutes()} 分钟`}
                narrow={props.narrow}
                size="small"
                selected={offset() === minutes()}
                onPress={() => props.onSetOffset(minutes())}
              />
            )}
          </Each>
        </View>
      </AppleSectionCard>

      {/* 学期 */}
      <AppleSectionCard
        title="学期"
        note={
          props.semesters.length > 1
            ? "课表与日程投影只覆盖当前学期；换学期后日程会立即重建。"
            : "当前只有这一个学期。登录教务后会自动带出全部学期。"
        }
        narrow={props.narrow}
        style={cardRadiusStyle()}
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <If when={props.semesters.length === 0}>
            <Text style={{ color: c().label3, fontSize: 12 }}>
              还没有学期：登录教务或手动添加课程后自动创建。
            </Text>
          </If>
          <Each of={props.semesters}>
            {(semester) => (
              <View
                focusVisibleStyle={focusRing()}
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
      </AppleSectionCard>

      {/* 日程 */}
      <AppleSectionCard
        title="日程"
        note="课表投影成日程后，上课与考试会出现在日程的时间轴上。"
        narrow={props.narrow}
        style={cardRadiusStyle()}
      >
        <AppleSwitchRow
          label="启动时自动同步"
          hint="每次打开应用后台拉一次教务并更新日程，改课、调教室都能跟上"
          checked={props.settings.autoSyncOnStart}
          narrow={props.narrow}
          onChange={props.onToggleAutoSync}
        />
        <View style={{ height: 0.5, backgroundColor: c().separator }} />
        <AppleSwitchRow
          label="同步后自动写入日程"
          hint="课程按教学周展开，考试标为高优先级；关闭后不再新增/更新投影"
          checked={props.autoProjectToAgenda}
          narrow={props.narrow}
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
            <AppleButton label="恢复" narrow={props.narrow} onPress={props.onRestoreHidden} />
          </View>
        </If>
      </AppleSectionCard>
    </View>
  );
}
