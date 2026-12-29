// 记忆时间分桶与筛选纯函数（移植自 AI-Bulter Memory Page 视觉重构）：
// 将记忆按时间分为「今天 / 近 7 天 / 近 30 天 / 更早」四组，并支持来源与关键词过滤。
// 本文件不依赖 nsh 运行时，可直接用 node --test 单元测试。

export type MemorySourceFilter = "all" | "user_explicit" | "model_candidate";

export type MemoryTimeBucketId = "today" | "last7d" | "last30d" | "older";

export interface MemoryBucketItem {
  readonly memory_id: string;
  readonly content: string;
  readonly source: string;
  readonly confidence: number;
  readonly created_at: number;
}

export interface MemoryTimeBucket<T extends MemoryBucketItem = MemoryBucketItem> {
  readonly id: MemoryTimeBucketId;
  readonly label: string;
  readonly items: readonly T[];
}

const BUCKET_META: readonly { readonly id: MemoryTimeBucketId; readonly label: string }[] = [
  { id: "today", label: "今天" },
  { id: "last7d", label: "近 7 天" },
  { id: "last30d", label: "近 30 天" },
  { id: "older", label: "更早" },
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 兼容秒级与毫秒级时间戳，统一转为毫秒。 */
export function normalizeTimestampMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts < 1e12 ? ts * 1000 : ts;
}

/** 根据来源和关键词过滤记忆列表。 */
export function filterMemories<T extends MemoryBucketItem>(
  entries: readonly T[],
  source: MemorySourceFilter,
  query: string,
): readonly T[] {
  const q = query.trim().toLowerCase();
  return entries.filter((item) => {
    if (source === "user_explicit" && item.source !== "user_explicit") return false;
    if (source === "model_candidate" && item.source === "user_explicit") return false;
    if (q.length > 0 && !item.content.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** 按时间将记忆分桶为「今天 / 近 7 天 / 近 30 天 / 更早」（跳过空桶，桶内按创建时间倒序）。 */
export function bucketMemoriesByTime<T extends MemoryBucketItem>(
  entries: readonly T[],
  nowMs: number = Date.now(),
): readonly MemoryTimeBucket<T>[] {
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayCutoff = startOfToday.getTime();
  const last7dCutoff = todayCutoff - 6 * MS_PER_DAY;
  const last30dCutoff = todayCutoff - 29 * MS_PER_DAY;

  const grouped: Record<MemoryTimeBucketId, T[]> = {
    today: [],
    last7d: [],
    last30d: [],
    older: [],
  };

  for (const entry of entries) {
    const ms = normalizeTimestampMs(entry.created_at);
    if (ms >= todayCutoff) {
      grouped.today.push(entry);
    } else if (ms >= last7dCutoff) {
      grouped.last7d.push(entry);
    } else if (ms >= last30dCutoff) {
      grouped.last30d.push(entry);
    } else {
      grouped.older.push(entry);
    }
  }

  const result: MemoryTimeBucket<T>[] = [];
  for (const meta of BUCKET_META) {
    const items = grouped[meta.id];
    if (items.length === 0) continue;
    items.sort((a, b) => normalizeTimestampMs(b.created_at) - normalizeTimestampMs(a.created_at));
    result.push({
      id: meta.id,
      label: meta.label,
      items,
    });
  }
  return result;
}
