// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

export interface TimerConfigDto {
  focus_ms: number;
  short_break_ms: number;
  long_break_ms: number;
  cycles_before_long_break: number;
}


export interface TimerSnapshot {
  revision: number;
  status: string;
  mode: string;
  config: TimerConfigDto;
  cycle_index: number;
  started_at_server_ms: number | null;
  ends_at_server_ms: number | null;
  remaining_ms: number | null;
  /**
   * 正计时已累计毫秒；其它模式为 `null`。
   *
   * 与 `remaining_ms` 互斥：正计时没有「还剩」，读数只能从这里来。少这个字段的结果是
   * 正计时页永远显示配置时长，看起来像「没开始」。
   */
  elapsed_ms: number | null;
  /**
   * 正在执行的计划（颗列表 + 当前第几颗）；没有计划为 `null`。
   *
   * 有它，页面上的「第 2 颗 / 共 3 颗」说的就是**真正在跑的那份**计划；没有它，只能拿
   * 「如果现在开始会怎么排」的预览去凑，于是跑 3 颗的计划会显示成「共 4 颗」。
   */
  plan: { rounds: TimerPlanRoundDto[]; index: number } | null;
  server_now_ms: number;
  updated_by: string | null;
  cursor: number;
}


export interface TimerWriteResult {
  revision: number;
  status: string;
  ends_at_server_ms: number | null;
  remaining_ms: number | null;
  seq: number;
}

/** `start_plan` 里的一颗（毫秒，与领域层的 `FocusRound` 同形）。 */

export interface TimerPlanRoundDto {
  focus_ms: number;
  break_after_ms: number | null;
  long_break: boolean;
}

/** 计划里的一颗：专注多久、结束后休多久。 */

export interface TimerPlanRoundDto {
  focus_ms: number;
  /** 这颗结束后进入的休息；`null` = 计划到此结束，不排收尾休息。 */
  break_after_ms: number | null;
  long_break: boolean;
}

/** 智能排程命中的时间窗。 */

export interface TimerPlanWindowDto {
  item_id: string;
  title: string;
  start_at_ms: number;
  end_at_ms: number;
}

/**
 * `GET /v1/timer/plan` 的响应。
 *
 * `kind` 与 `buffer_ms` 只在 `mode=smart` 时有值：到点与按颗数既不读日程，
 * 也就没有「情形」与「空档缓冲」，服务端对此返回 `null` 而不是编一个默认值。
 */

export interface TimerPlanDto {
  now_ms: number;
  mode: string;
  kind: string | null;
  available_ms: number;
  buffer_ms: number | null;
  deadline_ms: number | null;
  /**
   * 夜间终点（本地 22:00，由壳换算成 UTC 毫秒后传上去）：智能排程的计划终点不晚于它。
   * `null` = 这次没设（老客户端 / 显式模式）。
   */
  cutoff_ms: number | null;
  /**
   * 规则性拒绝的原因：`past_night_cutoff` = 会排进夜里（或已过终点）。
   * 与「时间太短」不同——后者换个数就能排，前者要用户自己用「到点」选时间。
   */
  blocked: string | null;
  chosen: TimerPlanWindowDto | null;
  covered: readonly TimerPlanWindowDto[];
  next: TimerPlanWindowDto | null;
  cycles_done: number;
  config: TimerConfigDto;
  plan: {
    source: string;
    focus_ms: number;
    break_ms: number;
    total_focus_ms: number;
    total_ms: number;
    start_at_ms: number;
    ends_at_ms: number;
    deadline_ms: number | null;
    linked_item_id: string | null;
    last_focus_ms: number | null;
    fallback: boolean;
    rounds: readonly TimerPlanRoundDto[];
  } | null;
  /** 内部诊断字段（不属于协议契约）。 */
  source: string;
}
