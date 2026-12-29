// 话题防抖窗口与延续判定（1:1 复刻自 AI-Bulter `shared/lib/topic_continuity.ts`）。
//
// 纯函数模块：不 import `nsh`，可由 `node --test` 直接断言。

export const TOPIC_CONTINUITY_GAP_MS = 20 * 60 * 1000;

export interface ContinuableConversationLike {
  readonly isTemp?: boolean;
  readonly hasMessages?: boolean;
  readonly messageCount?: number;
  readonly lastMessageAt?: number;
  readonly updatedAt?: number;
  readonly last_message_at?: number;
}

/** 按最后一条消息时间判断是否仍在同一话题窗口内。 */
export function isWithinTopicContinuityWindow(
  lastMessageAt: number,
  now: number = Date.now(),
): boolean {
  return now - lastMessageAt < TOPIC_CONTINUITY_GAP_MS;
}

/**
 * 从全部会话中找可沿用的最近会话：
 * - 只看非临时、已有消息的会话；
 * - 取最后活跃时间最新的一条；
 * - 仅当它仍在 20 分钟窗口内时返回，否则返回 null（表示切新话题）。
 */
export function findContinuableTopicConversation<T extends ContinuableConversationLike>(
  conversations: readonly T[],
  now: number = Date.now(),
  lastActivityOf?: (item: T) => number,
): T | null {
  let latest: T | null = null;
  let latestAt = -Infinity;
  for (const conversation of conversations) {
    const lastAt =
      lastActivityOf !== undefined
        ? lastActivityOf(conversation)
        : (conversation.lastMessageAt ??
          conversation.last_message_at ??
          conversation.updatedAt ??
          0);
    const hasMessages =
      conversation.hasMessages ?? (conversation.messageCount === undefined ? true : conversation.messageCount > 0);
    if (conversation.isTemp === true || !hasMessages) {
      continue;
    }
    if (latest === null || lastAt > latestAt) {
      latest = conversation;
      latestAt = lastAt;
    }
  }
  if (!latest || !isWithinTopicContinuityWindow(latestAt, now)) {
    return null;
  }
  return latest;
}
