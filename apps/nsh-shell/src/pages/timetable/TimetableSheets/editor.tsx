// 手动新增课程 / 考试表单：周次、节次、地点、教师、考试时间。
//
// 从 `TimetableSheets.tsx` 拆出。

// 课表浮层面板集合（复用 `nsh/base` `Sheet`：桌面右侧滑出，窄屏底部升起）：
// 1. `TimetableLoginSheet`  — 教务适配器选择、账号密码登录（支持掩码切换/验证码/记住密码/会话管理）；
// 2. `TimetableDetailSheet` — 课程详情与考试详情（含全部教务元数据与日程跳转）；
// 3. `TimetableEditorSheet` — 手动新增课程 / 考试表单。

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import { Input, Sheet, Switch } from "nsh/base";
import { Icon } from "../../../components/Icon";
import {
  DEFAULT_GUET_PERIODS,
  ISO_WEEKDAY_SHORT,
  examCountdown,
  listSchoolSystems,
  parseWeeksSpec,
  type IsoWeekday,
  type ManualCourseDraft,
  type ManualExamDraft,
  type SchoolSystemInfo,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSyncSummary,
  ymdOfDate,
} from "../../../lib/timetable";
import { homeBarSlot } from "../../../lib/systemBars";
import { focusRing, METRICS, inputThemeColors, palette, withAlpha } from "../../../theme";
import { sheetGrabberStyle } from "../../../ui/surfaces";
import { TIMETABLE_MONO_FONT, courseSwatch, formatSyncTime } from "../palette";
import { fieldInputStyle } from "./shared";
import { CourseFieldsView } from "./editorCourse";
import { ExamFieldsView } from "./editorExam";

/* ───────────────────── 1. 教务登录与账号管理 Sheet ───────────────────── */



export interface TimetableEditorSheetProps {
  readonly open: () => boolean;
  readonly initialMode: () => "course" | "exam";
  readonly narrow: () => boolean;
  readonly onClose: () => void;
  readonly onSaveCourse: (draft: ManualCourseDraft) => void;
  readonly onSaveExam: (draft: ManualExamDraft) => void;
}

export function TimetableEditorSheet(props: TimetableEditorSheetProps) {
  const c = () => palette();
  const mode = signal<"course" | "exam">("course");
  const formErr = signal<string | null>(null);

  // 课程草稿
  const cName = signal("");
  const cTeacher = signal("");
  const cRoom = signal("");
  const cWeekday = signal<IsoWeekday>(1);
  const cStartUnit = signal("1");
  const cEndUnit = signal("2");
  const cWeeks = signal("1-16");

  // 考试草稿
  const eName = signal("");
  const eKind = signal("期末");
  // 默认「今天」，用**本地**日历：`toISOString().slice(0, 10)` 是 UTC 的日期，
  // 在 UTC+8 的清晨会给出昨天，考试就排到前一天去了。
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
    <Sheet
      open={props.open()}
      side={props.narrow() ? "bottom" : "right"}
      detents={props.narrow() ? ["large"] : undefined}
      closeOnSwipe={props.narrow()}
      grabber={props.narrow()}
      grabberStyle={props.narrow() ? sheetGrabberStyle() : undefined}
      accessibilityLabel={mode() === "course" ? "添加课程" : "添加考试"}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      popupStyle={{
        backgroundColor: c().sheetBg,
        ...(props.narrow()
          ? {
              borderTopLeftRadius: METRICS.sheetRadius,
              borderTopRightRadius: METRICS.sheetRadius,
            }
          : { width: METRICS.sheetWidth }),
      }}
      backdropStyle={{ backgroundColor: c().sheetScrim }}
    >
      <View
        class="flex-col"
        style={{
          flex: 1,
          minHeight: 0,
          paddingTop: props.narrow() ? 0 : 52,
        }}
      >
        <View
          class="flex-row items-center justify-between"
          style={{
            paddingLeft: 18,
            paddingRight: 16,
            paddingTop: props.narrow() ? 8 : 16,
            paddingBottom: 12,
            borderBottomWidth: 0.5,
            borderBottomColor: c().separator,
            flexShrink: 0,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
            {mode() === "course" ? "添加课程" : "添加考试"}
          </Text>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="关闭添加表单"
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill3 }}
          >
            <Icon name="x" size={14} color={c().label2} />
          </View>
        </View>

        <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
          <View class="flex-col" style={{ padding: 16, gap: 12 }}>
            {/* 模式切换 */}
            <View
              class="flex-row"
              style={{
                padding: 2,
                borderRadius: 8,
                backgroundColor: c().fill3,
                gap: 2,
              }}
            >
              {(
                [
                  { id: "course", label: "课程" },
                  { id: "exam", label: "考试" },
                ] as const
              ).map((tab) => {
                const active = mode() === tab.id;
                return (
                  <View hitSlop={8} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`切换到添加${tab.label}`}
                    onPress={() => mode.set(tab.id)}
                    style={{
                      flex: 1,
                      height: 28,
                      borderRadius: 6,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: active ? c().ctlBg : "transparent",
                      boxShadow: active ? c().ctlShadow : undefined,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? c().label1 : c().label2,
                        fontSize: 12.5,
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {tab.label}
                    </Text>
                  </View>
                );
              })}
            </View>

            <If when={formErr()}>
              {(err) => (
                <View style={{ padding: 9, borderRadius: 8, backgroundColor: c().dangerSoft }}>
                  <Text style={{ color: c().dangerText, fontSize: 12 }}>{err()}</Text>
                </View>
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

        <View
          style={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: props.narrow() ? homeBarSlot() + 12 : 16,
            borderTopWidth: 0.5,
            borderTopColor: c().separator,
            backgroundColor: c().panelBg,
            flexShrink: 0,
          }}
        >
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={mode() === "course" ? "保存课程" : "保存考试"}
            onPress={handleSave}
            class="flex-row items-center justify-center"
            style={{
              height: 40,
              borderRadius: 10,
              backgroundColor: c().accent,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 13.5, fontWeight: 600 }}>
              {mode() === "course" ? "保存课程并同步日程" : "保存考试并同步日程"}
            </Text>
          </View>
        </View>
      </View>
    </Sheet>
  );
}
