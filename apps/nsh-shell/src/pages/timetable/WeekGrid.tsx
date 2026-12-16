// 周课表网格视图：左侧动态节次时间轴 + 周一至周五/周日列阵 + 课程色块与考试单元格。
//
// 设计要点：
// - 自动列数：所选教学周若周六/周日无排课与考试且用户未强制展开周末，仅渲染周一至周五 5 列，
//   让桌面与移动端每节课获得更充裕的阅读宽度；有周末课程或考试自动切换 7 列；
// - 冲突分列：同一天同一节次重叠的课程/考试自动横向并排分列，绝不互相遮盖；
// - 考试直达网格：本周考试按考试日期与起止时间直接渲染在对应节次单元格里，点击直达详情，
//   不再在表头上方堆叠额外横幅。

import { Text, View, colorScheme } from "nsh";
import {
  buildPeriodAxis,
  buildWeekColumns,
  examCountdown,
  examUnitRange,
  isoWeekdayOfYmd,
  layoutDayGridItems,
  type DayGridItem,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../../lib/timetable";
import { focusRing, METRICS, palette, withAlpha } from "../../theme";
import { readableOn } from "../../lib/contrast";
import { TIMETABLE_MONO_FONT, courseSwatch } from "./palette";

export interface WeekGridProps {
  readonly semester: TimetableSemester | null;
  readonly week: number;
  readonly currentWeek: number | null;
  readonly courses: readonly TimetableCourseSession[];
  readonly exams: readonly TimetableExam[];
  readonly selectedCourseId: string | null;
  readonly selectedExamId?: string | null;
  readonly showWeekend: boolean;
  readonly showNonCurrentWeek: boolean;
  readonly narrow: boolean;
  readonly today?: Date;
  /** 时间校准（分钟）：左侧时间轴与考试条的时间整体后移，见「课表设置」。 */
  readonly timeOffsetMin?: number;
  readonly onSelectCourse: (courseId: string) => void;
  readonly onSelectExam: (examId: string) => void;
  readonly onToggleWeekend: () => void;
  readonly onToggleNonCurrentWeek: () => void;
}

const SLOT_H_DESKTOP = 58;
const SLOT_H_NARROW = 52;
const SECTION_BREAK_H = 18;

interface SlotGeometry {
  readonly topByUnit: ReadonlyMap<number, number>;
  readonly totalHeight: number;
}

function computeSlotGeometry(
  units: readonly { readonly unit: number; readonly sectionBreakBefore?: string }[],
  slotH: number,
): SlotGeometry {
  const map = new Map<number, number>();
  let y = 0;
  for (const slot of units) {
    if (slot.sectionBreakBefore) {
      y += SECTION_BREAK_H;
    }
    map.set(slot.unit, y);
    y += slotH;
  }
  return { topByUnit: map, totalHeight: y };
}

export function WeekGrid(props: WeekGridProps) {
  const c = () => palette();
  const slotH = () => (props.narrow ? SLOT_H_NARROW : SLOT_H_DESKTOP);
  const timeColW = () => (props.narrow ? 42 : 58);

  const allColumns = () => buildWeekColumns(props.semester, props.week, props.today);
  const periodAxis = () =>
    buildPeriodAxis(props.courses, props.semester?.periodSlots, props.timeOffsetMin ?? 0);
  const geometry = () => computeSlotGeometry(periodAxis(), slotH());

  // 当前浏览周内的考试（按周一..周日公历区间匹配）
  const weekExams = () => {
    const cols = allColumns();
    if (cols.length < 7) return [];
    const fromKey = cols[0].dateKey;
    const toKey = cols[6].dateKey;
    return props.exams
      .filter((exam) => exam.date >= fromKey && exam.date <= toKey)
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
  };

  const activeWeekCourses = () => props.courses.filter((item) => item.weeks.includes(props.week));
  const hasWeekendCourses = () =>
    (props.showNonCurrentWeek ? props.courses : activeWeekCourses()).some(
      (item) => item.weekday === 6 || item.weekday === 7,
    ) ||
    weekExams().some((exam) => {
      const wd = isoWeekdayOfYmd(exam.date);
      return wd === 6 || wd === 7;
    });
  const visibleColumns = () =>
    props.showWeekend || hasWeekendCourses() ? allColumns() : allColumns().slice(0, 5);

  const monthHeader = () => {
    const first = visibleColumns()[0];
    return first ? `${first.monthNumber}月` : "";
  };

  const isViewingCurrentWeek = () => props.currentWeek !== null && props.currentWeek === props.week;

  return (
    <View class="flex-col" style={{ gap: 10, width: "100%" }}>
      {/* 网格元信息行：本周课数 + 周末/非本周切换 */}
      <View
        class="flex-row items-center justify-between"
        style={{ gap: 8, flexWrap: "wrap", paddingLeft: 2, paddingRight: 2 }}
      >
        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>
            {`第 ${props.week} 周 · ${activeWeekCourses().length} 节排课`}
          </Text>
          {isViewingCurrentWeek() ? (
            <View
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 1,
                paddingBottom: 1,
                borderRadius: 999,
                backgroundColor: c().accentSoft,
              }}
            >
              <Text style={{ color: c().accentText, fontSize: 10.5, fontWeight: 600 }}>当前教学周</Text>
            </View>
          ) : null}
          {weekExams().length > 0 ? (
            <View
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 1,
                paddingBottom: 1,
                borderRadius: 999,
                backgroundColor: c().warningSoft,
              }}
            >
              <Text style={{ color: c().warningText, fontSize: 10.5, fontWeight: 600 }}>
                {`本周 ${weekExams().length} 场考试`}
              </Text>
            </View>
          ) : null}
        </View>

        <View class="flex-row items-center" style={{ gap: 6 }}>
          <View hitSlop={10} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={props.showNonCurrentWeek ? "隐藏非本周课程" : "显示非本周课程"}
            accessibilityState={{ selected: props.showNonCurrentWeek }}
            onPress={props.onToggleNonCurrentWeek}
            style={{
              height: 24,
              paddingLeft: 8,
              paddingRight: 8,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: props.showNonCurrentWeek ? c().accentSoft : c().fill3,
            }}
          >
            <Text
              style={{
                color: props.showNonCurrentWeek ? c().accentText : c().label2,
                fontSize: 11,
                fontWeight: props.showNonCurrentWeek ? 600 : 400,
              }}
            >
              {props.showNonCurrentWeek ? "含非本周" : "仅本周"}
            </Text>
          </View>
          {!hasWeekendCourses() ? (
            <View hitSlop={10} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={props.showWeekend ? "隐藏周末列" : "显示周末列"}
              accessibilityState={{ selected: props.showWeekend }}
              onPress={props.onToggleWeekend}
              style={{
                height: 24,
                paddingLeft: 8,
                paddingRight: 8,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: props.showWeekend ? c().accentSoft : c().fill3,
              }}
            >
              <Text
                style={{
                  color: props.showWeekend ? c().accentText : c().label2,
                  fontSize: 11,
                  fontWeight: props.showWeekend ? 600 : 400,
                }}
              >
                {props.showWeekend ? "7 天" : "周一至五"}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* 周课表主面板（不透明纸面，遵循 theme.ts panelBg 规范） */}
      <View
        class="flex-col"
        style={{
          width: "100%",
          borderRadius: METRICS.radiusCard,
          backgroundColor: c().panelBg,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
          overflow: "hidden",
        }}
      >
        {/* 表头：月份 + 周一..周五/日 */}
        <View
          class="flex-row"
          style={{
            borderBottomWidth: 1,
            borderBottomColor: c().separator,
            backgroundColor: c().fill1,
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: timeColW(),
              flexShrink: 0,
              paddingTop: 8,
              paddingBottom: 8,
              borderRightWidth: 1,
              borderRightColor: c().gridLineStrong,
            }}
          >
            <Text
              style={{
                color: c().label2,
                fontSize: props.narrow ? 10 : 11,
                fontWeight: 600,
                fontVariant: ["tabular-nums"],
              }}
            >
              {monthHeader()}
            </Text>
          </View>
          {visibleColumns().map((col, idx) => (
            <View
              class="items-center justify-center"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                paddingTop: 7,
                paddingBottom: 7,
                gap: 2,
                borderRightWidth: idx === visibleColumns().length - 1 ? 0 : 1,
                borderRightColor: c().gridLine,
                backgroundColor: col.isToday ? withAlpha(c().accent, 0.07) : "transparent",
              }}
            >
              <Text
                style={{
                  color: col.isToday ? c().accentText : c().label2,
                  fontSize: props.narrow ? 10 : 11,
                  fontWeight: col.isToday ? 600 : 500,
                }}
              >
                {col.dowLabel}
              </Text>
              <View
                class="items-center justify-center"
                style={{
                  minWidth: 22,
                  height: 20,
                  paddingLeft: 5,
                  paddingRight: 5,
                  borderRadius: 10,
                  backgroundColor: col.isToday ? c().accent : "transparent",
                }}
              >
                <Text
                  style={{
                    color: col.isToday ? c().accentContrast : c().label1,
                    fontSize: props.narrow ? 11.5 : 12.5,
                    fontWeight: 600,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {col.dayNumber}
                </Text>
              </View>
            </View>
          ))}
        </View>

        {/* 主网格体：左侧节次轴 + 各星期列 */}
        <View class="flex-row" style={{ width: "100%", height: geometry().totalHeight }}>
          {/* 左侧节次与时刻列 */}
          <View
            style={{
              position: "relative",
              width: timeColW(),
              flexShrink: 0,
              height: geometry().totalHeight,
              borderRightWidth: 1,
              borderRightColor: c().gridLineStrong,
            }}
          >
            {periodAxis().map((slot) => {
              const top = geometry().topByUnit.get(slot.unit) ?? 0;
              return (
                <View style={{ position: "absolute", left: 0, right: 0, top: top - (slot.sectionBreakBefore ? SECTION_BREAK_H : 0) }}>
                  {slot.sectionBreakBefore ? (
                    <View
                      class="items-center justify-center"
                      style={{
                        height: SECTION_BREAK_H,
                        backgroundColor: c().fill2,
                        borderTopWidth: 0.5,
                        borderBottomWidth: 0.5,
                        borderTopColor: c().gridLineStrong,
                        borderBottomColor: c().gridLineStrong,
                      }}
                    >
                      <Text style={{ color: c().label3, fontSize: 10.5, fontWeight: 600 }}>
                        {slot.sectionBreakBefore}
                      </Text>
                    </View>
                  ) : null}
                  <View
                    class="flex-col items-center justify-center"
                    style={{
                      height: slotH(),
                      gap: 1,
                      borderBottomWidth: 0.5,
                      borderBottomColor: c().gridLine,
                      boxSizing: "border-box",
                    }}
                  >
                    <Text
                      style={{
                        color: c().label1,
                        fontSize: props.narrow ? 11 : 12,
                        fontWeight: 600,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {String(slot.unit)}
                    </Text>
                    {slot.startTime ? (
                      <Text
                        style={{
                          color: c().label3,
                          fontSize: props.narrow ? 10 : 10.5,
                          fontFamily: TIMETABLE_MONO_FONT,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {slot.startTime}
                      </Text>
                    ) : null}
                    {!props.narrow && slot.endTime ? (
                      <Text
                        style={{
                          color: c().label3,
                          fontSize: 10.5,
                          fontFamily: TIMETABLE_MONO_FONT,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {slot.endTime}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>

          {/* 各天列 */}
          {visibleColumns().map((col, colIdx) => {
            const activeDaySessions = activeWeekCourses().filter((s) => s.weekday === col.weekday);
            const dayExams = weekExams().filter((exam) => exam.date === col.dateKey);
            const ghostDaySessions = props.showNonCurrentWeek
              ? props.courses.filter(
                  (s) => s.weekday === col.weekday && !s.weeks.includes(props.week),
                )
              : [];
            const axis = periodAxis();
            const gridItems: DayGridItem[] = [
              ...activeDaySessions.map((session) => ({
                kind: "course" as const,
                startUnit: session.startUnit,
                endUnit: session.endUnit,
                sortKey: session.courseName,
                session,
              })),
              ...dayExams.map((exam) => {
                const span = examUnitRange(exam, axis);
                return {
                  kind: "exam" as const,
                  startUnit: span.startUnit,
                  endUnit: span.endUnit,
                  sortKey: `${exam.startTime} ${exam.courseName}`,
                  exam,
                };
              }),
            ];
            const activePositioned = layoutDayGridItems(gridItems);
            const topMap = geometry().topByUnit;
            const dark = colorScheme() === "dark";

            return (
              <View
                style={{
                  position: "relative",
                  flexGrow: 1,
                  flexShrink: 1,
                  flexBasis: 0,
                  minWidth: 0,
                  height: geometry().totalHeight,
                  borderRightWidth: colIdx === visibleColumns().length - 1 ? 0 : 1,
                  borderRightColor: c().gridLine,
                  backgroundColor: col.isToday ? withAlpha(c().accent, 0.03) : "transparent",
                }}
              >
                {/* 网格横线与午/晚分界带 */}
                {periodAxis().map((slot) => {
                  const top = topMap.get(slot.unit) ?? 0;
                  return (
                    <View
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: top - (slot.sectionBreakBefore ? SECTION_BREAK_H : 0),
                        pointerEvents: "none",
                      }}
                    >
                      {slot.sectionBreakBefore ? (
                        <View
                          style={{
                            height: SECTION_BREAK_H,
                            backgroundColor: c().fill2,
                            borderTopWidth: 0.5,
                            borderBottomWidth: 0.5,
                            borderTopColor: c().gridLineStrong,
                            borderBottomColor: c().gridLineStrong,
                          }}
                        />
                      ) : null}
                      <View
                        style={{
                          height: slotH(),
                          borderBottomWidth: 0.5,
                          borderBottomColor: c().gridLine,
                          boxSizing: "border-box",
                        }}
                      />
                    </View>
                  );
                })}

                {/* 非本周幽灵块（开启「含非本周」时渲染在下层） */}
                {ghostDaySessions.map((session) => {
                  const startY = topMap.get(session.startUnit) ?? 0;
                  const endY = (topMap.get(session.endUnit) ?? startY) + slotH();
                  const height = Math.max(26, endY - startY - 4);
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`非本周课程 ${session.courseName} ${session.weeksStr}周`}
                      onPress={() => props.onSelectCourse(session.id)}
                      style={{
                        position: "absolute",
                        top: startY + 2,
                        height,
                        left: 2,
                        right: 2,
                        borderRadius: 6,
                        padding: props.narrow ? 4 : 6,
                        backgroundColor: c().fill2,
                        borderWidth: 1,
                        borderStyle: "dashed",
                        borderColor: c().separator,
                        overflow: "hidden",
                        boxSizing: "border-box",
                      }}
                    >
                      <Text
                        style={{
                          color: c().label3,
                          fontSize: props.narrow ? 9.5 : 10.5,
                          fontWeight: 500,
                          numberOfLines: 2,
                        }}
                      >
                        {`[非本周] ${session.courseName}`}
                      </Text>
                    </View>
                  );
                })}

                {/* 本周有效课程色块与考试单元格 */}
                {activePositioned.map(({ item, col: subCol, cols: subCols, overlap }) => {
                  const startY = topMap.get(item.startUnit) ?? 0;
                  const endY = (topMap.get(item.endUnit) ?? startY) + slotH();
                  const height = Math.max(30, endY - startY - 4);
                  const widthPct = 100 / subCols;
                  const leftPct = subCol * widthPct;

                  if (item.kind === "exam") {
                    const exam = item.exam;
                    const cd = examCountdown(exam, props.today);
                    const selected = props.selectedExamId === exam.id;
                    const isDone = cd.urgency === "done";
                    const stripe = isDone
                      ? c().label3
                      : cd.urgency === "urgent"
                        ? c().danger
                        : c().warning;
                    const bg = isDone
                      ? c().fill2
                      : withAlpha(stripe, selected ? (dark ? 0.30 : 0.20) : dark ? 0.20 : 0.12);
                    const bgHover = isDone ? c().fill3 : withAlpha(stripe, dark ? 0.27 : 0.18);
                    const border = isDone ? c().separator : withAlpha(stripe, dark ? 0.44 : 0.36);

                    return (
                      <View
                        style={{
                          position: "absolute",
                          top: startY + 2,
                          height,
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          paddingLeft: props.narrow ? 2 : 3,
                          paddingRight: props.narrow ? 2 : 3,
                          boxSizing: "border-box",
                        }}
                      >
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          testID={`timetable-exam-${exam.id}`}
                          accessibilityLabel={`考试 ${exam.courseName} ${exam.date} ${exam.startTime}${exam.room ? ` 考场 ${exam.room}` : ""}`}
                          accessibilityState={{ selected }}
                          onPress={() => props.onSelectExam(exam.id)}
                          class="flex-col"
                          style={{
                            width: "100%",
                            height: "100%",
                            borderRadius: props.narrow ? 6 : 7,
                            paddingLeft: props.narrow ? 5 : 7,
                            paddingRight: props.narrow ? 4 : 6,
                            paddingTop: props.narrow ? 4 : 5,
                            paddingBottom: props.narrow ? 4 : 5,
                            gap: 2,
                            overflow: "hidden",
                            boxSizing: "border-box",
                            backgroundColor: bg,
                            boxShadow: selected
                              ? `inset 2.5px 0 0 ${stripe}, 0 0 0 1.5px ${stripe}`
                              : `inset 2.5px 0 0 ${stripe}, inset 0 0 0 0.5px ${border}`,
                          }}
                          hoverStyle={selected ? undefined : { backgroundColor: bgHover }}
                        >
                          <View class="flex-row items-center" style={{ gap: 4, flexWrap: "nowrap" }}>
                            <View
                              style={{
                                paddingLeft: 4,
                                paddingRight: 4,
                                paddingTop: 1,
                                paddingBottom: 1,
                                borderRadius: 4,
                                backgroundColor: isDone ? c().fill4 : stripe,
                                flexShrink: 0,
                              }}
                            >
                              <Text
                                style={{
                                  color: isDone ? c().label2 : readableOn(stripe),
                                  fontSize: props.narrow ? 9.5 : 10.5,
                                  fontWeight: 700,
                                  lineHeight: props.narrow ? 11 : 12,
                                }}
                              >
                                {exam.examKind || "考试"}
                              </Text>
                            </View>
                            {!props.narrow || subCols === 1 ? (
                              <Text
                                class="truncate"
                                style={{
                                  color: isDone ? c().label3 : stripe,
                                  fontSize: props.narrow ? 10.5 : 11,
                                  fontWeight: 700,
                                  numberOfLines: 1,
                                }}
                              >
                                {cd.label}
                              </Text>
                            ) : null}
                          </View>

                          <Text
                            style={{
                              color: isDone ? c().label2 : c().label1,
                              fontSize: props.narrow ? 10.5 : subCols > 1 ? 10.5 : 11.5,
                              fontWeight: 600,
                              lineHeight: props.narrow ? 13 : 15,
                              numberOfLines: height < 68 ? 1 : 2,
                            }}
                          >
                            {exam.courseName}
                          </Text>

                          {exam.room ? (
                            <Text
                              class="truncate"
                              style={{
                                color: isDone ? c().label3 : stripe,
                                fontSize: props.narrow ? 9.5 : 10.5,
                                fontWeight: 500,
                                numberOfLines: 1,
                              }}
                            >
                              {`@${exam.room}${exam.seatNo ? ` · ${exam.seatNo}座` : ""}`}
                            </Text>
                          ) : null}

                          {height >= 72 ? (
                            <Text
                              class="truncate"
                              style={{
                                color: c().label2,
                                fontSize: props.narrow ? 9 : 10,
                                fontFamily: TIMETABLE_MONO_FONT,
                                fontVariant: ["tabular-nums"],
                                numberOfLines: 1,
                              }}
                            >
                              {`${exam.startTime}–${exam.endTime}`}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    );
                  }

                  const session = item.session;
                  const swatch = courseSwatch(session.colorIndex);
                  const selected = props.selectedCourseId === session.id;
                  const showTeacher = height >= 76 && session.teachers.length > 0 && subCols === 1;

                  return (
                    <View
                      style={{
                        position: "absolute",
                        top: startY + 2,
                        height,
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        paddingLeft: props.narrow ? 2 : 3,
                        paddingRight: props.narrow ? 2 : 3,
                        boxSizing: "border-box",
                      }}
                    >
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        testID={`timetable-course-${session.id}`}
                        accessibilityLabel={`${session.courseName} ${session.startTime}到${session.endTime}${session.room ? ` 教室 ${session.room}` : ""}`}
                        accessibilityState={{ selected }}
                        onPress={() => props.onSelectCourse(session.id)}
                        class="flex-col"
                        style={{
                          width: "100%",
                          height: "100%",
                          borderRadius: props.narrow ? 6 : 7,
                          paddingLeft: props.narrow ? 5 : 7,
                          paddingRight: props.narrow ? 4 : 6,
                          paddingTop: props.narrow ? 4 : 5,
                          paddingBottom: props.narrow ? 4 : 5,
                          gap: 2,
                          overflow: "hidden",
                          boxSizing: "border-box",
                          backgroundColor: selected ? swatch.bgSelected : swatch.bg,
                          boxShadow: selected
                            ? `inset 2.5px 0 0 ${swatch.stripe}, 0 0 0 1.5px ${swatch.stripe}`
                            : `inset 2.5px 0 0 ${swatch.stripe}, inset 0 0 0 0.5px ${swatch.border}`,
                        }}
                        hoverStyle={selected ? undefined : { backgroundColor: swatch.bgHover }}
                      >
                        <Text
                          style={{
                            color: c().label1,
                            fontSize: props.narrow ? 10.5 : subCols > 1 ? 10.5 : 11.5,
                            fontWeight: 600,
                            lineHeight: props.narrow ? 13 : 15,
                            numberOfLines: height < 56 ? 2 : 3,
                          }}
                        >
                          {session.courseName}
                        </Text>

                        {session.room ? (
                          <Text
                            class="truncate"
                            style={{
                              color: swatch.meta,
                              fontSize: props.narrow ? 9.5 : 10.5,
                              fontWeight: 500,
                              numberOfLines: 1,
                            }}
                          >
                            {`@${session.room}`}
                          </Text>
                        ) : null}

                        {showTeacher ? (
                          <Text
                            class="truncate"
                            style={{
                              color: c().label2,
                              fontSize: 10,
                              numberOfLines: 1,
                            }}
                          >
                            {session.teachers.join("、")}
                          </Text>
                        ) : null}

                        {overlap ? (
                          <Text style={{ color: c().dangerText, fontSize: 9.5, fontWeight: 600 }}>
                            冲突
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}
