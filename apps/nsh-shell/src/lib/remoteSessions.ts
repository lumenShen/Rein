// 跨设备活动会话 presence / 租约 / 代管关闭（ADR 0004 §6）。
//
// 纯逻辑，不依赖 nsh：
// - 执行端（owner）：每 5 秒发心跳续租（60 秒 TTL），本机由 `owned` 锁拦截关闭；
// - 观看端（viewer）：执行端在线（`owner_alive === true`）时**不拦截**本机关闭；
// - 代管端（custodial）：执行端租约已过期，且本机是最后一个存活查看者时，
//   注册 `scope: "custodial"` 关闭锁；点击「停止并保存」会带 `lease_epoch`
//   调远端幂等停止端点，网络失败时明确报错，不假装已停止。

import type { CloseGuard, CloseLock } from "./closeGuard";

/** 服务端 `/v1/active-sessions` 返回的单条活动会话。 */
export interface ActiveSessionDto {
  readonly session_id: string;
  readonly kind: string;
  readonly title: string;
  readonly origin_device: string;
  readonly owner_device: string;
  readonly lease_epoch: number;
  readonly lease_until_ms: number;
  readonly last_snapshot_at: number;
  readonly owner_alive: boolean;
  readonly active_viewers: readonly string[];
  readonly status: "active" | "stopped";
}

/** 执行端心跳间隔（5 秒）。 */
export const SESSION_HEARTBEAT_MS = 5_000;
/** 租约 TTL（60 秒）。 */
export const SESSION_LEASE_TTL_MS = 60_000;

/**
 * 筛选出需要由本机以 `custodial` 身份拦截关闭的远端会话。
 *
 * 规则（ADR 0004 §6）：
 * 1. 只看 `status === "active"` 且 `owner_device !== localDeviceId` 的会话；
 * 2. 执行端租约仍有效（`owner_alive && serverNowMs <= lease_until_ms`）时，观看端不拦截；
 * 3. 执行端租约过期，且本机是当前唯一存活查看者（或没有其他查看者）时，本机代管拦截。
 */
export function custodialSessions(
  sessions: readonly ActiveSessionDto[],
  localDeviceId: string,
  serverNowMs: number,
): readonly ActiveSessionDto[] {
  if (!localDeviceId) return [];
  return sessions.filter((session) => {
    if (session.status !== "active") return false;
    if (session.owner_device === localDeviceId) return false;
    const ownerAlive = session.owner_alive && serverNowMs <= session.lease_until_ms;
    if (ownerAlive) return false;
    const otherViewers = session.active_viewers.filter((id) => id !== localDeviceId);
    const localViewing = session.active_viewers.includes(localDeviceId);
    return localViewing && otherViewers.length === 0;
  });
}

export interface CustodialSyncOptions {
  readonly guard: CloseGuard;
  readonly sessions: readonly ActiveSessionDto[];
  readonly localDeviceId: string;
  readonly serverNowMs: number;
  readonly stopRemote: (session: ActiveSessionDto) => Promise<void>;
  readonly openRemote: (session: ActiveSessionDto) => void;
}

const CUSTODIAL_PREFIX = "custodial:";

/**
 * 把当前服务端快照同步到 `CloseGuard` 的 `custodial` 锁集合。
 * 返回本次生效的代管锁 id 列表。
 */
export function syncCustodialLocks(options: CustodialSyncOptions): readonly string[] {
  const { guard, sessions, localDeviceId, serverNowMs, stopRemote, openRemote } = options;
  const targets = custodialSessions(sessions, localDeviceId, serverNowMs);
  const nextIds = new Set(targets.map((session) => `${CUSTODIAL_PREFIX}${session.session_id}`));

  // 移除不再需要代管的旧锁。
  for (const existing of guard.all()) {
    if (existing.id.startsWith(CUSTODIAL_PREFIX) && !nextIds.has(existing.id)) {
      guard.unregister(existing.id);
    }
  }

  for (const session of targets) {
    const id = `${CUSTODIAL_PREFIX}${session.session_id}`;
    const lock: CloseLock = {
      id,
      title: `${session.title}（远端已离线）`,
      detail: `原设备 ${session.owner_device} 租约已过期 · 由本机代管停止`,
      blocking: true,
      scope: "custodial",
      priority: 10,
      stopAndSave: async () => {
        try {
          await stopRemote(session);
          guard.unregister(id);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`远端停止失败（未确认已停止）：${message}`);
        }
      },
      open: () => openRemote(session),
    };
    guard.register(lock);
  }

  return [...nextIds];
}
