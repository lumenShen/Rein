// 课表主页面：整合周课表网格、考试安排与全部课程目录，以及首次引导空态。
//
// 桌面端与左二栏 `TimetableListPane` 及顶部 `Toolbar` 协同构成 macOS 27 三栏工作台；
// 移动端是单列体验：顶部只留标题与两颗动作键，视图切换与周次步进放在壳的底部悬浮行
// （与日程页同款），页面本身不再重复一整套控制条。

import { Text, View } from "nsh";
import { Icon } from "../components/Icon";
import {
  listSchoolSystems,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../lib/timetable";
import { focusRing, METRICS, palette } from "../theme";
import { CoursesView } from "./timetable/CoursesView";
import { ExamsView } from "./timetable/ExamsView";
import type { TimetableTab } from "./timetable/palette";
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
  /** 时间校准（分钟）：时间轴整体后移的分钟数，见「课表设置」。 */
  readonly timeOffsetMin: number;
  readonly notice: TimetableNotice | null;
  readonly today?: Date;
  readonly onTabChange: (tab: TimetableTab) => void;
  readonly onStepWeek: (delta: -1 | 1) => void;
  readonly onGoCurrentWeek: () => void;
  readonly onSelectCourse: (courseId: string) => void;
  readonly onSelectExam: (examId: string) => void;
  readonly onToggleWeekend: () => void;
  readonly onToggleNonCurrentWeek: () => void;
  readonly onOpenLogin: (preferredSystemKind?: string) => void;
  readonly onOpenSettings: () => void;
  readonly onSyncNow: () => void;
  readonly onOpenEditor: (mode: "course" | "exam") => void;
  readonly onDismissNotice: () => void;
}

export function TimetablePage(props: TimetablePageProps) {
  const c = () => palette();
  const isEmpty = () => props.courses.length === 0 && props.exams.length === 0;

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


      {/* 首次空态：清晰可执行的引导（不展示空壳网格让用户摸不着头脑） */}
      {isEmpty() && props.tab === "week" ? (
        <View
          class="flex-col"
          style={{
            gap: 16,
            padding: props.narrow ? 20 : 28,
            borderRadius: METRICS.cardRadiusNarrow,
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
            <View hitSlop={4} focusVisibleStyle={focusRing()}
              role="button"
              testID="timetable-empty-login"
              accessibilityLabel="登录学校教务系统"
              onPress={() => props.onOpenLogin()}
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

            <View hitSlop={4} focusVisibleStyle={focusRing()}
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

            <View hitSlop={4} focusVisibleStyle={focusRing()}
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
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="打开课表设置"
              onPress={props.onOpenSettings}
              class="flex-row items-center"
              style={{ gap: 6 }}
            >
              <Icon name="gear" size={13} color={c().label2} />
              <Text style={{ color: c().label2, fontSize: 12 }}>
                课表设置：时间校准、启动自动同步、退出登录
              </Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 11.5, fontWeight: 600 }}>
              已注册教务适配器
            </Text>
            <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {listSchoolSystems().map((spec) => (
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`使用 ${spec.shortName} 适配器登录`}
                  onPress={() => props.onOpenLogin(spec.kind)}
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
          timeOffsetMin={props.timeOffsetMin}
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
          onOpenLogin={() => props.onOpenLogin()}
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
