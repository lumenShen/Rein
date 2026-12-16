// 本机模式（未连接服务器）的日程文档模型与重复展开。
//
// 为什么在这里重建一份「日程文档 + 展开」而不是复用服务端：
// - 服务端那份是 Rust 领域层，壳拿不到；没有它，用户不连服务器就一条日程都存不下；
// - 这里只做**本机权威副本**该做的事：绝对时间、revision 单调、系列展开、逐次例外。
//   一旦连上服务器，这批记录会被推到服务端（见 `../sync.ts`），之后以服务端为准。
//
// 存储形状与服务端 `AgendaItemDto` 有意保持一一对应：壳已有的映射
// （`../agendaSource.ts`）不需要第二套转换，同步时也能直接拼请求体。
//
// 边界：
// - 纯函数，不读时钟、不写存储、不碰 NSH——单测直接断言（`tests/local-mode.test.mjs`）；
// - 不做业务统计（得分、心率区间、跑步结算）：那些由各自的库在壳里算；
// - 重复规则只支持领域已有的「每 N 周 + 命中星期几 + 截止时刻」，不发明月度/年度。

import type {
  AgendaAttachmentDto,
  AgendaCheckInDto,
  AgendaDetailDto,
  AgendaItemDto,
  AgendaItemInput,
  AgendaRecurrenceDto,
} from "../http";
import { computeLocalWorkoutScore } from "./training";

/** 单页条数：与服务端默认页大小一致，壳的分页循环因此行为不变。 */
export const LOCAL_AGENDA_PAGE_SIZE = 200;

const DAY_MS = 86_400_000;
/** 无 `from/to` 时重复系列向前后各展开多久：够日历翻年，又不至于把展开算成指数。 */
const DEFAULT_PAST_DAYS = 180;
const DEFAULT_FUTURE_DAYS = 400;
/** 单个系列的展开上限：防御「每周、无限期」在窗口边缘被放大成几万条。 */
const MAX_OCCURRENCES_PER_SERIES = 600;

export interface AgendaOccurrenceOverride {
  /** `true` = 这一次被删除（系列里的「仅删这一次」）。 */
  readonly excluded?: boolean;
  readonly title?: string;
  readonly status?: string;
  readonly priority?: string | null;
  readonly note?: string | null;
  readonly location?: string | null;
  readonly attachments?: readonly AgendaAttachmentDto[];
  readonly check_in?: AgendaCheckInDto | null;
  readonly start_at_utc?: number;
  readonly end_at_utc?: number;
  readonly revision?: number;
  /** 这一次的改动还没推到服务器。 */
  readonly dirty?: boolean;
}

/**
 * 一条本机日程文档。
 *
 * `item_id` 是**系列**标识；单次实例的 id 是 `item_id@YYYY-MM-DD`（见 `occurrenceId`）。
 * 不把每次展开都写成一条记录：那会让「改一次系列标题」变成改几百条，也会让存储
 * 在几个月后爆掉 5 MB 的 `Storage` 配额。
 */
export interface LocalAgendaRecord {
  readonly item_id: string;
  readonly title: string;
  readonly start_at_utc: number;
  readonly end_at_utc: number;
  readonly all_day: boolean;
  readonly status: string;
  readonly priority: string | null;
  readonly source_plugin: string | null;
  readonly source_entity_id: string | null;
  readonly action_route: string | null;
  readonly note: string | null;
  readonly related_item_id: string | null;
  readonly time_zone: string | null;
  readonly recurrence: AgendaRecurrenceDto | null;
  readonly series_id: string | null;
  readonly location: string | null;
  readonly attachments: readonly AgendaAttachmentDto[];
  readonly check_in: AgendaCheckInDto | null;
  readonly detail: AgendaDetailDto | null;
  readonly sync_mode: string | null;
  readonly workout: AgendaItemDto["workout"];
  readonly revision: number;
  readonly created_at: number;
  readonly updated_at: number;
  /** 本机改过、服务器还不知道。同步成功后清零。 */
  readonly dirty: boolean;
  /** 幂等键：同一次写重推多次也只落一条（服务端按 `idempotency-key` 去重）。 */
  readonly sync_op_id: string;
  /** 从服务器拉回来的条目：合并时以服务器为准，除非本机还有未推送的改动。 */
  readonly origin: "local" | "server";
  /** 逐次例外：本地日期键 → 覆盖（状态、打卡、改期、删除）。 */
  readonly exceptions: Readonly<Record<string, AgendaOccurrenceOverride>>;
}

/** 一次展开出来的实例（还没变成 DTO）。 */
export interface AgendaOccurrence {
  /** 实例 id：无重复时等于 `item_id`，否则 `item_id@YYYY-MM-DD`。 */
  readonly id: string;
  readonly dateKey: string;
  readonly start_at_utc: number;
  readonly end_at_utc: number;
  readonly record: LocalAgendaRecord;
  readonly override: AgendaOccurrenceOverride | null;
}

/** 一个可注入的随机源：单测要可重复，运行时要真随机。 */
export type RandomSource = () => number;

/** `crypto.randomUUID()` 的可注入包装；不可用时退回时间 + 随机（仍唯一到毫秒级）。 */
export function uuid(random: RandomSource = Math.random): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  const hex = (): string => Math.floor(random() * 0x10000).toString(16).padStart(4, "0");
  return `${hex()}${hex()}-${hex()}-${hex()}-${hex()}-${hex()}${hex()}${hex()}`;
}

/** 本地日期键（不用 `toISOString()`：UTC+8 的 00:30 会被算成前一天）。 */
export function dateKeyOf(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 实例 id。用 `@` 分隔：`item_id` 里不含 `@`（本机生成时保证）。 */
export function occurrenceId(baseId: string, dateKey: string): string {
  return `${baseId}@${dateKey}`;
}

/** 服务端接受的条目 id：`ent_<uuid>` 或裸 UUID（见 `routes_agenda_write/parse.rs`）。 */
const SERVER_ID_RE = /^(ent_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 这个 id 能不能直接推给服务器。
 *
 * 本机模式必须**从第一秒就用服务器能接受的 id**：否则「先在本机建了 20 条，连上服务器
 * 后一条也推不上去」——而那正是本机模式的全部意义。演示用的可读 id（`0-90-晨间规划`）
 * 因此不会被采纳，改为生成新 id。
 */
export function isServerId(id: string): boolean {
  return SERVER_ID_RE.test(id);
}

/**
 * 由毫秒时间戳派生一个稳定的 UUID（v4 形状）。
 *
 * 专注记录用它当 `item_id`：同一次专注永远得到同一个 id，重复推送/重复点击不会变成
 * 两条记录，而且形状合法、能推给服务器。
 */
export function stableUuid(seedMs: number): string {
  const tail = Math.max(0, Math.trunc(seedMs)).toString(16).padStart(12, "0").slice(-12);
  return `00000000-0000-4000-8000-${tail}`;
}

/** 把实例 id 拆回「系列 id + 日期」。不是实例 id 时 `dateKey` 为 `null`。 */
export function splitOccurrenceId(id: string): { baseId: string; dateKey: string | null } {
  const at = id.lastIndexOf("@");
  if (at <= 0) return { baseId: id, dateKey: null };
  const dateKey = id.slice(at + 1);
  // 只认 `YYYY-MM-DD`：`user@example.com` 这种 id 不能被当成实例 id。
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return { baseId: id, dateKey: null };
  return { baseId: id.slice(0, at), dateKey };
}

/** 某天的本地零点毫秒。 */
export function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 把毫秒按本地时间取整到「第 N 天的同一时刻」（跨夏令时安全）。 */
function addDays(ms: number, days: number): number {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

/** 该时刻所在周的周一（本地零点），周日属于「上一周」。 */
function mondayOf(ms: number): number {
  const date = new Date(startOfDay(ms));
  const jsDay = date.getDay();
  const delta = jsDay === 0 ? -6 : 1 - jsDay;
  date.setDate(date.getDate() + delta);
  return date.getTime();
}

function hhmmOf(ms: number): { hours: number; minutes: number } {
  const date = new Date(ms);
  return { hours: date.getHours(), minutes: date.getMinutes() };
}

function atLocal(hours: number, minutes: number, dayMs: number): number {
  const date = new Date(dayMs);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0).getTime();
}

/** 规则是否真的会展开（空星期 = 不重复，与领域一致）。 */
export function isRecurring(record: LocalAgendaRecord): boolean {
  const rule = record.recurrence;
  if (rule === null) return false;
  return rule.weekdays.some((day) => Number.isInteger(day) && day >= 1 && day <= 7);
}

/**
 * 展开一个系列（或单条）在 `[fromMs, toMs)` 内的实例。
 *
 * 排序在调用方做。`fromMs` 只用来跳过窗口外的周，不改变展开结果——同一份文档
 * 无论在哪个窗口里被展开，同一天的实例 id 都相同。
 */
export function expandRecord(
  record: LocalAgendaRecord,
  fromMs: number,
  toMs: number,
): AgendaOccurrence[] {
  const duration = Math.max(0, record.end_at_utc - record.start_at_utc);
  const { hours, minutes } = hhmmOf(record.start_at_utc);

  if (!isRecurring(record)) {
    const dateKey = dateKeyOf(record.start_at_utc);
    const override = record.exceptions[dateKey] ?? null;
    if (override?.excluded === true) return [];
    const start = override?.start_at_utc ?? record.start_at_utc;
    const end = override?.end_at_utc ?? start + duration;
    // 单条按「是否与窗口相交」过滤：查询 `[今天, 明天)` 也要能拿到跨夜的条目。
    if (end <= fromMs || start >= toMs) return [];
    return [
      {
        id: record.item_id,
        dateKey,
        start_at_utc: start,
        end_at_utc: end,
        record,
        override,
      },
    ];
  }

  const rule = record.recurrence as AgendaRecurrenceDto;
  const interval = Math.max(1, Math.trunc(rule.interval_weeks) || 1);
  const weekdays = [...new Set(rule.weekdays.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))].sort(
    (left, right) => left - right,
  );
  const seriesStart = record.start_at_utc;
  const until = rule.until === null || rule.until === undefined ? null : rule.until;
  const anchor = mondayOf(seriesStart);
  // 从窗口前一周开始扫：跨周的条目也要能被 `[from, to)` 命中。
  const scanStart = Math.min(fromMs, seriesStart) - 7 * DAY_MS;
  const out: AgendaOccurrence[] = [];

  for (let weekMs = anchor, week = 0; week < 260; week += 1, weekMs = addDays(weekMs, 7)) {
    if (weekMs > toMs) break;
    if (week % interval !== 0) continue;
    for (const isoDay of weekdays) {
      const dayMs = addDays(weekMs, isoDay - 1);
      const start = atLocal(hours, minutes, dayMs);
      if (start < seriesStart) continue;
      if (until !== null && start > until) continue;
      if (weekMs >= scanStart || start >= fromMs - DAY_MS) {
        const dateKey = dateKeyOf(start);
        const override = record.exceptions[dateKey] ?? null;
        if (override?.excluded === true) continue;
        const occStart = override?.start_at_utc ?? start;
        const occEnd = override?.end_at_utc ?? occStart + duration;
        if (occEnd <= fromMs || occStart >= toMs) continue;
        out.push({
          id: occurrenceId(record.item_id, dateKey),
          dateKey,
          start_at_utc: occStart,
          end_at_utc: occEnd,
          record,
          override,
        });
        if (out.length >= MAX_OCCURRENCES_PER_SERIES) return out;
      }
    }
  }
  return out;
}

/** 展开后的实例 → 壳与协议共用的 DTO。 */
export function toDto(occurrence: AgendaOccurrence): AgendaItemDto {
  const { record, override } = occurrence;
  return {
    item_id: occurrence.id,
    title: override?.title ?? record.title,
    start_at_utc: occurrence.start_at_utc,
    end_at_utc: occurrence.end_at_utc,
    status: override?.status ?? record.status,
    all_day: record.all_day,
    revision: override?.revision ?? record.revision,
    source_plugin: record.source_plugin,
    action_route: record.action_route,
    priority: override?.priority === undefined ? record.priority : override.priority,
    note: override?.note === undefined ? record.note : override.note,
    related_item_id: record.related_item_id,
    source_entity_id: record.source_entity_id,
    series_id: record.series_id,
    time_zone: record.time_zone,
    // 重复规则随实例返回：壳的详情面板要显示「每周三」并允许编辑。
    recurrence: record.recurrence,
    location: override?.location === undefined ? record.location : override.location,
    attachments: override?.attachments === undefined ? record.attachments : override.attachments,
    check_in: override?.check_in === undefined ? record.check_in : override.check_in,
    detail: record.detail,
    sync_mode: record.sync_mode,
    workout: record.workout,
    score: computeLocalWorkoutScore(record.workout),
  };
}

export interface AgendaPage {
  readonly items: AgendaItemDto[];
  readonly cursor: number;
  readonly has_more: boolean;
}

/**
 * 按 `[from, to)` 取一页日程。
 *
 * 无窗口字面量时**只展开重复系列**到默认窗口，非重复条目全部返回：老条目（v2 迁入的
 * 几百条历史）不该因为「窗口外」而在列表里消失。
 */
export function listAgendaPage(
  records: readonly LocalAgendaRecord[],
  options: {
    readonly from?: number;
    readonly to?: number;
    readonly offset?: number;
    /** 每页条数（缺省 `LOCAL_AGENDA_PAGE_SIZE`）；与远端 `limit` 对齐，便于一次翻完大库。 */
    readonly limit?: number;
    readonly now: number;
    readonly cursor: number;
  },
): AgendaPage {
  const from = options.from ?? options.now - DEFAULT_PAST_DAYS * DAY_MS;
  const to = options.to ?? options.now + DEFAULT_FUTURE_DAYS * DAY_MS;
  const occurrences: AgendaOccurrence[] = [];
  for (const record of records) {
    if (isRecurring(record)) {
      occurrences.push(...expandRecord(record, from, to));
      continue;
    }
    // 非重复条目：给了显式窗口才过滤，否则一律返回（历史要留着）。
    const expanded = expandRecord(record, options.from ?? Number.NEGATIVE_INFINITY, options.to ?? Number.POSITIVE_INFINITY);
    occurrences.push(...expanded);
  }
  occurrences.sort(
    (left, right) =>
      left.start_at_utc - right.start_at_utc ||
      left.record.title.localeCompare(right.record.title) ||
      left.id.localeCompare(right.id),
  );
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const requested = options.limit !== undefined && Number.isFinite(options.limit) && options.limit > 0
    ? Math.floor(options.limit)
    : LOCAL_AGENDA_PAGE_SIZE;
  const page = occurrences.slice(offset, offset + requested);
  return {
    items: page.map(toDto),
    cursor: options.cursor,
    has_more: offset + page.length < occurrences.length,
  };
}

/** 空文档的默认值：只在这里定义一次，避免「默认状态」散落在各处。 */
export function emptyRecord(input: {
  readonly item_id: string;
  readonly start_at_utc: number;
  readonly end_at_utc: number;
  readonly now: number;
  readonly opId: string;
}): LocalAgendaRecord {
  return {
    item_id: input.item_id,
    title: "新日程",
    start_at_utc: input.start_at_utc,
    end_at_utc: input.end_at_utc,
    all_day: false,
    status: "confirmed",
    priority: "normal",
    source_plugin: "rein.app",
    source_entity_id: null,
    action_route: null,
    note: null,
    related_item_id: null,
    time_zone: null,
    recurrence: null,
    series_id: null,
    location: null,
    attachments: [],
    check_in: null,
    detail: null,
    sync_mode: null,
    workout: null,
    revision: 0,
    created_at: input.now,
    updated_at: input.now,
    dirty: true,
    sync_op_id: input.opId,
    origin: "local",
    exceptions: {},
  };
}

export interface ApplyResult {
  readonly records: readonly LocalAgendaRecord[];
  readonly itemId: string;
  readonly revision: number;
  /** 这次写落在系列还是单次实例上（同步与提示文案会用到）。 */
  readonly scope: "series" | "occurrence";
}

/**
 * 应用一次写请求（新建 / 修改 / 单次例外）。
 *
 * 语义与 PATCH 对齐：**没给的字段保留旧值**，`null` 才表示清空。壳的
 * `agendaWriteBody` 会把已知字段全带上，但「切状态」这类调用故意不带 `workout`——
 * 少了「保留」这条，切一次完成状态就会把练过的组清掉。
 */
export function applyAgendaInput(
  records: readonly LocalAgendaRecord[],
  input: AgendaItemInput,
  options: { readonly now: number; readonly opId: string },
): ApplyResult {
  const { now, opId } = options;
  const byId = new Map(records.map((record) => [record.item_id, record] as const));
  const { baseId, dateKey } = input.item_id === null || input.item_id === undefined
    ? { baseId: null, dateKey: null }
    : splitOccurrenceId(input.item_id);

  const start = Math.trunc(input.start_at_utc);
  const rawEnd = Math.trunc(input.end_at_utc);
  // 结束早于开始是坏请求：本机不报错也不画出负长度条目，按最小 15 分钟兜底。
  const end = rawEnd > start ? rawEnd : start + 15 * 60_000;

  const existing = baseId === null ? undefined : byId.get(baseId);

  // ── 单次实例：只改这一次（系列里的「仅此一次」） ──
  if (existing !== undefined && dateKey !== null && existing.recurrence !== null) {
    const current = existing.exceptions[dateKey] ?? {};
    const nextOverride: AgendaOccurrenceOverride = {
      ...current,
      title: input.title,
      status: input.status ?? current.status,
      priority: input.priority === undefined ? current.priority : input.priority,
      note: input.note === undefined ? current.note : input.note,
      location: input.location === undefined ? current.location : input.location,
      attachments: input.attachments === undefined ? current.attachments : input.attachments,
      check_in: input.check_in === undefined ? current.check_in : input.check_in,
      start_at_utc: start,
      end_at_utc: end,
      revision: existing.revision + 1,
      dirty: true,
    };
    const next: LocalAgendaRecord = {
      ...existing,
      revision: existing.revision + 1,
      updated_at: now,
      dirty: true,
      sync_op_id: opId,
      exceptions: { ...existing.exceptions, [dateKey]: nextOverride },
    };
    return {
      records: records.map((record) => (record.item_id === existing.item_id ? next : record)),
      itemId: input.item_id as string,
      revision: next.revision,
      scope: "occurrence",
    };
  }

  const recurrence = input.recurrence === undefined ? (existing?.recurrence ?? null) : input.recurrence;
  const seriesId =
    recurrence === null
      ? null
      : (input.series_id === undefined
          ? (existing?.series_id ?? `series:${uuid()}`)
          : input.series_id);

  if (existing === undefined) {
    // 只有服务器形状的 id 才原样采纳：可读的演示 id 推不上去，会变成「本机存了、服务器
    // 永远收不到」的孤儿条目。
    const adopted = baseId !== null && isServerId(baseId) ? baseId : null;
    const created = emptyRecord({
      item_id: adopted ?? uuid(),
      start_at_utc: start,
      end_at_utc: end,
      now,
      opId,
    });
    const next: LocalAgendaRecord = {
      ...created,
      ...patchOf(input),
      start_at_utc: start,
      end_at_utc: end,
      recurrence,
      series_id: seriesId,
      revision: 1,
      updated_at: now,
    };
    return {
      records: [...records, next],
      itemId: next.item_id,
      revision: next.revision,
      scope: "series",
    };
  }

  const next: LocalAgendaRecord = {
    ...existing,
    ...patchOf(input),
    start_at_utc: start,
    end_at_utc: end,
    recurrence,
    series_id: seriesId,
    // 重复规则一变，逐次例外就没有意义了：旧日期在新规则里可能根本不存在。
    exceptions:
      JSON.stringify(recurrence) === JSON.stringify(existing.recurrence) ? existing.exceptions : {},
    revision: existing.revision + 1,
    updated_at: now,
    dirty: true,
    sync_op_id: opId,
  };
  return {
    records: records.map((record) => (record.item_id === existing.item_id ? next : record)),
    itemId: existing.item_id,
    revision: next.revision,
    scope: "series",
  };
}

/** 只取「这次请求真的提供了」的字段，未提供的保持旧值。 */
function patchOf(input: AgendaItemInput): Partial<LocalAgendaRecord> {
  const patch: Record<string, unknown> = {};
  const copy = <K extends keyof LocalAgendaRecord>(key: K, value: LocalAgendaRecord[K] | undefined): void => {
    if (value !== undefined) patch[key] = value;
  };
  copy("title", input.title === undefined ? undefined : input.title);
  copy("all_day", input.all_day === undefined ? undefined : input.all_day === true);
  copy("status", input.status);
  copy("priority", input.priority === undefined ? undefined : input.priority);
  copy("source_plugin", input.source_plugin === undefined ? undefined : (input.source_plugin ?? null));
  copy("source_entity_id", input.source_entity_id === undefined ? undefined : (input.source_entity_id ?? null));
  copy("action_route", input.action_route === undefined ? undefined : (input.action_route ?? null));
  copy("note", input.note === undefined ? undefined : (input.note ?? null));
  copy("related_item_id", input.related_item_id === undefined ? undefined : (input.related_item_id ?? null));
  copy("time_zone", input.time_zone === undefined ? undefined : (input.time_zone ?? null));
  copy("location", input.location === undefined ? undefined : (input.location ?? null));
  copy("attachments", input.attachments === undefined ? undefined : input.attachments);
  copy("check_in", input.check_in === undefined ? undefined : (input.check_in ?? null));
  copy("detail", input.detail === undefined ? undefined : (input.detail ?? null));
  copy("sync_mode", input.sync_mode === undefined ? undefined : (input.sync_mode ?? null));
  // 协议里「写入的 workout」比「读出的」更严（`name` 必填），存储按读形状保存；
  // 两边都已校验过形状，这里只做类型桥接。
  copy("workout", input.workout === undefined ? undefined : ((input.workout ?? null) as LocalAgendaRecord["workout"]));
  return patch as Partial<LocalAgendaRecord>;
}

/** 删除一条：系列 → 整份删除；实例 → 记一条「这一次取消」。 */
export function applyAgendaDelete(
  records: readonly LocalAgendaRecord[],
  itemId: string,
  options: { readonly now: number; readonly opId: string },
): { readonly records: readonly LocalAgendaRecord[]; readonly scope: "series" | "occurrence"; readonly baseId: string } {
  const { now, opId } = options;
  const { baseId, dateKey } = splitOccurrenceId(itemId);
  const existing = records.find((record) => record.item_id === baseId);
  if (existing === undefined) {
    return { records, scope: timingScope(dateKey), baseId };
  }
  if (dateKey !== null && existing.recurrence !== null) {
    const next: LocalAgendaRecord = {
      ...existing,
      revision: existing.revision + 1,
      updated_at: now,
      dirty: true,
      sync_op_id: opId,
      exceptions: {
        ...existing.exceptions,
        [dateKey]: { ...(existing.exceptions[dateKey] ?? {}), excluded: true, dirty: true },
      },
    };
    return {
      records: records.map((record) => (record.item_id === baseId ? next : record)),
      scope: "occurrence",
      baseId,
    };
  }
  return {
    records: records.filter((record) => record.item_id !== baseId),
    scope: "series",
    baseId,
  };
}

function timingScope(dateKey: string | null): "series" | "occurrence" {
  return dateKey === null ? "series" : "occurrence";
}

/**
 * 本机记录 → 服务器请求体。
 *
 * 同步时把整份文档推上去（而不是只推 diff）：服务端是 PATCH 语义，全量推送幂等且
 * 不会漏字段；未在输入里的 `workout` 会被服务端保留。
 */
export function toAgendaInput(
  record: LocalAgendaRecord,
  occurrence?: { readonly dateKey: string; readonly start_at_utc: number; readonly end_at_utc: number },
): AgendaItemInput {
  return {
    item_id: record.item_id,
    title: record.title,
    start_at_utc: occurrence?.start_at_utc ?? record.start_at_utc,
    end_at_utc: occurrence?.end_at_utc ?? record.end_at_utc,
    all_day: record.all_day,
    status: record.status,
    priority: record.priority ?? "normal",
    source_plugin: record.source_plugin ?? undefined,
    source_entity_id: record.source_entity_id,
    action_route: record.action_route,
    note: record.note,
    related_item_id: record.related_item_id,
    time_zone: record.time_zone,
    recurrence: record.recurrence,
    series_id: record.series_id,
    location: record.location,
    attachments: record.attachments,
    check_in: record.check_in,
    detail: record.detail,
    sync_mode: record.sync_mode,
    // 存储按「读形状」保存（字段更宽松），请求体要求更严，这里做类型桥接。
    workout: record.workout as AgendaItemInput["workout"],
  };
}

/** 服务器 DTO → 本机记录（拉取时用；`dirty` 一律为 false）。 */
export function fromDto(dto: AgendaItemDto, now: number): LocalAgendaRecord {
  return {
    item_id: dto.item_id,
    title: dto.title,
    start_at_utc: Number(dto.start_at_utc),
    end_at_utc: Number(dto.end_at_utc),
    all_day: dto.all_day === true,
    status: dto.status,
    priority: dto.priority ?? null,
    source_plugin: dto.source_plugin ?? null,
    source_entity_id: dto.source_entity_id ?? null,
    action_route: dto.action_route ?? null,
    note: dto.note ?? null,
    related_item_id: dto.related_item_id ?? null,
    time_zone: dto.time_zone ?? null,
    recurrence: dto.recurrence ?? null,
    series_id: dto.series_id ?? null,
    location: dto.location ?? null,
    attachments: dto.attachments ?? [],
    check_in: dto.check_in ?? null,
    detail: dto.detail ?? null,
    sync_mode: dto.sync_mode ?? null,
    workout: dto.workout ?? null,
    revision: Number(dto.revision ?? 0),
    created_at: now,
    updated_at: now,
    dirty: false,
    sync_op_id: "",
    origin: "server",
    exceptions: {},
  };
}
