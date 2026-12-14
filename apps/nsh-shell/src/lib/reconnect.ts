// 断网降级后的自动重连退避表（纯逻辑，可被 node --test 直接 import）。
//
// 只在「之前在线的服务器连接中途断了」时使用；用户主动切到「仅本机使用」不重连。
// 次数有上限：避免离线状态下无限后台请求，超过后由设置页手动重试。

/** 第 1..5 次重连前的等待时间（毫秒）：3s → 8s → 15s → 30s → 60s。 */
export const RECONNECT_DELAYS_MS: readonly number[] = [3_000, 8_000, 15_000, 30_000, 60_000];

/** 最多自动重连几次。 */
export const RECONNECT_MAX_ATTEMPTS = RECONNECT_DELAYS_MS.length;

/**
 * 第 `attempt` 次（从 0 开始）重连前应等待多久；超出上限返回 `null`。
 */
export function reconnectDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= RECONNECT_DELAYS_MS.length) {
    return null;
  }
  return RECONNECT_DELAYS_MS[attempt] ?? null;
}
