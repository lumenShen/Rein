// 课表与考试本地持久化存储（纯函数 + 容错解析，不依赖 NSH 运行时）。
//
// 职责：
// - 以单一键 `rein.timetable.v1` 原子保存账号会话、学期、全部课程与全部考试；
// - 坏一条丢一条，绝不因局部脏字段导致整个课表清零；
// - 同步合并严格保护用户手工录入的课程与考试，以及其它学期的历史缓存。

import type { SyncAcademicOutcome } from "./adapter";
import { computeTotalWeeks, ymdOfDate } from "./dates";
import {
  DEFAULT_TIMETABLE_SETTINGS,
  TIMETABLE_COURSE_ENTITY_PREFIX,
  TIMETABLE_EXAM_ENTITY_PREFIX,
  clampTimeOffsetMin,
  courseColorIndex,
  formatWeeksList,
  groupCoursesByCourse,
  normalizeClock,
  type IsoWeekday,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableDocument,
  type TimetableExam,
  type TimetableSemester,
  type TimetableSettings,
  type TimetableSyncSummary,
} from "./types";

export const TIMETABLE_STORE_KEY = "rein.timetable.v1";

export function emptyTimetableDocument(): TimetableDocument {
  return {
    version: 1,
    account: null,
    semesters: [],
    activeSemesterId: null,
    courses: [],
    exams: [],
    autoProjectToAgenda: true,
    lastSyncedAt: null,
    lastSyncSummary: null,
    settings: DEFAULT_TIMETABLE_SETTINGS,
    hiddenProjections: [],
  };
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function asRawString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function parseAccount(raw: unknown): TimetableAccount | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const systemKind = asString(obj.systemKind);
  const baseUrl = asString(obj.baseUrl);
  const username = asString(obj.username);
  if (!systemKind || !baseUrl || !username) return null;
  const cookies: (readonly [string, string])[] = [];
  if (Array.isArray(obj.cookies)) {
    for (const entry of obj.cookies) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        if (entry[0].trim() && entry[1].trim()) {
          cookies.push([entry[0].trim(), entry[1].trim()]);
        }
      }
    }
  }
  const rememberPassword = obj.rememberPassword === true;
  return {
    systemKind,
    baseUrl,
    username,
    rememberPassword,
    savedPassword: rememberPassword ? asRawString(obj.savedPassword) : undefined,
    cookies,
    studentId: asString(obj.studentId),
    studentCode: asString(obj.studentCode),
    studentName: asString(obj.studentName),
    department: asString(obj.department),
    major: asString(obj.major),
    adminclass: asString(obj.adminclass),
    grade: asString(obj.grade),
    totalCredits: asNumber(obj.totalCredits),
    lastLoginAt: asNumber(obj.lastLoginAt),
    lastSyncedAt: asNumber(obj.lastSyncedAt),
  };
}

function parseSemester(raw: unknown): TimetableSemester | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = asString(obj.id);
  const name = asString(obj.name);
  const startDate = asString(obj.startDate);
  const endDate = asString(obj.endDate);
  if (!id || !name || !startDate || !endDate) return null;
  const rawSlots = Array.isArray(obj.periodSlots)
    ? obj.periodSlots
        .map((s) => {
          if (!s || typeof s !== "object") return null;
          const rec = s as Record<string, unknown>;
          const unit = asNumber(rec.unit);
          const startTime = normalizeClock(asString(rec.startTime));
          const endTime = normalizeClock(asString(rec.endTime));
          if (!unit || !startTime || !endTime) return null;
          const band = rec.bandLabel;
          const bandLabel: "上午" | "下午" | "晚上" | undefined =
            band === "上午" || band === "下午" || band === "晚上" ? band : undefined;
          return { unit: Math.trunc(unit), startTime, endTime, bandLabel };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : undefined;
  return {
    id,
    remoteId: asNumber(obj.remoteId),
    code: asString(obj.code),
    name,
    schoolYear: asString(obj.schoolYear),
    season: asString(obj.season),
    startDate,
    endDate,
    totalWeeks: asNumber(obj.totalWeeks) ?? computeTotalWeeks(startDate, endDate),
    weekStartOnSunday: obj.weekStartOnSunday === true,
    isCurrent: obj.isCurrent === true,
    periodSlots: rawSlots && rawSlots.length > 0 ? rawSlots : undefined,
  };
}

function parseCourseSession(raw: unknown): TimetableCourseSession | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = asString(obj.id);
  const semesterId = asString(obj.semesterId);
  const courseName = asString(obj.courseName);
  const weekday = asNumber(obj.weekday);
  const startTime = normalizeClock(asString(obj.startTime));
  const endTime = normalizeClock(asString(obj.endTime));
  if (!id || !semesterId || !courseName || !weekday || weekday < 1 || weekday > 7 || !startTime || !endTime) {
    return null;
  }
  const weeks = Array.isArray(obj.weeks)
    ? [...new Set(obj.weeks.filter((w): w is number => typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= 60))].sort(
        (a, b) => a - b,
      )
    : [];
  if (weeks.length === 0) return null;
  const startUnit = Math.max(1, Math.trunc(asNumber(obj.startUnit) ?? 1));
  const endUnit = Math.max(startUnit, Math.trunc(asNumber(obj.endUnit) ?? startUnit));
  const teachers = Array.isArray(obj.teachers)
    ? obj.teachers.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim())
    : [];
  return {
    id,
    semesterId,
    lessonId: asNumber(obj.lessonId),
    lessonCode: asString(obj.lessonCode),
    courseCode: asString(obj.courseCode),
    courseName,
    teachers,
    room: asString(obj.room),
    building: asString(obj.building),
    campus: asString(obj.campus),
    weekday: weekday as IsoWeekday,
    startUnit,
    endUnit,
    startTime,
    endTime,
    weeks,
    weeksStr: asString(obj.weeksStr) ?? formatWeeksList(weeks),
    credits: asNumber(obj.credits),
    courseType: asString(obj.courseType),
    courseTypeCode: asString(obj.courseTypeCode),
    courseProperty: asString(obj.courseProperty),
    examCategory: asString(obj.examCategory),
    examType: asString(obj.examType),
    openDepartment: asString(obj.openDepartment),
    capacity: asNumber(obj.capacity),
    enrolled: asNumber(obj.enrolled),
    remark: asString(obj.remark),
    period:
      obj.period && typeof obj.period === "object"
        ? (obj.period as TimetableCourseSession["period"])
        : undefined,
    colorIndex: asNumber(obj.colorIndex) ?? courseColorIndex(courseName),
    source: obj.source === "manual" ? "manual" : "synced",
  };
}

function parseExam(raw: unknown): TimetableExam | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = asString(obj.id);
  const courseName = asString(obj.courseName);
  const date = asString(obj.date);
  const startTime = normalizeClock(asString(obj.startTime));
  const endTime = normalizeClock(asString(obj.endTime));
  if (!id || !courseName || !date || !startTime || !endTime) return null;
  return {
    id,
    semesterId: asString(obj.semesterId),
    courseName,
    courseCode: asString(obj.courseCode),
    examKind: asString(obj.examKind) ?? "考试",
    date,
    startTime,
    endTime,
    campus: asString(obj.campus),
    building: asString(obj.building),
    room: asString(obj.room),
    seatNo: asString(obj.seatNo),
    status: obj.status === "finished" ? "finished" : "upcoming",
    rawStatus: asString(obj.rawStatus),
    source: obj.source === "manual" ? "manual" : "synced",
  };
}

function parseSyncSummary(raw: unknown): TimetableSyncSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const syncedAt = asNumber(obj.syncedAt);
  const semesterId = asString(obj.semesterId);
  const semesterName = asString(obj.semesterName);
  if (syncedAt === undefined || !semesterId || !semesterName) return null;
  return {
    syncedAt,
    semesterId,
    semesterName,
    courseCount: asNumber(obj.courseCount) ?? 0,
    sessionCount: asNumber(obj.sessionCount) ?? 0,
    examCount: asNumber(obj.examCount) ?? 0,
    upcomingExamCount: asNumber(obj.upcomingExamCount) ?? 0,
    agendaProjectedCount: asNumber(obj.agendaProjectedCount) ?? 0,
    warnings: Array.isArray(obj.warnings)
      ? obj.warnings.filter((w): w is string => typeof w === "string")
      : [],
  };
}

/** 设置项容错解析：缺字段回默认值，脏值（负数之外的非数字）不污染整份文档。 */
function parseSettings(raw: unknown): TimetableSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_TIMETABLE_SETTINGS;
  const obj = raw as Record<string, unknown>;
  return {
    timeOffsetMin: clampTimeOffsetMin(obj.timeOffsetMin),
    autoSyncOnStart: obj.autoSyncOnStart !== false,
  };
}

/** 用户删除过的投影实体：只留非空字符串并去重（顺序无意义）。 */
function parseHiddenProjections(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const value = entry.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function parseTimetableDocument(raw: string | null): TimetableDocument {
  if (!raw || raw.trim().length === 0) return emptyTimetableDocument();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyTimetableDocument();
  }
  if (!parsed || typeof parsed !== "object") return emptyTimetableDocument();
  const obj = parsed as Record<string, unknown>;
  const semesters = Array.isArray(obj.semesters)
    ? obj.semesters.map(parseSemester).filter((s): s is TimetableSemester => s !== null)
    : [];
  const courses = Array.isArray(obj.courses)
    ? obj.courses.map(parseCourseSession).filter((c): c is TimetableCourseSession => c !== null)
    : [];
  const exams = Array.isArray(obj.exams)
    ? obj.exams.map(parseExam).filter((e): e is TimetableExam => e !== null)
    : [];
  const activeCandidate = asString(obj.activeSemesterId) ?? null;
  const activeSemesterId =
    activeCandidate && semesters.some((s) => s.id === activeCandidate)
      ? activeCandidate
      : (semesters.find((s) => s.isCurrent)?.id ?? semesters[0]?.id ?? null);

  return {
    version: 1,
    account: parseAccount(obj.account),
    semesters,
    activeSemesterId,
    courses,
    exams,
    autoProjectToAgenda: obj.autoProjectToAgenda !== false,
    lastSyncedAt: asNumber(obj.lastSyncedAt) ?? null,
    lastSyncSummary: parseSyncSummary(obj.lastSyncSummary),
    settings: parseSettings(obj.settings),
    hiddenProjections: parseHiddenProjections(obj.hiddenProjections),
  };
}

export function serializeTimetableDocument(doc: TimetableDocument): string {
  return JSON.stringify(doc);
}

/** 选取文档的当前活跃学期（显式选中 → 当前学期标记 → 首项 → null）。 */
export function activeSemesterOf(doc: TimetableDocument): TimetableSemester | null {
  if (doc.semesters.length === 0) return null;
  if (doc.activeSemesterId) {
    const matched = doc.semesters.find((s) => s.id === doc.activeSemesterId);
    if (matched) return matched;
  }
  return doc.semesters.find((s) => s.isCurrent) ?? doc.semesters[0] ?? null;
}

/** 合并教务同步结果：保留手工课程/考试与其它学期缓存，原子更新当前学期课程与全部同步考试。 */
export function mergeSyncedTimetable(
  prev: TimetableDocument,
  outcome: Extract<SyncAcademicOutcome, { ok: true }>,
  options: {
    readonly username: string;
    readonly rememberPassword: boolean;
    readonly password?: string;
    readonly now: number;
    readonly agendaProjectedCount?: number;
  },
): TimetableDocument {
  const { activeSemester } = outcome;
  const prevAccount = prev.account;
  const keepSavedPassword =
    options.rememberPassword
      ? (options.password ?? (prevAccount?.username === options.username ? prevAccount.savedPassword : undefined))
      : undefined;

  const account: TimetableAccount = {
    systemKind: outcome.spec.kind,
    baseUrl: outcome.baseUrl,
    username: options.username.trim(),
    rememberPassword: options.rememberPassword,
    savedPassword: keepSavedPassword,
    cookies: outcome.cookies,
    studentId: outcome.student.studentId ?? prevAccount?.studentId,
    studentCode: outcome.student.studentCode ?? prevAccount?.studentCode,
    studentName: outcome.student.studentName ?? prevAccount?.studentName,
    department: outcome.student.department ?? prevAccount?.department,
    major: outcome.student.major ?? prevAccount?.major,
    adminclass: outcome.student.adminclass ?? prevAccount?.adminclass,
    grade: outcome.student.grade ?? prevAccount?.grade,
    totalCredits: outcome.student.totalCredits ?? prevAccount?.totalCredits,
    lastLoginAt: outcome.authMode === "password" ? options.now : (prevAccount?.lastLoginAt ?? options.now),
    lastSyncedAt: options.now,
  };

  // 合并学期列表（保留手工创建的学期）
  const manualSemesters = prev.semesters.filter((s) => s.remoteId === undefined);
  const remoteById = new Map(outcome.semesters.map((s) => [s.id, s] as const));
  const mergedSemesters = [...remoteById.values(), ...manualSemesters];

  // 保留：1）所有手工课程；2）其它学期的已同步课程
  const keptCourses = prev.courses.filter(
    (c) => c.source === "manual" || c.semesterId !== activeSemester.id,
  );
  const nextCourses = [...keptCourses, ...outcome.courses];

  // 考试：如果本次考试拉取有警告（失败）则保留旧同步考试，避免网络抖动清掉已保存的考试
  const examFetchFailed = outcome.warnings.length > 0 && outcome.exams.length === 0;
  const manualExams = prev.exams.filter((e) => e.source === "manual");
  const syncedExams = examFetchFailed
    ? prev.exams.filter((e) => e.source === "synced")
    : outcome.exams;
  const nextExams = [...syncedExams, ...manualExams];

  const activeCourses = nextCourses.filter((c) => c.semesterId === activeSemester.id);
  const distinctCourseCount = groupCoursesByCourse(activeCourses).length;
  const upcomingExamCount = nextExams.filter((e) => e.status === "upcoming").length;

  const summary: TimetableSyncSummary = {
    syncedAt: options.now,
    semesterId: activeSemester.id,
    semesterName: activeSemester.name,
    courseCount: distinctCourseCount,
    sessionCount: activeCourses.length,
    examCount: nextExams.length,
    upcomingExamCount,
    agendaProjectedCount: options.agendaProjectedCount ?? 0,
    warnings: outcome.warnings,
  };

  return {
    ...prev,
    account,
    semesters: mergedSemesters,
    activeSemesterId: activeSemester.id,
    courses: nextCourses,
    exams: nextExams,
    lastSyncedAt: options.now,
    lastSyncSummary: summary,
  };
}

/** 确保文档至少有一个可用学期（用户未登录教务直接手工添加课程时自动建默认学期）。 */
export function ensureActiveSemester(
  doc: TimetableDocument,
  now: Date = new Date(),
): { readonly doc: TimetableDocument; readonly semester: TimetableSemester } {
  const existing =
    (doc.activeSemesterId ? doc.semesters.find((s) => s.id === doc.activeSemesterId) : undefined) ??
    doc.semesters.find((s) => s.isCurrent) ??
    doc.semesters[0];
  if (existing) return { doc, semester: existing };

  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const isSpring = month >= 2 && month <= 7;
  const schoolYear = isSpring ? `${year - 1}-${year}` : `${year}-${year + 1}`;
  const startDate = isSpring ? `${year}-02-23` : `${year}-09-01`;
  const endDate = isSpring ? `${year}-07-05` : `${year + 1}-01-20`;
  const semester: TimetableSemester = {
    id: `manual:${schoolYear}-${isSpring ? "spring" : "autumn"}`,
    name: `${schoolYear} ${isSpring ? "第二学期" : "第一学期"}`,
    schoolYear,
    season: isSpring ? "SPRING" : "AUTUMN",
    startDate,
    endDate,
    totalWeeks: computeTotalWeeks(startDate, endDate),
    weekStartOnSunday: false,
    isCurrent: true,
  };
  return {
    doc: {
      ...doc,
      semesters: [semester, ...doc.semesters],
      activeSemesterId: semester.id,
    },
    semester,
  };
}

export interface ManualCourseDraft {
  readonly id?: string;
  readonly courseName: string;
  readonly teachers: readonly string[];
  readonly room?: string;
  readonly building?: string;
  readonly weekday: IsoWeekday;
  readonly startUnit: number;
  readonly endUnit: number;
  readonly startTime: string;
  readonly endTime: string;
  readonly weeks: readonly number[];
  readonly credits?: number;
  readonly remark?: string;
}

export function upsertManualCourse(
  doc: TimetableDocument,
  draft: ManualCourseDraft,
  now: Date = new Date(),
): TimetableDocument {
  const ensured = ensureActiveSemester(doc, now);
  const semester = ensured.semester;
  const name = draft.courseName.trim();
  const weeks = [...new Set(draft.weeks.filter((w) => Number.isInteger(w) && w >= 1 && w <= 60))].sort(
    (a, b) => a - b,
  );
  const id = draft.id ?? `manual:course:${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`;
  const startTime = normalizeClock(draft.startTime) ?? "08:25";
  const endTime = normalizeClock(draft.endTime) ?? "10:00";
  const session: TimetableCourseSession = {
    id,
    semesterId: semester.id,
    courseName: name,
    teachers: draft.teachers.map((t) => t.trim()).filter(Boolean),
    room: draft.room?.trim() || undefined,
    building: draft.building?.trim() || undefined,
    weekday: draft.weekday,
    startUnit: Math.max(1, draft.startUnit),
    endUnit: Math.max(draft.startUnit, draft.endUnit),
    startTime,
    endTime,
    weeks: weeks.length > 0 ? weeks : [1],
    weeksStr: formatWeeksList(weeks.length > 0 ? weeks : [1]),
    credits: draft.credits,
    remark: draft.remark?.trim() || undefined,
    colorIndex: courseColorIndex(name),
    source: "manual",
  };
  const rest = ensured.doc.courses.filter((c) => c.id !== id);
  return {
    ...ensured.doc,
    courses: [...rest, session],
  };
}

export function removeTimetableCourse(doc: TimetableDocument, courseId: string): TimetableDocument {
  // 删课也要把「用户从日程里删过的这一门」的抑制记录一起清掉：课程都没了，
  // 这些实体再也不会被投影，留着只会在设置页显示一串无法恢复的条目。
  const entityPrefix = `${TIMETABLE_COURSE_ENTITY_PREFIX}${courseId}:`;
  const hidden = doc.hiddenProjections.filter((entityId) => !entityId.startsWith(entityPrefix));
  return {
    ...doc,
    courses: doc.courses.filter((c) => c.id !== courseId),
    hiddenProjections: hidden,
  };
}

export interface ManualExamDraft {
  readonly id?: string;
  readonly courseName: string;
  readonly examKind: string;
  readonly date: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly campus?: string;
  readonly building?: string;
  readonly room?: string;
  readonly seatNo?: string;
}

export function upsertManualExam(
  doc: TimetableDocument,
  draft: ManualExamDraft,
  now: Date = new Date(),
): TimetableDocument {
  const id = draft.id ?? `manual:exam:${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`;
  const today = ymdOfDate(now);
  const date = draft.date.trim() || today;
  const startTime = normalizeClock(draft.startTime) ?? "09:00";
  const endTime = normalizeClock(draft.endTime) ?? "11:00";
  const finished = date < today;
  const exam: TimetableExam = {
    id,
    semesterId: doc.activeSemesterId ?? undefined,
    courseName: draft.courseName.trim(),
    examKind: draft.examKind.trim() || "考试",
    date,
    startTime,
    endTime,
    campus: draft.campus?.trim() || undefined,
    building: draft.building?.trim() || undefined,
    room: draft.room?.trim() || undefined,
    seatNo: draft.seatNo?.trim() || undefined,
    status: finished ? "finished" : "upcoming",
    rawStatus: finished ? "已结束" : "未结束",
    source: "manual",
  };
  const rest = doc.exams.filter((e) => e.id !== id);
  return {
    ...doc,
    exams: [...rest, exam],
  };
}

export function removeTimetableExam(doc: TimetableDocument, examId: string): TimetableDocument {
  const entityId = `${TIMETABLE_EXAM_ENTITY_PREFIX}${examId}`;
  return {
    ...doc,
    exams: doc.exams.filter((e) => e.id !== examId),
    hiddenProjections: doc.hiddenProjections.filter((id) => id !== entityId),
  };
}

/* ── 设置与「从日程移除」的投影抑制（生命周期） ── */

/** 改设置：只覆盖给到的字段，其余保持原样。 */
export function updateTimetableSettings(
  doc: TimetableDocument,
  patch: Partial<TimetableSettings>,
): TimetableDocument {
  const next: TimetableSettings = {
    timeOffsetMin:
      patch.timeOffsetMin === undefined
        ? doc.settings.timeOffsetMin
        : clampTimeOffsetMin(patch.timeOffsetMin),
    autoSyncOnStart:
      patch.autoSyncOnStart === undefined ? doc.settings.autoSyncOnStart : patch.autoSyncOnStart,
  };
  return { ...doc, settings: next };
}

/**
 * 记住「用户把这条投影从日程里删掉了」。
 *
 * 投影是幂等的：不记下来的话，下一次同步（含启动自动同步）会把它重新写回去。
 */
export function hideTimetableProjection(doc: TimetableDocument, entityId: string): TimetableDocument {
  const value = entityId.trim();
  if (!value || doc.hiddenProjections.includes(value)) return doc;
  return { ...doc, hiddenProjections: [...doc.hiddenProjections, value] };
}

/** 恢复全部被隐藏的投影（下一次投影会把它们重新写回日程）。 */
export function restoreHiddenTimetableProjections(doc: TimetableDocument): TimetableDocument {
  if (doc.hiddenProjections.length === 0) return doc;
  return { ...doc, hiddenProjections: [] };
}

/** 退出教务账号：清除会话 Cookie 与本地口令；默认保留已同步到本地的课程与考试数据。 */
export function logoutTimetableAccount(
  doc: TimetableDocument,
  options: { readonly clearSyncedData?: boolean } = {},
): TimetableDocument {
  if (options.clearSyncedData) {
    return {
      ...doc,
      account: null,
      courses: doc.courses.filter((c) => c.source === "manual"),
      exams: doc.exams.filter((e) => e.source === "manual"),
      lastSyncSummary: null,
      // 同步的课次都清掉了，针对它们的「已从日程移除」记录也就没有意义了。
      hiddenProjections: [],
    };
  }
  return {
    ...doc,
    account: null,
  };
}
