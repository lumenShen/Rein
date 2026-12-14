// 课表与教务同步领域模型（纯 TypeScript，不依赖 NSH 运行时）。
//
// 职责：
// - 定义各校教务适配器归一化后的统一数据契约（学期 / 课程时段 / 考试安排 / 学生档案）；
// - 定义本地持久化文档形状 `TimetableDocument`；
// - 任何具体教务厂商（树维 EAMS5 / 正方 / 强智等）的原始字段都不泄漏到 UI 或日程投影层。

export type AcademicLoginStrategy =
  | "supwisdom-portal-rsa"
  | "zfsoft-login-rsa"
  | "custom-password";

export interface SchoolSystemInfo {
  /** 稳定键，落库在 `account.systemKind`。 */
  readonly kind: string;
  /** 选择器里显示的完整名称。 */
  readonly name: string;
  /** 摘要条与导航里显示的校名短称。 */
  readonly shortName: string;
  /** 厂商与系统说明。 */
  readonly vendor: string;
  /** 默认教务服务地址。 */
  readonly defaultBaseUrl: string;
  /** 服务地址输入框下的说明。 */
  readonly baseUrlHint: string;
  /** 登录握手策略。 */
  readonly loginStrategy: AcademicLoginStrategy;
  /** 登录过程中是否可能出现图形验证码。 */
  readonly mayRequireCaptcha: boolean;
  /** 是否支持同步课程表。 */
  readonly supportsCourses: boolean;
  /** 是否支持同步考试安排。 */
  readonly supportsExams: boolean;
  /** 是否允许自定义服务地址。 */
  readonly allowCustomBaseUrl: boolean;
  /** 学期口径。 */
  readonly term: {
    readonly bizTypeId?: number;
    readonly weekStartOnSunday: boolean;
  };
}

export interface AcademicStudentProfile {
  readonly studentId?: string;
  readonly studentCode?: string;
  readonly studentName?: string;
  readonly department?: string;
  readonly major?: string;
  readonly adminclass?: string;
  readonly grade?: string;
  readonly totalCredits?: number;
}

export interface TimetableAccount extends AcademicStudentProfile {
  readonly systemKind: string;
  readonly baseUrl: string;
  readonly username: string;
  /** 是否允许在本地保存密码用于会话过期后自动续登（默认 false，永不上传远端或写入日志）。 */
  readonly rememberPassword: boolean;
  readonly savedPassword?: string;
  /** 会话 Cookie（name/value 对），优先复用已有会话，减少重复登录。 */
  readonly cookies: readonly (readonly [string, string])[];
  readonly lastLoginAt?: number;
  readonly lastSyncedAt?: number;
}

export interface TimetablePeriodSlot {
  readonly unit: number;
  readonly startTime: string;
  readonly endTime: string;
  readonly bandLabel?: "上午" | "下午" | "晚上";
}

export interface TimetableSemester {
  /** 内部稳定标识，如 `guet:321` 或 `manual:2026-fall`。 */
  readonly id: string;
  /** 教务远端学期 ID（手工创建时省略）。 */
  readonly remoteId?: number;
  readonly code?: string;
  readonly name: string;
  readonly schoolYear?: string;
  readonly season?: string;
  /** 第 1 周起始日 `YYYY-MM-DD`。 */
  readonly startDate: string;
  /** 学期结束日 `YYYY-MM-DD`。 */
  readonly endDate: string;
  readonly totalWeeks: number;
  readonly weekStartOnSunday: boolean;
  readonly isCurrent: boolean;
  /** 该校该学期的官方逐节作息表（例如正方 13 节作息表）。 */
  readonly periodSlots?: readonly TimetablePeriodSlot[];
}

export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface CoursePeriodBreakdown {
  readonly total?: number;
  readonly weeks?: number;
  readonly theory?: number;
  readonly practice?: number;
  readonly experiment?: number;
  readonly machine?: number;
  readonly design?: number;
  readonly test?: number;
  readonly extra?: number;
}

export interface TimetableCourseSession {
  readonly id: string;
  readonly semesterId: string;
  readonly lessonId?: number;
  readonly lessonCode?: string;
  readonly courseCode?: string;
  readonly courseName: string;
  readonly teachers: readonly string[];
  readonly room?: string;
  readonly building?: string;
  readonly campus?: string;
  /** ISO 星期：1=周一 … 7=周日。 */
  readonly weekday: IsoWeekday;
  readonly startUnit: number;
  readonly endUnit: number;
  /** 归一化后的 `HH:MM`。 */
  readonly startTime: string;
  /** 归一化后的 `HH:MM`。 */
  readonly endTime: string;
  /** 升序去重的教学周序号（1 起）。 */
  readonly weeks: readonly number[];
  /** 可读周次串（如 `3~6,9~18`）。 */
  readonly weeksStr: string;
  readonly credits?: number;
  readonly courseType?: string;
  readonly courseTypeCode?: string;
  readonly courseProperty?: string;
  readonly examCategory?: string;
  readonly examType?: string;
  readonly openDepartment?: string;
  readonly capacity?: number;
  readonly enrolled?: number;
  readonly remark?: string;
  readonly period?: CoursePeriodBreakdown;
  /** 课程色板索引（0..7），按课程名稳定哈希，同门课在整张课表同色。 */
  readonly colorIndex: number;
  readonly source: "synced" | "manual";
}

export type TimetableExamStatus = "upcoming" | "finished";

export interface TimetableExam {
  readonly id: string;
  readonly semesterId?: string;
  readonly courseName: string;
  readonly courseCode?: string;
  /** 考试类型标签，如 `期末` / `期中` / `补考` / `重修` / `考试`。 */
  readonly examKind: string;
  /** 考试日期 `YYYY-MM-DD`。 */
  readonly date: string;
  /** 归一化 `HH:MM`。 */
  readonly startTime: string;
  /** 归一化 `HH:MM`。 */
  readonly endTime: string;
  readonly campus?: string;
  readonly building?: string;
  readonly room?: string;
  readonly seatNo?: string;
  readonly status: TimetableExamStatus;
  readonly rawStatus?: string;
  readonly source: "synced" | "manual";
}

export interface TimetableSyncSummary {
  readonly syncedAt: number;
  readonly semesterId: string;
  readonly semesterName: string;
  readonly courseCount: number;
  readonly sessionCount: number;
  readonly examCount: number;
  readonly upcomingExamCount: number;
  readonly agendaProjectedCount: number;
  readonly warnings: readonly string[];
}

export interface TimetableDocument {
  readonly version: 1;
  readonly account: TimetableAccount | null;
  readonly semesters: readonly TimetableSemester[];
  readonly activeSemesterId: string | null;
  readonly courses: readonly TimetableCourseSession[];
  readonly exams: readonly TimetableExam[];
  readonly autoProjectToAgenda: boolean;
  readonly lastSyncedAt: number | null;
  readonly lastSyncSummary: TimetableSyncSummary | null;
}

/** 聚合后的「一门课」（用于全部课程清单页）。 */
export interface TimetableCourseGroup {
  readonly key: string;
  readonly courseName: string;
  readonly courseCode?: string;
  readonly lessonCode?: string;
  readonly credits?: number;
  readonly teachers: readonly string[];
  readonly courseProperty?: string;
  readonly courseType?: string;
  readonly examCategory?: string;
  readonly examType?: string;
  readonly openDepartment?: string;
  readonly colorIndex: number;
  readonly source: "synced" | "manual";
  readonly sessions: readonly TimetableCourseSession[];
}

export const COURSE_COLOR_SLOTS = 8;

/** 按课程名计算稳定色板槽位（0..7），确保同名课程在全周/全学期保持一致视觉识别。 */
export function courseColorIndex(courseName: string): number {
  let hash = 2166136261;
  const normalized = courseName.trim();
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % COURSE_COLOR_SLOTS;
}

/** 把 `8:25` / `08:25` 规范成 `08:25`；非法时返回 null。 */
export function normalizeClock(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{1,2})\s*:\s*(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** `HH:MM` → 当天分钟数。 */
export function clockToMinutes(clock: string): number {
  const normalized = normalizeClock(clock);
  if (!normalized) return 0;
  const [h, m] = normalized.split(":");
  return Number.parseInt(h, 10) * 60 + Number.parseInt(m, 10);
}

/** 解析周次表达式（如 `1-16`、`3~6,9~18`、`1-15单`、`2-16双`）→ 升序去重周次数组。 */
export function parseWeeksSpec(raw: string, maxWeek = 30): number[] {
  const set = new Set<number>();
  const cleaned = raw.replace(/[第周\s]/g, "");
  for (const part of cleaned.split(/[,，、;；]+/)) {
    if (!part) continue;
    const oddOnly = part.includes("单");
    const evenOnly = part.includes("双");
    const stripped = part.replace(/[单双()（）]/g, "");
    const range = /^(\d+)[-~—至]+(\d+)$/.exec(stripped);
    if (range) {
      const start = Math.max(1, Number.parseInt(range[1], 10));
      const end = Math.min(maxWeek, Number.parseInt(range[2], 10));
      for (let w = start; w <= end; w += 1) {
        if (oddOnly && w % 2 === 0) continue;
        if (evenOnly && w % 2 === 1) continue;
        set.add(w);
      }
      continue;
    }
    const single = /^(\d+)$/.exec(stripped);
    if (single) {
      const w = Number.parseInt(single[1], 10);
      if (w >= 1 && w <= maxWeek) set.add(w);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** 周次数组 → 紧凑可读字符串，如 `[3,4,5,6,9,10,11]` → `3~6, 9~11`。 */
export function formatWeeksList(weeks: readonly number[]): string {
  const sorted = [...new Set(weeks.filter((w) => Number.isInteger(w) && w > 0))].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? `${start}` : `${start}~${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}~${prev}`);
  return ranges.join(", ");
}

/** 按课程聚合时段列表（供「全部课程」目录使用）。 */
export function groupCoursesByCourse(
  sessions: readonly TimetableCourseSession[],
): readonly TimetableCourseGroup[] {
  const map = new Map<string, TimetableCourseSession[]>();
  for (const session of sessions) {
    const key = session.courseCode
      ? `${session.courseCode}::${session.courseName}`
      : session.courseName;
    const list = map.get(key);
    if (list) list.push(session);
    else map.set(key, [session]);
  }
  const groups: TimetableCourseGroup[] = [];
  for (const [key, list] of map.entries()) {
    const sorted = [...list].sort(
      (a, b) => a.weekday - b.weekday || a.startUnit - b.startUnit || a.startTime.localeCompare(b.startTime),
    );
    const first = sorted[0];
    const teacherSet = new Set<string>();
    for (const s of sorted) {
      for (const t of s.teachers) {
        if (t.trim()) teacherSet.add(t.trim());
      }
    }
    groups.push({
      key,
      courseName: first.courseName,
      courseCode: first.courseCode,
      lessonCode: first.lessonCode,
      credits: first.credits,
      teachers: [...teacherSet],
      courseProperty: first.courseProperty,
      courseType: first.courseType,
      examCategory: first.examCategory,
      examType: first.examType,
      openDepartment: first.openDepartment,
      colorIndex: first.colorIndex,
      source: sorted.some((s) => s.source === "synced") ? "synced" : "manual",
      sessions: sorted,
    });
  }
  return groups.sort((a, b) => {
    const ca = a.credits ?? -1;
    const cb = b.credits ?? -1;
    if (cb !== ca) return cb - ca;
    return a.courseName.localeCompare(b.courseName, "zh");
  });
}
