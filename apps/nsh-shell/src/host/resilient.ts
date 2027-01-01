// 容错写穿透（Write-Through）宿主包装层：在线时兼顾本地镜像，断网时无缝退回本机。
//
// 为什么不能在「已连接服务器」后只走纯 `HttpHostApi`：
// 1. **中途断网不能中断工作**：用户连着服务器写到一半网络掉了，写操作必须立刻落进 `LocalStore`
//    并标 `dirty: true`，通知界面切回本机模式，等网络恢复再自动推回服务器；
// 2. **在线产生的数据离线也能看**：服务器成功的读/写顺手镜像进 `LocalStore`（`dirty: false`），
//    下次没网打开客户端，在线建好的日程、记忆、轨迹与插件状态全部都在；
// 3. **服务端 4xx/5xx 业务错误不伪装成离线**：只有 `HostApiError("NETWORK", ...)`（连接中断）
//    才触发本地降级；参数校验失败或权限拒绝原样抛给界面。
//
// 边界：不依赖 NSH 运行时，供 `App.tsx` 与 `node --test` 共用。

import type { ApiInput, ApiResult, HostApi } from "./api";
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
  type TimerPlanRoundDto,
  type TimerSnapshot,
  type TimerWriteResult,
} from "./http";
import type { LocalHostApi } from "./local/host";
import { applyAgendaDelete, applyAgendaInput, fromDto } from "./local/model";
import { pruneTracks, type LocalStore } from "./local/store";

export interface ResilientOptions {
  /** 当发生真实网络中断并降级到本机写/主读时触发，用于更新 UI 的在线状态与待同步数。 */
  readonly onNetworkFallback?: (operation: string, error: HostApiError) => void;
  readonly nowMs?: () => number;
  /**
   * 全量读结果的「本机镜像」合并窗口（毫秒，默认 60）。
   *
   * 为什么不在 `listAgenda` 里直接 await 落盘：一次启动会翻多页，若每页都同步
   * 整库 `JSON.stringify` + `Storage.setItem`，读路径会被写放大拖慢（真机上就是
   * 打开后卡住几十秒的一部分）。合并到一个窗口里只写一次；内容没变（revision 相同）
   * 连这一次也省掉。
   */
  readonly mirrorDelayMs?: number;
}

export function isNetworkError(error: unknown): error is HostApiError {
  return error instanceof HostApiError && error.code === "NETWORK";
}

/**
 * 包装远端 `HostApi` 与本地 `LocalHostApi`：
 * - 在线成功时写穿透镜像进 `LocalStore`（`dirty: false`）；
 * - 遇到 `NETWORK` 错误时平滑降级到 `LocalHostApi`（写操作自动标记 `dirty: true`）。
 */
export class ResilientHostApi implements HostApi {
  private readonly remote: HostApi;
  private readonly local: LocalHostApi;
  private readonly store: LocalStore;
  private readonly onNetworkFallback: ((operation: string, error: HostApiError) => void) | undefined;
  private readonly nowMs: () => number;
  private readonly mirrorDelayMs: number;
  /** 待镜像进本机库的远端日程（按 item_id 去重；一段窗口内的多页合成一次整库写）。 */
  private readonly pendingAgendaMirror = new Map<string, AgendaItemDto>();
  private mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  private mirrorRunning: Promise<void> | null = null;

  constructor(
    remote: HostApi,
    local: LocalHostApi,
    store: LocalStore,
    options: ResilientOptions = {},
  ) {
    this.remote = remote;
    this.local = local;
    this.store = store;
    this.onNetworkFallback = options.onNetworkFallback;
    this.nowMs = options.nowMs ?? Date.now;
    const rawDelay = options.mirrorDelayMs ?? 60;
    this.mirrorDelayMs = Number.isFinite(rawDelay) && rawDelay >= 0 ? Math.floor(rawDelay) : 60;
  }

  get baseUrlValue(): string {
    return this.remote.baseUrlValue;
  }

  get boundAccountId(): string | null {
    return this.remote.boundAccountId;
  }

  get boundDeviceId(): string | null {
    return this.remote.boundDeviceId;
  }

  private notifyFallback(operation: string, error: HostApiError): void {
    this.onNetworkFallback?.(operation, error);
  }

  /**
   * 把一页全量日程结果放进镜像缓冲（不阻塞读路径）。
   * 同一窗口内的多页会在 {@link flushMirror} 里合并成一次整库写。
   */
  private queueAgendaMirror(items: readonly AgendaItemDto[]): void {
    for (const dto of items) {
      this.pendingAgendaMirror.set(dto.item_id, dto);
    }
    if (this.pendingAgendaMirror.size === 0) return;
    if (this.mirrorTimer !== null) return;
    const timer = setTimeout(() => {
      this.mirrorTimer = null;
      void this.flushMirror();
    }, this.mirrorDelayMs);
    // Node 测试里别让这个合并写把进程吊住；浏览器/NSH 运行时没有 unref 也无妨。
    (timer as unknown as { unref?: () => void }).unref?.();
    this.mirrorTimer = timer;
  }

  /**
   * 立即把待镜像的日程写进本机库：一次整库写，且没有真正变化时不写。
   * 公开给测试与需要「先落盘再退出」的调用方。
   */
  async flushMirror(): Promise<void> {
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
      this.mirrorTimer = null;
    }
    // 上一次写还没结束时排队，避免两次整库写交叉覆盖。
    while (this.mirrorRunning !== null) {
      try {
        await this.mirrorRunning;
      } catch {
        // 上一次写失败不影响这一次。
      }
    }
    if (this.pendingAgendaMirror.size === 0) return;
    const batch = [...this.pendingAgendaMirror.values()];
    this.pendingAgendaMirror.clear();
    const now = this.nowMs();
    const run = this.store
      .mutate((draft) => {
        const byId = new Map(draft.agenda.map((item) => [item.item_id, item] as const));
        let changed = false;
        for (const dto of batch) {
          const existing = byId.get(dto.item_id);
          if (existing?.dirty) continue;
          const nextRevision = Number(dto.revision ?? 0);
          if (existing !== undefined && existing.revision === nextRevision) continue;
          const rec = fromDto(dto, now);
          byId.set(
            dto.item_id,
            rec.series_id === null ? rec : { ...rec, recurrence: null, series_id: null },
          );
          changed = true;
        }
        if (!changed) return draft;
        return { ...draft, agenda: [...byId.values()], updated_at: now };
      })
      .then(() => undefined)
      .catch(() => undefined);
    this.mirrorRunning = run;
    await run;
    if (this.mirrorRunning === run) this.mirrorRunning = null;
  }

  /* ───────────────────── 日程 ───────────────────── */

  async listAgenda(from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot> {
    try {
      const snapshot = await this.remote.listAgenda(from, to, offset, limit);
      // 非过滤全量首屏读取时，将远端条目平滑缓存进本机（不覆盖本机未推送的 dirty 改动）。
      // 不在这里 await 整库落盘：先合并缓冲，窗口结束时一次写入（见 flushMirror）。
      if (from === undefined && to === undefined && snapshot.items.length > 0) {
        this.queueAgendaMirror(snapshot.items);
      }
      return snapshot;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      if (from === undefined && to === undefined) {
        this.notifyFallback("listAgenda", error);
      }
      return await this.local.listAgenda(from, to, offset, limit);
    }
  }

  async saveAgendaItem(
    input: AgendaItemInput,
    idempotencyKey?: string,
  ): Promise<AgendaWriteResult> {
    try {
      const result = await this.remote.saveAgendaItem(input, idempotencyKey);
      // 这一条刚刚写成最新版本：丢掉缓冲里可能排队着的旧远端副本，避免它晚一步覆盖。
      this.pendingAgendaMirror.delete(result.item_id);
      // 写穿透镜像：标记为已同步（dirty: false），离线重开立即可见。
      const now = this.nowMs();
      await this.store
        .mutate((draft) => {
          const applied = applyAgendaInput(
            draft.agenda,
            { ...input, item_id: result.item_id },
            { now, opId: idempotencyKey ?? "" },
          );
          return {
            ...draft,
            agenda: applied.records.map((rec) =>
              rec.item_id === result.item_id
                ? { ...rec, revision: result.revision, dirty: false, origin: "server" as const }
                : rec,
            ),
            tombstones: draft.tombstones.filter((s) => s.item_id !== result.item_id),
            updated_at: now,
          };
        })
        .catch(() => undefined);
      return result;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("saveAgendaItem", error);
      return await this.local.saveAgendaItem(input, idempotencyKey);
    }
  }

  async deleteAgendaItem(itemId: string): Promise<void> {
    try {
      await this.remote.deleteAgendaItem(itemId);
      // 删除后的条目绝不能再被缓冲里的旧副本镜像回本机库。
      this.pendingAgendaMirror.delete(itemId);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => {
          const applied = applyAgendaDelete(draft.agenda, itemId, { now, opId: "" });
          return {
            ...draft,
            agenda: applied.records.map((rec) =>
              rec.item_id === applied.baseId ? { ...rec, dirty: false } : rec,
            ),
            tombstones: draft.tombstones.filter((s) => s.item_id !== applied.baseId),
            updated_at: now,
          };
        })
        .catch(() => undefined);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("deleteAgendaItem", error);
      await this.local.deleteAgendaItem(itemId);
    }
  }

  /* ───────────────────── 番茄钟 ───────────────────── */

  async getTimer(): Promise<TimerSnapshot> {
    try {
      return await this.remote.getTimer();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getTimer();
    }
  }

  async getTimerPlan(query: string): Promise<TimerPlanDto> {
    try {
      return await this.remote.getTimerPlan(query);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getTimerPlan(query);
    }
  }

  async sendTimerCommand(
    command: string,
    config?: TimerConfigDto,
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> {
    try {
      return await this.remote.sendTimerCommand(command, config, idempotencyKey);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("sendTimerCommand", error);
      return await this.local.sendTimerCommand(command, config, idempotencyKey);
    }
  }

  async startTimerPlan(rounds: readonly TimerPlanRoundDto[]): Promise<TimerWriteResult> {
    try {
      return await this.remote.startTimerPlan(rounds);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("startTimerPlan", error);
      return await this.local.startTimerPlan(rounds);
    }
  }

  async startTimerCountUp(): Promise<TimerWriteResult> {
    try {
      return await this.remote.startTimerCountUp();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("startTimerCountUp", error);
      return await this.local.startTimerCountUp();
    }
  }

  /* ───────────────────── 对话与 AI ───────────────────── */

  async listConversations(limit?: number): Promise<ConversationList> {
    try {
      return await this.remote.listConversations(limit);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listConversations(limit);
    }
  }

  async createConversation(title?: string): Promise<string> {
    try {
      return await this.remote.createConversation(title);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("createConversation", error);
      return await this.local.createConversation(title);
    }
  }

  async listMessages(
    conversationId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<ApiResult<"listMessages">> {
    try {
      return await this.remote.listMessages(conversationId, afterSeq, limit);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listMessages(conversationId, afterSeq, limit);
    }
  }

  async searchMessages(
    query: string,
    options?: { conversationId?: string; limit?: number },
  ): Promise<ApiResult<"searchMessages">> {
    try {
      return await this.remote.searchMessages(query, options);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.searchMessages(query, options);
    }
  }

  async createRun(conversationId: string, prompt: string): Promise<ApiResult<"createRun">> {
    try {
      return await this.remote.createRun(conversationId, prompt);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("createRun", error);
      return await this.local.createRun(conversationId, prompt);
    }
  }

  async getRun(runId: string, afterSeq?: number): Promise<ApiResult<"getRun">> {
    if (this.local.hasLocalRun(runId)) {
      return await this.local.getRun(runId, afterSeq);
    }
    try {
      return await this.remote.getRun(runId, afterSeq);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getRun(runId, afterSeq);
    }
  }

  async cancelRun(runId: string): Promise<void> {
    if (this.local.hasLocalRun(runId)) {
      await this.local.cancelRun(runId);
      return;
    }
    try {
      await this.remote.cancelRun(runId);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      await this.local.cancelRun(runId);
    }
  }

  async steerRun(runId: string, text: string): Promise<{ queued: number }> {
    if (this.local.hasLocalRun(runId)) {
      return await this.local.steerRun(runId, text);
    }
    try {
      return await this.remote.steerRun(runId, text);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.steerRun(runId, text);
    }
  }

  async listApprovals(runId: string): Promise<ApiResult<"listApprovals">> {
    if (this.local.hasLocalRun(runId)) {
      return await this.local.listApprovals(runId);
    }
    try {
      return await this.remote.listApprovals(runId);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listApprovals(runId);
    }
  }

  async decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    if (this.local.hasLocalRun(runId)) {
      await this.local.decideApproval(runId, requestId, decision);
      return;
    }
    try {
      await this.remote.decideApproval(runId, requestId, decision);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      await this.local.decideApproval(runId, requestId, decision);
    }
  }

  async requestAdvice(input: ApiInput<"requestAdvice">): Promise<ApiResult<"requestAdvice">> {
    try {
      return await this.remote.requestAdvice(input);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.requestAdvice(input);
    }
  }

  /* ───────────────────── 记忆、Reflect 与服务商 ───────────────────── */

  async listMemories(): Promise<MemoriesResponse> {
    try {
      const remoteRes = await this.remote.listMemories();
      const now = this.nowMs();
      await this.store
        .mutate((draft) => {
          const dirty = draft.memories.filter((m) => m.dirty);
          const remoteSet = new Set(remoteRes.memories.map((m) => m.memory_id));
          const merged = [
            ...remoteRes.memories.map((m) => ({ ...m, dirty: false })),
            ...dirty.filter((m) => !remoteSet.has(m.memory_id)),
          ];
          return { ...draft, memories: merged, updated_at: now };
        })
        .catch(() => undefined);
      return remoteRes;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listMemories();
    }
  }

  async createMemory(content: string): Promise<{ memory_id: string }> {
    try {
      const created = await this.remote.createMemory(content);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => ({
          ...draft,
          memories: [
            ...draft.memories.filter((m) => m.memory_id !== created.memory_id),
            {
              memory_id: created.memory_id,
              kind: "fact",
              content,
              source: "user_explicit",
              confidence: 1,
              created_at: now,
              dirty: false,
            },
          ],
          updated_at: now,
        }))
        .catch(() => undefined);
      return created;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("createMemory", error);
      return await this.local.createMemory(content);
    }
  }

  async deleteMemory(memoryId: string): Promise<void> {
    try {
      await this.remote.deleteMemory(memoryId);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => ({
          ...draft,
          memories: draft.memories.filter((m) => m.memory_id !== memoryId),
          updated_at: now,
        }))
        .catch(() => undefined);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("deleteMemory", error);
      await this.local.deleteMemory(memoryId);
    }
  }

  async searchMemories(
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<ApiResult<"searchMemories">> {
    try {
      return await this.remote.searchMemories(query, options);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.searchMemories(query, options);
    }
  }

  async getMemoryEmbeddingStatus(): Promise<ApiResult<"getMemoryEmbeddingStatus">> {
    try {
      return await this.remote.getMemoryEmbeddingStatus();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getMemoryEmbeddingStatus();
    }
  }

  async saveMemoryEmbeddingConfig(
    input: ApiInput<"saveMemoryEmbeddingConfig">,
  ): Promise<ApiResult<"saveMemoryEmbeddingConfig">> {
    try {
      return await this.remote.saveMemoryEmbeddingConfig(input);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("saveMemoryEmbeddingConfig", error);
      return await this.local.saveMemoryEmbeddingConfig(input);
    }
  }

  async loadLocalMemoryEmbedding(): Promise<ApiResult<"loadLocalMemoryEmbedding">> {
    try {
      return await this.remote.loadLocalMemoryEmbedding();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.loadLocalMemoryEmbedding();
    }
  }

  async importLocalMemoryEmbedding(
    path: string,
  ): Promise<ApiResult<"importLocalMemoryEmbedding">> {
    try {
      return await this.remote.importLocalMemoryEmbedding(path);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.importLocalMemoryEmbedding(path);
    }
  }

  async testMemoryEmbedding(
    input: ApiInput<"testMemoryEmbedding">,
  ): Promise<ApiResult<"testMemoryEmbedding">> {
    try {
      return await this.remote.testMemoryEmbedding(input);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.testMemoryEmbedding(input);
    }
  }

  async rebuildMemoryEmbeddings(): Promise<ApiResult<"rebuildMemoryEmbeddings">> {
    try {
      return await this.remote.rebuildMemoryEmbeddings();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.rebuildMemoryEmbeddings();
    }
  }

  async getProfile(): Promise<ProfileResponse> {
    try {
      const remoteRes = await this.remote.getProfile();
      await this.store
        .mutate((draft) => ({ ...draft, profile: remoteRes.profile, updated_at: this.nowMs() }))
        .catch(() => undefined);
      return remoteRes;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getProfile();
    }
  }

  async saveProfile(profile: string): Promise<ProfileResponse> {
    try {
      const saved = await this.remote.saveProfile(profile);
      await this.store
        .mutate((draft) => ({ ...draft, profile: saved.profile, updated_at: this.nowMs() }))
        .catch(() => undefined);
      return saved;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("saveProfile", error);
      return await this.local.saveProfile(profile);
    }
  }

  async runReflect(force?: boolean): Promise<ApiResult<"runReflect">> {
    try {
      return await this.remote.runReflect(force);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("runReflect", error);
      return await this.local.runReflect(force);
    }
  }

  async listStandingApprovals(): Promise<StandingApprovalsResponse> {
    try {
      return await this.remote.listStandingApprovals();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listStandingApprovals();
    }
  }

  async revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> {
    try {
      return await this.remote.revokeStandingApproval(toolName);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("revokeStandingApproval", error);
      return await this.local.revokeStandingApproval(toolName);
    }
  }

  async listConnectors(): Promise<ConnectorsResponse> {
    try {
      return await this.remote.listConnectors();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listConnectors();
    }
  }

  async patchConnector(
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<ConnectorView> {
    try {
      return await this.remote.patchConnector(connectorId, patch);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("patchConnector", error);
      return await this.local.patchConnector(connectorId, patch);
    }
  }

  async getProviders(): Promise<ApiResult<"getProviders">> {
    try {
      return await this.remote.getProviders();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getProviders();
    }
  }

  async upsertProvider(draft: ApiInput<"upsertProvider">): Promise<ApiResult<"upsertProvider">> {
    try {
      return await this.remote.upsertProvider(draft);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("upsertProvider", error);
      return await this.local.upsertProvider(draft);
    }
  }

  async deleteProvider(id: string): Promise<ApiResult<"deleteProvider">> {
    try {
      return await this.remote.deleteProvider(id);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("deleteProvider", error);
      return await this.local.deleteProvider(id);
    }
  }

  async setActiveModel(
    model: string,
    provider?: string,
  ): Promise<ApiResult<"setActiveModel">> {
    try {
      return await this.remote.setActiveModel(model, provider);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("setActiveModel", error);
      return await this.local.setActiveModel(model, provider);
    }
  }

  async fetchProviderModels(
    input: ApiInput<"fetchProviderModels">,
  ): Promise<ApiResult<"fetchProviderModels">> {
    try {
      return await this.remote.fetchProviderModels(input);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.fetchProviderModels(input);
    }
  }

  async testProvider(id: string): Promise<ApiResult<"testProvider">> {
    try {
      return await this.remote.testProvider(id);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.testProvider(id);
    }
  }

  async revealProviderKey(id: string): Promise<ApiResult<"revealProviderKey">> {
    try {
      return await this.remote.revealProviderKey(id);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.revealProviderKey(id);
    }
  }

  async getProcessSettings(): Promise<ApiResult<"getProcessSettings">> {
    try {
      return await this.remote.getProcessSettings();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.getProcessSettings();
    }
  }

  async saveProcessSettings(
    settings: ApiInput<"saveProcessSettings">,
  ): Promise<ApiResult<"saveProcessSettings">> {
    try {
      return await this.remote.saveProcessSettings(settings);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.saveProcessSettings(settings);
    }
  }

  /* ───────────────────── 设备、账号与数据 ───────────────────── */

  async listDevices(): Promise<DeviceList> {
    // 明确保留服务器错误语义（设置页需要区分「服务器已连但设备列表读取失败」与「本机模式」）。
    return await this.remote.listDevices();
  }

  async revokeDevice(deviceId: string): Promise<DeviceRevokeResult> {
    return await this.remote.revokeDevice(deviceId);
  }

  async exportAccount(): Promise<string> {
    try {
      return await this.remote.exportAccount();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.exportAccount();
    }
  }

  async deleteAccount(): Promise<{ deleted: boolean; events: number; conversations: number }> {
    try {
      const result = await this.remote.deleteAccount();
      await this.store.wipe().catch(() => undefined);
      return result;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("deleteAccount", error);
      return await this.local.deleteAccount();
    }
  }

  /* ───────────────────── 跑步轨迹 ───────────────────── */

  async uploadRunTrack(
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }> {
    try {
      const res = await this.remote.uploadRunTrack(trackId, points);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => ({
          ...draft,
          tracks: pruneTracks([
            ...draft.tracks.filter((t) => t.track_id !== trackId),
            { track_id: trackId, points, synced: true },
          ]),
          updated_at: now,
        }))
        .catch(() => undefined);
      return res;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("uploadRunTrack", error);
      return await this.local.uploadRunTrack(trackId, points);
    }
  }

  async downloadRunTrack(
    trackId: string,
  ): Promise<{ track_id: string; points: RunTrackPointDto[] }> {
    try {
      return await this.remote.downloadRunTrack(trackId);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.downloadRunTrack(trackId);
    }
  }

  /* ───────────────────── 跨设备活动会话 ───────────────────── */

  async listActiveSessions(): Promise<ApiResult<"listActiveSessions">> {
    try {
      return await this.remote.listActiveSessions();
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listActiveSessions();
    }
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
    try {
      return await this.remote.heartbeatActiveSession(sessionId, payload);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.heartbeatActiveSession(sessionId, payload);
    }
  }

  async stopActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      expected_epoch?: number;
      reason?: string;
    },
  ): Promise<ApiResult<"stopActiveSession">> {
    try {
      return await this.remote.stopActiveSession(sessionId, payload);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.stopActiveSession(sessionId);
    }
  }

  /* ───────────────────── 插件 ───────────────────── */

  async listPlugins(platform?: "web" | "windows" | "android"): Promise<PluginListResponseDto> {
    try {
      const res = await this.remote.listPlugins(platform);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => ({ ...draft, plugins: res.plugins, updated_at: now }))
        .catch(() => undefined);
      return res;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.listPlugins(platform);
    }
  }

  async patchPlugin(
    pluginId: string,
    patch: PatchPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    try {
      const res = await this.remote.patchPlugin(pluginId, patch, platform);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => {
          const list = draft.plugins ?? [];
          const exists = list.some((p) => p.id === res.plugin.id);
          return {
            ...draft,
            plugins: exists
              ? list.map((p) => (p.id === res.plugin.id ? res.plugin : p))
              : [...list, res.plugin],
            updated_at: now,
          };
        })
        .catch(() => undefined);
      return res;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("patchPlugin", error);
      return await this.local.patchPlugin(pluginId, patch);
    }
  }

  async installPlugin(
    input: InstallPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    try {
      const res = await this.remote.installPlugin(input, platform);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => {
          const list = draft.plugins ?? [];
          return {
            ...draft,
            plugins: [...list.filter((p) => p.id !== res.plugin.id), res.plugin],
            updated_at: now,
          };
        })
        .catch(() => undefined);
      return res;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("installPlugin", error);
      return await this.local.installPlugin(input);
    }
  }

  async uninstallPlugin(
    pluginId: string,
  ): Promise<{ uninstalled: boolean; plugin_id: string }> {
    try {
      const res = await this.remote.uninstallPlugin(pluginId);
      const now = this.nowMs();
      await this.store
        .mutate((draft) => ({
          ...draft,
          plugins: draft.plugins ? draft.plugins.filter((p) => p.id !== pluginId) : null,
          updated_at: now,
        }))
        .catch(() => undefined);
      return res;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      this.notifyFallback("uninstallPlugin", error);
      return await this.local.uninstallPlugin(pluginId);
    }
  }

  async testPluginHostApi(
    pluginId: string,
    api: string,
    platform?: "web" | "windows" | "android",
  ): Promise<HostApiTestResponseDto> {
    try {
      return await this.remote.testPluginHostApi(pluginId, api, platform);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return await this.local.testPluginHostApi(pluginId, api);
    }
  }
}
