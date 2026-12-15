// 本机模式的持久化：一份带版本号的文档，落在 NSH 的 `Storage` 上。
//
// 为什么是「一份文档」而不是一张表：`Storage` 只提供字符串键值（上限 5 MB），没有事务。
// 把日程、番茄钟、记忆、轨迹各存一个键，就会出现「改日程成功、改游标失败」这种半截状态；
// 一次写入一个键，至少保证同一份快照的内存与磁盘一致。
//
// 三条纪律：
// 1. **写入串行**：所有变更排在同一条 Promise 链上，后一次写一定能看见前一次的结果；
// 2. **读坏不炸**：解析失败的文档当作空库并保留原始字符串（`quarantine`），
//    用户还能从设置页导出它，而不是被我悄悄删掉；
// 3. **配额可降级**：`Storage` 写满时先丢轨迹、再裁消息，实在写不进去就只在内存里继续
//    （界面据此提示「本机数据未能保存」），绝不把用户刚输入的内容丢掉。
//
// 边界：不读系统时钟（`now` 由调用方传入），不依赖 NSH 运行时（`StorageLike` 可注入）。

import type {
  MessagePartDto,
  PluginViewDto,
  RunTrackPointDto,
  StandingApprovalView,
} from "../http";
import type { LocalAgendaRecord } from "./model";
import { emptyRecord, uuid } from "./model";
import { defaultTimerDoc, type LocalTimerDoc } from "./timer";
import type { LocalConnectorOverrides } from "../../lib/connectors";

/** 存储键。带 `v1`：结构变化时换键名，旧版本的数据仍然读得出来（导出用）。 */
export const LOCAL_STORE_KEY = "rein.local.v1";
/** 解析失败时把原文存这里：用户还能导出，不会因为一次升级把数据弄丢。 */
export const LOCAL_QUARANTINE_KEY = "rein.local.v1.quarantine";
/** 最多保留几条轨迹：轨迹是最大的一类数据，其余数据优先保住。 */
const MAX_TRACKS = 8;
/** 一条轨迹最多保留多少个点（约 4 小时的 1 Hz 记录）。 */
const MAX_TRACK_POINTS = 14_400;
/** 配额吃紧时最多保留的最近消息数。 */
const MAX_PRUNED_MESSAGES = 200;

export interface StorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface LocalTombstone {
  readonly item_id: string;
  readonly deleted_at: number;
  /** 还没推给服务器。 */
  readonly dirty: boolean;
}

export interface LocalMemory {
  readonly memory_id: string;
  readonly kind: string;
  readonly content: string;
  readonly source: string;
  readonly confidence: number;
  readonly created_at: number;
  /** 本机新建、服务器还不知道。 */
  readonly dirty: boolean;
}

export interface LocalTrack {
  readonly track_id: string;
  readonly points: readonly RunTrackPointDto[];
  readonly synced: boolean;
}

export interface LocalConversation {
  readonly conversation_id: string;
  readonly title: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly dirty: boolean;
}

export interface LocalMessage {
  readonly message_id: string;
  readonly conversation_id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly parts?: readonly MessagePartDto[];
  readonly state?: "streaming" | "final" | "failed" | "stopped";
  readonly run_id?: string | null;
  readonly seq: number;
  readonly created_at: number;
  readonly dirty: boolean;
}

export interface LocalNote {
  readonly id: string;
  readonly text: string;
  readonly at: number;
}

export interface StoredLocalProvider {
  readonly id: string;
  readonly name: string;
  readonly base_url: string;
  readonly api_key: string;
  readonly model_list: string;
  readonly enabled: boolean;
}

export interface LocalProvidersDoc {
  readonly providers: readonly StoredLocalProvider[];
  readonly active_model: string | null;
}

export interface LocalReflectMarker {
  readonly last_day_ms: number;
  readonly written: number;
}

export interface LocalSnapshot {
  readonly version: 1;
  /** 本机设备 id（首次启动生成；同步时作为 updated_by 的来历说明）。 */
  readonly device_id: string;
  /** 本机账号 id：连接服务器后改为服务器账号，用于区分「属于谁的本机数据」。 */
  readonly account_id: string;
  /** 单调递增序号：设置页的「游标」显示它，也让导出有稳定顺序。 */
  readonly seq: number;
  readonly agenda: readonly LocalAgendaRecord[];
  readonly tombstones: readonly LocalTombstone[];
  readonly timer: LocalTimerDoc;
  readonly memories: readonly LocalMemory[];
  readonly tracks: readonly LocalTrack[];
  readonly conversations: readonly LocalConversation[];
  readonly messages: readonly LocalMessage[];
  readonly notes: readonly LocalNote[];
  readonly providers: LocalProvidersDoc;
  readonly standing_approvals: readonly StandingApprovalView[];
  /** 用户画像：每次聊天完整注入的个人资料文本。 */
  readonly profile: string;
  readonly reflect_marker: LocalReflectMarker | null;
  /** `null` = 沿用内置默认插件视图；非空 = 用户在本机改过或装过插件后的持久化状态。 */
  readonly plugins: readonly PluginViewDto[] | null;
  /** 上次同步成功的服务器地址；换服务器时本机的服务器副本要清掉。 */
  readonly server_key: string | null;
  /** AI 连接器的本机导入/开关覆盖；`null` = 使用库默认值。 */
  readonly connectors: LocalConnectorOverrides | null;
  readonly updated_at: number;
}

export function emptySnapshot(now: number): LocalSnapshot {
  return {
    version: 1,
    device_id: `dev_local_${uuid()}`,
    account_id: "local",
    seq: 0,
    agenda: [],
    tombstones: [],
    timer: defaultTimerDoc(),
    memories: [],
    tracks: [],
    conversations: [],
    messages: [],
    notes: [],
    providers: { providers: [], active_model: null },
    standing_approvals: [],
    profile: "",
    reflect_marker: null,
    plugins: null,
    server_key: null,
    connectors: null,
    updated_at: now,
  };
}

/** 文档结构的容错解析：任何一条坏数据只丢它自己，不连带整份库。 */
export function parseSnapshot(raw: string | null, now: number): { snapshot: LocalSnapshot; corrupt: boolean } {
  if (raw === null) {
    return { snapshot: emptySnapshot(now), corrupt: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { snapshot: emptySnapshot(now), corrupt: true };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { snapshot: emptySnapshot(now), corrupt: true };
  }
  const doc = parsed as Record<string, unknown>;
  const base = emptySnapshot(now);
  const agenda = Array.isArray(doc.agenda) ? doc.agenda.filter(isAgendaRecord) : [];
  const tombstones = Array.isArray(doc.tombstones)
    ? doc.tombstones.filter(
        (entry): entry is LocalTombstone =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalTombstone).item_id === "string",
      )
    : [];
  const memories = Array.isArray(doc.memories)
    ? doc.memories.filter(
        (entry): entry is LocalMemory =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalMemory).memory_id === "string" &&
          typeof (entry as LocalMemory).content === "string",
      )
    : [];
  const tracks = Array.isArray(doc.tracks)
    ? doc.tracks.filter(
        (entry): entry is LocalTrack =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalTrack).track_id === "string" &&
          Array.isArray((entry as LocalTrack).points),
      )
    : [];
  const conversations = Array.isArray(doc.conversations)
    ? doc.conversations.filter(
        (entry): entry is LocalConversation =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalConversation).conversation_id === "string",
      )
    : [];
  const messages = Array.isArray(doc.messages)
    ? doc.messages.filter(
        (entry): entry is LocalMessage =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalMessage).message_id === "string" &&
          typeof (entry as LocalMessage).conversation_id === "string" &&
          typeof (entry as LocalMessage).text === "string",
      )
    : [];
  const notes = Array.isArray(doc.notes)
    ? doc.notes.filter(
        (entry): entry is LocalNote =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as LocalNote).id === "string" &&
          typeof (entry as LocalNote).text === "string",
      )
    : [];
  const providers = parseProvidersDoc(doc.providers);
  const standing_approvals = Array.isArray(doc.standing_approvals)
    ? doc.standing_approvals.filter(
        (entry): entry is StandingApprovalView =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as StandingApprovalView).tool === "string",
      )
    : [];
  const reflect_marker = parseReflectMarker(doc.reflect_marker);
  const profile = typeof doc.profile === "string" ? doc.profile : "";
  const connectors =
    typeof doc.connectors === "object" && doc.connectors !== null && !Array.isArray(doc.connectors)
      ? (doc.connectors as LocalConnectorOverrides)
      : null;
  const plugins = Array.isArray(doc.plugins)
    ? doc.plugins.filter(
        (entry): entry is PluginViewDto =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as PluginViewDto).id === "string" &&
          typeof (entry as PluginViewDto).states === "object" &&
          (entry as PluginViewDto).states !== null,
      )
    : null;
  return {
    corrupt: false,
    snapshot: {
      ...base,
      device_id: typeof doc.device_id === "string" && doc.device_id.length > 0 ? doc.device_id : base.device_id,
      account_id: typeof doc.account_id === "string" && doc.account_id.length > 0 ? doc.account_id : base.account_id,
      seq: typeof doc.seq === "number" && Number.isFinite(doc.seq) ? doc.seq : 0,
      agenda,
      tombstones,
      timer: isTimerDoc(doc.timer) ? doc.timer : base.timer,
      memories,
      tracks,
      conversations,
      messages,
      notes,
      providers,
      standing_approvals,
      profile,
      reflect_marker,
      plugins,
      server_key: typeof doc.server_key === "string" ? doc.server_key : null,
      connectors,
      updated_at: typeof doc.updated_at === "number" ? doc.updated_at : now,
    },
  };
}

function parseProvidersDoc(value: unknown): LocalProvidersDoc {
  if (typeof value !== "object" || value === null) {
    return { providers: [], active_model: null };
  }
  const obj = value as Record<string, unknown>;
  const providers = Array.isArray(obj.providers)
    ? obj.providers.filter(
        (entry): entry is StoredLocalProvider =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as StoredLocalProvider).id === "string" &&
          typeof (entry as StoredLocalProvider).base_url === "string",
      )
    : [];
  const active_model =
    typeof obj.active_model === "string" && obj.active_model.trim().length > 0
      ? obj.active_model.trim()
      : null;
  return { providers, active_model };
}

function parseReflectMarker(value: unknown): LocalReflectMarker | null {
  if (typeof value !== "object" || value === null) return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.last_day_ms !== "number" || !Number.isFinite(obj.last_day_ms)) return null;
  const written = typeof obj.written === "number" && Number.isFinite(obj.written) ? obj.written : 0;
  return { last_day_ms: obj.last_day_ms, written };
}

function isAgendaRecord(value: unknown): value is LocalAgendaRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as LocalAgendaRecord;
  return (
    typeof record.item_id === "string" &&
    record.item_id.length > 0 &&
    typeof record.title === "string" &&
    Number.isFinite(record.start_at_utc) &&
    Number.isFinite(record.end_at_utc)
  );
}

function isTimerDoc(value: unknown): value is LocalTimerDoc {
  if (typeof value !== "object" || value === null) return false;
  const doc = value as LocalTimerDoc;
  return (
    typeof doc.status === "string" &&
    typeof doc.mode === "string" &&
    typeof doc.config === "object" &&
    doc.config !== null &&
    Number.isFinite(doc.config.focus_ms) &&
    Number.isFinite(doc.revision)
  );
}

/** 一条空的「文档草稿」：`mutate` 的入参，返回值写回内存。 */
export type SnapshotDraft = LocalSnapshot;

/**
 * 本机文档仓库。
 *
 * 构造是同步的、加载是异步的：壳可以在第一帧就拿到实例（否则要等一次 IO 才能渲染），
 * 而所有读写方法都会先等加载完成。
 */
export class LocalStore {
  private doc: LocalSnapshot | null = null;
  private readonly loading: Promise<LocalSnapshot>;
  private queue: Promise<unknown> = Promise.resolve();
  private persistError: string | null = null;
  private corrupt = false;
  // 不用构造函数参数属性：Node 的类型剥离（strip-only）不支持那种语法，
  // 而这些模块要被 `node --test` 直接 import。
  private readonly storage: StorageLike;
  private readonly now: () => number;

  constructor(storage: StorageLike, now: () => number) {
    this.storage = storage;
    this.now = now;
    this.loading = this.load();
  }

  /** 读取过程中是否发现过坏文档（设置页据此提示，不静默）。 */
  get hadCorruption(): boolean {
    return this.corrupt;
  }

  /** 上次持久化失败的原因（`null` = 都写进去了）。 */
  get lastPersistError(): string | null {
    return this.persistError;
  }

  private async load(): Promise<LocalSnapshot> {
    let raw: string | null = null;
    try {
      raw = await this.storage.getItem(LOCAL_STORE_KEY);
    } catch (error) {
      this.persistError = `读取本机数据失败：${String(error)}`;
    }
    const { snapshot, corrupt } = parseSnapshot(raw, this.now());
    this.corrupt = corrupt;
    if (corrupt && raw !== null) {
      // 原文留档：解析失败不等于数据该消失。
      try {
        await this.storage.setItem(LOCAL_QUARANTINE_KEY, raw);
      } catch {
        // 留档失败不影响本次启动：内存里至少是空库，界面不会白屏。
      }
    }
    this.doc = snapshot;
    return snapshot;
  }

  /** 当前快照（异步：保证已加载完成）。 */
  async snapshot(): Promise<LocalSnapshot> {
    const doc = this.doc;
    if (doc !== null) return doc;
    return await this.loading;
  }

  /**
   * 串行地改一次文档并持久化。
   *
   * `mutator` 收到的是**当前**快照，返回新快照（或原地返回同一个引用表示没有变化）。
   */
  async mutate(mutator: (draft: SnapshotDraft) => SnapshotDraft): Promise<LocalSnapshot> {
    const run = this.queue.then(async () => {
      const current = await this.snapshot();
      const next = mutator(current);
      this.doc = next;
      await this.persist(next);
      return next;
    });
    // 队列本身不能因为一次失败而卡死：失败只记录，下一次写仍然继续。
    this.queue = run.catch(() => undefined);
    return await run;
  }

  private async persist(doc: LocalSnapshot): Promise<void> {
    try {
      await this.storage.setItem(LOCAL_STORE_KEY, JSON.stringify(doc));
      this.persistError = null;
      return;
    } catch (error) {
      // 配额不够：先丢最没价值的那一类（轨迹），再试一次。
      this.persistError = `本机数据未能保存：${String(error)}`;
    }
    try {
      const pruned: LocalSnapshot = { ...doc, tracks: [] };
      this.doc = pruned;
      await this.storage.setItem(LOCAL_STORE_KEY, JSON.stringify(pruned));
      this.persistError = "本机空间不足：已清空本机轨迹缓存，日程与计时已保存";
      return;
    } catch (error) {
      this.persistError = `本机数据未能保存：${String(error)}`;
    }
    try {
      const pruned: LocalSnapshot = {
        ...doc,
        tracks: [],
        messages:
          doc.messages.length > MAX_PRUNED_MESSAGES
            ? doc.messages.slice(-MAX_PRUNED_MESSAGES)
            : doc.messages,
      };
      this.doc = pruned;
      await this.storage.setItem(LOCAL_STORE_KEY, JSON.stringify(pruned));
      this.persistError = "本机空间不足：已裁减旧对话与轨迹缓存，日程与核心数据已保存";
    } catch (error) {
      this.persistError = `本机数据未能保存（空间不足或被系统拒绝）：${String(error)}`;
    }
  }

  /** 换成「属于这个服务器」的本机库（首次连上某台服务器时用）。 */
  async adoptServer(serverKey: string, accountId: string): Promise<LocalSnapshot> {
    const current = await this.snapshot();
    if (current.server_key === serverKey) return current;
    return await this.mutate((draft) => ({
      ...draft,
      server_key: serverKey,
      account_id: accountId,
      seq: draft.seq + 1,
      updated_at: this.now(),
    }));
  }

  /** 擦除本机全部数据（销户 / 重置）。 */
  async wipe(): Promise<void> {
    this.doc = emptySnapshot(this.now());
    try {
      await this.storage.removeItem(LOCAL_STORE_KEY);
      await this.storage.removeItem(LOCAL_QUARANTINE_KEY);
    } catch (error) {
      this.persistError = `清空本机数据失败：${String(error)}`;
    }
  }
}

/* ───────────────────── 与文档无关的纯工具 ───────────────────── */

/** 新建一条本机日程记录的草稿（存储层用，保持「新建」只有一处默认值）。 */
export function blankRecord(input: {
  readonly itemId: string;
  readonly startAtMs: number;
  readonly endAtMs: number;
  readonly now: number;
  readonly opId: string;
}): LocalAgendaRecord {
  return emptyRecord({
    item_id: input.itemId,
    start_at_utc: input.startAtMs,
    end_at_utc: input.endAtMs,
    now: input.now,
    opId: input.opId,
  });
}

/** 轨迹裁剪：只留最近 `MAX_TRACKS` 条、每条前 `MAX_TRACK_POINTS` 个点。 */
export function pruneTracks(tracks: readonly LocalTrack[]): LocalTrack[] {
  return tracks
    .slice(-MAX_TRACKS)
    .map((track) => ({
      ...track,
      points: track.points.length > MAX_TRACK_POINTS ? track.points.slice(-MAX_TRACK_POINTS) : track.points,
    }));
}
