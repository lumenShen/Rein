// 正方 ZFSoft zftal-ui-v5 教务系统适配器（内置注册：广西科技大学 jwxt.gxust.edu.cn）。
//
// 实测协议口径（广西科技大学 教学管理信息平台，学校代码 10594）：
// 1. 登录：`GET /xtgl/login_slogin.html` 取 `csrftoken` + 建会话
//    → `GET /xtgl/login_getPublicKey.html?time=…` 取动态 `{ modulus, exponent }`
//    → `RSA_PKCS1_v1_5(裸密码)`（禁止 trim）
//    → `POST /xtgl/login_slogin.html?time=…`（表单 `csrftoken / language / ydType / yhm / mm / mm [/ yzm]`）
//    → HTTP 302 = 成功，HTTP 200 = 失败（原因在 `#tips`）；
// 2. 学期：`GET /kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151&layout=default` 刮 `<select id="xnm"/"xqm">`
//    + `POST /kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2151` 取周历起止日期；
// 3. 课程：`POST /kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151&doType=app` 取 `{ kbList, sjkList, xsxx }`
//    + `POST /kbcx/xskbcx_cxRjc.html?gnmkdm=N2151` 取官方 13 节逐节作息表；
// 4. 考试：`POST /kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105` 取 `{ items }` 考试信息。

import {
  registerAcademicAdapter,
  type AcademicCoursesPayload,
  type AcademicLoginResult,
  type AcademicSystemAdapter,
} from "../adapter";
import { computeTotalWeeks, seasonDisplayCn, ymdOfDate } from "../dates";
import { AcademicHttpSession, AcademicSessionError, guardAcademicResponse } from "../httpSession";
import { bytesToBase64, parseModulusExponentKey, rsaEncryptPkcs1v15 } from "../rsa";
import {
  courseColorIndex,
  formatWeeksList,
  normalizeClock,
  type AcademicStudentProfile,
  type IsoWeekday,
  type SchoolSystemInfo,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetablePeriodSlot,
  type TimetableSemester,
} from "../types";

export interface ZfsoftConfig {
  readonly loginPath: string;
  readonly publicKeyPath: string;
  readonly captchaPath: string;
  readonly probePath: string;
  readonly courseTablePage: string;
  readonly timetableData: string;
  readonly slotTimes: string;
  readonly weeks: string;
  readonly courseGnmkdm: string;
  readonly examQueryPage: string;
  readonly examGnmkdm: string;
}

const DEFAULT_ZFSOFT_CONFIG: ZfsoftConfig = {
  loginPath: "/xtgl/login_slogin.html",
  publicKeyPath: "/xtgl/login_getPublicKey.html",
  captchaPath: "/kaptcha",
  probePath: "/xtgl/index_cxYhxxIndex.html",
  courseTablePage: "/kbcx/xskbcx_cxXskbcxIndex.html",
  timetableData: "/kbcx/xskbcx_cxXsgrkb.html",
  slotTimes: "/kbcx/xskbcx_cxRjc.html",
  weeks: "/kbcx/xskbcxZccx_cxZcByXnxq.html",
  courseGnmkdm: "N2151",
  examQueryPage: "/kwgl/kscx_cxXsksxxIndex.html",
  examGnmkdm: "N358105",
};

export const GXUST_SYSTEM_INFO: SchoolSystemInfo = {
  kind: "gxust-zfsoft-zftal",
  name: "广西科技大学 · 教学管理信息平台",
  shortName: "广西科技大学",
  vendor: "正方 ZFSoft zftal-ui-v5 · jwxt.gxust.edu.cn",
  defaultBaseUrl: "https://jwxt.gxust.edu.cn",
  baseUrlHint: "广西科技大学正式教务地址；除非学校另行通知，无需修改。",
  loginStrategy: "zfsoft-login-rsa",
  mayRequireCaptcha: true,
  supportsCourses: true,
  supportsExams: true,
  allowCustomBaseUrl: true,
  term: {
    weekStartOnSunday: false,
  },
};

export const CUSTOM_ZFSOFT_INFO: SchoolSystemInfo = {
  kind: "zfsoft-zftal-custom",
  name: "通用正方 zftal 教务系统（自定义地址）",
  shortName: "正方 zftal",
  vendor: "正方 ZFSoft zftal-ui-v5 标准协议（兼容同系高校）",
  defaultBaseUrl: "https://jwxt.example.edu.cn",
  baseUrlHint: "填写本校正方新教务系统首页地址（含 /xtgl/login_slogin.html 的域名）。",
  loginStrategy: "zfsoft-login-rsa",
  mayRequireCaptcha: true,
  supportsCourses: true,
  supportsExams: true,
  allowCustomBaseUrl: true,
  term: {
    weekStartOnSunday: false,
  },
};

/* ───────────────────── 纯函数工具与解析器（可单测） ───────────────────── */

/** 正方学期编码：`xnm * 100 + xqm`（例如 2026 学年第 1 学期 → `202603`）。 */
export function encodeZfsoftSemester(xnm: number, xqm: number): number {
  return xnm * 100 + xqm;
}

export function decodeZfsoftSemester(remoteId: number): readonly [number, number] {
  return [Math.floor(remoteId / 100), remoteId % 100];
}

export function zfsoftSchoolYear(xnm: number): string {
  return `${xnm}-${xnm + 1}`;
}

export function zfsoftSeason(xqm: number): string | undefined {
  if (xqm === 3) return "AUTUMN";
  if (xqm === 12) return "SPRING";
  if (xqm === 16) return "SUMMER";
  return undefined;
}

export function zfsoftSemesterCode(xnm: number, xqm: number): string {
  const term = xqm === 3 ? "1" : xqm === 12 ? "2" : String(xqm);
  return `${zfsoftSchoolYear(xnm)}_${term}`;
}

function cleanOptString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "--" || trimmed === "无" || trimmed === "null") return undefined;
  return trimmed;
}

function cleanNum(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function encodeFormField(raw: string): string {
  return encodeURIComponent(raw).replace(/%20/g, "+");
}

export function buildZfsoftFormBody(fields: readonly (readonly [string, string])[]): string {
  return fields.map(([k, v]) => `${encodeFormField(k)}=${encodeFormField(v)}`).join("&");
}

/** 从正方登录页 HTML 中提取隐藏域 `csrftoken`（两段逗号分隔值，必须原样提交）。 */
export function extractZfsoftCsrf(html: string): string | null {
  const m1 = /<input[^>]*\bid\s*=\s*["']csrftoken["'][^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html);
  if (m1?.[1]?.trim()) return m1[1].trim();
  const m2 = /<input[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*\bid\s*=\s*["']csrftoken["'][^>]*>/i.exec(html);
  if (m2?.[1]?.trim()) return m2[1].trim();
  const m3 = /<input[^>]*\bname\s*=\s*["']csrftoken["'][^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html);
  return m3?.[1]?.trim() || null;
}

/** 提取正方登录页 `#tips` 提示语（密码错 / 锁定 / 需要验证码等）。 */
export function extractZfsoftLoginTip(html: string): string | null {
  const m = /<p[^>]*\bid\s*=\s*["']tips["'][^>]*>([\s\S]*?)<\/p>/i.exec(html);
  if (!m) return null;
  const text = stripTags(m[1]);
  return text.length > 0 ? text : null;
}

export interface ZfsoftSelectOption {
  readonly value: number;
  readonly label: string;
  readonly selected: boolean;
}

/** 解析 `<select id="xnm">` / `<select id="xqm">` 中的整数选项。 */
export function parseZfsoftSelectOptions(html: string, selectId: string): ZfsoftSelectOption[] {
  const selRe = new RegExp(`<select[^>]*\\bid\\s*=\\s*["']${selectId}["'][^>]*>([\\s\\S]*?)<\\/select>`, "i");
  const selMatch = selRe.exec(html);
  if (!selMatch) return [];
  const options: ZfsoftSelectOption[] = [];
  const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let match: RegExpExecArray | null;
  while ((match = optRe.exec(selMatch[1])) !== null) {
    const attrs = match[1];
    const valMatch = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(attrs);
    if (!valMatch) continue;
    const num = Number.parseInt(valMatch[1].trim(), 10);
    if (!Number.isFinite(num)) continue;
    options.push({
      value: num,
      label: stripTags(match[2]),
      selected: /\bselected\b/i.test(attrs),
    });
  }
  return options;
}

/** 解析正方周次文本（如 `"6-18周"`、`"13周"`、`"6-12周,14-16周"`、`"1-16周(单)"`）。 */
export function parseZfsoftWeekIndexes(zcd: string): number[] {
  const out = new Set<number>();
  for (const rawPart of zcd.split(/[,，;；]/)) {
    const part = rawPart.trim();
    if (!part) continue;
    const parity = part.includes("单") ? 1 : part.includes("双") ? 0 : null;
    const cleaned = part.replace(/[()（）单双周\s]/g, "");
    if (!cleaned) continue;
    const rangeMatch = /^(\d+)-(\d+)$/.exec(cleaned);
    if (rangeMatch) {
      const from = Number.parseInt(rangeMatch[1], 10);
      const to = Number.parseInt(rangeMatch[2], 10);
      for (let w = Math.max(1, from); w <= Math.min(60, to); w += 1) {
        if (parity === null || w % 2 === parity) out.add(w);
      }
    } else if (/^\d+$/.test(cleaned)) {
      const w = Number.parseInt(cleaned, 10);
      if (w >= 1 && w <= 60 && (parity === null || w % 2 === parity)) out.add(w);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** 正方周次位掩码 `oldzc` 兜底解析（第 n 周 = 第 n-1 位，使用 BigInt 避免 32 位移位溢出）。 */
export function parseZfsoftWeekMask(mask: unknown): number[] {
  const num = cleanNum(mask);
  if (num === undefined || num <= 0) return [];
  const big = BigInt(Math.trunc(num));
  const out: number[] = [];
  for (let i = 0; i < 60; i += 1) {
    if (((big >> BigInt(i)) & 1n) === 1n) {
      out.push(i + 1);
    }
  }
  return out;
}

/** 解析正方节次范围：`"1-2"` → `[1, 2]`，`"5"` → `[5, 5]`。 */
export function parseZfsoftUnitRange(jcs: string | undefined): readonly [number, number] | null {
  if (!jcs) return null;
  const trimmed = jcs.trim();
  if (!trimmed) return null;
  const range = /^(\d+)\s*[-~～]\s*(\d+)$/.exec(trimmed);
  if (range) {
    const a = Number.parseInt(range[1], 10);
    const b = Number.parseInt(range[2], 10);
    if (a >= 1 && b >= a) return [a, b];
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    if (n >= 1) return [n, n];
  }
  return null;
}

/** FNV-1a 确定性哈希，把正方 32 位 hex `jxb_id` 映为稳定正整数 lessonId。 */
function stableLessonId(jxbId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < jxbId.length; i += 1) {
    hash ^= jxbId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2_000_000_000;
}

function splitTeachers(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(/[,，、;；]/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/** 解析正方周次表 JSON（`[{ zs:"1", rq:"2026-09-07/2026-09-13" }]`）→ 学期起止日与周数。 */
export function parseZfsoftWeeksJson(
  payload: unknown,
): { readonly startDate: string; readonly endDate: string; readonly totalWeeks: number } | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const parsed: { zs: number; start: string; end: string }[] = [];
  for (const row of payload) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const zs = cleanNum(rec.zs);
    const rq = cleanOptString(rec.rq);
    if (!zs || !rq) continue;
    const [a, b] = rq.split("/").map((s) => s.trim());
    if (!a || !b || !/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) continue;
    parsed.push({ zs: Math.trunc(zs), start: a, end: b });
  }
  if (parsed.length === 0) return null;
  parsed.sort((x, y) => x.zs - y.zs);
  const startDate = parsed[0].start;
  const endDate = parsed[parsed.length - 1].end;
  return {
    startDate,
    endDate,
    totalWeeks: Math.max(parsed.length, computeTotalWeeks(startDate, endDate)),
  };
}

/** 解析正方节次时间表 JSON（`[{ jcmc:"1", qssj:"08:20", jssj:"09:00", rsdmc:"上午" }]`）。 */
export function parseZfsoftSlotsJson(payload: unknown): TimetablePeriodSlot[] {
  if (!Array.isArray(payload)) return [];
  const slots: TimetablePeriodSlot[] = [];
  for (const row of payload) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const unit = cleanNum(rec.jcmc);
    const startTime = normalizeClock(cleanOptString(rec.qssj));
    const endTime = normalizeClock(cleanOptString(rec.jssj));
    if (!unit || !startTime || !endTime) continue;
    const rsdmc = cleanOptString(rec.rsdmc);
    const bandLabel: "上午" | "下午" | "晚上" | undefined =
      rsdmc === "上午" || rsdmc === "下午" || rsdmc === "晚上" ? rsdmc : undefined;
    slots.push({
      unit: Math.trunc(unit),
      startTime,
      endTime,
      bandLabel,
    });
  }
  slots.sort((a, b) => a.unit - b.unit);
  return slots;
}

/** 解析正方学生课表 JSON（`{ kbList, sjkList, xsxx }`）+ 节次时间表 → 标准化课程与学生档案。 */
export function parseZfsoftKbJson(
  payload: unknown,
  semesterId: string,
  periodSlots: readonly TimetablePeriodSlot[],
): AcademicCoursesPayload {
  const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const xsxx = (obj.xsxx && typeof obj.xsxx === "object" ? obj.xsxx : {}) as Record<string, unknown>;
  const student: AcademicStudentProfile = {
    studentId: cleanOptString(xsxx.XH_ID) ?? cleanOptString(xsxx.XH),
    studentCode: cleanOptString(xsxx.XH),
    studentName: cleanOptString(xsxx.XM),
    major: cleanOptString(xsxx.ZYMC),
    adminclass: cleanOptString(xsxx.BJMC),
    grade: cleanOptString(xsxx.NJDM_ID),
  };

  const slotMap = new Map<number, TimetablePeriodSlot>(periodSlots.map((s) => [s.unit, s]));
  const kbList = Array.isArray(obj.kbList) ? obj.kbList : [];
  const courses: TimetableCourseSession[] = [];
  const seen = new Set<string>();

  for (const rawRow of kbList) {
    if (!rawRow || typeof rawRow !== "object") continue;
    const row = rawRow as Record<string, unknown>;
    const courseName = cleanOptString(row.kcmc);
    const weekday = cleanNum(row.xqj);
    const units = parseZfsoftUnitRange(cleanOptString(row.jcs));
    if (!courseName || !weekday || weekday < 1 || weekday > 7 || !units) continue;

    const [startUnit, endUnit] = units;
    const startTime = slotMap.get(startUnit)?.startTime;
    const endTime = slotMap.get(endUnit)?.endTime;
    if (!startTime || !endTime) continue;

    const zcdRaw = cleanOptString(row.zcd);
    let weeks = zcdRaw ? parseZfsoftWeekIndexes(zcdRaw) : [];
    if (weeks.length === 0) {
      weeks = parseZfsoftWeekMask(row.oldzc);
    }
    if (weeks.length === 0) continue;

    const jxbId = cleanOptString(row.jxb_id);
    const lessonId = jxbId ? stableLessonId(jxbId) : undefined;
    const weeksKey = weeks.join("-");
    const id = `${semesterId}:${jxbId ?? cleanOptString(row.kch) ?? courseName}:${weekday}:${startUnit}-${endUnit}:${weeksKey}`;
    if (seen.has(id)) continue;
    seen.add(id);

    courses.push({
      id,
      semesterId,
      lessonId,
      lessonCode: cleanOptString(row.jxbmc),
      courseCode: cleanOptString(row.kch),
      courseName,
      teachers: splitTeachers(row.xm),
      room: cleanOptString(row.cdmc),
      building: cleanOptString(row.lh),
      campus: cleanOptString(row.xqmc),
      weekday: Math.trunc(weekday) as IsoWeekday,
      startUnit,
      endUnit,
      startTime,
      endTime,
      weeks,
      weeksStr: formatWeeksList(weeks),
      credits: cleanNum(row.xf),
      courseType: cleanOptString(row.kclbmc),
      courseProperty: cleanOptString(row.kcxz),
      examCategory: cleanOptString(row.khfsmc),
      examType: cleanOptString(row.ksfsmc),
      enrolled: cleanNum(row.xkrs),
      remark: cleanOptString(row.xkbz) ?? cleanOptString(row.skfsmc),
      colorIndex: courseColorIndex(courseName),
      source: "synced",
    });
  }

  courses.sort(
    (a, b) =>
      a.weekday - b.weekday ||
      a.startUnit - b.startUnit ||
      a.courseName.localeCompare(b.courseName, "zh"),
  );

  return {
    student,
    courses,
    periodSlots,
  };
}

function parseZfsoftExamDateTime(
  kssjRaw: string | undefined,
  ksrqRaw: string | undefined,
): { readonly date: string; readonly startTime: string; readonly endTime: string } | null {
  const combined = [ksrqRaw, kssjRaw].filter(Boolean).join(" ").trim();
  if (!combined) return null;
  // 匹配：2027-01-12(09:00-11:00) / 2027-01-12 09:00~11:00 / 2027-01-12 09:00-11:00
  const full = /(\d{4}-\d{2}-\d{2})\s*[（(]?\s*(\d{1,2}:\d{2})\s*[-~～—]+\s*(\d{1,2}:\d{2})\s*[）)]?/.exec(
    combined,
  );
  if (!full) return null;
  const date = full[1];
  const startTime = normalizeClock(full[2]);
  const endTime = normalizeClock(full[3]);
  if (!startTime || !endTime) return null;
  return { date, startTime, endTime };
}

function normalizeZfsoftExamKind(ksmc: string | undefined, khfs: string | undefined): string {
  const raw = ksmc ?? "";
  if (raw.includes("期末")) return "期末";
  if (raw.includes("期中")) return "期中";
  if (raw.includes("补考")) return "补考";
  if (raw.includes("重修")) return "重修";
  if (raw.includes("缓考")) return "缓考";
  return cleanOptString(raw) ?? cleanOptString(khfs) ?? "考试";
}

/** 解析正方考试信息查询 JSON（`/kwgl/kscx_cxXsksxxIndex.html?doType=query` 返回的 `{ items }`）。 */
export function parseZfsoftExamsJson(
  payload: unknown,
  semesterId?: string,
  now: Date = new Date(),
): TimetableExam[] {
  const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const items = Array.isArray(obj.items) ? obj.items : [];
  const today = ymdOfDate(now);
  const exams: TimetableExam[] = [];
  const seen = new Set<string>();

  for (const rawRow of items) {
    if (!rawRow || typeof rawRow !== "object") continue;
    const row = rawRow as Record<string, unknown>;
    const courseName = cleanOptString(row.kcmc);
    const dt = parseZfsoftExamDateTime(cleanOptString(row.kssj), cleanOptString(row.ksrq));
    if (!courseName || !dt) continue;

    const examKind = normalizeZfsoftExamKind(cleanOptString(row.ksmc), cleanOptString(row.khfs));
    const finished = dt.date < today;
    const id = `${semesterId ?? "zfsoft"}:${courseName}:${dt.date}:${dt.startTime}-${dt.endTime}:${examKind}`;
    if (seen.has(id)) continue;
    seen.add(id);

    exams.push({
      id,
      semesterId,
      courseName,
      examKind,
      date: dt.date,
      startTime: dt.startTime,
      endTime: dt.endTime,
      campus: cleanOptString(row.cdxqmc) ?? cleanOptString(row.xqmc),
      building: cleanOptString(row.lh),
      room: cleanOptString(row.cdmc),
      seatNo: cleanOptString(row.zwh) ?? (cleanNum(row.zwh) !== undefined ? String(cleanNum(row.zwh)) : undefined),
      status: finished ? "finished" : "upcoming",
      rawStatus: finished ? "已结束" : "未结束",
      source: "synced",
    });
  }

  exams.sort((a, b) => {
    if (a.status !== b.status) return a.status === "upcoming" ? -1 : 1;
    const keyA = `${a.date} ${a.startTime}`;
    const keyB = `${b.date} ${b.startTime}`;
    return a.status === "upcoming" ? keyA.localeCompare(keyB) : keyB.localeCompare(keyA);
  });
  return exams;
}

/* ───────────────────── 适配器实现 ───────────────────── */

export class ZfsoftZftalAdapter implements AcademicSystemAdapter {
  readonly spec: SchoolSystemInfo;
  readonly session: AcademicHttpSession;
  private readonly cfg: ZfsoftConfig;

  constructor(
    session: AcademicHttpSession,
    spec: SchoolSystemInfo,
    cfg: ZfsoftConfig = DEFAULT_ZFSOFT_CONFIG,
  ) {
    this.session = session;
    this.spec = spec;
    this.cfg = cfg;
  }

  private courseTablePageUrl(): string {
    return `${this.cfg.courseTablePage}?gnmkdm=${this.cfg.courseGnmkdm}&layout=default`;
  }

  private postForm(path: string, referer: string, fields: readonly (readonly [string, string])[]) {
    return this.session.request(path, {
      method: "POST",
      referer,
      contentType: "application/x-www-form-urlencoded; charset=UTF-8",
      body: buildZfsoftFormBody(fields),
    });
  }

  async warmLoginSession(): Promise<void> {
    // 正方验证码 `/kaptcha` 与登录页会自动下发会话 Cookie，无需单独预热
  }

  async probeSession(): Promise<boolean> {
    const resp = await this.session.get(this.cfg.probePath);
    return resp.status >= 200 && resp.status < 300;
  }

  async fetchCaptcha(): Promise<string> {
    const resp = await this.session.get(`${this.cfg.captchaPath}?time=${Date.now()}`, {
      referer: this.cfg.loginPath,
    });
    guardAcademicResponse(resp, "获取图形验证码");
    const mime = resp.contentType?.split(";")[0]?.trim() || "image/jpeg";
    return `data:${mime};base64,${bytesToBase64(resp.bytes)}`;
  }

  async login(username: string, password: string, captcha = ""): Promise<AcademicLoginResult> {
    // 1. 拉登录页：获取会话级 csrftoken + JSESSIONID/route
    const loginPage = await this.session.get(this.cfg.loginPath);
    guardAcademicResponse(loginPage, "获取登录页");
    const csrf = extractZfsoftCsrf(loginPage.text());
    if (!csrf) {
      throw new AcademicSessionError("PARSE", "登录页结构异常：未找到 csrftoken 隐藏域");
    }

    // 2. 每次登录动态拉取 RSA 公钥（正方公钥会轮换）
    const pkResp = await this.session.get(`${this.cfg.publicKeyPath}?time=${Date.now()}`, {
      referer: this.cfg.loginPath,
    });
    guardAcademicResponse(pkResp, "获取登录公钥");
    const pk = pkResp.json<{ modulus?: string; exponent?: string }>();
    if (!pk.modulus?.trim() || !pk.exponent?.trim()) {
      throw new AcademicSessionError("PARSE", "教务系统返回的 RSA 公钥为空");
    }

    // 3. PKCS#1 v1.5 加密裸口令（禁止 trim）
    const encrypted = rsaEncryptPkcs1v15(
      parseModulusExponentKey(pk.modulus, pk.exponent),
      password,
    );

    // 4. 提交登录表单（mm 重复两次与正方登录页表单完全一致）
    const fields: (readonly [string, string])[] = [
      ["csrftoken", csrf],
      ["language", "zh_CN"],
      ["ydType", ""],
      ["yhm", username],
      ["mm", encrypted],
      ["mm", encrypted],
    ];
    const trimmedCaptcha = captcha.trim();
    if (trimmedCaptcha) {
      fields.push(["yzm", trimmedCaptcha]);
    }

    const resp = await this.postForm(
      `${this.cfg.loginPath}?time=${Date.now()}`,
      this.cfg.loginPath,
      fields,
    );

    // 5. 正方以 302 重定向表示登录成功，200 HTML 表示登录被拒
    if (resp.status >= 300 && resp.status < 400) {
      return { ok: true, needCaptcha: false };
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new AcademicSessionError("HTTP", `教务登录请求失败（HTTP ${resp.status}）`, resp.status);
    }

    const tip = extractZfsoftLoginTip(resp.text());
    const message = tip || "登录被拒绝：请核对学号与密码";
    const needCaptcha = message.includes("验证码");
    return {
      ok: false,
      message,
      needCaptcha,
    };
  }

  private async fetchWeekRange(
    xnm: number,
    xqm: number,
  ): Promise<{ readonly startDate: string; readonly endDate: string; readonly totalWeeks: number } | null> {
    const resp = await this.postForm(
      `${this.cfg.weeks}?gnmkdm=${this.cfg.courseGnmkdm}`,
      this.courseTablePageUrl(),
      [
        ["xnm", String(xnm)],
        ["xqm", String(xqm)],
      ],
    );
    guardAcademicResponse(resp, "获取学期周历");
    const raw = resp.text().trim();
    if (!raw || raw === "null") return null;
    return parseZfsoftWeeksJson(resp.json());
  }

  async fetchSemesters(): Promise<readonly TimetableSemester[]> {
    const resp = await this.session.get(this.courseTablePageUrl());
    guardAcademicResponse(resp, "获取课表页面");
    const html = resp.text();

    const years = parseZfsoftSelectOptions(html, "xnm");
    const terms = parseZfsoftSelectOptions(html, "xqm");
    if (years.length === 0 || terms.length === 0) {
      throw new AcademicSessionError("PARSE", "未能在正方课表页解析到学年/学期列表");
    }

    const selectedYear =
      years.find((y) => y.selected)?.value ?? Math.max(...years.map((y) => y.value));
    const selectedTerm =
      terms.find((t) => t.selected)?.value ?? terms[0].value;

    // 只探测当前学年及前后 1 学年，减少无谓请求并保证当前学期优先排在最前
    const candidateYears = years
      .map((y) => y.value)
      .filter((y) => y >= selectedYear - 1 && y <= selectedYear + 1)
      .sort((a, b) => b - a);
    const candidateTerms = [...new Set(terms.map((t) => t.value))];

    const semesters: TimetableSemester[] = [];
    let lastErr: unknown = null;

    for (const year of candidateYears) {
      for (const term of candidateTerms) {
        try {
          const wk = await this.fetchWeekRange(year, term);
          if (!wk) continue;
          const remoteId = encodeZfsoftSemester(year, term);
          const season = zfsoftSeason(term);
          const schoolYear = zfsoftSchoolYear(year);
          semesters.push({
            id: `${this.spec.kind}:${remoteId}`,
            remoteId,
            code: zfsoftSemesterCode(year, term),
            name: `${schoolYear} ${seasonDisplayCn(season)}`,
            schoolYear,
            season,
            startDate: wk.startDate,
            endDate: wk.endDate,
            totalWeeks: wk.totalWeeks,
            weekStartOnSunday: this.spec.term.weekStartOnSunday,
            isCurrent: year === selectedYear && term === selectedTerm,
          });
        } catch (error) {
          lastErr = error;
        }
      }
    }

    if (semesters.length === 0) {
      if (lastErr instanceof Error) throw lastErr;
      throw new AcademicSessionError("PARSE", "教务系统未返回任何包含周历的可用学期");
    }

    // 当前学期排最前，其余按起止日降序
    semesters.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return b.startDate.localeCompare(a.startDate);
    });
    if (!semesters.some((s) => s.isCurrent)) {
      semesters[0] = { ...semesters[0], isCurrent: true };
    }
    return semesters;
  }

  async fetchCourses(semester: TimetableSemester): Promise<AcademicCoursesPayload> {
    if (semester.remoteId === undefined) {
      throw new AcademicSessionError("PARSE", `学期 ${semester.name} 缺少远端学年学期编码`);
    }
    const [xnm, xqm] = decodeZfsoftSemester(semester.remoteId);
    const referer = this.courseTablePageUrl();

    const [kbResp, slotResp] = await Promise.all([
      this.postForm(
        `${this.cfg.timetableData}?gnmkdm=${this.cfg.courseGnmkdm}&doType=app`,
        referer,
        [
          ["xnm", String(xnm)],
          ["xqm", String(xqm)],
          ["doType", "app"],
          ["kblx", "1"],
        ],
      ),
      this.postForm(
        `${this.cfg.slotTimes}?gnmkdm=${this.cfg.courseGnmkdm}`,
        referer,
        [
          ["xnm", String(xnm)],
          ["xqm", String(xqm)],
        ],
      ),
    ]);

    guardAcademicResponse(kbResp, "获取个人课表数据");
    guardAcademicResponse(slotResp, "获取节次时间表");

    const periodSlots = parseZfsoftSlotsJson(slotResp.json());
    if (periodSlots.length === 0) {
      throw new AcademicSessionError("PARSE", "教务未返回节次时间表，无法换算上课时间");
    }
    return parseZfsoftKbJson(kbResp.json(), semester.id, periodSlots);
  }

  async fetchExams(semester: TimetableSemester | null): Promise<readonly TimetableExam[]> {
    const [xnm, xqm] =
      semester?.remoteId !== undefined ? decodeZfsoftSemester(semester.remoteId) : [null, null];
    const referer = `${this.cfg.examQueryPage}?gnmkdm=${this.cfg.examGnmkdm}&layout=default`;
    const resp = await this.postForm(
      `${this.cfg.examQueryPage}?doType=query&gnmkdm=${this.cfg.examGnmkdm}`,
      referer,
      [
        ["xnm", xnm !== null ? String(xnm) : ""],
        ["xqm", xqm !== null ? String(xqm) : ""],
        ["ksmcdmb_id", ""],
        ["kch", ""],
        ["kc", ""],
        ["ksrq", ""],
        ["_search", "false"],
        ["nd", String(Date.now())],
        ["queryModel.showCount", "100"],
        ["queryModel.currentPage", "1"],
        ["queryModel.sortName", ""],
        ["queryModel.sortOrder", "asc"],
      ],
    );
    guardAcademicResponse(resp, "获取考试安排");
    return parseZfsoftExamsJson(resp.json(), semester?.id);
  }
}

/* ───────────────────── 自动注册内置正方适配器 ───────────────────── */

registerAcademicAdapter(
  GXUST_SYSTEM_INFO,
  (session, spec) => new ZfsoftZftalAdapter(session, spec, DEFAULT_ZFSOFT_CONFIG),
);

registerAcademicAdapter(
  CUSTOM_ZFSOFT_INFO,
  (session, spec) => new ZfsoftZftalAdapter(session, spec, DEFAULT_ZFSOFT_CONFIG),
);
