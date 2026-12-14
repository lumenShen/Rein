// 把服务端的日程投影映射成壳使用的 `DemoItem` 形状。
//
// 为什么叫 DemoItem：壳的日程组件（日/周/月视图、时间轴、冲突提示）最初是按演示数据
// 设计的，字段是「相对今天的日偏移 + 本地小时」。这里做一次显式映射，而不是把
// `DemoItem` 改名后让所有组件一起震动——映射函数是唯一需要随数据源变化的地方。
//
// 边界：
// - 只做形状转换，不做业务规则（重复规则、时区换算仍由服务端投影负责）；
// - `cancelled` 的事项不显示：壳没有「已取消」这个视觉状态，显示出来会误导；
// - 映射失败（时间不是合法数字）跳过该条，不抛异常——一条坏数据不该让整页空白。

import type { DemoItem } from "../demo";
import type { AgendaItemDto } from "./http";
import type { AgendaPriority } from "../lib/agendaPriority";
import { parseSyncMode } from "../lib/agendaBinding";
import { runSummaryFromWire } from "../lib/run";

/** 与 `src/demo.tsx` 的 `DemoItem` 保持结构兼容的最小形状。 */
/** 与 `DemoItem` 结构兼容：壳的日程组件只认这个形状。 */
export type AgendaRow = DemoItem;

const DAY_MS = 86_400_000;
/**
 * 壳的 `DemoItem.start` / `end` 是**当天分钟数**（`hour * 60 + minute`），不是小时。
 * 这一点写错会让事项被画到可视区外——实测：传 9（小时）会落在第 9 分钟的位置，
 * 于是时间轴看起来是空的。
 */
const MINUTES_PER_DAY = 24 * 60;
/** 最小可见时长：15 分钟，否则零长度事项在时间轴上完全看不见。 */
const MIN_VISIBLE_MINUTES = 15;

/**
 * 映射成壳的行。
 *
 * @param now 用于计算「相对今天的日偏移」的当前时刻。显式传入而不是在函数里取
 *   `new Date()`：否则这个函数无法测试，跨零点时也会出现两次调用结果不一致。
 */
/**
 * 服务端返回的优先级是自由字符串（协议上不做枚举约束，便于将来加档）。
 *
 * 只认四档，其它一律 `undefined`——让下游按「普通」处理，
 * 而不是把 `"critical"` 这种未知值悄悄当成普通，导致用户以为它生效了。
 */
function normalizePriority(raw: string | null | undefined): AgendaPriority | undefined {
  if (raw === "low" || raw === "normal" || raw === "high" || raw === "urgent") {
    return raw;
  }
  return undefined;
}

/** 去掉首尾空白后为空时返回 undefined：`""` 与 `null` 在展示上是同一件事。 */
function nonEmpty(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

/**
 * 服务端嵌套数组的容错读取：字段缺失、不是数组、或混入 null/标量时按空/跳过处理。
 * 一条坏数据不应让整页日程白屏。
 */
function entriesOf<T>(value: readonly T[] | null | undefined): readonly T[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is T => typeof entry === "object" && entry !== null);
}

function recordOf<T>(value: T | null | undefined): T | null {
  return typeof value === "object" && value !== null ? value : null;
}

export function toAgendaRows(items: readonly AgendaItemDto[], now: Date): AgendaRow[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const rows: AgendaRow[] = [];

  for (const item of items) {
    if (item.status === "cancelled") {
      continue;
    }
    const startMs = Number(item.start_at_utc);
    const endMs = Number(item.end_at_utc);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      continue;
    }

    const start = new Date(startMs);
    const end = new Date(endMs);
    const dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    const day = Math.round((dayStart - todayStart) / DAY_MS);

    const startMinute = start.getHours() * 60 + start.getMinutes();
    let endMinute = end.getHours() * 60 + end.getMinutes();
    // 结束早于开始说明跨天：截到当天末尾，而不是画出一个负长度的事项。
    if (endMinute <= startMinute) {
      endMinute = MINUTES_PER_DAY;
    }
    if (endMinute > MINUTES_PER_DAY) {
      endMinute = MINUTES_PER_DAY;
    }

    const workout = recordOf(item.workout);
    type AgendaWorkoutExercise = NonNullable<
      NonNullable<AgendaItemDto["workout"]>["exercises"]
    >[number];
    const workoutExercises: readonly AgendaWorkoutExercise[] =
      workout !== null && Array.isArray(workout.exercises)
        ? (workout.exercises as readonly AgendaWorkoutExercise[])
        : [];
    const workoutRun = workout ? recordOf(workout.run) : null;
    let run: ReturnType<typeof runSummaryFromWire> | null = null;
    if (workoutRun) {
      try {
        run = runSummaryFromWire(workoutRun);
      } catch {
        run = null;
      }
    }
    const detail = recordOf(item.detail);
    const score = recordOf(item.score);
    const checkIn = recordOf(item.check_in);
    const recurrence = recordOf(item.recurrence);
    rows.push({
      id: item.item_id,
      day,
      start: startMinute,
      end: Math.max(endMinute, startMinute + MIN_VISIBLE_MINUTES),
      title: item.title,
      source: item.source_plugin ?? "rein",
      kind: "event",
      // `completed` 要保留：它仍然显示在时间轴上，但呈现方式与「待办」不同。
      // 只把未知值兜底成 `confirmed`，不要把 `completed` 一起吞掉。
      status:
        item.status === "proposed"
          ? "proposed"
          : item.status === "completed"
            ? "completed"
            : item.status === "in_progress"
              ? "in_progress"
              : "confirmed",
      allDay: item.all_day === true ? true : undefined,
      route: item.action_route ?? undefined,
      // 优先级与分类都要带过来：v2 迁入的条目靠它们区分「紧急」与「普通」，
      // 而 `action_route` 里存着 v2 的分类（`v2://category/<name>`）。
      // 只映射不排序——排序规则在 `lib/agendaPriority.ts` 里统一，
      // 这里再排一次会让「谁说了算」变得含混。
      priority: normalizePriority(item.priority),
      category: item.action_route ?? undefined,
      note: item.note ?? undefined,
      relatedItemId: item.related_item_id ?? undefined,
      // ── 详情插槽与来源绑定 ──
      // 这些字段原先完全没有映射：服务端已经在 `item_view` 里返回它们，
      // 壳却只画标题/时间，于是「位置、附件、打卡、插件字段」在界面上根本不存在。
      location: nonEmpty(item.location),
      recurrence:
        recurrence === null
          ? undefined
          : {
              interval_weeks: recurrence.interval_weeks,
              weekdays: recurrence.weekdays,
              until: recurrence.until ?? null,
            },
      checkIn:
        checkIn === null
          ? undefined
          : {
              done: checkIn.count,
              need: checkIn.need,
              lastAtMs: checkIn.last_completed_at ?? undefined,
            },
      attachments: entriesOf(item.attachments).map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        uri: attachment.uri,
        mime: nonEmpty(attachment.mime),
        sizeBytes: attachment.size_bytes ?? undefined,
      })),
      detail:
        detail === null
          ? undefined
          : {
              summary: nonEmpty(detail.summary),
              fields: entriesOf(detail.fields).map((field) => ({
                key: field.key,
                label: field.label,
                value: field.value,
                tone: nonEmpty(field.tone),
              })),
              links: entriesOf(detail.links).map((link) => ({
                label: link.label,
                route: link.route,
              })),
            },
      syncMode: parseSyncMode(item.sync_mode) ?? undefined,
      entityId: nonEmpty(item.source_entity_id),
      seriesId: nonEmpty(item.series_id),
      timeZone: nonEmpty(item.time_zone),
      revision: item.revision,
      ...(score === null
        ? {}
        : {
            score: {
              groups: entriesOf(score.groups).map((group) => ({
                label: group.label ?? "",
                sets: group.sets ?? 0,
              })),
              total: score.total ?? 0,
              weakest: score.weakest ?? null,
              muscle: score.muscle ?? 0,
              exercise: score.exercise ?? 0,
              equipment: score.equipment ?? 0,
            },
          }),
      // 有动作明细才能「照着再练一遍」；没有就不给可点的播放键。
      hasWorkout: workoutExercises.length > 0,
      hasRun: run !== null,
      ...(run === null ? {} : { run }),
      ...(workoutExercises.length === 0
        ? {}
        : {
            workoutExercises: workoutExercises
              .filter((ex) => typeof ex === "object" && ex !== null)
              .map((ex) => ({
                name: ex.name ?? "",
                sets: entriesOf(ex.sets).map((set) => ({
                  weight_kg: set.weight_kg ?? null,
                  reps: set.reps ?? null,
                  warmup: set.warmup === true,
                })),
              })),
          }),
    });
  }

  // 排序与演示数据一致：先按天，再按开始时间。稳定排序保证同一时刻的多条不抖动。
  rows.sort((left, right) => left.day - right.day || left.start - right.start || left.id.localeCompare(right.id));
  return rows;
}
