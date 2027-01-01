// 本机模式的 Host API：没有任何服务器时的完整本地权威实现。
//
// 定位：`HostApi` 的本地实现（另一个是 `../http.ts`）。客户端全部业务调用都走这一层，
// 无论是否连接服务器、是否离线，日程、番茄钟、训练建议与热力图、跑步轨迹、AI 对话与
// 模型配置/记忆/每日 Reflect、插件安装与权限配置、数据导出与清理都可在本机完整使用。
//
// 设计原则：
// - **本地优先，同步可选**：每条本地写入都持久化到 `LocalStore`（带 `dirty` 与幂等键），
//   登录/连接服务器后由 `../sync.ts` 作为附加能力进行同步；
// - **导出完整且脱敏**：`exportAccount()` 导出本机全部业务数据（NDJSON），绝不泄露
//   模型服务商明文 API Key。
//
// 边界：只负责本机副本读写与本地能力执行；服务器同步策略在 `../sync.ts`，容错降级在 `../resilient.ts`。

import {
  HostApiError,
  type AgendaItemDto,
  type AgendaItemInput,
  type AgendaSnapshot,
  type AgendaWriteResult,
  type ConnectorView,
  type ConnectorsResponse,
  type ConversationList,
  type DeviceList,
  type DeviceRevokeResult,
  type HostApiTestResponseDto,
  type InstallPluginRequestDto,
  type MemoriesResponse,
  type PatchPluginRequestDto,
  type PluginListResponseDto,
  type PluginViewDto,
  type ProfileResponse,
  type RunTrackPointDto,
  type StandingApprovalsResponse,
  type TimerConfigDto,
  type TimerPlanDto,
  type TimerSnapshot,
  type TimerWriteResult,
} from "../http";
import type { ApiInput, ApiResult, HostApi } from "../api";
import {
  applyLocalPluginPatch,
  defaultManagedPlugins,
  installLocalPlugin,
  sanitizeManagedPlugin,
} from "../../lib/plugins";
import { LocalAiEngine, maskApiKey } from "./ai.ts";
import { applyLocalConnectorPatch, resolveLocalConnectors } from "../../lib/connectors";
import {
  LOCAL_AGENDA_PAGE_SIZE,
  applyAgendaDelete,
  applyAgendaInput,
  expandRecord,
  listAgendaPage,
  stableUuid,
  uuid,
  type LocalAgendaRecord,
} from "./model";
import { pruneTracks, type LocalSnapshot, type LocalStore } from "./store";
import {
  applyTimerCommand,
  focusEntityId,
  focusTitle,
  parsePlanQuery,
  planPreview,
  snapshotOf,
  startPlan,
  writeResultOf,
  type LocalTimerDoc,
} from "./timer";
import { computeLocalAdvice, computeLocalWorkoutScore } from "./training";

/** 本地日期键（缓存按天失效用；不分隔时区字符串，只做相等比较）。 */
function localDayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** 本机模式不支持某项纯远端能力时的统一错误（如撤销远程设备）。 */
export function localModeError(feature: string): HostApiError {
  return new HostApiError(
    "LOCAL_MODE",
    0,
    `${feature}仅在连接服务器后可用：请到「设置 → 服务器连接」连上本机或自托管服务后使用`,
  );
}

/** 本机后端的地址标识：没有可探测的远端地址，所以是空串。 */
export const LOCAL_BASE_URL = "";

/** 合并已保存的插件状态与内置默认目录（防止版本升级新增内置插件时被旧快照遗漏）。 */
function resolveLocalPlugins(snapshot: LocalSnapshot): PluginViewDto[] {
  const defaults = defaultManagedPlugins();
  if (snapshot.plugins === null) {
    return [...defaults];
  }
  const byId = new Map<string, PluginViewDto>();
  for (const raw of snapshot.plugins) {
    // 本机快照可能来自旧版本或被手改过：先清洗再合并，缺字段的坏条目不能进入视图层。
    const plugin = sanitizeManagedPlugin(raw);
    if (plugin !== null) {
      byId.set(plugin.id, plugin);
    }
  }
  const merged: PluginViewDto[] = [];
  for (const builtin of defaults) {
    merged.push(byId.get(builtin.id) ?? builtin);
    byId.delete(builtin.id);
  }
  for (const custom of byId.values()) {
    merged.push(custom);
  }
  return merged;
}

/**
 * 本机 Host API。
 *
 * 所有方法都是异步的（与 HTTP 版同形），所有业务数据落在 `LocalStore`，
 * 离线即可完整使用全部客户端功能。
 */
export class LocalHostApi implements HostApi {
  // 不用参数属性，保持能被 `node --test` 直接 import。
  private readonly store: LocalStore;
  private readonly nowMs: () => number;
  private readonly ai: LocalAiEngine;
  /**
   * 默认（无 from/to）列表的分页缓存。
   *
   * 启动时 `fetchAllAgendaRows` 逐个 offset 翻页；原来每页都把全部记录重新展开、全量
   * 排序、重新映射 DTO。缓存「排好序的全量 DTO」后翻页只是 slice，设置页读游标等
   * 后续调用也复用同一份。失效条件：记录数组引用（任何写入都会换新数组）或跨天
   * （默认窗口以 now 为锚）。
   */
  private agendaListCache: {
    readonly records: readonly LocalAgendaRecord[];
    readonly dayKey: string;
    readonly items: readonly AgendaItemDto[];
  } | null = null;

  constructor(
    store: LocalStore,
    nowMs: () => number = Date.now,
    fetchFn?: typeof fetch,
  ) {
    this.store = store;
    this.nowMs = nowMs;
    this.ai = new LocalAiEngine(store, nowMs, fetchFn);
  }

  get baseUrlValue(): string {
    return LOCAL_BASE_URL;
  }

  get boundAccountId(): string | null {
    return "local";
  }

  get boundDeviceId(): string | null {
    return "local";
  }

  /* ───────────────────── 日程 ───────────────────── */

  async listAgenda(
    from?: number,
    to?: number,
    offset?: number,
    limit?: number,
  ): Promise<AgendaSnapshot> {
    const snapshot = await this.store.coreSnapshot();
    const now = this.nowMs();
    const offsetN = Math.max(0, Math.trunc(offset ?? 0));
    const requested =
      limit !== undefined && Number.isFinite(limit) && limit > 0
        ? Math.floor(limit)
        : LOCAL_AGENDA_PAGE_SIZE;
    if (from === undefined && to === undefined) {
      const dayKey = localDayKey(now);
      if (
        this.agendaListCache === null ||
        this.agendaListCache.records !== snapshot.agenda ||
        this.agendaListCache.dayKey !== dayKey
      ) {
        const full = listAgendaPage(snapshot.agenda, {
          now,
          offset: 0,
          limit: Number.MAX_SAFE_INTEGER,
          cursor: snapshot.seq,
        });
        this.agendaListCache = { records: snapshot.agenda, dayKey, items: full.items };
      }
      const all = this.agendaListCache.items;
      const page = all.slice(offsetN, offsetN + requested);
      return { items: page, cursor: snapshot.seq, has_more: offsetN + page.length < all.length };
    }
    return listAgendaPage(snapshot.agenda, {
      from,
      to,
      offset,
      limit,
      now,
      cursor: snapshot.seq,
    });
  }

  async saveAgendaItem(
    input: AgendaItemInput,
    idempotencyKey?: string,
  ): Promise<AgendaWriteResult> {
    const now = this.nowMs();
    const opId = idempotencyKey ?? `op_${uuid()}`;
    let itemId = input.item_id ?? "";
    let revision = 0;
    let seq = 0;
    await this.store.mutate((draft) => {
      const result = applyAgendaInput(draft.agenda, input, { now, opId });
      itemId = result.itemId;
      revision = result.revision;
      seq = draft.seq + 1;
      return {
        ...draft,
        agenda: result.records,
        // 上一条同 id 的墓碑作废：用户重新建了同一条日程，同步时不能再把它删掉。
        tombstones: draft.tombstones.filter((stone) => stone.item_id !== result.itemId),
        seq,
        updated_at: now,
      };
    });
    return { item_id: itemId, revision, seq };
  }

  async deleteAgendaItem(itemId: string): Promise<void> {
    const now = this.nowMs();
    const opId = `op_${uuid()}`;
    await this.store.mutate((draft) => {
      const result = applyAgendaDelete(draft.agenda, itemId, { now, opId });
      const tombstones =
        result.scope === "series"
          ? [
              ...draft.tombstones.filter((stone) => stone.item_id !== result.baseId),
              { item_id: result.baseId, deleted_at: now, dirty: true },
            ]
          : draft.tombstones;
      return {
        ...draft,
        agenda: result.records,
        tombstones,
        seq: draft.seq + 1,
        updated_at: now,
      };
    });
  }

  /* ───────────────────── 番茄钟 ───────────────────── */

  async getTimer(): Promise<TimerSnapshot> {
    const snapshot = await this.store.coreSnapshot();
    return snapshotOf(snapshot.timer, this.nowMs());
  }

  async getTimerPlan(query: string): Promise<TimerPlanDto> {
    const snapshot = await this.store.coreSnapshot();
    const now = this.nowMs();
    const parsed = parsePlanQuery(query);
    // 智能排程只读前后一天：三天后的一节课不该被当成「下一个安排」。
    const busy = snapshot.agenda.flatMap((record) =>
      expandRecord(record, now - 86_400_000, now + 86_400_000)
        .filter((occurrence) => occurrence.override?.status !== "cancelled")
        .map((occurrence) => ({
          item_id: occurrence.id,
          title: occurrence.override?.title ?? record.title,
          start_at_ms: occurrence.start_at_utc,
          end_at_ms: occurrence.end_at_utc,
        })),
    );
    return planPreview({
      now,
      query: parsed,
      config: snapshot.timer.config,
      cyclesDone: snapshot.timer.cycle_index,
      busy,
    });
  }

  async sendTimerCommand(
    command: string,
    config?: TimerConfigDto,
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> {
    return await this.applyTimer(
      (timer) => applyTimerCommand(timer, command, this.nowMs(), config),
      idempotencyKey,
    );
  }

  async startTimerPlan(
    rounds: readonly import("../http").TimerPlanRoundDto[],
  ): Promise<TimerWriteResult> {
    return await this.applyTimer((timer) => startPlan(timer, rounds, this.nowMs()));
  }

  async startTimerCountUp(): Promise<TimerWriteResult> {
    return await this.applyTimer((timer) =>
      applyTimerCommand(timer, "start_count_up", this.nowMs()),
    );
  }

  /** 应用一次计时命令；阶段结束时顺手写一条 `rein.focus` 日程（与服务端口径一致）。 */
  private async applyTimer(
    apply: (timer: LocalTimerDoc) => {
      doc: LocalTimerDoc;
      segment: import("./timer").FinishedFocusSegment | null;
    },
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> {
    const now = this.nowMs();
    let result: TimerWriteResult = {
      revision: 0,
      status: "idle",
      ends_at_server_ms: null,
      remaining_ms: null,
      seq: 0,
    };
    await this.store.mutate((draft) => {
      const outcome = apply(draft.timer);
      let agenda = draft.agenda;
      let seq = draft.seq + 1;
      const segment = outcome.segment;
      if (segment !== null) {
        const focusInput: AgendaItemInput = {
          // 同一次专注永远得到同一个 id：重复推送/重复点击不会变成两条记录。
          // id 必须是服务器形状（UUID），否则连上服务器时推不上去。
          item_id: stableUuid(segment.started_at_ms),
          title: focusTitle(segment),
          start_at_utc: segment.started_at_ms,
          end_at_utc: segment.ended_at_ms,
          status: "confirmed",
          priority: "normal",
          source_plugin: "rein.focus",
          source_entity_id: focusEntityId(segment.started_at_ms),
          note: null,
          action_route: null,
        };
        const applied = applyAgendaInput(agenda, focusInput, {
          now,
          opId: idempotencyKey ?? `op_${stableUuid(segment.started_at_ms)}`,
        });
        agenda = applied.records;
        seq += 1;
      }
      result = writeResultOf(outcome.doc, now);
      return {
        ...draft,
        timer: outcome.doc,
        agenda,
        seq,
        updated_at: now,
      };
    });
    return result;
  }

  /* ───────────────────── 对话与 AI：本机完整可用 ───────────────────── */

  async listConversations(limit = 200): Promise<ConversationList> {
    return await this.ai.listConversations(limit);
  }

  async searchMessages(
    query: string,
    options?: { conversationId?: string; limit?: number },
  ): Promise<ApiResult<"searchMessages">> {
    return await this.ai.searchMessages(query, options);
  }

  async createConversation(title?: string): Promise<string> {
    return await this.ai.createConversation(title);
  }

  async listMessages(
    conversationId: string,
    afterSeq: number,
    limit = 200,
  ): Promise<ApiResult<"listMessages">> {
    return await this.ai.listMessages(conversationId, afterSeq, limit);
  }

  async createRun(conversationId: string, prompt: string): Promise<ApiResult<"createRun">> {
    return await this.ai.createRun(conversationId, prompt);
  }

  async getRun(runId: string, afterSeq = 0): Promise<ApiResult<"getRun">> {
    return await this.ai.getRun(runId, afterSeq);
  }

  hasLocalRun(runId: string): boolean {
    return this.ai.hasRun(runId);
  }

  async cancelRun(runId: string): Promise<void> {
    await this.ai.cancelRun(runId);
  }

  async steerRun(runId: string, text: string): Promise<{ queued: number }> {
    return await this.ai.steerRun(runId, text);
  }

  async listApprovals(runId: string): Promise<ApiResult<"listApprovals">> {
    return await this.ai.listApprovals(runId);
  }

  async decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    await this.ai.decideApproval(runId, requestId, decision);
  }

  /* ───────────────────── 训练重量建议与热力图：本机纯计算 ───────────────────── */

  async requestAdvice(input: ApiInput<"requestAdvice">): Promise<ApiResult<"requestAdvice">> {
    return computeLocalAdvice(input, this.nowMs());
  }

  /* ───────────────────── 记忆与每日 Reflect：本机可用 ───────────────────── */

  async listMemories(): Promise<MemoriesResponse> {
    const snapshot = await this.store.coreSnapshot();
    return {
      memories: snapshot.memories.map((memory) => ({
        memory_id: memory.memory_id,
        kind: memory.kind,
        content: memory.content,
        source: memory.source,
        confidence: memory.confidence,
        created_at: memory.created_at,
      })),
      config_path: "本机存储（rein.local.v1）",
      corrupt_lines: 0,
    };
  }

  async createMemory(content: string): Promise<{ memory_id: string }> {
    const now = this.nowMs();
    const memoryId = `mem_${uuid()}`;
    await this.store.mutate((draft) => ({
      ...draft,
      memories: [
        ...draft.memories,
        {
          memory_id: memoryId,
          kind: "fact",
          content,
          source: "user_explicit",
          confidence: 1,
          created_at: now,
          dirty: true,
        },
      ],
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return { memory_id: memoryId };
  }

  async deleteMemory(memoryId: string): Promise<void> {
    const now = this.nowMs();
    await this.store.mutate((draft) => ({
      ...draft,
      memories: draft.memories.filter((memory) => memory.memory_id !== memoryId),
      seq: draft.seq + 1,
      updated_at: now,
    }));
  }

  async searchMemories(
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<ApiResult<"searchMemories">> {
    return await this.ai.searchMemories(query, options);
  }

  async getMemoryEmbeddingStatus(): Promise<ApiResult<"getMemoryEmbeddingStatus">> {
    return await this.ai.getMemoryEmbeddingStatus();
  }

  async saveMemoryEmbeddingConfig(
    input: ApiInput<"saveMemoryEmbeddingConfig">,
  ): Promise<ApiResult<"saveMemoryEmbeddingConfig">> {
    return await this.ai.saveMemoryEmbeddingConfig(input);
  }

  async loadLocalMemoryEmbedding(): Promise<ApiResult<"loadLocalMemoryEmbedding">> {
    return await this.ai.loadLocalMemoryEmbedding();
  }

  async importLocalMemoryEmbedding(
    path: string,
  ): Promise<ApiResult<"importLocalMemoryEmbedding">> {
    return await this.ai.importLocalMemoryEmbedding(path);
  }

  async testMemoryEmbedding(
    input: ApiInput<"testMemoryEmbedding">,
  ): Promise<ApiResult<"testMemoryEmbedding">> {
    return await this.ai.testMemoryEmbedding(input);
  }

  async rebuildMemoryEmbeddings(): Promise<ApiResult<"rebuildMemoryEmbeddings">> {
    return await this.ai.rebuildMemoryEmbeddings();
  }

  async getProfile(): Promise<ProfileResponse> {
    const snapshot = await this.store.coreSnapshot();
    return {
      profile: snapshot.profile,
      config_path: "本机存储（rein.local.v1）",
      updated_at_ms: snapshot.updated_at,
    };
  }

  async saveProfile(profile: string): Promise<ProfileResponse> {
    const now = this.nowMs();
    await this.store.mutate((draft) => ({
      ...draft,
      profile: profile.trimEnd(),
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return {
      profile: profile.trimEnd(),
      config_path: "本机存储（rein.local.v1）",
      updated_at_ms: now,
    };
  }

  async runReflect(force = false): Promise<ApiResult<"runReflect">> {
    return await this.ai.runReflect(force);
  }

  async listStandingApprovals(): Promise<StandingApprovalsResponse> {
    return await this.ai.listStandingApprovals();
  }

  async revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> {
    return await this.ai.revokeStandingApproval(toolName);
  }

  async listConnectors(): Promise<ConnectorsResponse> {
    const snapshot = await this.store.coreSnapshot();
    return {
      connectors: resolveLocalConnectors(snapshot.connectors),
      config_path: "本机存储（rein.local.v1）",
    };
  }

  async patchConnector(
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<ConnectorView> {
    const snapshot = await this.store.snapshot();
    let result: ReturnType<typeof applyLocalConnectorPatch> | null = null;
    try {
      result = applyLocalConnectorPatch(snapshot.connectors, connectorId, patch);
    } catch (error) {
      throw new HostApiError(
        "INVALID_CONNECTOR",
        400,
        error instanceof Error ? error.message : String(error),
      );
    }
    const next = result;
    const now = this.nowMs();
    await this.store.mutate((draft) => ({
      ...draft,
      connectors: next.overrides,
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return next.connector;
  }

  /* ───────────────────── 模型服务商：本机持久化 + 直连 ───────────────────── */

  async getProviders(): Promise<ApiResult<"getProviders">> {
    return await this.ai.getProviders();
  }

  async upsertProvider(
    draft: ApiInput<"upsertProvider">,
  ): Promise<ApiResult<"upsertProvider">> {
    return await this.ai.upsertProvider(draft);
  }

  async deleteProvider(id: string): Promise<ApiResult<"deleteProvider">> {
    return await this.ai.deleteProvider(id);
  }

  async setActiveModel(
    model: string,
    provider?: string,
  ): Promise<ApiResult<"setActiveModel">> {
    return await this.ai.setActiveModel(model, provider);
  }

  async fetchProviderModels(
    input: ApiInput<"fetchProviderModels">,
  ): Promise<ApiResult<"fetchProviderModels">> {
    return await this.ai.fetchProviderModels(input);
  }

  async testProvider(id: string): Promise<ApiResult<"testProvider">> {
    return await this.ai.testProvider(id);
  }

  async revealProviderKey(id: string): Promise<ApiResult<"revealProviderKey">> {
    return await this.ai.revealProviderKey(id);
  }

  async getProcessSettings(): Promise<ApiResult<"getProcessSettings">> {
    return await this.ai.getProcessSettings();
  }

  async saveProcessSettings(
    settings: ApiInput<"saveProcessSettings">,
  ): Promise<ApiResult<"saveProcessSettings">> {
    return await this.ai.saveProcessSettings(settings);
  }

  /* ───────────────────── 设备、账号与数据 ───────────────────── */

  async listDevices(): Promise<DeviceList> {
    const snapshot = await this.store.coreSnapshot();
    return {
      devices: [
        {
          device_id: snapshot.device_id,
          platform: "local",
          device_name: "本机设备（离线可用）",
          app_version: "2.0.0",
          protocol_version: 1,
          capabilities: ["local.storage", "local.training", "local.ai", "local.plugins"],
          capability_version: 1,
          last_seen_at: snapshot.updated_at,
          revoked_at: null,
        },
      ],
    };
  }

  async revokeDevice(): Promise<DeviceRevokeResult> {
    throw localModeError("远程设备撤销");
  }

  /** 本机导出：一行一条记录（NDJSON），涵盖本机全部业务数据，且绝不包含明文密钥。 */
  async exportAccount(): Promise<string> {
    const snapshot = await this.store.snapshot();
    const lines: string[] = [];
    lines.push(
      JSON.stringify({
        kind: "meta",
        version: snapshot.version,
        device_id: snapshot.device_id,
        account_id: snapshot.account_id,
        seq: snapshot.seq,
        exported_at: this.nowMs(),
        source: "local",
      }),
    );
    if (snapshot.profile.trim().length > 0) {
      lines.push(JSON.stringify({ kind: "profile", profile: snapshot.profile }));
    }
    for (const record of snapshot.agenda) {
      for (const occurrence of expandRecord(record, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY)) {
        lines.push(JSON.stringify({ kind: "agenda.item", item: toExportDto(occurrence.record, occurrence) }));
      }
    }
    for (const stone of snapshot.tombstones) {
      lines.push(JSON.stringify({ kind: "agenda.deleted", item_id: stone.item_id, deleted_at: stone.deleted_at }));
    }
    for (const memory of snapshot.memories) {
      lines.push(JSON.stringify({ ...memory, kind: "memory" }));
    }
    for (const note of snapshot.notes) {
      lines.push(JSON.stringify({ kind: "note", id: note.id, text: note.text, at: note.at }));
    }
    for (const conv of snapshot.conversations) {
      lines.push(
        JSON.stringify({
          kind: "conversation",
          conversation_id: conv.conversation_id,
          title: conv.title,
          created_at: conv.created_at,
          updated_at: conv.updated_at,
        }),
      );
    }
    for (const msg of snapshot.messages) {
      lines.push(
        JSON.stringify({
          kind: "message",
          message_id: msg.message_id,
          conversation_id: msg.conversation_id,
          role: msg.role,
          text: msg.text,
          parts: msg.parts,
          seq: msg.seq,
          created_at: msg.created_at,
        }),
      );
    }
    for (const approval of snapshot.standing_approvals) {
      lines.push(JSON.stringify({ kind: "standing_approval", ...approval }));
    }
    for (const provider of snapshot.providers.providers) {
      // 安全边界：绝不导出明文 API Key，仅保留打码后的配置摘要。
      lines.push(
        JSON.stringify({
          kind: "ai_provider",
          id: provider.id,
          name: provider.name,
          base_url: provider.base_url,
          enabled: provider.enabled,
          has_key: provider.api_key.trim().length > 0,
          api_key: maskApiKey(provider.api_key),
          model_list: provider.model_list,
        }),
      );
    }
    for (const plugin of resolveLocalPlugins(snapshot)) {
      lines.push(
        JSON.stringify({
          kind: "plugin",
          id: plugin.id,
          builtin: plugin.builtin,
          states: plugin.states,
          config: plugin.config,
          capabilities: plugin.capabilities.map((c) => ({ id: c.id, granted: c.granted })),
        }),
      );
    }
    for (const track of snapshot.tracks) {
      lines.push(JSON.stringify({ kind: "run.track", track_id: track.track_id, points: track.points }));
    }
    lines.push(JSON.stringify({ kind: "timer.doc", doc: snapshot.timer }));
    return `${lines.join("\n")}\n`;
  }

  async deleteAccount(): Promise<{ deleted: boolean; events: number; conversations: number }> {
    const snapshot = await this.store.snapshot();
    const events = snapshot.agenda.length + snapshot.tombstones.length;
    const conversations = snapshot.conversations.length;
    await this.store.wipe();
    return { deleted: true, events, conversations };
  }

  /* ───────────────────── 跑步轨迹 ───────────────────── */

  async uploadRunTrack(
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }> {
    const now = this.nowMs();
    const bytes = JSON.stringify(points).length;
    await this.store.mutate((draft) => ({
      ...draft,
      tracks: pruneTracks([
        ...draft.tracks.filter((track) => track.track_id !== trackId),
        { track_id: trackId, points, synced: false },
      ]),
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return { track_id: trackId, points: points.length, bytes };
  }

  async downloadRunTrack(trackId: string): Promise<{ track_id: string; points: RunTrackPointDto[] }> {
    const snapshot = await this.store.snapshot();
    const track = snapshot.tracks.find((item) => item.track_id === trackId);
    if (track === undefined) {
      throw new HostApiError("NOT_FOUND", 404, `本机没有这条轨迹：${trackId}`);
    }
    return { track_id: track.track_id, points: [...track.points] };
  }

  /* ───────────────────── 本地活动会话（无远端设备时本地平滑返回） ───────────────────── */

  async listActiveSessions(): Promise<{ server_now_ms: number; sessions: [] }> {
    return { server_now_ms: this.nowMs(), sessions: [] };
  }

  async heartbeatActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      role: "owner" | "viewer";
      kind?: string;
      title?: string;
      lease_epoch?: number;
      ttl_ms?: number;
    },
  ): Promise<ApiResult<"heartbeatActiveSession">> {
    const now = this.nowMs();
    const epoch = (payload.lease_epoch ?? 0) + 1;
    return {
      server_now_ms: now,
      session: {
        session_id: sessionId,
        kind: payload.kind ?? "workout",
        title: payload.title ?? "本地活动",
        origin_device: payload.device_id,
        owner_device: payload.device_id,
        lease_epoch: epoch,
        lease_until_ms: now + (payload.ttl_ms ?? 60_000),
        last_snapshot_at: now,
        owner_alive: true,
        active_viewers: [],
        status: "active",
      },
    };
  }

  async stopActiveSession(
    sessionId: string,
  ): Promise<{
    ok: boolean;
    session_id: string;
    already_stopped: boolean;
    lease_epoch: number;
    server_now_ms: number;
  }> {
    return {
      ok: true,
      session_id: sessionId,
      already_stopped: true,
      lease_epoch: 0,
      server_now_ms: this.nowMs(),
    };
  }

  /* ───────────────────── 插件管理：本机持久化 ───────────────────── */

  async listPlugins(platform: "web" | "windows" | "android" = "windows"): Promise<PluginListResponseDto> {
    const snapshot = await this.store.coreSnapshot();
    return {
      plugins: resolveLocalPlugins(snapshot),
      config_path: "本机存储（rein.local.v1）",
      host_api_version: 1,
      app_version: "2.0.0",
      platform,
    };
  }

  async patchPlugin(
    pluginId: string,
    patch: PatchPluginRequestDto,
  ): Promise<{ plugin: PluginViewDto }> {
    const now = this.nowMs();
    let updatedPlugin: PluginViewDto | null = null;
    await this.store.mutate((draft) => {
      const current = resolveLocalPlugins(draft);
      if (!current.some((p) => p.id === pluginId)) {
        return draft;
      }
      const next = applyLocalPluginPatch(current, pluginId, patch);
      updatedPlugin = next.find((p) => p.id === pluginId) ?? null;
      return {
        ...draft,
        plugins: next,
        seq: draft.seq + 1,
        updated_at: now,
      };
    });
    if (updatedPlugin === null) {
      throw new HostApiError("PLUGIN_NOT_FOUND", 404, `插件不存在：${pluginId}`);
    }
    return { plugin: updatedPlugin };
  }

  async installPlugin(input: InstallPluginRequestDto): Promise<{ plugin: PluginViewDto }> {
    const now = this.nowMs();
    let installed: PluginViewDto | null = null;
    let errorMsg: string | null = null;
    await this.store.mutate((draft) => {
      const current = resolveLocalPlugins(draft);
      const outcome = installLocalPlugin(current, input);
      if (!outcome.ok) {
        errorMsg = outcome.error;
        return draft;
      }
      installed = outcome.installed;
      return {
        ...draft,
        plugins: outcome.plugins,
        seq: draft.seq + 1,
        updated_at: now,
      };
    });
    if (errorMsg !== null) {
      throw new HostApiError("INVALID_PLUGIN_REQUEST", 400, errorMsg);
    }
    if (installed === null) {
      throw new HostApiError("INVALID_PLUGIN_REQUEST", 400, "插件安装失败");
    }
    return { plugin: installed };
  }

  async uninstallPlugin(pluginId: string): Promise<{ uninstalled: boolean; plugin_id: string }> {
    const now = this.nowMs();
    let errorMsg: string | null = null;
    let notFound = false;
    await this.store.mutate((draft) => {
      const current = resolveLocalPlugins(draft);
      const target = current.find((p) => p.id === pluginId);
      if (!target) {
        notFound = true;
        return draft;
      }
      if (target.builtin) {
        errorMsg = "内置插件不可卸载，可通过开关停用或在配置中隐藏入口";
        return draft;
      }
      return {
        ...draft,
        plugins: current.filter((p) => p.id !== pluginId),
        seq: draft.seq + 1,
        updated_at: now,
      };
    });
    if (errorMsg !== null) {
      throw new HostApiError("INVALID_PLUGIN_REQUEST", 400, errorMsg);
    }
    if (notFound) {
      throw new HostApiError("PLUGIN_NOT_FOUND", 404, `插件不存在：${pluginId}`);
    }
    return { uninstalled: true, plugin_id: pluginId };
  }

  async testPluginHostApi(
    pluginId: string,
    apiName: string,
  ): Promise<HostApiTestResponseDto> {
    const snapshot = await this.store.snapshot();
    const plugin = resolveLocalPlugins(snapshot).find((p) => p.id === pluginId);
    if (!plugin) {
      throw new HostApiError("PLUGIN_NOT_FOUND", 404, `插件不存在：${pluginId}`);
    }
    const api = plugin.host_apis.find((h) => h.name === apiName);
    if (!plugin.active) {
      const blockers = plugin.blockers.join("；") || "插件未激活";
      return {
        allowed: false,
        plugin_id: pluginId,
        api_name: apiName,
        required_capability: api?.capability ?? null,
        code: "PLUGIN_INACTIVE",
        message: `插件未激活，Host API 调用被拦截（${blockers}）`,
        timeout_ms: api?.timeout_ms ?? null,
        max_payload_bytes: api?.max_payload_bytes ?? null,
      };
    }
    if (!api) {
      return {
        allowed: false,
        plugin_id: pluginId,
        api_name: apiName,
        required_capability: null,
        code: "HOST_API_NOT_FOUND",
        message: "未在 Host API 静态目录中注册该接口",
        timeout_ms: null,
        max_payload_bytes: null,
      };
    }
    if (!api.authorized) {
      return {
        allowed: false,
        plugin_id: pluginId,
        api_name: api.name,
        required_capability: api.capability,
        code: "CAPABILITY_NOT_GRANTED",
        message: `插件缺少必需能力 ${api.capability}，调用已拦截`,
        timeout_ms: api.timeout_ms,
        max_payload_bytes: api.max_payload_bytes,
      };
    }
    return {
      allowed: true,
      plugin_id: pluginId,
      api_name: api.name,
      required_capability: api.capability,
      code: "OK",
      message: `鉴权通过：v${api.version} · 超时 ${api.timeout_ms}ms · 负载上限 ${Math.round(api.max_payload_bytes / 1024)} KiB`,
      timeout_ms: api.timeout_ms,
      max_payload_bytes: api.max_payload_bytes,
    };
  }
}

/* ───────────────────── 内部工具 ───────────────────── */

/** 导出用：把展开后的实例摊平（用户拿到的应该是一条条日程，而不是「系列模板」）。 */
function toExportDto(
  record: LocalAgendaRecord,
  occurrence: {
    readonly id: string;
    readonly start_at_utc: number;
    readonly end_at_utc: number;
    readonly override: {
      readonly title?: string;
      readonly status?: string;
      readonly priority?: string | null;
      readonly note?: string | null;
      readonly location?: string | null;
    } | null;
  },
): AgendaItemDto {
  const override = occurrence.override;
  return {
    item_id: occurrence.id,
    title: override?.title ?? record.title,
    start_at_utc: occurrence.start_at_utc,
    end_at_utc: occurrence.end_at_utc,
    status: override?.status ?? record.status,
    all_day: record.all_day,
    revision: record.revision,
    source_plugin: record.source_plugin,
    action_route: record.action_route,
    priority: override?.priority === undefined ? record.priority : override.priority,
    note: override?.note === undefined ? record.note : override.note,
    related_item_id: record.related_item_id,
    source_entity_id: record.source_entity_id,
    series_id: record.series_id,
    time_zone: record.time_zone,
    recurrence: record.recurrence,
    location: override?.location === undefined ? record.location : override.location,
    attachments: record.attachments,
    check_in: record.check_in,
    detail: record.detail,
    sync_mode: record.sync_mode,
    workout: record.workout,
    score: computeLocalWorkoutScore(record.workout),
  };
}

/** 本机快照 → 同步用的文档（`../sync.ts` 用，避免它自己再拼一遍形状）。 */
export type { LocalSnapshot };
