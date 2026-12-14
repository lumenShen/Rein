// 课表与考试 → Rein 日程时间轴的幂等自动投影。
//
// 设计原则：
// 1. **双源同投影**：课程（按教学周展开为真实上课 occurrence）与考试（带高优先级与考场插槽）
//    都自动写入 `rein.timetable` 来源，让日程日/周/月/四象限直接呈现课表与考试；
// 2. **严格幂等不翻倍**：每条投影使用确定性 `source_entity_id`（`timetable:course:...` /
//    `timetable:exam:...`），重复同步复用已有 `item_id`，并清理本学期已被退课/改期的过期投影；
// 3. **性能与限流友好**：
//    - 本机模式（LocalStore）：单次 `store.mutate` 原子批量写入全部课程与考试，耗时 < 20 ms；
//    - 远端服务端模式（HttpHostApi）：先按内容 diff 跳过未变化条目，优先写入考试，并遵守服务端限流与退避。

import type { HostApi } from "../../host/api";
import {
  HostApiError,
  type AgendaDetailFieldDto,
  type AgendaItemDto,
  type AgendaItemInput,
} from "../../host/http";
import { applyAgendaDelete, applyAgendaInput, uuid } from "../../host/local/model";
import type { LocalStore } from "../../host/local/store";
import { ISO_WEEKDAY_SHORT, courseOccurrenceRangeMs, examRangeMs } from "./dates";
import {
  TIMETABLE_COURSE_ENTITY_PREFIX,
  TIMETABLE_EXAM_ENTITY_PREFIX,
  TIMETABLE_PLUGIN_ID,
  type TimetableCourseSession,
  type TimetableDocument,
  type TimetableExam,
  type TimetableSemester,
} from "./types";

/** 已「了结」的投影状态：用户的完成 / 取消不被下一次投影覆盖。 */
const SETTLED_AGENDA_STATUSES: readonly string[] = ["completed", "cancelled"];

export interface ProjectedTimetableItem {
  readonly kind: "course" | "exam";
  readonly entityId: string;
  readonly input: AgendaItemInput;
}

function buildCourseDetailFields(
  session: TimetableCourseSession,
  week: number,
): AgendaDetailFieldDto[] {
  const fields: AgendaDetailFieldDto[] = [];
  if (session.teachers.length > 0) {
    fields.push({ key: "teacher", label: "教师", value: session.teachers.join("、") });
  }
  const venue = [session.campus, session.building, session.room].filter(Boolean).join(" · ");
  if (venue) {
    fields.push({ key: "venue", label: "教室", value: venue });
  }
  fields.push({
    key: "period",
    label: "节次",
    value: `${ISO_WEEKDAY_SHORT[session.weekday]} 第 ${session.startUnit}–${session.endUnit} 节（第 ${week} 周）`,
  });
  if (session.weeksStr) {
    fields.push({ key: "weeks", label: "周次", value: `第 ${session.weeksStr} 周` });
  }
  if (session.credits !== undefined) {
    fields.push({ key: "credits", label: "学分", value: String(session.credits), tone: "accent" });
  }
  if (session.examCategory) {
    fields.push({
      key: "exam_mode",
      label: "考核",
      value: session.examType ? `${session.examCategory} · ${session.examType}` : session.examCategory,
    });
  }
  return fields;
}

function buildExamDetailFields(exam: TimetableExam): AgendaDetailFieldDto[] {
  const fields: AgendaDetailFieldDto[] = [
    { key: "exam_kind", label: "类型", value: exam.examKind, tone: "warn" },
  ];
  if (exam.campus) fields.push({ key: "campus", label: "校区", value: exam.campus });
  if (exam.building) fields.push({ key: "building", label: "教学楼", value: exam.building });
  if (exam.room) fields.push({ key: "room", label: "考场", value: exam.room, tone: "accent" });
  if (exam.seatNo) fields.push({ key: "seat", label: "座位号", value: exam.seatNo, tone: "accent" });
  fields.push({
    key: "status",
    label: "状态",
    value: exam.status === "finished" ? "已结束" : "待考",
    tone: exam.status === "finished" ? "normal" : "danger",
  });
  return fields;
}

/** 将文档中的活跃学期课程与全部考试生成确定性日程投影输入列表（考试优先排在前面）。 */
export function buildTimetableAgendaProjections(
  doc: TimetableDocument,
  now: number = Date.now(),
): readonly ProjectedTimetableItem[] {
  const out: ProjectedTimetableItem[] = [];
  const offsetMin = doc.settings.timeOffsetMin;
  const hidden = new Set(doc.hiddenProjections);
  const semesterById = new Map<string, TimetableSemester>(doc.semesters.map((s) => [s.id, s]));
  const activeSemester =
    (doc.activeSemesterId ? semesterById.get(doc.activeSemesterId) : undefined) ??
    doc.semesters.find((s) => s.isCurrent) ??
    doc.semesters[0];

  // 1. 考试优先（数量少且最关键，保证第一时间写入日程）
  for (const exam of doc.exams) {
    const range = examRangeMs(exam, offsetMin);
    if (!range) continue;
    const entityId = `${TIMETABLE_EXAM_ENTITY_PREFIX}${exam.id}`;
    if (hidden.has(entityId)) continue;
    const locationParts = [
      exam.room ?? exam.building ?? exam.campus,
      exam.seatNo ? `座位 ${exam.seatNo}` : undefined,
    ].filter(Boolean);
    // 生命周期：考完了就不该再是「待确认」。状态按**时间**推算，而不是只看教务给的那一栏
    // （多数学校考完不会回写状态，条目于是永远停留在「待考」）。
    const finished = exam.status === "finished" || range.endMs <= now;
    const input: AgendaItemInput = {
      title: `考试 · ${exam.courseName}（${exam.examKind}）`,
      start_at_utc: range.startMs,
      end_at_utc: range.endMs,
      all_day: false,
      status: finished ? "completed" : "confirmed",
      priority: finished ? "normal" : "high",
      source_plugin: TIMETABLE_PLUGIN_ID,
      source_entity_id: entityId,
      action_route: "/timetable/exams",
      location: locationParts.length > 0 ? locationParts.join(" · ") : null,
      sync_mode: "shared",
      detail: {
        summary: `${exam.examKind}考试 · ${exam.date} ${exam.startTime}–${exam.endTime}`,
        fields: buildExamDetailFields(exam),
        links: [{ label: "查看考试安排", route: "/timetable/exams" }],
      },
    };
    out.push({ kind: "exam", entityId, input });
  }

  // 2. 当前学期的全部课程按教学周展开
  if (activeSemester) {
    const activeCourses = doc.courses.filter((c) => c.semesterId === activeSemester.id);
    for (const session of activeCourses) {
      const seriesId = `${TIMETABLE_COURSE_ENTITY_PREFIX}${session.id}`;
      const route = `/timetable/course/${encodeURIComponent(session.id)}`;
      for (const week of session.weeks) {
        if (activeSemester.totalWeeks > 0 && week > activeSemester.totalWeeks) continue;
        const range = courseOccurrenceRangeMs(activeSemester, session, week, offsetMin);
        if (!range) continue;
        const entityId = `${seriesId}:w${week}`;
        if (hidden.has(entityId)) continue;
        const input: AgendaItemInput = {
          title: session.courseName,
          start_at_utc: range.startMs,
          end_at_utc: range.endMs,
          all_day: false,
          // 生命周期：上过的课自动「已完成」。课表投影是按教学周一次性铺满整学期的，
          // 全都停在 confirmed 会让日程里每一天都挂着「还没做」的旧课，也污染「今天还要做什么」。
          status: range.endMs <= now ? "completed" : "confirmed",
          priority: "normal",
          source_plugin: TIMETABLE_PLUGIN_ID,
          source_entity_id: entityId,
          series_id: seriesId,
          action_route: route,
          location: session.room ?? session.building ?? null,
          sync_mode: "shared",
          detail: {
            summary: `第 ${week} 周 · 第 ${session.startUnit}–${session.endUnit} 节${session.teachers.length > 0 ? ` · ${session.teachers.join("、")}` : ""}`,
            fields: buildCourseDetailFields(session, week),
            links: [{ label: "在课表里打开", route }],
          },
        };
        out.push({ kind: "course", entityId, input });
      }
    }
  }

  return out;
}

function sameProjectionContent(existing: AgendaItemDto, next: AgendaItemInput): boolean {
  return (
    existing.title === next.title &&
    existing.start_at_utc === next.start_at_utc &&
    existing.end_at_utc === next.end_at_utc &&
    (existing.location ?? null) === (next.location ?? null) &&
    existing.status === (next.status ?? "confirmed") &&
    (existing.priority ?? "normal") === (next.priority ?? "normal") &&
    (existing.action_route ?? null) === (next.action_route ?? null)
  );
}

/**
 * 生命周期：用户已经「了结」的那条投影（完成 / 取消）不被下一次投影改回 `confirmed`。
 *
 * 课表拥有标题与时间，但**不拥有「这节课我做完了没有」**。`shared` 模式下用户可以在
 * 日程里标记完成，重新投影时若照抄 `confirmed`，用户点过的完成状态就无声回滚了——
 * 这正是「同步一下，昨天标记好的记录全变回未完成」的来源。
 */
function settledStatus(existing: string | null | undefined): string | null {
  if (!existing) return null;
  return SETTLED_AGENDA_STATUSES.includes(existing) ? existing : null;
}

function isManagedTimetableEntity(entityId: string | null | undefined): boolean {
  if (!entityId) return false;
  return (
    entityId.startsWith(TIMETABLE_COURSE_ENTITY_PREFIX) ||
    entityId.startsWith(TIMETABLE_EXAM_ENTITY_PREFIX)
  );
}

export interface ProjectTimetableResult {
  readonly totalTargets: number;
  readonly written: number;
  readonly skippedUnchanged: number;
  readonly removed: number;
  readonly errors: readonly string[];
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 将课表（课程 + 考试）自动投影并保存到宿主日程库。
 *
 * - 本机模式直接走单事务 `localStore.mutate`，一次落盘完成全部课程与考试投影；
 * - 远端模式先 diff 过滤未变化项，再带退避策略调用 `api.saveAgendaItem`，避免触发限流风暴。
 */
export async function projectTimetableToAgenda(options: {
  readonly doc: TimetableDocument;
  readonly api: HostApi;
  readonly localStore?: LocalStore;
  readonly isLocalBackend: boolean;
  readonly now?: () => number;
}): Promise<ProjectTimetableResult> {
  const { doc, api, localStore, isLocalBackend } = options;
  const nowFn = options.now ?? Date.now;
  const targets = buildTimetableAgendaProjections(doc, nowFn());
  const desiredEntities = new Set(targets.map((t) => t.entityId));

  // 快速原子本机路径：单次 Storage 写入，避免 300+ 次串行 JSON 序列化
  if (isLocalBackend && localStore) {
    let written = 0;
    let skippedUnchanged = 0;
    let removed = 0;
    const now = nowFn();

    await localStore.mutate((draft) => {
      const existingByEntity = new Map<string, (typeof draft.agenda)[number]>();
      for (const rec of draft.agenda) {
        if (rec.source_plugin === TIMETABLE_PLUGIN_ID && isManagedTimetableEntity(rec.source_entity_id)) {
          existingByEntity.set(rec.source_entity_id as string, rec);
        }
      }

      let records = draft.agenda;
      let seq = draft.seq;
      const tombstones = [...draft.tombstones];

      // 1. 删除本插件已失效的旧投影（例如退课或切换学期后）
      for (const [entityId, rec] of existingByEntity.entries()) {
        if (desiredEntities.has(entityId)) continue;
        const del = applyAgendaDelete(records, rec.item_id, { now, opId: `op_${uuid()}` });
        records = del.records;
        seq += 1;
        removed += 1;
        if (!tombstones.some((t) => t.item_id === del.baseId)) {
          tombstones.push({ item_id: del.baseId, deleted_at: now, dirty: true });
        }
      }

      // 2. 幂等写入/更新所有课程与考试投影（保留用户的备注/打卡/附件）
      for (const target of targets) {
        const existing = existingByEntity.get(target.entityId);
        // 用户已了结（完成 / 取消）的状态不回退，见 `settledStatus`。
        const status = settledStatus(existing?.status) ?? target.input.status ?? "confirmed";
        if (
          existing &&
          existing.title === target.input.title &&
          existing.start_at_utc === target.input.start_at_utc &&
          existing.end_at_utc === target.input.end_at_utc &&
          (existing.location ?? null) === (target.input.location ?? null) &&
          existing.status === status &&
          existing.priority === (target.input.priority ?? "normal")
        ) {
          skippedUnchanged += 1;
          continue;
        }
        const mergedInput: AgendaItemInput = {
          ...target.input,
          item_id: existing?.item_id,
          status,
          // 保留用户已填写的个人注解（shared 模式契约）
          note: existing?.note ?? target.input.note ?? null,
          check_in: existing?.check_in ?? target.input.check_in ?? null,
          attachments: existing?.attachments ?? target.input.attachments ?? [],
        };
        const applied = applyAgendaInput(records, mergedInput, { now, opId: `op_${uuid()}` });
        records = applied.records;
        seq += 1;
        written += 1;
      }

      return {
        ...draft,
        agenda: records,
        tombstones: tombstones.filter((stone) => !records.some((r) => r.item_id === stone.item_id)),
        seq,
        updated_at: now,
      };
    });

    return {
      totalTargets: targets.length,
      written,
      skippedUnchanged,
      removed,
      errors: [],
    };
  }

  // 远端服务端路径：拉取现有条目做 diff，只提交变更项，遇 429 自动退避重试
  const existingItems: AgendaItemDto[] = [];
  let offset = 0;
  for (let page = 0; page < 50; page += 1) {
    const snap = await api.listAgenda(undefined, undefined, offset);
    existingItems.push(...snap.items);
    if (!snap.has_more || snap.items.length === 0) break;
    offset += snap.items.length;
  }

  const existingByEntity = new Map<string, AgendaItemDto>();
  for (const item of existingItems) {
    if (item.source_plugin === TIMETABLE_PLUGIN_ID && isManagedTimetableEntity(item.source_entity_id)) {
      existingByEntity.set(item.source_entity_id as string, item);
    }
  }

  let written = 0;
  let skippedUnchanged = 0;
  let removed = 0;
  const errors: string[] = [];

  const runWithRateLimitBackoff = async (fn: () => Promise<void>, label: string): Promise<boolean> => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await fn();
        return true;
      } catch (error) {
        const rateLimited =
          error instanceof HostApiError && (error.status === 429 || error.code === "RATE_LIMITED");
        if (rateLimited && attempt < 3) {
          const baseDelay = 250 * 2 ** attempt;
          const jitter = Math.floor(Math.random() * 150);
          await waitMs(baseDelay + jitter);
          continue;
        }
        if (errors.length < 5) {
          errors.push(`${label}：${error instanceof Error ? error.message : String(error)}`);
        }
        return false;
      }
    }
    return false;
  };

  for (const target of targets) {
    const existing = existingByEntity.get(target.entityId);
    const status = settledStatus(existing?.status) ?? target.input.status ?? "confirmed";
    const desired: AgendaItemInput = { ...target.input, status };
    if (existing && sameProjectionContent(existing, desired)) {
      skippedUnchanged += 1;
      continue;
    }
    const payload: AgendaItemInput = {
      ...desired,
      item_id: existing?.item_id,
      note: existing?.note ?? null,
      check_in: existing?.check_in ?? null,
      attachments: existing?.attachments ?? [],
    };
    const ok = await runWithRateLimitBackoff(
      async () => {
        await api.saveAgendaItem(payload);
      },
      target.input.title,
    );
    if (ok) {
      written += 1;
      // 温和节流，保持在服务端每秒 20 次写令牌桶之内
      if (written > 25 && written % 15 === 0) {
        await waitMs(250);
      }
    }
  }

  for (const [entityId, existing] of existingByEntity.entries()) {
    if (desiredEntities.has(entityId)) continue;
    const ok = await runWithRateLimitBackoff(
      async () => {
        await api.deleteAgendaItem(existing.item_id);
      },
      `清理过期条目 ${existing.title}`,
    );
    if (ok) removed += 1;
  }

  return {
    totalTargets: targets.length,
    written,
    skippedUnchanged,
    removed,
    errors,
  };
}
