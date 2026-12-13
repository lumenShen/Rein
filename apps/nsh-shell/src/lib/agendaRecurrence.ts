// 重复规则：领域 `RecurrenceRule` ⇄ 面板草稿的双向换算，以及一句人话说明。
//
// 为什么单独一个文件：这段逻辑同时被「详情面板显示」与「编辑表单保存」使用，
// 两处各写一遍就会出现「显示每周三、存成每周二」这类只在提交后才发现的错误。
// 纯函数、不依赖 NSH，`tests/agenda-recurrence.test.mjs` 直接断言。
//
// 领域只支持「每 N 周 + 命中星期几（+ 截止时间）」（见 `crates/domain/src/agenda.rs`
// 的 `RecurrenceRule`）。因此界面上可以出现「每天 / 工作日 / 每周」三种**表达**，
// 但落到线上都是同一份 `{ interval_weeks, weekdays, until }`——不发明月度、年度规则，
// 因为服务端不会按它们展开。

/** 线上形状：与 Rust `RecurrenceRule` 的 serde 形状一致（`weekdays` 用 ISO 1..7）。 */
export interface AgendaRecurrenceRule {
  readonly interval_weeks: number;
  readonly weekdays: readonly number[];
  readonly until?: number | null;
}

/** 面板草稿里的表达方式。 */
export type AgendaRecurrenceMode = "none" | "daily" | "workdays" | "weekly";

/**
 * 草稿形态。
 *
 * `weekdays` 用 JS 的 0=周日（与 `Date.getDay()` 一致），只在存盘时换成 ISO；
 * 混用两套编号是这段代码最容易出错的地方，所以换算只允许发生在 `draftToRule` /
 * `ruleToDraft` 两个函数里。
 */
export interface AgendaRecurrenceDraft {
  readonly mode: AgendaRecurrenceMode;
  /** JS 星期：0=周日 … 6=周六。 */
  readonly weekdays: readonly number[];
  /** 每隔几周一次；`mode !== "weekly"` 时恒为 1。 */
  readonly intervalWeeks: number;
  /** 截止日期（本地 YYYY-MM-DD）；null = 一直重复。 */
  readonly untilKey: string | null;
}

/** 星期的中文短名，索引是 JS 的 0=周日。 */
export const JS_DOW_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** 每周一到周日的单字，用于「每周一」这种紧凑说法。 */
const JS_DOW_CHAR = ["日", "一", "二", "三", "四", "五", "六"] as const;

const ALL_JS_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const WORKDAYS_JS = [1, 2, 3, 4, 5] as const;

export const NO_RECURRENCE: AgendaRecurrenceDraft = {
  mode: "none",
  weekdays: [],
  intervalWeeks: 1,
  untilKey: null,
};

/** JS 星期 → ISO 星期（周日 7）。 */
export function jsToIso(day: number): number {
  return day === 0 ? 7 : day;
}

/** ISO 星期 → JS 星期。 */
export function isoToJs(day: number): number {
  return day === 7 ? 0 : day;
}

function normalizeJsDays(days: readonly number[]): number[] {
  const seen = new Set<number>();
  for (const day of days) {
    if (Number.isInteger(day) && day >= 0 && day <= 6) seen.add(day);
  }
  return [...seen].sort((left, right) => left - right);
}

function normalizeIsoWeekdays(days: readonly number[] | undefined): number[] {
  const seen = new Set<number>();
  for (const day of days ?? []) {
    if (Number.isInteger(day) && day >= 1 && day <= 7) seen.add(day);
  }
  return [...seen].sort((left, right) => left - right);
}

/** 本地毫秒时间戳 → YYYY-MM-DD（不经过 UTC）。 */
export function dateKeyOfMs(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 草稿 → 线上规则；`mode === "none"` 返回 null（= 不重复）。
 *
 * `fallbackJsDay` 只在「选了每周但一天都没选」时使用：用户点了「每周」却没有点
 * 星期几，合理默认是「就在当前这条日程的星期几」。返回 null 会让保存悄悄丢掉
 * 重复设置，比报错更难发现。
 */
export function draftToRule(
  draft: AgendaRecurrenceDraft,
  untilMs: number | null,
  fallbackJsDay: number,
): AgendaRecurrenceRule | null {
  if (draft.mode === "none") return null;
  let weekdays: number[];
  if (draft.mode === "daily") {
    weekdays = [...ALL_JS_DAYS];
  } else if (draft.mode === "workdays") {
    weekdays = [...WORKDAYS_JS];
  } else {
    weekdays = normalizeJsDays(draft.weekdays);
    if (weekdays.length === 0) weekdays = [fallbackJsDay];
  }
  const interval = draft.mode === "weekly" ? Math.max(1, Math.trunc(draft.intervalWeeks)) : 1;
  return {
    interval_weeks: interval,
    // ISO 升序（周一在前、周日在后）：领域在 `RecurrenceRule::new` 里也会排序去重，
    // 但这条规则通常直接序列化进事件，两端顺序不一致会让「同一个请求」看起来不同。
    weekdays: weekdays.map(jsToIso).sort((left, right) => left - right),
    until: untilMs,
  };
}

/** 线上规则 → 草稿。空星期会被当成「不重复」，因为领域也不会展开它。 */
export function ruleToDraft(rule: AgendaRecurrenceRule | null | undefined): AgendaRecurrenceDraft {
  if (rule === null || rule === undefined) return NO_RECURRENCE;
  const iso = normalizeIsoWeekdays(rule.weekdays);
  if (iso.length === 0) return NO_RECURRENCE;
  const weekdays = iso.map(isoToJs);
  const intervalWeeks = Math.max(1, Math.trunc(rule.interval_weeks) || 1);
  if (intervalWeeks === 1 && iso.length === 7) {
    return { mode: "daily", weekdays, intervalWeeks: 1, untilKey: null };
  }
  if (intervalWeeks === 1 && iso.length === 5 && iso.every((day) => day >= 1 && day <= 5)) {
    return { mode: "workdays", weekdays, intervalWeeks: 1, untilKey: null };
  }
  return { mode: "weekly", weekdays, intervalWeeks, untilKey: null };
}

/**
 * 一句人话：`每天` / `工作日` / `每周一` / `每周 周一、周三` / `每 2 周 周二`。
 *
 * 只描述规则本身，不含截止日期：截止日期由调用方用本地日期格式化拼在后面，
 * 这里拿到的是毫秒，直接格式化会依赖运行环境时区。
 */
export function describeRecurrence(rule: AgendaRecurrenceRule | null | undefined): string {
  if (rule === null || rule === undefined) return "不重复";
  const iso = normalizeIsoWeekdays(rule.weekdays);
  if (iso.length === 0) return "不重复";
  const intervalWeeks = Math.max(1, Math.trunc(rule.interval_weeks) || 1);
  if (intervalWeeks === 1 && iso.length === 7) return "每天";
  if (intervalWeeks === 1 && iso.length === 5 && iso.every((day) => day >= 1 && day <= 5)) {
    return "工作日";
  }
  const labels = iso.map((day) => JS_DOW_LABEL[isoToJs(day)]);
  if (intervalWeeks === 1) {
    if (labels.length === 1) return `每周${JS_DOW_CHAR[isoToJs(iso[0])]}`;
    return `每周 ${labels.join("、")}`;
  }
  return `每 ${intervalWeeks} 周 ${labels.join("、")}`;
}

/** 编辑表单里切换模式时保留已选星期：从「每周」切到「每天」再切回来不该丢选择。 */
export function withMode(
  draft: AgendaRecurrenceDraft,
  mode: AgendaRecurrenceMode,
): AgendaRecurrenceDraft {
  if (mode === "none") return { ...NO_RECURRENCE };
  if (mode === "daily") return { ...draft, mode, weekdays: [...ALL_JS_DAYS], intervalWeeks: 1 };
  if (mode === "workdays") return { ...draft, mode, weekdays: [...WORKDAYS_JS], intervalWeeks: 1 };
  return { ...draft, mode, intervalWeeks: Math.max(1, draft.intervalWeeks) };
}

/** 点某个星期：切换它的选中状态；全不选时保留一个（每周至少要有一天）。 */
export function toggleWeekday(
  draft: AgendaRecurrenceDraft,
  jsDay: number,
  fallbackJsDay: number,
): AgendaRecurrenceDraft {
  const current = normalizeJsDays(draft.weekdays);
  const next = current.includes(jsDay)
    ? current.filter((day) => day !== jsDay)
    : [...current, jsDay].sort((left, right) => left - right);
  return {
    ...draft,
    mode: "weekly",
    weekdays: next.length === 0 ? [fallbackJsDay] : next,
  };
}
