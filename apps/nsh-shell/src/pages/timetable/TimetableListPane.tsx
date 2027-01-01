// 课表桌面端左二栏（300px 宽，对齐 `ListPane` 与 macOS 27 三栏材质）：
// 1. 教务账号与同步状态条（学校 / 学号 / 专业 / 快捷同步）；
// 2. 学期切换与教学周跳转矩阵（当前周高亮，含考试的周次标以提示点）；
// 3. 近期考试倒计时（随时一眼看到下一场考试还有几天）；
// 4. 今日课程快览。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { RubberBandScrollView } from "../../components/RubberBandScrollView.tsx";
import {
  buildWeekColumns,
  examCountdown,
  getSchoolSystem,
  isoWeekdayOfYmd,
  ymdOfDate,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../../lib/timetable";
import { focusRing, METRICS, palette, withAlpha } from "../../theme";
import {
  TIMETABLE_MONO_FONT,
  courseSwatch,
  formatShortCnDate,
  formatSyncTime,
} from "./palette";

export interface TimetableListPaneProps {
  readonly account: TimetableAccount | null;
  readonly semesters: readonly TimetableSemester[];
  readonly activeSemester: TimetableSemester | null;
  readonly selectedWeek: number;
  readonly currentWeek: number | null;
  readonly courses: readonly TimetableCourseSession[];
  readonly exams: readonly TimetableExam[];
  readonly syncing: boolean;
  readonly lastSyncedAt: number | null;
  readonly today?: Date;
  readonly onSelectSemester: (semesterId: string) => void;
  readonly onSelectWeek: (week: number) => void;
  readonly onOpenLogin: () => void;
  readonly onSyncNow: () => void;
  readonly onSelectCourse: (courseId: string) => void;
  readonly onSelectExam: (examId: string) => void;
  readonly onOpenExamsTab: () => void;
}

export function TimetableListPane(props: TimetableListPaneProps) {
  const c = () => palette();
  const todayDate = () => props.today ?? new Date();
  const todayYmd = () => ymdOfDate(todayDate());
  const todayIso = () => isoWeekdayOfYmd(todayYmd());

  const schoolName = () => {
    const acc = props.account;
    if (!acc) return "未绑定教务";
    return getSchoolSystem(acc.systemKind)?.shortName ?? acc.systemKind;
  };

  const totalWeeks = () => Math.max(1, props.activeSemester?.totalWeeks ?? 18);

  // 计算哪些教学周包含考试，用于在周次网格里打点提示
  const examWeeks = () => {
    const set = new Set<number>();
    const sem = props.activeSemester;
    if (!sem || props.exams.length === 0) return set;
    for (let w = 1; w <= totalWeeks(); w += 1) {
      const cols = buildWeekColumns(sem, w, todayDate());
      const from = cols[0]?.dateKey;
      const to = cols[6]?.dateKey;
      if (from && to && props.exams.some((e) => e.date >= from && e.date <= to)) {
        set.add(w);
      }
    }
    return set;
  };

  const upcomingExams = () =>
    props.exams
      .filter((e) => examCountdown(e, todayDate()).urgency !== "done")
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
      .slice(0, 5);

  const todayCourses = () => {
    const wk = props.currentWeek ?? props.selectedWeek;
    return props.courses
      .filter((item) => item.weekday === todayIso() && item.weeks.includes(wk))
      .sort((a, b) => a.startUnit - b.startUnit || a.startTime.localeCompare(b.startTime));
  };

  const weekNumbers = () => Array.from({ length: totalWeeks() }, (_, idx) => idx + 1);

  return (
    <View
      class="flex-col"
      style={{
        width: METRICS.listW,
        flexShrink: 0,
        minHeight: 0,
        backgroundColor: c().listBg,
        borderRightWidth: 1,
        borderRightColor: c().separator,
      }}
    >
      {/* 顶部栏（对齐 ListPane headH=52） */}
      <View
        class="flex-row items-center justify-between"
        style={{
          height: METRICS.headH,
          paddingLeft: 14,
          paddingRight: 12,
          borderBottomWidth: 1,
          borderBottomColor: c().separator,
          flexShrink: 0,
        }}
      >
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>课表</Text>
          {props.activeSemester ? (
            <Text style={{ color: c().label3, fontSize: 11, fontVariant: ["tabular-nums"] }}>
              {`第 ${props.selectedWeek}/${totalWeeks()} 周`}
            </Text>
          ) : null}
        </View>
        <View hitSlop={9} focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={props.account ? "管理教务账号" : "登录教务系统"}
          onPress={props.onOpenLogin}
          class="flex-row items-center"
          style={{
            height: 26,
            paddingLeft: 8,
            paddingRight: 8,
            gap: 4,
            borderRadius: 6,
            backgroundColor: props.account ? c().fill3 : c().accentSoft,
          }}
          hoverStyle={{ backgroundColor: c().fill4 }}
        >
          <Icon name="user" size={12} color={props.account ? c().label2 : c().accent} />
          <Text
            style={{
              color: props.account ? c().label1 : c().accentText,
              fontSize: 11.5,
              fontWeight: 500,
            }}
          >
            {props.account ? "账号" : "登录"}
          </Text>
        </View>
      </View>

      <RubberBandScrollView class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        <View class="flex-col" style={{ padding: 12, gap: 14 }}>
          {/* 1. 教务账号连接块 */}
          <View
            class="flex-col"
            style={{
              gap: 8,
              padding: 11,
              borderRadius: METRICS.radiusCard,
              backgroundColor: c().panelBg,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            {props.account ? (
              <View class="flex-col" style={{ gap: 6 }}>
                <View class="flex-row items-center justify-between" style={{ gap: 6 }}>
                  <View class="flex-row items-center" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                    <View
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: c().success,
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      class="truncate"
                      style={{ color: c().label1, fontSize: 12.5, fontWeight: 600 }}
                    >
                      {schoolName()}
                    </Text>
                  </View>
                  <View hitSlop={11} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="重新同步课表与考试"
                    onPress={props.syncing ? undefined : props.onSyncNow}
                    class="flex-row items-center"
                    style={{
                      gap: 4,
                      paddingLeft: 7,
                      paddingRight: 7,
                      height: 22,
                      borderRadius: 5,
                      backgroundColor: c().accentSoft,
                      opacity: props.syncing ? 0.55 : 1,
                    }}
                  >
                    <Icon name="sync" size={11} color={c().accent} />
                    <Text style={{ color: c().accentText, fontSize: 11, fontWeight: 600 }}>
                      {props.syncing ? "同步中" : "同步"}
                    </Text>
                  </View>
                </View>

                <Text class="truncate" style={{ color: c().label2, fontSize: 11.5 }}>
                  {[
                    props.account.studentName,
                    props.account.studentCode ?? props.account.username,
                    props.account.major,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>

                <Text style={{ color: c().label3, fontSize: 11 }}>
                  {formatSyncTime(props.lastSyncedAt)}
                </Text>
              </View>
            ) : (
              <View class="flex-col" style={{ gap: 7 }}>
                <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: 600 }}>
                  教务系统未连接
                </Text>
                <Text style={{ color: c().label2, fontSize: 11.5 }}>
                  登录后自动保存本学期课程与考试，并同步到日程。
                </Text>
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="立即登录教务系统"
                  onPress={props.onOpenLogin}
                  class="flex-row items-center justify-center"
                  style={{
                    height: 28,
                    borderRadius: 7,
                    backgroundColor: c().accent,
                  }}
                >
                  <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                    登录教务系统
                  </Text>
                </View>
              </View>
            )}
          </View>

          {/* 2. 学期与周次跳转 */}
          <View class="flex-col" style={{ gap: 7 }}>
            <View class="flex-row items-center justify-between" style={{ paddingLeft: 2, paddingRight: 2 }}>
              <Text style={{ color: c().label2, fontSize: 11.5, fontWeight: 600 }}>
                {props.activeSemester?.name ?? "教学周"}
              </Text>
              {props.activeSemester ? (
                <Text style={{ color: c().label3, fontSize: 11, fontFamily: TIMETABLE_MONO_FONT }}>
                  {`${props.activeSemester.startDate.slice(5)}~${props.activeSemester.endDate.slice(5)}`}
                </Text>
              ) : null}
            </View>

            {props.semesters.length > 1 ? (
              <View class="flex-row" style={{ gap: 4, flexWrap: "wrap" }}>
                {props.semesters.slice(0, 6).map((sem) => {
                  const active = sem.id === props.activeSemester?.id;
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`切换学期 ${sem.name}`}
                      onPress={() => props.onSelectSemester(sem.id)}
                      style={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 3,
                        paddingBottom: 3,
                        borderRadius: 6,
                        backgroundColor: active ? c().accentSoft : c().fill3,
                      }}
                    >
                      <Text
                        style={{
                          color: active ? c().accentText : c().label2,
                          fontSize: 11,
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        {sem.name}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}

            <View
              class="flex-row"
              style={{
                flexWrap: "wrap",
                gap: 4,
                padding: 8,
                borderRadius: METRICS.radiusCard,
                backgroundColor: c().panelBg,
                boxShadow: `0 0 0 0.5px ${c().separator}`,
              }}
            >
              {weekNumbers().map((wk) => {
                const selected = wk === props.selectedWeek;
                const isCur = wk === props.currentWeek;
                const hasExam = examWeeks().has(wk);
                return (
                  <View hitSlop={5} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`第 ${wk} 周${isCur ? "，本周" : ""}${hasExam ? "，有考试" : ""}`}
                    accessibilityState={{ selected }}
                    onPress={() => props.onSelectWeek(wk)}
                    class="flex-col items-center justify-center"
                    style={{
                      width: 34,
                      height: 30,
                      borderRadius: 7,
                      gap: 1,
                      backgroundColor: selected
                        ? c().accent
                        : isCur
                          ? c().accentSoft
                          : c().fill2,
                    }}
                    hoverStyle={selected ? undefined : { backgroundColor: c().fill4 }}
                  >
                    <Text
                      style={{
                        color: selected
                          ? c().accentContrast
                          : isCur
                            ? c().accent
                            : c().label1,
                        fontSize: 11.5,
                        fontWeight: selected || isCur ? 600 : 400,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {String(wk)}
                    </Text>
                    <View
                      style={{
                        width: 4,
                        height: 4,
                        borderRadius: 2,
                        backgroundColor: selected ? c().accentContrast : c().warning,
                        visibility: hasExam ? "visible" : "hidden",
                      }}
                    />
                  </View>
                );
              })}
            </View>
          </View>

          {/* 3. 近期考试倒计时 */}
          <View class="flex-col" style={{ gap: 7 }}>
            <View class="flex-row items-center justify-between" style={{ paddingLeft: 2, paddingRight: 2 }}>
              <Text style={{ color: c().label2, fontSize: 11.5, fontWeight: 600 }}>
                {`近期考试（${upcomingExams().length}）`}
              </Text>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="查看全部考试"
                onPress={props.onOpenExamsTab}
              >
                <Text style={{ color: c().accentText, fontSize: 11 }}>全部 ↗</Text>
              </View>
            </View>

            {upcomingExams().length === 0 ? (
              <Text style={{ color: c().label3, fontSize: 11.5, paddingLeft: 2 }}>
                暂无待考科目
              </Text>
            ) : (
              <View class="flex-col" style={{ gap: 6 }}>
                {upcomingExams().map((exam) => {
                  const cd = examCountdown(exam, todayDate());
                  const tone =
                    cd.urgency === "urgent"
                      ? c().danger
                      : cd.urgency === "soon"
                        ? c().warning
                        : c().accent;
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`近期考试 ${exam.courseName} ${cd.label}`}
                      onPress={() => props.onSelectExam(exam.id)}
                      class="flex-row items-center justify-between"
                      style={{
                        gap: 8,
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 8,
                        paddingBottom: 8,
                        borderRadius: 8,
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                      hoverStyle={{ backgroundColor: c().fill2 }}
                    >
                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text
                          class="truncate"
                          style={{ color: c().label1, fontSize: 12.5, fontWeight: 600 }}
                        >
                          {exam.courseName}
                        </Text>
                        <Text
                          class="truncate"
                          style={{
                            color: c().label2,
                            fontSize: 10.5,
                            fontFamily: TIMETABLE_MONO_FONT,
                          }}
                        >
                          {`${formatShortCnDate(exam.date)} ${exam.startTime}${exam.room ? ` · ${exam.room}` : ""}`}
                        </Text>
                      </View>
                      <View
                        style={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 5,
                          backgroundColor: withAlpha(tone, 0.14),
                          flexShrink: 0,
                        }}
                      >
                        <Text style={{ color: tone, fontSize: 10.5, fontWeight: 700 }}>
                          {cd.label}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>

          {/* 4. 今日课程 */}
          <View class="flex-col" style={{ gap: 7 }}>
            <Text style={{ color: c().label2, fontSize: 11.5, fontWeight: 600, paddingLeft: 2 }}>
              {`今日课程（${todayCourses().length}）`}
            </Text>
            {todayCourses().length === 0 ? (
              <Text style={{ color: c().label3, fontSize: 11.5, paddingLeft: 2 }}>
                今天没有排课
              </Text>
            ) : (
              <View class="flex-col" style={{ gap: 5 }}>
                {todayCourses().map((session) => {
                  const swatch = courseSwatch(session.colorIndex);
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`今日课程 ${session.courseName} ${session.startTime}`}
                      onPress={() => props.onSelectCourse(session.id)}
                      class="flex-row items-center"
                      style={{
                        gap: 8,
                        paddingLeft: 9,
                        paddingRight: 9,
                        paddingTop: 7,
                        paddingBottom: 7,
                        borderRadius: 8,
                        backgroundColor: c().panelBg,
                        boxShadow: `inset 2.5px 0 0 ${swatch.stripe}, 0 0 0 0.5px ${c().separator}`,
                      }}
                      hoverStyle={{ backgroundColor: c().fill2 }}
                    >
                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          class="truncate"
                          style={{ color: c().label1, fontSize: 12.5, fontWeight: 600 }}
                        >
                          {session.courseName}
                        </Text>
                        <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                          {`${session.startTime}–${session.endTime}${session.room ? ` · ${session.room}` : ""}`}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </View>
      </RubberBandScrollView>
    </View>
  );
}
