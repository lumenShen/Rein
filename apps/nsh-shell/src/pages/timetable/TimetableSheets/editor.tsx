// 手动新增课程 / 考试表单：周次、节次、地点、教师、考试时间。

import { Scroll, Text, View, effect, signal } from "nsh";
import {
  DEFAULT_GUET_PERIODS,
  parseWeeksSpec,
  type IsoWeekday,
  type ManualCourseDraft,
  type ManualExamDraft,
  ymdOfDate,
} from "../../../lib/timetable";
import { METRICS } from "../../../theme";
import { AppleButton, AppleNoticeBanner, IosSegmentedControl } from "../../../ui/controls";
import { SheetFooter } from "../../../ui/ios27";
import { FloatingSheet } from "../../../components/FloatingSheet";
import { CourseFieldsView } from "./editorCourse";
import { ExamFieldsView } from "./editorExam";

export interface TimetableEditorSheetProps {
  readonly open: () => boolean;
  readonly initialMode: () => "course" | "exam";
  readonly narrow: () => boolean;
  readonly onClose: () => void;
  readonly onSaveCourse: (draft: ManualCourseDraft) => void;
  readonly onSaveExam: (draft: ManualExamDraft) => void;
}

const EDITOR_MODE_TABS = [
  { id: "course", label: "课程" },
  { id: "exam", label: "考试" },
] as const;

export function TimetableEditorSheet(props: TimetableEditorSheetProps) {
  const mode = signal<"course" | "exam">("course");
  const formErr = signal<string | null>(null);

  const cName = signal("");
  const cTeacher = signal("");
  const cRoom = signal("");
  const cWeekday = signal<IsoWeekday>(1);
  const cStartUnit = signal("1");
  const cEndUnit = signal("2");
  const cWeeks = signal("1-16");

  const eName = signal("");
  const eKind = signal("期末");
  const eDate = signal(ymdOfDate(new Date()));
  const eStart = signal("09:00");
  const eEnd = signal("11:00");
  const eRoom = signal("");
  const eSeat = signal("");

  effect(() => {
    if (props.open()) {
      mode.set(props.initialMode());
      formErr.set(null);
    }
  });

  const handleSave = () => {
    formErr.set(null);
    if (mode() === "course") {
      if (!cName().trim()) {
        formErr.set("请填写课程名称");
        return;
      }
      const su = Math.max(1, Math.min(12, Number.parseInt(cStartUnit(), 10) || 1));
      const eu = Math.max(su, Math.min(12, Number.parseInt(cEndUnit(), 10) || su));
      const weeks = parseWeeksSpec(cWeeks());
      if (weeks.length === 0) {
        formErr.set("周次格式示例：1-16 或 1-8,10-16");
        return;
      }
      const startTime = DEFAULT_GUET_PERIODS.find((p) => p.unit === su)?.startTime ?? "08:25";
      const endTime = DEFAULT_GUET_PERIODS.find((p) => p.unit === eu)?.endTime ?? "10:00";
      props.onSaveCourse({
        courseName: cName().trim(),
        teachers: cTeacher()
          .split(/[,，、]/)
          .map((t) => t.trim())
          .filter(Boolean),
        room: cRoom().trim() || undefined,
        weekday: cWeekday(),
        startUnit: su,
        endUnit: eu,
        startTime,
        endTime,
        weeks,
      });
      cName.set("");
      cTeacher.set("");
      cRoom.set("");
      props.onClose();
      return;
    }

    if (!eName().trim()) {
      formErr.set("请填写考试科目");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eDate().trim())) {
      formErr.set("考试日期请按 YYYY-MM-DD 格式填写");
      return;
    }
    props.onSaveExam({
      courseName: eName().trim(),
      examKind: eKind().trim() || "考试",
      date: eDate().trim(),
      startTime: eStart().trim() || "09:00",
      endTime: eEnd().trim() || "11:00",
      room: eRoom().trim() || undefined,
      seatNo: eSeat().trim() || undefined,
    });
    eName.set("");
    eRoom.set("");
    eSeat.set("");
    props.onClose();
  };

  return (
    <FloatingSheet
      open={props.open()}
      narrow={props.narrow()}
      detent={props.narrow() ? "large" : undefined}
      fill={props.narrow()}
      desktopMaxWidth={METRICS.sheetWidth}
      title={mode() === "course" ? "添加课程" : "添加考试"}
      accessibilityLabel={mode() === "course" ? "添加课程" : "添加考试"}
      onClose={props.onClose}
      footer={
        <SheetFooter narrow={props.narrow()}>
          <AppleButton
            label={mode() === "course" ? "保存课程并同步日程" : "保存考试并同步日程"}
            accessibilityLabel={mode() === "course" ? "保存课程" : "保存考试"}
            narrow={props.narrow()}
            tone="primary"
            size="large"
            fullWidth
            onPress={handleSave}
          />
        </SheetFooter>
      }
    >
      <Scroll style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
        <View class="flex-col" style={{ padding: 16, gap: 12 }}>
          <IosSegmentedControl
            items={EDITOR_MODE_TABS}
            activeId={mode()}
            size="small"
            variant="surface"
            accessibilityLabel="添加类型"
            onChange={(id) => mode.set(id as "course" | "exam")}
          />

          <If when={formErr()}>
            {(err) => (
              <AppleNoticeBanner tone="danger" text={err()} narrow={props.narrow()} />
            )}
          </If>

          <If when={mode() === "course"}>
            <CourseFieldsView
              narrow={props.narrow}
              cName={cName}
              cTeacher={cTeacher}
              cRoom={cRoom}
              cWeekday={cWeekday}
              cStartUnit={cStartUnit}
              cEndUnit={cEndUnit}
              cWeeks={cWeeks}
            />
          </If>

          <If when={mode() === "exam"}>
            <ExamFieldsView
              narrow={props.narrow}
              eName={eName}
              eKind={eKind}
              eDate={eDate}
              eStart={eStart}
              eEnd={eEnd}
              eRoom={eRoom}
              eSeat={eSeat}
            />
          </If>
        </View>
      </Scroll>
    </FloatingSheet>
  );
}
