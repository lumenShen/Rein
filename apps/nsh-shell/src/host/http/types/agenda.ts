// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

import type { HeartRateSummaryDto, RunSummaryDto } from "./run.ts";

export interface AgendaItemDto {
  item_id: string;
  title: string;
  /** UTC 毫秒。 */
  start_at_utc: number;
  /** UTC 毫秒。 */
  end_at_utc: number;
  /** `proposed` / `confirmed` / `cancelled` / `in_progress` / `completed`。 */
  status: string;
  all_day: boolean;
  revision: number;
  source_plugin?: string | null;
  action_route?: string | null;
  /**
   * `low` / `normal` / `high` / `urgent`。
   *
   * 服务端从 v3 的第一版起就在 `item_view` 里返回它，只是壳的类型没声明，
   * 于是「迁来的优先级」在界面上一直不可见——数据在库里，用户看不到。
   */
  priority?: string | null;
  /** 备注正文。v2 的 `todos.notes` 迁到这里；`null` 表示没有备注。 */
  note?: string | null;
  /** 关联的另一条日程（例如专注块指向它服务的待办）。 */
  related_item_id?: string | null;
  /** 来源实体 ID：投影键的第二段，插件用它把自己的业务实体对上来。 */
  source_entity_id?: string | null;
  /** 系列标识：同一重复系列的多条 occurrence 共享它。 */
  series_id?: string | null;
  /** 原始 IANA 时区；`null` 表示按查看者本地时区显示。 */
  time_zone?: string | null;
  /** 重复规则（服务端已按它展开过 occurrence；这里只用于展示与编辑）。 */
  recurrence?: AgendaRecurrenceDto | null;
  /** 自定义位置。 */
  location?: string | null;
  /** 附件元数据。 */
  attachments?: readonly AgendaAttachmentDto[] | null;
  /** 打卡状态；`null` / 缺省 = 这条日程不支持打卡。 */
  check_in?: AgendaCheckInDto | null;
  /** 来源插件填写的详情插槽。 */
  detail?: AgendaDetailDto | null;
  /** 生效的字段归属（服务端已按来源推导）；缺省时壳自己推导。 */
  sync_mode?: string | null;
  /** 训练明细（仅当这条日程代表一次训练时存在）。 */
  /** 三重得分（派生值，只有带训练明细的条目才有）。 */
  score?: {
    total?: number;
    muscle?: number;
    exercise?: number;
    equipment?: number;
    weakest?: string | null;
    notes?: readonly string[];
    groups?: readonly { key?: string; label?: string; sets?: number }[];
  } | null;
  workout?: {
    exercises?: readonly {
      name?: string;
      sets?: readonly {
        weight_kg?: number | null;
        reps?: number | null;
        warmup?: boolean;
        /** 负重读法（stack/side/total/hand/assist/band/bw） */
        load_basis?: string | null;
        /** 这一组只覆盖一侧（单臂 / 单腿） */
        unilateral?: boolean | null;
      }[];
    }[];
    heart_rate?: HeartRateSummaryDto | null;
    /** 跑步摘要；与 heart_rate 同一约定：没有就不写。 */
    run?: RunSummaryDto | null;
  } | null;
}


export interface AgendaAttachmentDto {
  id: string;
  name: string;
  mime?: string | null;
  size_bytes?: number | null;
  uri: string;
}

/** 打卡状态：`count` 已打卡、`need` 目标次数。 */

export interface AgendaCheckInDto {
  count: number;
  need: number;
  last_completed_at?: number | null;
}

/** 来源插件插槽里的一个只读字段。 */

export interface AgendaDetailFieldDto {
  key: string;
  label: string;
  value: string;
  tone?: string | null;
}

/** 来源插件插槽里的一个深链。 */

export interface AgendaDetailLinkDto {
  label: string;
  route: string;
}

/** 来源插件填写的详情插槽；壳不解释字段内容。 */

export interface AgendaDetailDto {
  summary?: string | null;
  fields?: readonly AgendaDetailFieldDto[] | null;
  links?: readonly AgendaDetailLinkDto[] | null;
}

/** 重复规则（与 Rust `RecurrenceRule` 的 serde 形状一致，`weekdays` 用 ISO 1..7）。 */

export interface AgendaRecurrenceDto {
  interval_weeks: number;
  weekdays: readonly number[];
  until?: number | null;
}


export interface AgendaItemInput {
  title: string;
  start_at_utc: number;
  end_at_utc: number;
  all_day?: boolean;
  status?: string;
  priority?: string;
  source_plugin?: string;
  source_entity_id?: string | null;
  time_zone?: string | null;
  action_route?: string | null;
  /**
   * 备注正文。`null` 表示清空，「没有备注」只有这一种表示。
   */
  note?: string | null;
  /** 省略表示新建；给定表示更新。 */
  item_id?: string | null;
  /**
   * 训练明细（动作 → 组）。只有「从沉浸模式保存一场训练」时才带。
   *
   * 服务端写路径已经支持这个字段：PATCH 未提供时会保留旧明细，
   * 所以改标题不会把练过的组冲掉。
   */
  workout?: {
    exercises: readonly {
      name: string;
      sets: readonly { weight_kg: number | null; reps: number | null; warmup: boolean }[];
    }[];
    /** 这次训练的心率摘要；没有设备或没有读数时省略。 */
    heart_rate?: HeartRateSummaryDto | null;
    /** 跑步摘要（与心率并存或二选一）。 */
    run?: RunSummaryDto | null;
  } | null;
  /**
   * 重复规则。带上它就必须同时带 `series_id`（领域校验：单次实例不能冒充系列）。
   * `null` = 取消重复。
   */
  recurrence?: AgendaRecurrenceDto | null;
  /** 系列标识；换重复方式时保持同一个值，改系列才换。 */
  series_id?: string | null;
  /** 自定义位置；`null` = 清空。 */
  location?: string | null;
  /** 附件元数据；`[]` = 清空。 */
  attachments?: readonly AgendaAttachmentDto[];
  /** 打卡状态；`null` = 关掉打卡。 */
  check_in?: AgendaCheckInDto | null;
  /** 插件插槽（通常只由插件写入，壳编辑时不应改写）。 */
  detail?: AgendaDetailDto | null;
  /** 生效的字段归属；一般由服务端按来源推导，壳只在需要时显式声明。 */
  sync_mode?: string | null;
  /** 关联的另一条日程。 */
  related_item_id?: string | null;
}


export interface AgendaWriteResult {
  item_id: string;
  revision: number;
  seq: number;
}

export interface AgendaSnapshot {
  items: AgendaItemDto[];
  cursor: number;
  has_more: boolean;
}
