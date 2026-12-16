// 本机 ↔ 服务器的增量同步。
//
// 什么时候跑：用户连上（或切换）服务器、以及每次「连接成功」之后。规则只有两条：
//
// 1. **先推后拉**：本机未推送的改动先按 `sync_op_id`（幂等键）推到服务器，
//    再拉服务器的当前快照。顺序反了的话，刚从服务器拉回来的同一条会被本机的旧版本
//    覆盖，用户会看到「刚同步就丢了一条」。
// 2. **本机优先，除非它已经推过**：本机 `dirty` 的记录在合并时不被服务器覆盖；
//    已经推过的记录以服务器为准（那里还有别的设备改过的可能）。
//
// 明确不做的事（写在这里，避免以后有人以为「同步」等于「多端一致」）：
// - 不合并两边的「同一条日程的不同修改」：没有 revision 冲突解决，只有「谁 dirty 谁赢」；
// - 不推送单次实例的例外（只发生在重复系列的某一天）、也不推送本机的计时状态：
//   服务器的番茄钟由它自己的命令流负责，两边同时跑会产生两份「今日专注」；
// - 不推送对话：AI 由服务器生成，本机没有可推的对话内容。
//
// 这些限制都朝着同一个方向：**连接服务器之后，日程与专注记录是打通的；AI 与跨设备
// 协同从服务器来**。不制造「看起来同步了、其实两边各有一半」的假象。

import type { AgendaItemDto, AgendaItemInput, AgendaSnapshot } from "./http";
import type { RunTrackPointDto } from "./http";
import type { HostApi } from "./api";
import { fromDto, toAgendaInput, uuid } from "./local/model";
import { pruneTracks, type LocalSnapshot, type LocalStore } from "./local/store";

/** 同步只需要服务器的这几个能力：接口收窄，单测可以用一个假服务器顶上。 */
export interface SyncServerPort {
  saveAgendaItem(input: AgendaItemInput, idempotencyKey?: string): Promise<{ item_id: string }>;
  deleteAgendaItem(itemId: string): Promise<void>;
  listAgenda(from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot>;
  createMemory(content: string): Promise<{ memory_id: string }>;
  listMemories(): Promise<{ memories: readonly { memory_id: string; content: string }[] }>;
  uploadRunTrack(
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }>;
}

export interface SyncReport {
  /** 推到服务器的日程写（含新建与修改）。 */
  readonly pushed: number;
  /** 推到服务器的删除。 */
  readonly deleted: number;
  /** 从服务器新导入的条目。 */
  readonly imported: number;
  /** 用服务器版本覆盖的本机条目。 */
  readonly updated: number;
  /** 服务器上已经不存在、因此从本机移除的条目。 */
  readonly removed: number;
  readonly memoriesPushed: number;
  readonly tracksPushed: number;
  /** 前三类失败的可读原因（最多 5 条）。 */
  readonly errors: readonly string[];
  /** 本次同步是否完整跑完（中途失败时仍会推/拉已完成的部分）。 */
  readonly complete: boolean;
}

const EMPTY_REPORT: SyncReport = {
  pushed: 0,
  deleted: 0,
  imported: 0,
  updated: 0,
  removed: 0,
  memoriesPushed: 0,
  tracksPushed: 0,
  errors: [],
  complete: true,
};

/** 拉取服务器日程时的分页上限：防御服务端 `has_more` 永远为真的坏实现。 */
const MAX_PAGES = 100;
/**
 * 全量拉取时每页请求多少条：与服务端 `MAX_AGENDA_READ_LIMIT`（500）对齐。
 * 服务端默认每页 200；不显式传的话，500 条的库要翻 3 页、1000 条要翻 5 页，
 * 每页都会重新读一遍服务端快照（投影/折叠 + 排序），弱网下还多 1-2 个 RTT。
 */
const AGENDA_PULL_LIMIT = 500;

/**
 * 拉全部服务器日程。
 *
 * 一页一页读，直到 `has_more === false`：只读第一页会让较早的日期在界面上永远看不到
 * （服务端默认每页 200 条）。
 */
export async function pullServerAgenda(server: SyncServerPort): Promise<AgendaItemDto[]> {
  const all: AgendaItemDto[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // 第一页不带 `limit` 参数（保持 URL 形状与旧服务端 / 测试桩兼容）：
    // 服务端默认页 200 条；只有确实还有下一页时才把后续页放大到 500 条，
    // 500 条的库仍然只要 2 个往返，1000+ 条的库页数减半。
    const snapshot = await server.listAgenda(
      undefined,
      undefined,
      offset,
      offset > 0 ? AGENDA_PULL_LIMIT : undefined,
    );
    all.push(...snapshot.items);
    if (!snapshot.has_more || snapshot.items.length === 0) break;
    offset += snapshot.items.length;
  }
  return all;
}

export interface MergeResult {
  readonly draft: LocalSnapshot;
  readonly imported: number;
  readonly updated: number;
  readonly removed: number;
}

/**
 * 把服务器快照合并进本机文档。
 *
 * 「同一条」的判定顺序（三条都必须，否则会出现重复条目）：
 * 1. `item_id` 相同 → 同一条；
 * 2. `source_entity_id` 相同 → 同一条（服务器给自己的投影键生成新 id，专注记录就是这样）；
 * 3. 服务器条目属于「本机自己推上去的系列」→ 不导入（本机用系列模板展开，导进来会翻倍）。
 *
 * 服务器上已经没有、但本机标着「来自服务器」且没有本地改动的条目会被移除：
 * 那是在别的设备上删掉的，留在本机就成了幽灵。
 */
export function mergeServerItems(input: {
  readonly draft: LocalSnapshot;
  readonly serverItems: readonly AgendaItemDto[];
  readonly now: number;
}): MergeResult {
  const { draft, serverItems, now } = input;
  const byId = new Map(draft.agenda.map((record) => [record.item_id, record] as const));
  const byEntity = new Map<string, string>();
  for (const record of draft.agenda) {
    if (record.source_entity_id !== null && record.source_entity_id.length > 0) {
      byEntity.set(record.source_entity_id, record.item_id);
    }
  }
  const ownSeries = new Set<string>();
  for (const record of draft.agenda) {
    if (record.series_id !== null && (record.origin === "local" || record.dirty)) {
      ownSeries.add(record.series_id);
    }
  }

  const next = new Map(byId);
  const seen = new Set<string>();
  let imported = 0;
  let updated = 0;

  for (const dto of serverItems) {
    const entity = dto.source_entity_id ?? "";
    const entityOwner = entity.length > 0 ? byEntity.get(entity) : undefined;
    const knownId = byId.has(dto.item_id) ? dto.item_id : entityOwner;
    if (knownId !== undefined) {
      seen.add(knownId);
      const local = byId.get(knownId);
      if (local === undefined) continue;
      // 本机还有没推上去的改动：保留本机那一份，下一轮先推再拉。
      if (local.dirty) continue;
      if (local.item_id === dto.item_id) {
        next.set(local.item_id, { ...fromDto(dto, now), exceptions: local.exceptions });
        updated += 1;
      } else {
        // 服务器用了另一个 id（投影键相同）：本机记录改为认服务器那个 id，
        // 否则下一次写还会被当成新条目推上去。
        const rec = fromDto(dto, now);
        next.set(rec.item_id, { ...rec, exceptions: {} });
        if (local.item_id !== rec.item_id) next.delete(local.item_id);
        updated += 1;
      }
      continue;
    }
    if (dto.series_id !== null && dto.series_id !== undefined && ownSeries.has(dto.series_id)) {
      // 自己推上去的系列：本机用模板展开，不该把服务器展开出来的 instance 也导进来。
      continue;
    }
    // 别人建的重复系列：服务器给的是「已经展开的实例」，导入时按单条处理，
    // 否则每个实例都会再展开成一份新的系列（条目数量指数级增长）。
    const base = fromDto(dto, now);
    const record =
      base.series_id === null
        ? base
        : { ...base, recurrence: null, series_id: null };
    next.set(record.item_id, record);
    imported += 1;
  }

  let removed = 0;
  for (const record of draft.agenda) {
    if (record.origin !== "server" || record.dirty) continue;
    if (seen.has(record.item_id)) continue;
    if (next.delete(record.item_id)) removed += 1;
  }

  return {
    draft: { ...draft, agenda: [...next.values()] },
    imported,
    updated,
    removed,
  };
}

/**
 * 有限并发的批处理：推送互不依赖的条目时跑满几个并发，而不是一条一条等 RTT。
 *
 * 顺序无关紧要（每条带自己的幂等键，失败也各自 catch），并发上限避免把弱网/服务端
 * 打满；保持 `concurrency` 个 worker 从同一个游标取任务。
 */
async function runLimited<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let next = 0;
  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  });
  await Promise.all(workers);
}

/** 同步推送的并发上限：4 条同时推，弱网下也不用把一条条 RTT 相加。 */
const SYNC_PUSH_CONCURRENCY = 4;

/**
 * 执行一次完整同步。
 *
 * 失败是**分段**的：某一条日程推不上去（例如服务端拒绝了它的字段），其余条目仍然继续；
 * 报告里带上原因，界面据此提示「N 条未能同步」，而不是把整次同步判死。
 */
export async function syncWithServer(options: {
  readonly store: LocalStore;
  readonly server: SyncServerPort;
  readonly serverKey: string;
  readonly accountId: string | null;
  readonly now: () => number;
}): Promise<SyncReport> {
  const { store, server, serverKey, accountId, now } = options;
  const errors: string[] = [];
  let pushed = 0;
  let deleted = 0;
  let memoriesPushed = 0;
  let tracksPushed = 0;
  let complete = true;

  const note = (text: string): void => {
    if (errors.length < 5) errors.push(text);
  };

  // 0) 认领这台服务器：换服务器时清掉上一个服务器的副本（本机自己的改动保留）。
  const before = await store.snapshot();
  const switched = before.server_key !== null && before.server_key !== serverKey;
  await store.adoptServer(serverKey, accountId ?? "local");
  const snapshotBefore: LocalSnapshot = switched
    ? await store.mutate((draft) => ({
        ...draft,
        agenda: draft.agenda.filter((record) => record.origin !== "server"),
        tombstones: [],
        tracks: draft.tracks.filter((track) => !track.synced),
        updated_at: now(),
      }))
    : await store.snapshot();

  // 1) 推本机日程改动（幂等键来自记录本身，重推不会产生第二条）。
  //
  // 只在这一阶段结束时整库落盘一次：原来每成功一条就 `store.mutate` 一次，而
  // `LocalStore` 每次 mutate 都会把整份本机文档 `JSON.stringify` 再写进 Storage
  // （NSH 的原生存储还会重写整个 storage.json 并 fsync）。启动同步几十条本机改动
  // 时这就是几十次整库写，是「打开后卡住几十秒」的一大来源。推送本身是幂等的
  // （sync_op_id），所以延迟到阶段末统一清 dirty 不会造成重复数据。
  const pushedAgendaIds = new Set<string>();
  // 原来逐条 await：待同步 N 条就是 N 个串行 RTT（首次从本机模式切到服务器时最明显）。
  await runLimited(
    snapshotBefore.agenda.filter((record) => record.dirty),
    SYNC_PUSH_CONCURRENCY,
    async (record) => {
      try {
        await server.saveAgendaItem(
          toAgendaInput(record),
          record.sync_op_id.length > 0 ? record.sync_op_id : `op_${uuid()}`,
        );
        pushedAgendaIds.add(record.item_id);
        pushed += 1;
      } catch (error) {
        note(`日程「${record.title}」未能同步：${String(error)}`);
      }
    },
  );
  if (pushedAgendaIds.size > 0) {
    await store.mutate((draft) => ({
      ...draft,
      agenda: draft.agenda.map((item) =>
        pushedAgendaIds.has(item.item_id)
          ? { ...item, dirty: false, origin: "local" as const }
          : item,
      ),
    }));
  }

  // 2) 推删除（同样在阶段末一次性从本机墓碑里清掉已成功的那些）。
  const deletedIds = new Set<string>();
  await runLimited(
    snapshotBefore.tombstones.filter((stone) => stone.dirty),
    SYNC_PUSH_CONCURRENCY,
    async (stone) => {
      try {
        await server.deleteAgendaItem(stone.item_id);
        deletedIds.add(stone.item_id);
        deleted += 1;
      } catch (error) {
        note(`删除「${stone.item_id}」未能同步：${String(error)}`);
      }
    },
  );
  if (deletedIds.size > 0) {
    await store.mutate((draft) => ({
      ...draft,
      tombstones: draft.tombstones.filter((item) => !deletedIds.has(item.item_id)),
    }));
  }

  // 3) 推本机记忆，并把服务器上的记忆拉回本机副本（按内容去重，确保离线也能读到）。
  // 整段只落盘一次：推送成功的、本来服务器就有的、从服务器新导入的合并成一次 mutate。
  try {
    const remote = await server.listMemories();
    const known = new Set(remote.memories.map((memory) => memory.content));
    const cleanMemoryIds = new Set<string>();
    const toPush = [];
    for (const memory of snapshotBefore.memories) {
      if (!memory.dirty) continue;
      if (known.has(memory.content)) {
        cleanMemoryIds.add(memory.memory_id);
        continue;
      }
      toPush.push(memory);
    }
    await runLimited(toPush, SYNC_PUSH_CONCURRENCY, async (memory) => {
      try {
        await server.createMemory(memory.content);
        cleanMemoryIds.add(memory.memory_id);
        memoriesPushed += 1;
      } catch (error) {
        note(`记忆未能同步：${String(error)}`);
      }
    });
    if (cleanMemoryIds.size > 0 || remote.memories.length > 0) {
      await store.mutate((draft) => {
        let memories = draft.memories.map((item) =>
          cleanMemoryIds.has(item.memory_id) ? { ...item, dirty: false } : item,
        );
        const localContents = new Set(memories.map((m) => m.content));
        const incoming = remote.memories
          .filter((m) => !localContents.has(m.content))
          .map((m) => ({
            memory_id: m.memory_id,
            kind: "fact",
            content: m.content,
            source: "imported" as const,
            confidence: 0.9,
            created_at: now(),
            dirty: false,
          }));
        if (incoming.length === 0) {
          if (cleanMemoryIds.size === 0) return draft;
          return { ...draft, memories, updated_at: now() };
        }
        memories = [...memories, ...incoming];
        return { ...draft, memories, updated_at: now() };
      });
    }
  } catch (error) {
    note(`读取服务器记忆失败：${String(error)}`);
  }

  // 4) 推轨迹（阶段末一次性标记已同步并裁剪）。
  const syncedTrackIds = new Set<string>();
  await runLimited(
    snapshotBefore.tracks.filter((track) => !track.synced),
    SYNC_PUSH_CONCURRENCY,
    async (track) => {
      try {
        await server.uploadRunTrack(track.track_id, track.points);
        syncedTrackIds.add(track.track_id);
        tracksPushed += 1;
      } catch (error) {
        note(`跑步轨迹未能同步：${String(error)}`);
      }
    },
  );
  if (syncedTrackIds.size > 0) {
    await store.mutate((draft) => ({
      ...draft,
      tracks: pruneTracks(
        draft.tracks.map((item) =>
          syncedTrackIds.has(item.track_id) ? { ...item, synced: true } : item,
        ),
      ),
    }));
  }

  // 5) 拉服务器快照并合并。
  let imported = 0;
  let updated = 0;
  let removed = 0;
  try {
    const serverItems = await pullServerAgenda(server);
    const result = await store.mutate((draft) => {
      const merged = mergeServerItems({ draft, serverItems, now: now() });
      imported = merged.imported;
      updated = merged.updated;
      removed = merged.removed;
      // 没有导入 / 覆盖 / 移除就没有变化：别为一次空合并整库落盘。
      if (merged.imported === 0 && merged.updated === 0 && merged.removed === 0) return draft;
      return { ...merged.draft, updated_at: now() };
    });
    void result;
  } catch (error) {
    complete = false;
    note(`拉取服务器日程失败（本机数据仍然可用）：${String(error)}`);
  }

  return {
    ...EMPTY_REPORT,
    pushed,
    deleted,
    imported,
    updated,
    removed,
    memoriesPushed,
    tracksPushed,
    errors,
    complete,
  };
}

/**
 * 一条「有 N 条本机改动还没同步」的摘要（界面横幅用）。
 *
 * `pendingTracks`：轨迹拆到 sidecar 后，核心快照里 `tracks` 暂为空；调用方可传
 * `LocalStore.knownPendingTracks()` 的轻量提示，避免为计数解析整份轨迹。
 */
export function pendingSummary(
  snapshot: LocalSnapshot,
  pendingTracks?: number,
): string | null {
  const dirty =
    snapshot.agenda.filter((record) => record.dirty).length +
    snapshot.tombstones.filter((stone) => stone.dirty).length +
    snapshot.memories.filter((memory) => memory.dirty).length +
    (pendingTracks ?? snapshot.tracks.filter((track) => !track.synced).length);
  return dirty === 0 ? null : `本机还有 ${dirty} 条改动未同步`;
}

/** 本机后端是否实现了同步所需的全部能力（类型层面的守卫，避免误传别的端口）。 */
export function asSyncPort(api: HostApi): SyncServerPort {
  return api;
}
