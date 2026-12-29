// 全部课程目录视图：按课程名聚合本学期所有课程，展示学分、属性、考核方式、教师与全部上课时段。

import { Text, View, signal } from "nsh";
import {
  ISO_WEEKDAY_SHORT,
  groupCoursesByCourse,
  type TimetableCourseSession,
} from "../../lib/timetable";
import { focusRing, METRICS, palette } from "../../theme";
import { IosButton, IosEmptyState, IosSearchField } from "../../ui/ios27";
import { TIMETABLE_MONO_FONT, courseSwatch } from "./palette";

export interface CoursesViewProps {
  readonly courses: readonly TimetableCourseSession[];
  readonly totalCredits?: number;
  readonly narrow: boolean;
  readonly onSelectCourse: (courseId: string) => void;
  readonly onAddCourse: () => void;
}

export function CoursesView(props: CoursesViewProps) {
  const c = () => palette();
  const query = signal("");

  const allGroups = () => groupCoursesByCourse(props.courses);
  const filteredGroups = () => {
    const q = query().trim().toLowerCase();
    if (!q) return allGroups();
    return allGroups().filter((g) => {
      if (g.courseName.toLowerCase().includes(q)) return true;
      if (g.courseCode?.toLowerCase().includes(q)) return true;
      if (g.teachers.some((t) => t.toLowerCase().includes(q))) return true;
      if (g.sessions.some((s) => s.room?.toLowerCase().includes(q))) return true;
      return false;
    });
  };

  const sumCredits = () => {
    if (props.totalCredits !== undefined && props.totalCredits > 0) return props.totalCredits;
    return allGroups().reduce((acc, g) => acc + (g.credits ?? 0), 0);
  };

  return (
    <View class="flex-col" style={{ gap: 12, width: "100%" }}>
      {/* 摘要与筛选行 */}
      <View
        class="flex-row items-center justify-between"
        style={{
          gap: 10,
          flexWrap: "wrap",
          padding: 12,
          borderRadius: METRICS.radiusCard,
          backgroundColor: c().panelBg,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
        }}
      >
        <View class="flex-col" style={{ gap: 2 }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`共 ${allGroups().length} 门课程 · ${props.courses.length} 个时段`}
          </Text>
          <Text style={{ color: c().label2, fontSize: 12 }}>
            {sumCredits() > 0 ? `本学期合计 ${sumCredits()} 学分` : "点击任意时段查看课程详情"}
          </Text>
        </View>

        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <IosSearchField
            variant="filled"
            height={30}
            value={query()}
            placeholder="筛选课程 / 教师 / 教室"
            accessibilityLabel="筛选课程"
            onChange={(value) => query.set(value)}
            style={{ width: props.narrow ? 180 : 210 }}
          />
          <IosButton
            icon="plus"
            label="添加课程"
            accessibilityLabel="手动添加课程"
            size="small"
            variant="bordered"
            onPress={props.onAddCourse}
          />
        </View>
      </View>

      {/* 课程列表 */}
      {filteredGroups().length === 0 ? (
        <View
          style={{
            borderRadius: METRICS.radiusCard,
            backgroundColor: c().panelBg,
            boxShadow: `0 0 0 0.5px ${c().separator}`,
          }}
        >
          <IosEmptyState
            title={allGroups().length === 0 ? "当前学期还没有保存的课程" : "没有匹配的课程"}
            variant="titleOnly"
            density="inline"
            style={{ paddingTop: 24, paddingBottom: 24 }}
          />
        </View>
      ) : (
        <View class="flex-col" style={{ gap: 8 }}>
          {filteredGroups().map((group) => {
            const swatch = courseSwatch(group.colorIndex);
            return (
              <View
                class="flex-col"
                style={{
                  gap: 8,
                  padding: props.narrow ? 12 : 14,
                  borderRadius: METRICS.radiusCard,
                  backgroundColor: c().panelBg,
                  boxShadow: `0 0 0 0.5px ${c().separator}`,
                }}
              >
                <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                  <View class="flex-row items-center" style={{ gap: 8, flex: 1, minWidth: 0 }}>
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: swatch.stripe,
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      class="truncate"
                      style={{ color: c().label1, fontSize: 14.5, fontWeight: 600, minWidth: 0 }}
                    >
                      {group.courseName}
                    </Text>
                    {group.courseCode ? (
                      <Text
                        style={{
                          color: c().label3,
                          fontSize: 11,
                          fontFamily: TIMETABLE_MONO_FONT,
                        }}
                      >
                        {group.courseCode}
                      </Text>
                    ) : null}
                  </View>

                  <View class="flex-row items-center" style={{ gap: 5, flexShrink: 0 }}>
                    {group.credits !== undefined ? (
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 5,
                          backgroundColor: swatch.bg,
                        }}
                      >
                        <Text style={{ color: swatch.meta, fontSize: 11, fontWeight: 600 }}>
                          {`${group.credits} 学分`}
                        </Text>
                      </View>
                    ) : null}
                    {group.examCategory ? (
                      <View
                        style={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 5,
                          backgroundColor: c().fill3,
                        }}
                      >
                        <Text style={{ color: c().label2, fontSize: 11 }}>
                          {group.examCategory}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                <Text style={{ color: c().label2, fontSize: 12 }}>
                  {[
                    group.teachers.length > 0 ? `教师：${group.teachers.join("、")}` : undefined,
                    group.courseProperty,
                    group.openDepartment,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "课程信息"}
                </Text>

                {/* 各上课时段芯片 */}
                <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {group.sessions.map((session) => (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`${session.courseName} ${ISO_WEEKDAY_SHORT[session.weekday]} 第${session.startUnit}到${session.endUnit}节`}
                      onPress={() => props.onSelectCourse(session.id)}
                      class="flex-row items-center"
                      style={{
                        gap: 6,
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 7,
                        backgroundColor: c().fill2,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                      hoverStyle={{ backgroundColor: c().fill3 }}
                    >
                      <Text style={{ color: c().label1, fontSize: 11.5, fontWeight: 500 }}>
                        {`${ISO_WEEKDAY_SHORT[session.weekday]} ${session.startUnit}-${session.endUnit}节`}
                      </Text>
                      <Text
                        style={{
                          color: c().label2,
                          fontSize: 11,
                          fontFamily: TIMETABLE_MONO_FONT,
                        }}
                      >
                        {`${session.startTime}–${session.endTime}`}
                      </Text>
                      {session.room ? (
                        <Text style={{ color: swatch.meta, fontSize: 11 }}>{session.room}</Text>
                      ) : null}
                      <Text style={{ color: c().label3, fontSize: 10.5 }}>
                        {`${session.weeksStr}周`}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
