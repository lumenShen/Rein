// 树维 Supwisdom EAMS5 教务系统适配器（内置注册：桂林电子科技大学 bkjwtest.guet.edu.cn）。
//
// 实测协议口径（桂电 EAMS5 本科生教学信息平台）：
// 1. 登录：`GET /student/ldap/login-salt` → `RSA_PKCS1_v1_5(salt + "-" + password)`
//    → `POST /student/ldap/login`（JSON：`{ username, password, captcha }`）→ Cookie 会话；
// 2. 学期：`GET /student/for-std/course-table?bizTypeId=2` → 解析 `var semesters = JSON.parse('...')`；
// 3. 课程：`GET /student/for-std/course-table/semester/{sem}/print-data?semesterId={sem}&hasExperiment=true`
//    → 合并 `studentTableVms[0].activities[]` 与 `arrangedLessonSearchVms[]`；
// 4. 考试：`GET /student/for-std/exam-arrange`（302 → `/student/for-std/exam-arrange/info/{studentId}`）
//    → 解析 `<table id="exams">` 中全部未结束与已结束考试行（兼容座位号扩展列）。

import {
  registerAcademicAdapter,
  type AcademicCoursesPayload,
  type AcademicLoginResult,
  type AcademicSystemAdapter,
} from "../adapter";
import { computeTotalWeeks, seasonDisplayCn } from "../dates";
import { AcademicHttpSession, AcademicSessionError, guardAcademicResponse } from "../httpSession";
import { bytesToBase64, rsaEncryptSpkiBase64 } from "../rsa";
import {
  courseColorIndex,
  formatWeeksList,
  normalizeClock,
  type AcademicStudentProfile,
  type CoursePeriodBreakdown,
  type IsoWeekday,
  type SchoolSystemInfo,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSemester,
} from "../types";

/** 桂林电子科技大学 EAMS5 登录页静态公开 SPKI 公钥（与登录前端 JSEncrypt 一致，非机密）。 */
export const GUET_EAMS5_PUBLIC_KEY =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCFY5N+9UX+0BF+xz1svFguI4CIDvmQTfINkOZ1HOO3ltBNHGQTUirUPQTyEph/+q/l8b16YYw3I2fyTH6y15s3tHf5jMei+R/20jFRGo5udwVJUwq/RozKQIRzCtPYkXG4YWBnHKhXalZ5K2fhd5i/QtB016nVugH/7eiBDWbKVwIDAQAB";

export interface SupwisdomConfig {
  readonly publicKey: string;
  readonly saltPath: string;
  readonly loginPath: string;
  readonly captchaPath: string;
  readonly probePath: string;
  readonly courseTablePage: string;
  readonly courseTablePrint: string;
  readonly examArrangeEntry: string;
  readonly examArrangeInfo: string;
  readonly bizTypeId: number;
}

const DEFAULT_EAMS5_CONFIG: SupwisdomConfig = {
  publicKey: GUET_EAMS5_PUBLIC_KEY,
  saltPath: "/student/ldap/login-salt",
  loginPath: "/student/ldap/login",
  captchaPath: "/student/ldap/login-captcha",
  probePath: "/student/home",
  courseTablePage: "/student/for-std/course-table",
  courseTablePrint: "/student/for-std/course-table/semester/{sem}/print-data",
  examArrangeEntry: "/student/for-std/exam-arrange",
  examArrangeInfo: "/student/for-std/exam-arrange/info/{std}",
  bizTypeId: 2,
};

export const GUET_SYSTEM_INFO: SchoolSystemInfo = {
  kind: "guet-supwisdom-eams5",
  name: "桂林电子科技大学 · 本科生教学信息平台",
  shortName: "桂林电子科技大学",
  vendor: "树维 Supwisdom EAMS5 · bkjwtest.guet.edu.cn",
  defaultBaseUrl: "https://bkjwtest.guet.edu.cn",
  baseUrlHint: "默认指向桂电树维 EAMS5 学生端；如学校迁移域名可在此修改。",
  loginStrategy: "supwisdom-portal-rsa",
  mayRequireCaptcha: true,
  supportsCourses: true,
  supportsExams: true,
  allowCustomBaseUrl: true,
  term: {
    bizTypeId: 2,
    weekStartOnSunday: false,
  },
};

export const CUSTOM_SUPWISDOM_INFO: SchoolSystemInfo = {
  kind: "supwisdom-eams5-custom",
  name: "通用树维 EAMS5 教务系统（自定义地址）",
  shortName: "树维 EAMS5",
  vendor: "Supwisdom EAMS5 标准协议（兼容同系高校）",
  defaultBaseUrl: "https://bkjwtest.guet.edu.cn",
  baseUrlHint: "填写本校树维 EAMS5 学生端根地址（如 https://jw.example.edu.cn）。",
  loginStrategy: "supwisdom-portal-rsa",
  mayRequireCaptcha: true,
  supportsCourses: true,
  supportsExams: true,
  allowCustomBaseUrl: true,
  term: {
    bizTypeId: 2,
    weekStartOnSunday: false,
  },
};

/* ───────────────────── JS 字符串字面量与学期解析 ───────────────────── */

function scanJsStringLiteral(source: string, openQuoteIndex: number, quote: string): string | null {
  let escaped = false;
  for (let i = openQuoteIndex + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
    } else if (ch === quote) {
      return source.slice(openQuoteIndex + 1, i);
    }
  }
  return null;
}

export function decodeJsStringEscapes(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[++i];
    switch (next) {
      case "'":
        out += "'";
        break;
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "/":
        out += "/";
        break;
      case "n":
        out += "\n";
        break;
      case "t":
        out += "\t";
        break;
      case "r":
        out += "\r";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "0":
        out += "\0";
        break;
      case "\n":
        break;
      case "\r":
        if (raw[i + 1] === "\n") i += 1;
        break;
      case "u": {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          out += "u";
        }
        break;
      }
      case "x": {
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 2;
        } else {
          out += "x";
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

interface RawRemoteSemester {
  readonly id?: number;
  readonly code?: string;
  readonly nameZh?: string;
  readonly name?: string;
  readonly nameEn?: string;
  readonly schoolYear?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly weekStartOnSunday?: boolean;
  readonly season?: string;
}

/** 从 EAMS5 课表 HTML 提取 `var semesters = JSON.parse('...')` 并识别 `currentSemester`。 */
export function parseEams5SemestersHtml(
  html: string,
  systemKind = "guet-supwisdom-eams5",
): TimetableSemester[] {
  const marker = /var\s+semesters\s*=\s*JSON\.parse\s*\(/.exec(html);
  const searchFrom = marker ? marker.index + marker[0].length : html.indexOf("JSON.parse(");
  if (searchFrom < 0) {
    throw new AcademicSessionError("PARSE", "课表页面结构变化：未找到学期列表定义");
  }
  const rest = html.slice(searchFrom);
  let quoteIdx = -1;
  let quoteChar = "'";
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === "'" || ch === '"') {
      quoteIdx = i;
      quoteChar = ch;
      break;
    }
    if (!/\s/.test(ch)) break;
  }
  if (quoteIdx < 0) {
    throw new AcademicSessionError("PARSE", "课表页面结构变化：semesters 参数不是字符串字面量");
  }
  const rawLiteral = scanJsStringLiteral(rest, quoteIdx, quoteChar);
  if (rawLiteral === null) {
    throw new AcademicSessionError("PARSE", "课表页面结构变化：semesters 字面量未闭合");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeJsStringEscapes(rawLiteral));
  } catch (error) {
    throw new AcademicSessionError("PARSE", `学期列表 JSON 解析失败：${String(error)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new AcademicSessionError("PARSE", "学期列表格式异常（预期数组）");
  }

  // 尝试读取 `var currentSemester = { ..., 'id': 321, ... }` 中的 id 或 code
  const curBlock = /var\s+currentSemester\s*=\s*\{([\s\S]{0,1200})\}/.exec(html)?.[1] ?? "";
  const curIdMatch = /['"]?id['"]?\s*:\s*(\d+)/.exec(curBlock);
  const curCodeMatch = /['"]?code['"]?\s*:\s*['"]([^'"]+)['"]/.exec(curBlock);
  const currentRemoteId = curIdMatch ? Number.parseInt(curIdMatch[1], 10) : null;
  const currentCode = curCodeMatch ? curCodeMatch[1] : null;

  const list: TimetableSemester[] = [];
  for (const item of parsed as RawRemoteSemester[]) {
    if (typeof item.id !== "number") continue;
    const startDate = typeof item.startDate === "string" ? item.startDate.trim() : "";
    const endDate = typeof item.endDate === "string" ? item.endDate.trim() : "";
    const fallbackName = item.schoolYear
      ? `${item.schoolYear} ${seasonDisplayCn(item.season)}`
      : item.nameZh || item.name || item.code || `学期 ${item.id}`;
    const name = item.schoolYear
      ? `${item.schoolYear} ${seasonDisplayCn(item.season)}`
      : (item.nameZh?.trim() || fallbackName);
    const isCurrent =
      (currentRemoteId !== null && item.id === currentRemoteId) ||
      (currentCode !== null && item.code === currentCode);
    list.push({
      id: `${systemKind}:${item.id}`,
      remoteId: item.id,
      code: item.code,
      name,
      schoolYear: item.schoolYear,
      season: item.season,
      startDate,
      endDate,
      totalWeeks: startDate && endDate ? computeTotalWeeks(startDate, endDate) : 18,
      weekStartOnSunday: item.weekStartOnSunday === true,
      isCurrent,
    });
  }

  // 按起始日期倒序排列，若未显式匹配 currentSemester，按今天所在或最新学期置当前
  list.sort((a, b) => b.startDate.localeCompare(a.startDate) || (b.remoteId ?? 0) - (a.remoteId ?? 0));
  if (list.length > 0 && !list.some((s) => s.isCurrent)) {
    const today = new Date().toISOString().slice(0, 10);
    const containing = list.findIndex((s) => s.startDate <= today && today <= s.endDate);
    const pick = containing >= 0 ? containing : 0;
    list[pick] = { ...list[pick], isCurrent: true };
  }
  return list;
}

/* ───────────────────── 课表 print-data JSON 解析 ───────────────────── */

interface RawNamed {
  readonly nameZh?: string | null;
  readonly code?: string | null;
  readonly name?: string | null;
}

interface RawPeriodInfo {
  readonly total?: number | null;
  readonly weeks?: number | null;
  readonly theory?: number | null;
  readonly practice?: number | null;
  readonly experiment?: number | null;
  readonly machine?: number | null;
  readonly design?: number | null;
  readonly test?: number | null;
  readonly extra?: number | null;
}

interface RawActivity {
  readonly lessonId?: number | null;
  readonly lessonCode?: string | null;
  readonly courseCode?: string | null;
  readonly courseName?: string | null;
  readonly weeksStr?: string | null;
  readonly weekIndexes?: readonly unknown[];
  readonly room?: string | null;
  readonly building?: string | null;
  readonly campus?: string | null;
  readonly weekday?: number | null;
  readonly startUnit?: number | null;
  readonly endUnit?: number | null;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly teachers?: readonly unknown[];
  readonly courseType?: RawNamed | null;
  readonly credits?: number | null;
  readonly lessonRemark?: string | null;
  readonly limitCount?: number | null;
  readonly stdCount?: number | null;
  readonly periodInfo?: RawPeriodInfo | null;
}

interface RawArrangedLesson {
  readonly id?: number | string | null;
  readonly code?: string | null;
  readonly remark?: string | null;
  readonly stdCount?: number | null;
  readonly limitCount?: number | null;
  readonly arrangeExamTypeZh?: string | null;
  readonly examMode?: RawNamed | null;
  readonly courseType?: RawNamed | null;
  readonly courseProperty?: RawNamed | null;
  readonly openDepartment?: RawNamed | null;
}

interface RawStudentTableVm {
  readonly id?: number | string | null;
  readonly code?: string | null;
  readonly name?: string | null;
  readonly grade?: string | null;
  readonly department?: string | null;
  readonly major?: string | null;
  readonly adminclass?: string | null;
  readonly credits?: number | null;
  readonly activities?: readonly RawActivity[];
  readonly arrangedLessonSearchVms?: readonly RawArrangedLesson[];
}

function cleanOptString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "--") return undefined;
  return trimmed;
}

function cleanNum(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parsePeriodBreakdown(raw: RawPeriodInfo | null | undefined): CoursePeriodBreakdown | undefined {
  if (!raw) return undefined;
  const out: CoursePeriodBreakdown = {
    total: cleanNum(raw.total),
    weeks: cleanNum(raw.weeks),
    theory: cleanNum(raw.theory),
    practice: cleanNum(raw.practice),
    experiment: cleanNum(raw.experiment),
    machine: cleanNum(raw.machine),
    design: cleanNum(raw.design),
    test: cleanNum(raw.test),
    extra: cleanNum(raw.extra),
  };
  const hasAny = Object.values(out).some((v) => v !== undefined);
  return hasAny ? out : undefined;
}

/** 解析树维 EAMS5 `print-data` JSON 为统一学生档案与课程时段数组。 */
export function parseEams5PrintData(
  rawJson: unknown,
  semesterId: string,
): AcademicCoursesPayload {
  const root = rawJson as { studentTableVms?: readonly RawStudentTableVm[] } | null;
  const vm = Array.isArray(root?.studentTableVms) ? root.studentTableVms[0] : undefined;
  if (!vm) {
    throw new AcademicSessionError("PARSE", "课表数据为空：该学期可能尚未排课");
  }

  const student: AcademicStudentProfile = {
    studentId: vm.id !== undefined && vm.id !== null ? String(vm.id) : undefined,
    studentCode: cleanOptString(vm.code),
    studentName: cleanOptString(vm.name),
    department: cleanOptString(vm.department),
    major: cleanOptString(vm.major),
    adminclass: cleanOptString(vm.adminclass),
    grade: cleanOptString(vm.grade),
    totalCredits: cleanNum(vm.credits),
  };

  // 按 lessonId / lessonCode 索引教学班档案，补齐考核类别、课程属性、开课院系等元数据
  const arrangedById = new Map<string, RawArrangedLesson>();
  const arrangedByCode = new Map<string, RawArrangedLesson>();
  for (const item of vm.arrangedLessonSearchVms ?? []) {
    if (item.id !== undefined && item.id !== null) arrangedById.set(String(item.id), item);
    if (item.code) arrangedByCode.set(item.code.trim(), item);
  }

  const byId = new Map<string, TimetableCourseSession>();
  for (const act of vm.activities ?? []) {
    const courseName = cleanOptString(act.courseName);
    const weekday = act.weekday;
    const startTime = normalizeClock(act.startTime);
    const endTime = normalizeClock(act.endTime);
    if (!courseName || !weekday || weekday < 1 || weekday > 7 || !startTime || !endTime) {
      continue;
    }
    const weeks: number[] = Array.isArray(act.weekIndexes)
      ? [
          ...new Set<number>(
            act.weekIndexes
              .map((w: unknown) => cleanNum(w))
              .filter((w: number | undefined): w is number => w !== undefined && Number.isInteger(w) && w >= 1 && w <= 60),
          ),
        ].sort((a, b) => a - b)
      : [];
    if (weeks.length === 0) continue;

    const startUnit = Math.max(1, Math.trunc(cleanNum(act.startUnit) ?? 1));
    const endUnit = Math.max(startUnit, Math.trunc(cleanNum(act.endUnit) ?? startUnit));
    const lessonId = cleanNum(act.lessonId);
    const lessonCode = cleanOptString(act.lessonCode);
    const arranged =
      (lessonId !== undefined ? arrangedById.get(String(lessonId)) : undefined) ??
      (lessonCode ? arrangedByCode.get(lessonCode) : undefined);

    const weeksKey = weeks.join("-");
    const id = `${semesterId}:${lessonId ?? lessonCode ?? courseName}:${weekday}:${startUnit}-${endUnit}:${weeksKey}`;
    const teachers: string[] = Array.isArray(act.teachers)
      ? act.teachers
          .map((t: unknown) => (typeof t === "string" ? t.trim() : ""))
          .filter((t: string) => t.length > 0)
      : [];

    const session: TimetableCourseSession = {
      id,
      semesterId,
      lessonId,
      lessonCode,
      courseCode: cleanOptString(act.courseCode),
      courseName,
      teachers,
      room: cleanOptString(act.room),
      building: cleanOptString(act.building),
      campus: cleanOptString(act.campus),
      weekday: weekday as IsoWeekday,
      startUnit,
      endUnit,
      startTime,
      endTime,
      weeks,
      weeksStr: cleanOptString(act.weeksStr) ?? formatWeeksList(weeks),
      credits: cleanNum(act.credits),
      courseType: cleanOptString(arranged?.courseType?.nameZh ?? act.courseType?.nameZh ?? act.courseType?.name),
      courseTypeCode: cleanOptString(arranged?.courseType?.code ?? act.courseType?.code),
      courseProperty: cleanOptString(arranged?.courseProperty?.nameZh),
      examCategory: cleanOptString(arranged?.examMode?.nameZh),
      examType: cleanOptString(arranged?.arrangeExamTypeZh),
      openDepartment: cleanOptString(arranged?.openDepartment?.nameZh),
      capacity: cleanNum(act.limitCount ?? arranged?.limitCount),
      enrolled: cleanNum(act.stdCount ?? arranged?.stdCount),
      remark: cleanOptString(act.lessonRemark ?? arranged?.remark),
      period: parsePeriodBreakdown(act.periodInfo),
      colorIndex: courseColorIndex(courseName),
      source: "synced",
    };
    byId.set(id, session);
  }

  const courses = [...byId.values()].sort(
    (a, b) => a.weekday - b.weekday || a.startUnit - b.startUnit || a.courseName.localeCompare(b.courseName, "zh"),
  );
  return { student, courses };
}

/* ───────────────────── 考试安排 HTML 解析（#exams） ───────────────────── */

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number.parseInt(num, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

/**
 * 解析树维 EAMS5 `/student/for-std/exam-arrange/info/{studentId}` 页面中的 `<table id="exams">` 考试列表。
 *
 * 兼容真实页面同时包含 `data-finished="false"`（未结束）与 `data-finished="true"`（已结束）两类行，
 * 以及「时间格式带 `~` 或 `-`」「地点字段为空或 `--`」「座位号在首列或第 3 列」等变体。
 */
export function parseEams5ExamsHtml(html: string, semesterId?: string): TimetableExam[] {
  const tableMatch = /<table[^>]*id\s*=\s*["']exams["'][^>]*>([\s\S]*?)<\/table>/i.exec(html);
  const tableHtml = tableMatch ? tableMatch[1] : html;
  const rowMatches = tableHtml.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];

  const exams: TimetableExam[] = [];
  const seen = new Set<string>();

  for (const rowHtml of rowMatches) {
    if (/class\s*=\s*["'][^"']*tr-empty/i.test(rowHtml)) continue;
    const tds = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 2) continue;

    // 列 0：考试时间 + 校区/教学楼/考场（+ 可选座位号）
    const col0 = tds[0].replace(/<!--[\s\S]*?-->/g, "");
    const timeDivMatch = /<div[^>]*class\s*=\s*["'][^"']*\btime\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(col0);
    const timeRaw = stripTags(timeDivMatch ? timeDivMatch[1] : col0);
    const timeMatch = /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\s*[~～\-—]+\s*(\d{1,2}:\d{2})/.exec(timeRaw);
    if (!timeMatch) continue;

    const date = timeMatch[1];
    const startTime = normalizeClock(timeMatch[2]);
    const endTime = normalizeClock(timeMatch[3]);
    if (!startTime || !endTime) continue;

    const spans = [...col0.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((m) => stripTags(m[1]))
      .filter((text) => text.length > 0 && text !== "--");
    const campus = spans[0];
    const building = spans.length >= 3 ? spans[1] : spans.length === 2 ? undefined : undefined;
    const room = spans.length >= 3 ? spans[2] : spans.length === 2 ? spans[1] : undefined;
    const seatFromSpan = spans.length >= 4 ? spans[3] : undefined;

    // 列 1：课程名称 + 考试类型标签（期末 / 期中 / 补考…）
    const col1 = tds[1].replace(/<!--[\s\S]*?-->/g, "");
    const divs1 = [...col1.matchAll(/<div\b[^>]*>([\s\S]*?)<\/div>/gi)].map((m) => stripTags(m[1]));
    const courseName = (divs1[0] || stripTags(col1)).trim();
    if (!courseName) continue;
    const tagMatch = /<span[^>]*class\s*=\s*["'][^"']*tag-span[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(col1);
    const examKind = stripTags(tagMatch ? tagMatch[1] : divs1[1] ?? "") || "考试";

    // 列 2（可选座位/说明）与列 3（状态文案）
    const col2Text = tds[2] ? stripTags(tds[2]) : "";
    const seatNo = cleanOptString(seatFromSpan) ?? (col2Text && col2Text !== "--" ? col2Text : undefined);
    const rawStatus = tds[3] ? stripTags(tds[3]) : undefined;

    const finishedAttr = /data-finished\s*=\s*["'](true|false)["']/i.exec(rowHtml);
    const isFinished =
      finishedAttr !== null
        ? finishedAttr[1].toLowerCase() === "true"
        : rawStatus === "已结束" || /class\s*=\s*["'][^"']*\bfinished\b/i.test(rowHtml);

    const id = `${semesterId ?? "eams5"}:${courseName}:${date}:${startTime}-${endTime}:${examKind}`;
    if (seen.has(id)) continue;
    seen.add(id);

    exams.push({
      id,
      semesterId,
      courseName,
      examKind,
      date,
      startTime,
      endTime,
      campus,
      building,
      room,
      seatNo,
      status: isFinished ? "finished" : "upcoming",
      rawStatus: rawStatus || (isFinished ? "已结束" : "未结束"),
      source: "synced",
    });
  }

  // 未结束按时间升序（最近一场在前），已结束按时间倒序（刚考完的在前）
  exams.sort((a, b) => {
    if (a.status !== b.status) return a.status === "upcoming" ? -1 : 1;
    const keyA = `${a.date} ${a.startTime}`;
    const keyB = `${b.date} ${b.startTime}`;
    return a.status === "upcoming" ? keyA.localeCompare(keyB) : keyB.localeCompare(keyA);
  });
  return exams;
}

/* ───────────────────── 登录错误文案映射 ───────────────────── */

function mapSupwisdomLoginFailure(
  rawMessage: string,
  needCaptcha: boolean,
  captcha: string,
): { readonly message: string; readonly actionRequired?: "change_password" | "reset_password" } {
  const raw = rawMessage.trim();
  if (raw === "login_first") {
    return {
      message: "首次登录需要先在教务系统网页端修改初始密码",
      actionRequired: "change_password",
    };
  }
  if (raw === "weak_password") {
    return {
      message: "教务系统判定当前密码强度不足，请先在网页端重置密码",
      actionRequired: "reset_password",
    };
  }
  if (raw.length > 0) {
    return { message: raw };
  }
  if (needCaptcha && captcha.trim().length === 0) {
    return { message: "教务系统要求输入图形验证码" };
  }
  if (needCaptcha) {
    return { message: "图形验证码不正确，请重新输入" };
  }
  return { message: "登录被教务系统拒绝：请核对学号与密码" };
}

/* ───────────────────── 具体适配器实现 ───────────────────── */

export class SupwisdomEams5Adapter implements AcademicSystemAdapter {
  readonly spec: SchoolSystemInfo;
  readonly session: AcademicHttpSession;
  private readonly cfg: SupwisdomConfig;

  constructor(
    session: AcademicHttpSession,
    spec: SchoolSystemInfo,
    cfg: SupwisdomConfig = DEFAULT_EAMS5_CONFIG,
  ) {
    this.session = session;
    this.spec = spec;
    this.cfg = cfg;
  }

  async warmLoginSession(): Promise<void> {
    const resp = await this.session.get(this.cfg.saltPath);
    guardAcademicResponse(resp, "初始化登录会话");
    if (!resp.text().trim()) {
      throw new AcademicSessionError("PARSE", "登录盐值为空，教务系统接口可能已变更");
    }
  }

  async probeSession(): Promise<boolean> {
    const resp = await this.session.get(this.cfg.probePath);
    return resp.status >= 200 && resp.status < 300;
  }

  async fetchCaptcha(): Promise<string> {
    const path = `${this.cfg.captchaPath}?d=${Date.now()}`;
    const resp = await this.session.get(path, { referer: this.cfg.loginPath });
    guardAcademicResponse(resp, "获取图形验证码");
    const mime = resp.contentType?.split(";")[0]?.trim() || "image/jpeg";
    return `data:${mime};base64,${bytesToBase64(resp.bytes)}`;
  }

  async login(username: string, password: string, captcha = ""): Promise<AcademicLoginResult> {
    // 1. 拉取登录盐值（同时建立 SESSION Cookie）
    const saltResp = await this.session.get(this.cfg.saltPath);
    guardAcademicResponse(saltResp, "获取登录盐值");
    const salt = saltResp.text().trim();
    if (!salt) {
      throw new AcademicSessionError("PARSE", "登录盐值为空，教务系统可能已改版");
    }

    // 2. RSA_PKCS1_v1_5(salt + "-" + password) —— 密码原样加密，禁止 trim
    const encryptedPassword = rsaEncryptSpkiBase64(this.cfg.publicKey, `${salt}-${password}`);

    // 3. 提交门户登录
    const loginResp = await this.session.postJson(
      this.cfg.loginPath,
      {
        username,
        password: encryptedPassword,
        captcha,
      },
      { referer: this.cfg.loginPath, timeoutMs: 30_000 },
    );
    if (loginResp.status >= 300 && loginResp.status < 400) {
      throw new AcademicSessionError("HTTP", "登录请求被重定向，请稍后重试", loginResp.status);
    }
    guardAcademicResponse(loginResp, "登录教务系统");

    const body = loginResp.json<{ result?: boolean; needCaptcha?: boolean; message?: string }>();
    if (body.result === true) {
      return { ok: true, needCaptcha: false };
    }
    const needCaptcha = body.needCaptcha === true;
    const failure = mapSupwisdomLoginFailure(String(body.message ?? ""), needCaptcha, captcha);
    return {
      ok: false,
      message: failure.message,
      needCaptcha,
      actionRequired: failure.actionRequired,
    };
  }

  async fetchSemesters(): Promise<readonly TimetableSemester[]> {
    const path = `${this.cfg.courseTablePage}?bizTypeId=${this.cfg.bizTypeId}`;
    const resp = await this.session.get(path);
    guardAcademicResponse(resp, "获取学期列表");
    return parseEams5SemestersHtml(resp.text(), this.spec.kind);
  }

  async fetchCourses(semester: TimetableSemester): Promise<AcademicCoursesPayload> {
    if (semester.remoteId === undefined) {
      throw new AcademicSessionError("PARSE", "所选学期缺少教务远端标识");
    }
    const basePath = this.cfg.courseTablePrint.replace("{sem}", String(semester.remoteId));
    const path = `${basePath}?semesterId=${semester.remoteId}&hasExperiment=true`;
    const resp = await this.session.get(path, {
      referer: `${this.cfg.courseTablePage}?bizTypeId=${this.cfg.bizTypeId}`,
      timeoutMs: 45_000,
    });
    guardAcademicResponse(resp, "获取课程表数据");
    return parseEams5PrintData(resp.json(), semester.id);
  }

  async fetchExams(
    semester: TimetableSemester | null,
    studentId?: string,
  ): Promise<readonly TimetableExam[]> {
    let targetPath: string;
    if (studentId && /^\d+$/.test(studentId.trim())) {
      targetPath = this.cfg.examArrangeInfo.replace("{std}", studentId.trim());
    } else {
      const probe = await this.session.get(this.cfg.examArrangeEntry);
      if (probe.status >= 300 && probe.status < 400 && probe.location) {
        if (/login/i.test(probe.location)) {
          throw new AcademicSessionError("SESSION_EXPIRED", "获取考试安排需要重新登录", probe.status);
        }
        targetPath = probe.location;
      } else {
        guardAcademicResponse(probe, "获取考试安排");
        return parseEams5ExamsHtml(probe.text(), semester?.id);
      }
    }

    const resp = await this.session.get(targetPath, {
      referer: this.cfg.examArrangeEntry,
      timeoutMs: 35_000,
    });
    guardAcademicResponse(resp, "获取考试安排");
    return parseEams5ExamsHtml(resp.text(), semester?.id);
  }
}

/** 注册所有内置教务适配器（幂等，可安全重复调用）。 */
let builtinsRegistered = false;
export function ensureBuiltinAcademicAdapters(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;
  registerAcademicAdapter(GUET_SYSTEM_INFO, (session, spec) => new SupwisdomEams5Adapter(session, spec));
  registerAcademicAdapter(
    CUSTOM_SUPWISDOM_INFO,
    (session, spec) => new SupwisdomEams5Adapter(session, spec),
  );
}

// 模块导入时即完成内置注册，确保 `listSchoolSystems()` 开箱即用。
ensureBuiltinAcademicAdapters();
