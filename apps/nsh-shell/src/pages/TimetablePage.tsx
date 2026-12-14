// 课表主页面：整合周课表网格、考试安排与全部课程目录，以及首次引导空态与窄屏操控条。
//
// 桌面端与左二栏 `TimetableListPane` 及顶部 `Toolbar` 协同构成 macOS 27 三栏工作台；
// 移动端通过顶部紧凑控制条与底部悬浮切换胶囊构成 iOS 27 单列体验。

import { Text, View } from "nsh";
import { Icon } from "../components/Icon";
import {
  getSchoolSystem,
  listSchoolSystems,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../lib/timetable";
import { METRICS, palette } from "../theme";
import { CoursesView } from "./timetable/CoursesView";
import { ExamsView } from "./timetable/ExamsView";
import { TIMETABLE_TAB_ITEMS, formatSyncTime, type TimetableTab } from "./timetable/palette";
import { WeekGrid } from "./timetable/WeekGrid";

export interface TimetableNotice {
  readonly ok: boolean;
  readonly text: string;
}

export interface TimetablePageProps {
  readonly tab: TimetableTab;
  readonly narrow: boolean;
  readonly account: TimetableAccount | null;
  readonly semesters: readonly TimetableSemester[];
  readonly activeSemester: TimetableSemester | null;
  readonly selectedWeek: number;
  readonly currentWeek: number | null;
  readonly courses: readonly TimetableCourseSession[];
  readonly exams: readonly TimetableExam[];
  readonly selectedCourseId: string | null;
  readonly selectedExamId: string | null;
  readonly showWeekend: boolean;
  readonly showNonCurrentWeek: boolean;
  readonly syncing: boolean;
  readonly lastSyncedAt: number | null;
  readonly notice: TimetableNotice | null;
  readonly today?: Date;
  readonly onTabChange: (tab: TimetableTab) => void;
  readonly onStepWeek: (delta: -1 | 1) => void;
  readonly onGoCurrentWeek: () => void;
  readonly onSelectCourse: (courseId: string) => void;
  readonly onSelectExam: (examId: string) => void;
  readonly onToggleWeekend: () => void;
  readonly onToggleNonCurrentWeek: () => void;
  readonly onOpenLogin: () => void;
  readonly onSyncNow: () => void;
  readonly onOpenEditor: (mode: "course" | "exam") => void;
  readonly onDismissNotice: () => void;
}

export function TimetablePage(props: TimetablePageProps) {
  const c = () => palette();
  const isEmpty = () => props.courses.length === 0 && props.exams.length === 0;
  const totalWeeks = () => Math.max(1, props.activeSemester?.totalWeeks ?? 18);
  const schoolLabel = () =>
    props.account ? (getSchoolSystem(props.account.systemKind)?.shortName ?? props.account.systemKind) : null;

  return (
    <View
      class="flex-col"
      accessibilityLabel="课表"
      style={{
        width: "100%",
        maxWidth: 1120,
        alignSelf: "center",
        gap: props.narrow ? 10 : 12,
        paddingBottom: props.narrow ? 0 : 72,
      }}
    >
      {/* 同步结果通知条 */}
      {props.notice ? (
        <View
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
          <Text style={{ color: props.notice.ok ? c().success : c().danger, fontSize: 12.5, flex: 1 }}>
            {props.notice.text}
          </Text>
          <Icon name="x" size={12} color={props.notice.ok ? c().success : c().danger} />
        </View>
      ) : null}

      {/* 窄屏专属顶部概览与切换（桌面端由左二栏与工具栏承担，不重复堆砌） */}
      {props.narrow ? (
        <View class="flex-col" style={{ gap: 8 }}>
          {/* 窄屏教务摘要条 */}
          <View
            class="flex-row items-center justify-between"
            style={{
              gap: 8,
              paddingLeft: 12,
              paddingRight: 10,
              paddingTop: 9,
              paddingBottom: 9,
              borderRadius: 12,
              backgroundColor: c().panelBg,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                {schoolLabel()
                  ? `${schoolLabel()} · ${props.activeSemester?.name ?? "课表"}`
                  : "尚未绑定教务系统"}
              </Text>
              <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                {props.account
                  ? `${props.account.studentName ?? props.account.username} · ${formatSyncTime(props.lastSyncedAt)}`
                  : "登录教务自动导入本学期课程与考试"}
              </Text>
            </View>
            {props.account ? (
              <View
                role="button"
                accessibilityLabel="立即同步"
                onPress={props.syncing ? undefined : props.onSyncNow}
                class="flex-row items-center"
                style={{
                  gap: 4,
                  height: 28,
                  paddingLeft: 10,
                  paddingRight: 10,
                  borderRadius: 14,
                  backgroundColor: c().accentSoft,
                }}
              >
                <Icon name="sync" size={12} color={c().accent} />
                <Text style={{ color: c().accent, fontSize: 11.5, fontWeight: 600 }}>
                  {props.syncing ? "同步中" : "同步"}
                </Text>
              </View>
            ) : (
              <View
                role="button"
                accessibilityLabel="登录教务"
                onPress={props.onOpenLogin}
                class="flex-row items-center"
                style={{
                  height: 28,
                  paddingLeft: 12,
                  paddingRight: 12,
                  borderRadius: 14,
                  backgroundColor: c().accent,
                }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 11.5, fontWeight: 600 }}>
                  教务登录
                </Text>
              </View>
            )}
          </View>

          {/* 窄屏视图分段 + 周次步进器 */}
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <View
              class="flex-row items-center"
              style={{
                padding: 2,
                borderRadius: METRICS.segRadius,
                backgroundColor: c().fill3,
                gap: 2,
              }}
            >
              {TIMETABLE_TAB_ITEMS.map((item) => {
                const active = props.tab === item.id;
                const badge =
                  item.id === "exams" && props.exams.length > 0 ? ` ${props.exams.length}` : "";
                return (
                  <View
                    role="button"
                    accessibilityLabel={item.label}
                    accessibilityState={{ selected: active }}
                    onPress={() => props.onTabChange(item.id)}
                    style={{
                      height: 26,
                      paddingLeft: 10,
                      paddingRight: 10,
                      borderRadius: METRICS.segBtnRadius,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: active ? c().ctlBg : "transparent",
                      boxShadow: active ? c().ctlShadow : undefined,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? c().label1 : c().label2,
                        fontSize: 12,
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {`${item.label}${badge}`}
                    </Text>
                  </View>
                );
              })}
            </View>

            {props.tab === "week" ? (
              <View class="flex-row items-center" style={{ gap: 4 }}>
                <View
                  role="button"
                  accessibilityLabel="上一周"
                  onPress={() => props.onStepWeek(-1)}
                  class="items-center justify-center"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    backgroundColor: c().panelBg,
                    boxShadow: `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <Icon name="chevL" size={13} color={c().label1} />
                </View>
                <View
                  role="button"
                  accessibilityLabel="回到本周"
                  onPress={props.onGoCurrentWeek}
                  class="items-center justify-center"
                  style={{
                    height: 28,
                    paddingLeft: 8,
                    paddingRight: 8,
                    borderRadius: 7,
                    backgroundColor: c().panelBg,
                    boxShadow: `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <Text style={{ color: c().label1, fontSize: 11.5, fontWeight: 600 }}>
                    {`第${props.selectedWeek}/${totalWeeks()}周`}
                  </Text>
                </View>
                <View
                  role="button"
                  accessibilityLabel="下一周"
                  onPress={() => props.onStepWeek(1)}
                  class="items-center justify-center"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    backgroundColor: c().panelBg,
                    boxShadow: `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <Icon name="chevR" size={13} color={c().label1} />
                </View>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* 首次空态：清晰可执行的引导（不展示空壳网格让用户摸不着头脑） */}
      {isEmpty() && props.tab === "week" ? (
        <View
          class="flex-col"
          style={{
            gap: 16,
            padding: props.narrow ? 20 : 28,
            borderRadius: 14,
            backgroundColor: c().panelBg,
            boxShadow: `0 0 0 0.5px ${c().separator}`,
          }}
        >
          <View class="flex-row items-center" style={{ gap: 12 }}>
            <View
              class="items-center justify-center"
              style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                backgroundColor: c().accentSoft,
                flexShrink: 0,
              }}
            >
              <Icon name="grid" size={22} color={c().accent} />
            </View>
            <View class="flex-col" style={{ gap: 3, flex: 1 }}>
              <Text style={{ color: c().label1, fontSize: 17, fontWeight: 600 }}>
                导入学期课表与考试安排
              </Text>
              <Text style={{ color: c().label2, fontSize: 13 }}>
                登录教务账号后，本学期的全部课程与考试会自动保存到本地，并投影到日程时间轴。
              </Text>
            </View>
          </View>

          <View class="flex-row items-center" style={{ gap: 10, flexWrap: "wrap" }}>
            <View
              role="button"
              testID="timetable-empty-login"
              accessibilityLabel="登录学校教务系统"
              onPress={props.onOpenLogin}
              class="flex-row items-center justify-center"
              style={{
                height: 36,
                paddingLeft: 16,
                paddingRight: 16,
                gap: 6,
                borderRadius: 9,
                backgroundColor: c().accent,
              }}
            >
              <Icon name="user" size={14} color={c().accentContrast} />
              <Text style={{ color: c().accentContrast, fontSize: 13, fontWeight: 600 }}>
                登录教务系统同步
              </Text>
            </View>

            <View
              role="button"
              accessibilityLabel="手动添加课程"
              onPress={() => props.onOpenEditor("course")}
              class="flex-row items-center justify-center"
              style={{
                height: 36,
                paddingLeft: 14,
                paddingRight: 14,
                gap: 5,
                borderRadius: 9,
                backgroundColor: c().ctlBg,
                boxShadow: c().ctlShadow,
              }}
            >
              <Icon name="plus" size={14} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 13 }}>手动添加课程</Text>
            </View>

            <View
              role="button"
              accessibilityLabel="手动添加考试"
              onPress={() => props.onOpenEditor("exam")}
              class="flex-row items-center justify-center"
              style={{
                height: 36,
                paddingLeft: 14,
                paddingRight: 14,
                gap: 5,
                borderRadius: 9,
                backgroundColor: c().ctlBg,
                boxShadow: c().ctlShadow,
              }}
            >
              <Icon name="calendar" size={14} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 13 }}>手动添加考试</Text>
            </View>
          </View>

          <View
            class="flex-col"
            style={{
              gap: 6,
              paddingTop: 12,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
            }}
          >
            <Text style={{ color: c().label3, fontSize: 11.5, fontWeight: 600 }}>
              已注册教务适配器
            </Text>
            <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {listSchoolSystems().map((spec) => (
                <View
                  role="button"
                  accessibilityLabel={`使用 ${spec.shortName} 适配器登录`}
                  onPress={props.onOpenLogin}
                  class="flex-row items-center"
                  style={{
                    gap: 6,
                    paddingLeft: 10,
                    paddingRight: 10,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderRadius: 8,
                    backgroundColor: c().fill2,
                    boxShadow: `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
                    {spec.shortName}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 11 }}>
                    {spec.supportsExams ? "课程 · 考试" : "课程"}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      ) : props.tab === "week" ? (
        <WeekGrid
          semester={props.activeSemester}
          week={props.selectedWeek}
          currentWeek={props.currentWeek}
          courses={props.courses}
          exams={props.exams}
          selectedCourseId={props.selectedCourseId}
          showWeekend={props.showWeekend}
          showNonCurrentWeek={props.showNonCurrentWeek}
          narrow={props.narrow}
          today={props.today}
          onSelectCourse={props.onSelectCourse}
          onSelectExam={props.onSelectExam}
          onToggleWeekend={props.onToggleWeekend}
          onToggleNonCurrentWeek={props.onToggleNonCurrentWeek}
        />
      ) : props.tab === "exams" ? (
        <ExamsView
          exams={props.exams}
          selectedExamId={props.selectedExamId}
          narrow={props.narrow}
          today={props.today}
          onSelectExam={props.onSelectExam}
          onAddExam={() => props.onOpenEditor("exam")}
          onOpenLogin={props.onOpenLogin}
        />
      ) : (
        <CoursesView
          courses={props.courses}
          totalCredits={props.account?.totalCredits}
          narrow={props.narrow}
          onSelectCourse={props.onSelectCourse}
          onAddCourse={() => props.onOpenEditor("course")}
        />
      )}
    </View>
  );
}
