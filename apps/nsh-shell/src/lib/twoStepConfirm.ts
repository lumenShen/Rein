// 两步确认的状态机。
//
// 从 v2 的 `useTwoStepConfirm` 提取的**行为**（不是外观）：
// 危险操作第一次点击只「armed」，同一个目标在超时内再点一次才放行。
//
// 为什么做成纯函数而不是 hook：v3 里有两处要用它（设置页删除账号、日程详情删除），
// 抽成状态机后两处共享同一份判定，避免「一处 4 秒超时、一处永不超时」这种漂移。

/** 待确认状态。`pending` 为空表示没有等待中的操作。 */
export interface TwoStepState {
  /** 正在等待二次确认的目标 id。 */
  readonly pending: string | null;
  /** 放行窗口的截止时刻（毫秒时间戳）。 */
  readonly armedUntil: number;
}

/** 空闲状态。 */
export const IDLE_TWO_STEP: TwoStepState = { pending: null, armedUntil: 0 };

/** 默认放行窗口：4 秒。 */
export const TWO_STEP_TIMEOUT_MS = 4_000;

/** 一次点击的结果。 */
export interface TwoStepPress {
  /** 下一个状态。 */
  readonly state: TwoStepState;
  /** 是否应当立刻执行被保护的操作。 */
  readonly confirm: boolean;
}

/**
 * 处理一次点击。
 *
 * - 没有待确认、或已超时、或目标不同 → 只 arm，不执行；
 * - 同一个目标在窗口内再点 → 放行并清空状态。
 */
export function pressTwoStep(
  state: TwoStepState,
  id: string,
  now: number,
  timeoutMs: number = TWO_STEP_TIMEOUT_MS,
): TwoStepPress {
  const stillArmed = state.pending === id && now <= state.armedUntil;
  if (stillArmed) {
    return { state: IDLE_TWO_STEP, confirm: true };
  }
  return { state: { pending: id, armedUntil: now + timeoutMs }, confirm: false };
}

/**
 * 清理过期的待确认状态。
 *
 * 单独一个函数是为了让调用方可以在每次渲染时调用它——UI 不该自己算「有没有过期」，
 * 那样每处都会写出略微不同的比较（`<` 还是 `<=`、用不用 Date.now）。
 */
export function expireTwoStep(state: TwoStepState, now: number): TwoStepState {
  if (state.pending === null) {
    return state;
  }
  return now > state.armedUntil ? IDLE_TWO_STEP : state;
}

/** 该目标是否处于待确认（用于把按钮文案换成「再点一次」）。 */
export function isTwoStepArmed(state: TwoStepState, id: string, now: number): boolean {
  return state.pending === id && now <= state.armedUntil;
}
