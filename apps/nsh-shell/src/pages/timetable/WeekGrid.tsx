// 周课表网格视图：左侧动态节次时间轴 + 周一至周五/周日列阵 + 课程色块 + 本周考试提醒条。
//
// 设计要点：
// - 自动列数：所选教学周若周六/周日无排课且用户未强制展开周末，仅渲染周一至周五 5 列，
//   让桌面与移动端每节课获得更充裕的阅读宽度；有周末课自动切换 7 列；
// - 冲突分列：同一天同一节次重叠的课程自动横向并排分列，绝不互相遮盖；
// - 考试联动：若当前浏览的教学周包含考试，顶部紧贴网格给出简洁「本周考试」提醒行，点击直达详情。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import {
  buildPeriodAxis,
  buildWeekColumns,
  examCountdown,
  layoutDayCourseBlocks,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../../lib/timetable";
import { METRICS, palette, withAlpha } from "../../theme";
import { TIMETABLE_MONO_FONT, courseSwatch, formatShortCnDate } from "./palette";

export interface WeekGridProps {
  readonly semester: TimetableSemester | null;
  readonly week: number;
  readonly currentWeek: number | null;
  readonly courses: readonly TimetableCourseSession[];
  readonly exams: readonly TimetableExam[];
  readonly selectedCourseId: string | null;
  readonly showWeekend: boolean;
  readonly showNonCurrentWeek: boolean;
  readonly narrow: boolean;
  readonly today?: Date;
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
  const periodAxis = () => buildPeriodAxis(props.courses, props.semester?.periodSlots);
  const geometry = () => computeSlotGeometry(periodAxis(), slotH());

  const activeWeekCourses = () => props.courses.filter((item) => item.weeks.includes(props.week));
  const hasWeekendCourses = () =>
    (props.showNonCurrentWeek ? props.courses : activeWeekCourses()).some(
      (item) => item.weekday === 6 || item.weekday === 7,
    );
  const visibleColumns = () =>
    props.showWeekend || hasWeekendCourses() ? allColumns() : allColumns().slice(0, 5);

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
              <Text style={{ color: c().accent, fontSize: 10.5, fontWeight: 600 }}>当前教学周</Text>
            </View>
          ) : null}
        </View>

        <View class="flex-row items-center" style={{ gap: 6 }}>
          <View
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
                color: props.showNonCurrentWeek ? c().accent : c().label2,
                fontSize: 11,
                fontWeight: props.showNonCurrentWeek ? 600 : 400,
              }}
            >
              {props.showNonCurrentWeek ? "含非本周" : "仅本周"}
            </Text>
          </View>
          {!hasWeekendCourses() ? (
            <View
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
                  color: props.showWeekend ? c().accent : c().label2,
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

      {/* 本周考试提醒条（仅当本周有考试时出现） */}
      {weekExams().length > 0 ? (
        <View
          class="flex-col"
          style={{
            gap: 6,
            padding: 10,
            borderRadius: METRICS.radiusCard,
            backgroundColor: c().warningSoft,
            boxShadow: `0 0 0 0.5px ${withAlpha(c().warning, 0.35)}`,
          }}
        >
          <View class="flex-row items-center" style={{ gap: 6 }}>
            <Icon name="calendar" size={14} color={c().warning} />
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: 600 }}>
              {`本周有 ${weekExams().length} 场考试`}
            </Text>
          </View>
          <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
            {weekExams().map((exam) => {
              const cd = examCountdown(exam, props.today);
              return (
                <View
                  role="button"
                  accessibilityLabel={`考试 ${exam.courseName} ${exam.date} ${exam.startTime}`}
                  onPress={() => props.onSelectExam(exam.id)}
                  class="flex-row items-center"
                  style={{
                    gap: 6,
                    paddingLeft: 9,
                    paddingRight: 9,
                    paddingTop: 5,
                    paddingBottom: 5,
                    borderRadius: 8,
                    backgroundColor: c().panelBg,
                    boxShadow: `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <Text style={{ color: c().label1, fontSize: 12, fontWeight: 600 }}>
                    {exam.courseName}
                  </Text>
                  <Text
                    style={{
                      color: c().label2,
                      fontSize: 11,
                      fontFamily: TIMETABLE_MONO_FONT,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {`${formatShortCnDate(exam.date)} ${exam.startTime}`}
                  </Text>
                  {exam.room ? (
                    <Text style={{ color: c().label2, fontSize: 11 }}>{exam.room}</Text>
                  ) : null}
                  <Text
                    style={{
                      color: cd.urgency === "urgent" ? c().danger : cd.urgency === "done" ? c().label3 : c().warning,
                      fontSize: 10.5,
                      fontWeight: 600,
                    }}
                  >
                    {cd.label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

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
                  color: col.isToday ? c().accent : c().label2,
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
                      <Text style={{ color: c().label3, fontSize: 9.5, fontWeight: 600 }}>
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
                          fontSize: props.narrow ? 8.5 : 9.5,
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
                          fontSize: 9,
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
            const ghostDaySessions = props.showNonCurrentWeek
              ? props.courses.filter(
                  (s) => s.weekday === col.weekday && !s.weeks.includes(props.week),
                )
              : [];
            const activePositioned = layoutDayCourseBlocks(activeDaySessions);
            const topMap = geometry().topByUnit;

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
                    <View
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

                {/* 本周有效课程色块 */}
                {activePositioned.map(({ session, col: subCol, cols: subCols, overlap }) => {
                  const startY = topMap.get(session.startUnit) ?? 0;
                  const endY = (topMap.get(session.endUnit) ?? startY) + slotH();
                  const height = Math.max(30, endY - startY - 4);
                  const swatch = courseSwatch(session.colorIndex);
                  const selected = props.selectedCourseId === session.id;
                  const widthPct = 100 / subCols;
                  const leftPct = subCol * widthPct;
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
                      <View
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
                          <Text style={{ color: c().danger, fontSize: 9.5, fontWeight: 600 }}>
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
