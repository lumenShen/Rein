// 课程 / 考试详情浮层：全部教务元数据、周次与节次、日程跳转。
//
// 从 `TimetableSheets.tsx` 拆出。`DetailRow` 只被本文件使用。

import { Scroll, Text, View, effect, signal } from "nsh";
import {
  ISO_WEEKDAY_SHORT,
  examCountdown,
  type TimetableCourseSession,
  type TimetableExam,
} from "../../../lib/timetable";
import { METRICS, palette } from "../../../theme";
import { AppleButton } from "../../../ui/controls";
import { IosBadge, IosListGroup, IosListRow, SheetFooter } from "../../../ui/ios27";
import { FloatingSheet } from "../../../components/FloatingSheet";
import { TIMETABLE_MONO_FONT, courseSwatch } from "../palette";

export interface TimetableDetailSheetProps {
  readonly course: () => TimetableCourseSession | null;
  readonly exam: () => TimetableExam | null;
  readonly narrow: () => boolean;
  readonly today?: Date;
  readonly onClose: () => void;
  readonly onOpenAgenda: () => void;
  readonly onDeleteCourse: (courseId: string) => void;
  readonly onDeleteExam: (examId: string) => void;
}

function DetailRow(props: { readonly label: string; readonly value: string; readonly mono?: boolean; readonly last?: boolean }) {
  const c = () => palette();
  return (
    <IosListRow
      title={props.label}
      last={props.last}
      style={{ minHeight: 40 }}
      trailing={
        <Text
          style={{
            color: c().label1,
            fontSize: 13,
            fontWeight: 500,
            textAlign: "right",
            flexShrink: 1,
            fontFamily: props.mono ? TIMETABLE_MONO_FONT : undefined,
          }}
        >
          {props.value}
        </Text>
      }
    />
  );
}

export function TimetableDetailSheet(props: TimetableDetailSheetProps) {
  const c = () => palette();
  const confirmDel = signal(false);
  const isOpen = () => props.course() !== null || props.exam() !== null;

  effect(() => {
    if (!isOpen()) confirmDel.set(false);
  });

  return (
    <FloatingSheet
      open={isOpen()}
      narrow={props.narrow()}
      detent={props.narrow() ? "large" : undefined}
      fill={props.narrow()}
      desktopMaxWidth={METRICS.sheetWidth}
      title={props.course() ? "课程详情" : "考试详情"}
      accessibilityLabel={props.course() ? "课程详情" : "考试详情"}
      onClose={props.onClose}
      footer={
        isOpen() ? (
          <SheetFooter narrow={props.narrow()}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <AppleButton
                narrow={props.narrow()}
                label="在日程中查看 ↗"
                accessibilityLabel={props.course() ? "在日程页查看课程" : "在日程页查看考试"}
                size="regular"
                tone="default"
                grow
                onPress={props.onOpenAgenda}
              />
              <If when={props.course()?.source === "manual" || props.exam()?.source === "manual"}>
                <AppleButton
                  narrow={props.narrow()}
                  label={confirmDel() ? "确认删除" : "删除"}
                  accessibilityLabel={
                    props.course()
                      ? confirmDel()
                        ? "确认删除课程"
                        : "删除课程"
                      : confirmDel()
                        ? "确认删除考试"
                        : "删除考试"
                  }
                  size="regular"
                  tone={confirmDel() ? "dangerSolid" : "danger"}
                  grow
                  onPress={() => {
                    if (confirmDel()) {
                      confirmDel.set(false);
                      const course = props.course();
                      const exam = props.exam();
                      if (course) props.onDeleteCourse(course.id);
                      else if (exam) props.onDeleteExam(exam.id);
                    } else {
                      confirmDel.set(true);
                    }
                  }}
                />
              </If>
            </View>
          </SheetFooter>
        ) : undefined
      }
    >
      <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
        <If when={props.course()}>
          {(course) => {
            const swatch = () => courseSwatch(course().colorIndex);
            const venue = () =>
              [course().campus, course().building, course().room].filter(Boolean).join(" · ") || "地点待定";
            return (
              <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
                <View
                  class="flex-col"
                  style={{
                    paddingLeft: 18,
                    paddingRight: 16,
                    paddingTop: props.narrow() ? 8 : 16,
                    paddingBottom: 12,
                    gap: 4,
                    borderBottomWidth: 0.5,
                    borderBottomColor: c().separator,
                    flexShrink: 0,
                  }}
                >
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: swatch().stripe,
                        flexShrink: 0,
                      }}
                    />
                    <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                      {course().courseName}
                    </Text>
                  </View>
                  <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                    {course().credits !== undefined ? (
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 1,
                          paddingBottom: 1,
                          borderRadius: 5,
                          backgroundColor: swatch().bg,
                        }}
                      >
                        <Text style={{ color: swatch().meta, fontSize: 11, fontWeight: 600 }}>
                          {`${course().credits} 学分`}
                        </Text>
                      </View>
                    ) : null}
                    {course().courseProperty ? (
                      <Text style={{ color: c().label2, fontSize: 11.5 }}>{course().courseProperty}</Text>
                    ) : null}
                    {course().examCategory ? (
                      <Text style={{ color: c().label2, fontSize: 11.5 }}>{course().examCategory}</Text>
                    ) : null}
                  </View>
                </View>

                <Scroll style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
                  <View class="flex-col" style={{ padding: 16, gap: 12 }}>
                    <IosListGroup narrow={props.narrow()}>
                      <DetailRow
                        label="时间"
                        value={`${ISO_WEEKDAY_SHORT[course().weekday]} 第 ${course().startUnit}–${course().endUnit} 节 · ${course().startTime}–${course().endTime}`}
                        mono
                      />
                      <DetailRow label="周次" value={`第 ${course().weeksStr} 周（共 ${course().weeks.length} 周）`} />
                      <DetailRow label="地点" value={venue()} />
                      <DetailRow
                        label="教师"
                        value={course().teachers.length > 0 ? course().teachers.join("、") : "—"}
                      />
                      {course().courseCode ? <DetailRow label="课程代码" value={course().courseCode!} mono /> : null}
                      {course().lessonCode ? <DetailRow label="课号" value={course().lessonCode!} mono /> : null}
                      {course().openDepartment ? <DetailRow label="开课院系" value={course().openDepartment!} /> : null}
                      {course().courseType ? <DetailRow label="课程类别" value={course().courseType!} /> : null}
                      {course().examType ? <DetailRow label="考试方式" value={course().examType!} /> : null}
                      {course().enrolled !== undefined && course().capacity !== undefined ? (
                        <DetailRow label="选课人数" value={`${course().enrolled} / ${course().capacity} 人`} mono />
                      ) : null}
                      {course().period?.total !== undefined ? (
                        <DetailRow label="总学时" value={`${course().period!.total} 学时`} mono />
                      ) : null}
                      {course().remark ? <DetailRow label="备注" value={course().remark!} /> : null}
                      <DetailRow label="来源" value={course().source === "synced" ? "教务同步" : "手动添加"} last />
                    </IosListGroup>
                  </View>
                </Scroll>
              </View>
            );
          }}
        </If>

        <If when={props.exam()}>
          {(exam) => {
            const cd = () => examCountdown(exam(), props.today);
            const badgeTone = () =>
              cd().urgency === "urgent"
                ? ("danger" as const)
                : cd().urgency === "soon"
                  ? ("warning" as const)
                  : cd().urgency === "done"
                    ? ("neutral" as const)
                    : ("accent" as const);
            return (
              <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
                <View
                  class="flex-col"
                  style={{
                    paddingLeft: 18,
                    paddingRight: 16,
                    paddingTop: props.narrow() ? 8 : 16,
                    paddingBottom: 12,
                    gap: 4,
                    borderBottomWidth: 0.5,
                    borderBottomColor: c().separator,
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                    {exam().courseName}
                  </Text>
                  <View class="flex-row items-center" style={{ gap: 6 }}>
                    <IosBadge
                      label={`${exam().examKind} · ${cd().label}`}
                      variant="soft"
                      size="compact"
                      tone={badgeTone()}
                    />
                  </View>
                </View>

                <Scroll style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
                  <View class="flex-col" style={{ padding: 16, gap: 12 }}>
                    <IosListGroup narrow={props.narrow()}>
                      <DetailRow label="考试日期" value={exam().date} mono />
                      <DetailRow label="考试时间" value={`${exam().startTime}–${exam().endTime}`} mono />
                      <DetailRow label="考试类型" value={exam().examKind} />
                      <DetailRow label="校区" value={exam().campus ?? "—"} />
                      <DetailRow label="教学楼" value={exam().building ?? "—"} />
                      <DetailRow label="考场教室" value={exam().room ?? "考场待定"} mono />
                      {exam().seatNo ? <DetailRow label="座位号" value={exam().seatNo!} mono /> : null}
                      <DetailRow label="状态" value={exam().status === "finished" ? "已结束" : "待考"} />
                      <DetailRow label="来源" value={exam().source === "synced" ? "教务同步" : "手动添加"} last />
                    </IosListGroup>
                  </View>
                </Scroll>
              </View>
            );
          }}
        </If>
      </View>
    </FloatingSheet>
  );
}

/* ───────────────────── 3. 手动添加课程 / 考试 Sheet ───────────────────── */

