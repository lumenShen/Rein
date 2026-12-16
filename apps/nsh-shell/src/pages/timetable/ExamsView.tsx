// 考试安排视图：倒计时概览 + 筛选（全部 / 待考 / 已结束）+ 考场与座位详情列表。

import { Text, View, signal } from "nsh";
import { Icon } from "../../components/Icon";
import { examCountdown, type TimetableExam } from "../../lib/timetable";
import { focusRing, METRICS, palette, withAlpha } from "../../theme";
import { TIMETABLE_MONO_FONT, formatShortCnDate } from "./palette";

export interface ExamsViewProps {
  readonly exams: readonly TimetableExam[];
  readonly selectedExamId: string | null;
  readonly narrow: boolean;
  readonly today?: Date;
  readonly onSelectExam: (examId: string) => void;
  readonly onAddExam: () => void;
  readonly onOpenLogin: () => void;
}

type ExamFilter = "all" | "upcoming" | "finished";

export function ExamsView(props: ExamsViewProps) {
  const c = () => palette();
  const filter = signal<ExamFilter>("all");

  const upcoming = () =>
    props.exams
      .filter((e) => examCountdown(e, props.today).urgency !== "done")
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));

  const finished = () =>
    props.exams
      .filter((e) => examCountdown(e, props.today).urgency === "done")
      .sort((a, b) => `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`));

  const visibleUpcoming = () => (filter() === "finished" ? [] : upcoming());
  const visibleFinished = () => (filter() === "upcoming" ? [] : finished());

  const nextExam = () => upcoming()[0] ?? null;

  const urgencyColor = (urgency: "urgent" | "soon" | "normal" | "done") => {
    if (urgency === "urgent") return c().danger;
    if (urgency === "soon") return c().warning;
    if (urgency === "normal") return c().accent;
    return c().label3;
  };

  const urgencySoftBg = (urgency: "urgent" | "soon" | "normal" | "done") => {
    if (urgency === "urgent") return c().dangerSoft;
    if (urgency === "soon") return c().warningSoft;
    if (urgency === "normal") return c().accentSoft;
    return c().fill2;
  };

  const renderExamCard = (exam: TimetableExam) => {
    const cd = examCountdown(exam, props.today);
    const done = cd.urgency === "done";
    const selected = props.selectedExamId === exam.id;
    const tone = urgencyColor(cd.urgency);
    const venueParts = [exam.campus, exam.building, exam.room].filter(Boolean);

    return (
      <View focusVisibleStyle={focusRing()}
        role="button"
        testID={`timetable-exam-${exam.id}`}
        accessibilityLabel={`考试 ${exam.courseName} ${exam.examKind} ${exam.date} ${exam.startTime}到${exam.endTime}`}
        accessibilityState={{ selected }}
        onPress={() => props.onSelectExam(exam.id)}
        class="flex-row items-center"
        style={{
          gap: 12,
          padding: props.narrow ? 12 : 14,
          borderRadius: METRICS.radiusCard,
          // 已结束考试不再整卡降透明度（会把正文压到 AA 以下）：改用填充底色 + 文本层级区分。
          backgroundColor: done ? c().fill2 : c().panelBg,
          boxShadow: selected
            ? `0 0 0 1.5px ${c().accent}`
            : `0 0 0 0.5px ${c().separator}`,
        }}
        hoverStyle={selected ? undefined : { backgroundColor: c().fill1 }}
      >
        {/* 左侧倒计时块 */}
        <View
          class="flex-col items-center justify-center"
          style={{
            width: props.narrow ? 62 : 70,
            paddingTop: 8,
            paddingBottom: 8,
            paddingLeft: 6,
            paddingRight: 6,
            borderRadius: 8,
            backgroundColor: urgencySoftBg(cd.urgency),
            flexShrink: 0,
            gap: 2,
          }}
        >
          <Text
            style={{
              color: tone,
              fontSize: props.narrow ? 12.5 : 13.5,
              fontWeight: 700,
              fontVariant: ["tabular-nums"],
            }}
          >
            {cd.label}
          </Text>
          <Text
            style={{
              color: c().label2,
              fontSize: 10.5,
              fontFamily: TIMETABLE_MONO_FONT,
              fontVariant: ["tabular-nums"],
            }}
          >
            {formatShortCnDate(exam.date)}
          </Text>
        </View>

        {/* 中部核心信息 */}
        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
            <Text
              style={{
                color: c().label1,
                fontSize: props.narrow ? 14 : 15,
                fontWeight: 600,
              }}
            >
              {exam.courseName}
            </Text>
            <View
              style={{
                paddingLeft: 6,
                paddingRight: 6,
                paddingTop: 1,
                paddingBottom: 1,
                borderRadius: 5,
                backgroundColor: done ? c().fill3 : withAlpha(tone, 0.14),
              }}
            >
              <Text style={{ color: done ? c().label2 : tone, fontSize: 10.5, fontWeight: 600 }}>
                {exam.examKind}
              </Text>
            </View>
            {exam.source === "manual" ? (
              <View
                style={{
                  paddingLeft: 6,
                  paddingRight: 6,
                  paddingTop: 1,
                  paddingBottom: 1,
                  borderRadius: 5,
                  backgroundColor: c().fill3,
                }}
              >
                <Text style={{ color: c().label2, fontSize: 10 }}>手动</Text>
              </View>
            ) : null}
          </View>

          <Text
            style={{
              color: c().label2,
              fontSize: 12,
              fontFamily: TIMETABLE_MONO_FONT,
              fontVariant: ["tabular-nums"],
            }}
          >
            {`${exam.date} · ${exam.startTime}–${exam.endTime}`}
          </Text>

          <View class="flex-row items-center" style={{ gap: 5, flexWrap: "wrap" }}>
            <Icon name="pin" size={12} color={c().label3} />
            <Text style={{ color: c().label2, fontSize: 12 }}>
              {venueParts.length > 0 ? venueParts.join(" · ") : "考场待定"}
            </Text>
            {exam.seatNo ? (
              <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 600 }}>
                {`· 座位 ${exam.seatNo}`}
              </Text>
            ) : null}
          </View>
        </View>

        <Icon name="chevR" size={14} color={c().label3} />
      </View>
    );
  };

  return (
    <View class="flex-col" style={{ gap: 12, width: "100%" }}>
      {/* 顶部摘要 + 筛选栏 */}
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
        <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 180 }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`待考 ${upcoming().length} 场 · 已结束 ${finished().length} 场`}
          </Text>
          <Text style={{ color: c().label2, fontSize: 12 }}>
            {nextExam()
              ? `下一场：${nextExam()!.courseName}（${examCountdown(nextExam()!, props.today).label} · ${formatShortCnDate(nextExam()!.date)} ${nextExam()!.startTime}）`
              : props.exams.length > 0
                ? "当前保存的考试安排已全部结束"
                : "登录教务系统将自动拉取并保存全部考试安排"}
          </Text>
        </View>

        <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
          <View
            class="flex-row items-center"
            style={{
              padding: 2,
              borderRadius: METRICS.segRadius,
              backgroundColor: c().fill3,
              gap: 2,
            }}
          >
            {(
              [
                { id: "all", label: `全部 ${props.exams.length}` },
                { id: "upcoming", label: `待考 ${upcoming().length}` },
                { id: "finished", label: `已结束 ${finished().length}` },
              ] as const
            ).map((seg) => {
              const active = filter() === seg.id;
              return (
                <View hitSlop={8} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={seg.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => filter.set(seg.id)}
                  style={{
                    height: METRICS.segBtnH,
                    paddingLeft: 9,
                    paddingRight: 9,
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
                      fontSize: 11.5,
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {seg.label}
                  </Text>
                </View>
              );
            })}
          </View>

          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="手动添加考试"
            onPress={props.onAddExam}
            class="flex-row items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 10,
              paddingRight: 10,
              gap: 4,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: c().ctlBg,
              boxShadow: c().ctlShadow,
            }}
          >
            <Icon name="plus" size={13} color={c().label1} />
            <Text style={{ color: c().label1, fontSize: 12 }}>添加考试</Text>
          </View>
        </View>
      </View>

      {/* 空态 */}
      {props.exams.length === 0 ? (
        <View
          class="flex-col items-center justify-center"
          style={{
            padding: 28,
            gap: 10,
            borderRadius: METRICS.radiusCard,
            backgroundColor: c().panelBg,
            boxShadow: `0 0 0 0.5px ${c().separator}`,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>暂无考试安排</Text>
          <Text style={{ color: c().label2, fontSize: 12.5, textAlign: "center" }}>
            登录教务系统同步课表时会自动拉取并保存期末与期中考试，并同步到日程提醒。
          </Text>
          <View class="flex-row items-center" style={{ gap: 8, marginTop: 4 }}>
            <View hitSlop={6} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="登录教务同步考试"
              onPress={props.onOpenLogin}
              class="flex-row items-center justify-center"
              style={{
                height: 32,
                paddingLeft: 14,
                paddingRight: 14,
                borderRadius: 8,
                backgroundColor: c().accent,
              }}
            >
              <Text style={{ color: c().accentContrast, fontSize: 12.5, fontWeight: 600 }}>
                登录教务同步
              </Text>
            </View>
            <View hitSlop={6} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="手动录入考试"
              onPress={props.onAddExam}
              class="flex-row items-center justify-center"
              style={{
                height: 32,
                paddingLeft: 14,
                paddingRight: 14,
                borderRadius: 8,
                backgroundColor: c().ctlBg,
                boxShadow: c().ctlShadow,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 12.5 }}>手动添加</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* 待考列表 */}
      {visibleUpcoming().length > 0 ? (
        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 2 }}>
            待考安排
          </Text>
          {visibleUpcoming().map(renderExamCard)}
        </View>
      ) : null}

      {/* 已结束列表 */}
      {visibleFinished().length > 0 ? (
        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 2 }}>
            已结束
          </Text>
          {visibleFinished().map(renderExamCard)}
        </View>
      ) : null}
    </View>
  );
}
