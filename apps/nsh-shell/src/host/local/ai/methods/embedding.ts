// 本机模式的记忆向量化、词嵌入配置管理与两阶段检索（支持远程 /embeddings + 离线哈希兜底）。
//
// 职责：
// - 独立无服务器模式下，若用户配置了服务商 `/embeddings`（云端硅基流动/百炼/OpenAI 或本地 Ollama），
//   首轮预注入与 `search_memory` 工具直接调用该接口并按神经阈值 0.45 / 宽松下限 0.01 门控；
// - 未配置或接口不可用时自动退回 `memorySelect.ts` 的 384 维零依赖确定性特征向量，对话永不中断。

import type { LocalAiEngine } from "../../ai.ts";
import {
  HostApiError,
  type MemoryEmbeddingConfigInput,
  type MemoryEmbeddingStatusView,
  type MemoryEmbeddingTestResult,
  type MemorySearchHitView,
  type MemorySearchResponse,
} from "../../../http.ts";
import type { LocalEmbeddingConfig, LocalMemory, LocalSnapshot, StoredLocalProvider } from "../../store.ts";
import { providerHeaders } from "../model.ts";
import {
  MIN_CORPUS_FOR_CENTERING,
  PREINJECT_TOP_K,
  TOOL_DEFAULT_LIMIT,
  TOOL_MAX_LIMIT,
  TOOL_MIN_SEMANTIC_SCORE,
  isMemoryVisible,
  renderRecallBlock,
  searchTopKMemories,
  selectPreinjectMemories,
  semanticScores,
  topKFromScores,
} from "../../../../lib/memorySelect.ts";

const NEURAL_PREINJECT_MIN_SCORE = 0.45;
const LOCAL_MODEL_ID = "multilingual-e5-small";
const LOCAL_DIM = 384;
const MAX_LOCAL_CACHE = 4096;

export interface EmbeddingMethods {
  preinjectMemoriesForPrompt(snapshot: LocalSnapshot, query: string): Promise<LocalMemory[]>;
  searchMemoriesForTool(
    snapshot: LocalSnapshot,
    query: string,
    limit: number,
  ): Promise<{ memory_id: string; content: string; score: number }[]>;
  searchMemories(
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<MemorySearchResponse>;
  getMemoryEmbeddingStatus(): Promise<MemoryEmbeddingStatusView>;
  saveMemoryEmbeddingConfig(input: MemoryEmbeddingConfigInput): Promise<MemoryEmbeddingStatusView>;
  loadLocalMemoryEmbedding(): Promise<MemoryEmbeddingStatusView>;
  importLocalMemoryEmbedding(path: string): Promise<{
    ok: boolean;
    files: string[];
    status: MemoryEmbeddingStatusView;
  }>;
  testMemoryEmbedding(input: MemoryEmbeddingConfigInput): Promise<MemoryEmbeddingTestResult>;
  rebuildMemoryEmbeddings(): Promise<{
    ok: boolean;
    rebuilt: number;
    status: MemoryEmbeddingStatusView;
  }>;
}

function normalizeL2(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    for (let i = 0; i < vec.length; i += 1) vec[i] /= norm;
  }
  return vec;
}

function embeddingConfigOf(snapshot: LocalSnapshot): LocalEmbeddingConfig {
  const cfg = snapshot.providers.embedding;
  if (!cfg || cfg.source !== "remote") {
    return { source: "local", provider_id: null, model: null };
  }
  return {
    source: "remote",
    provider_id: cfg.provider_id ?? null,
    model: cfg.model ?? null,
  };
}

async function fetchRemoteEmbeddings(
  provider: StoredLocalProvider,
  model: string,
  inputs: readonly string[],
  fetchFn: typeof fetch,
): Promise<number[][]> {
  if (inputs.length === 0) return [];
  const base = provider.base_url.trim().replace(/\/+$/, "");
  const url = base.endsWith("/embeddings") ? base : `${base}/embeddings`;
  const out: number[][] = [];
  for (let offset = 0; offset < inputs.length; offset += 32) {
    const chunk = inputs.slice(offset, offset + 32);
    const response = await fetchFn(url, {
      method: "POST",
      headers: providerHeaders(provider),
      body: JSON.stringify({ model, input: chunk }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`向量服务返回 HTTP ${response.status}：${text.slice(0, 200)}`);
    }
    let parsed: { data?: { index?: number; embedding?: unknown }[] };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      throw new Error("向量服务返回的不是合法 JSON");
    }
    if (!Array.isArray(parsed.data) || parsed.data.length !== chunk.length) {
      throw new Error("向量响应 data 数量与请求不匹配");
    }
    const indexed = parsed.data.map((item, pos) => {
      const idx = typeof item.index === "number" ? item.index : pos;
      if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
        throw new Error("向量条目缺少 embedding 数组");
      }
      const vec = item.embedding.map((v) => {
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new Error("向量包含非数值元素");
        }
        return v;
      });
      return { idx, vec: normalizeL2(vec) };
    });
    indexed.sort((a, b) => a.idx - b.idx);
    for (const entry of indexed) out.push(entry.vec);
  }
  const dim = out[0]?.length ?? 0;
  if (dim === 0 || out.some((v) => v.length !== dim)) {
    throw new Error("返回向量的维度不一致");
  }
  return out;
}

async function computeRemoteScores(
  engine: LocalAiEngine,
  snapshot: LocalSnapshot,
  query: string,
  docs: readonly string[],
): Promise<number[] | null> {
  const cfg = embeddingConfigOf(snapshot);
  if (cfg.source !== "remote" || !cfg.provider_id || !cfg.model) return null;
  const provider = snapshot.providers.providers.find((p) => p.id === cfg.provider_id);
  if (!provider) return null;

  const ns = `${provider.id}::${cfg.model}`;
  const docVecs: (number[] | null)[] = new Array(docs.length).fill(null);
  const missingIdx: number[] = [];
  const missingTexts: string[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    const cached = engine.embeddingCache.get(`${ns}\n${docs[i]}`);
    if (cached) {
      docVecs[i] = cached;
    } else {
      missingIdx.push(i);
      missingTexts.push(docs[i]);
    }
  }
  try {
    const computed = await fetchRemoteEmbeddings(
      provider,
      cfg.model,
      [query, ...missingTexts],
      engine.fetchFn,
    );
    const queryVec = computed[0];
    const dim = queryVec?.length ?? 0;
    engine.embeddingRuntime = { key: ns, dim, lastError: null };
    if (engine.embeddingCache.size + missingIdx.length > MAX_LOCAL_CACHE) {
      engine.embeddingCache.clear();
    }
    for (let k = 0; k < missingIdx.length; k += 1) {
      const vec = computed[k + 1];
      const idx = missingIdx[k];
      docVecs[idx] = vec;
      engine.embeddingCache.set(`${ns}\n${docs[idx]}`, vec);
    }
    return semanticScores(
      queryVec,
      docVecs.map((v) => v ?? []),
    );
  } catch (error) {
    engine.embeddingRuntime = {
      key: ns,
      dim: engine.embeddingRuntime.key === ns ? engine.embeddingRuntime.dim : 0,
      lastError: error instanceof Error ? error.message : String(error),
    };
    return null;
  }
}

function buildStatusView(
  engine: LocalAiEngine,
  snapshot: LocalSnapshot,
): MemoryEmbeddingStatusView {
  const cfg = embeddingConfigOf(snapshot);
  const totalMemories = snapshot.memories.length;
  const cachedVectors = engine.embeddingCache.size;
  const base: MemoryEmbeddingStatusView = {
    source: cfg.source,
    active_backend: "local_hash_fallback",
    state: "not_loaded",
    model: LOCAL_MODEL_ID,
    dim: LOCAL_DIM,
    cache_dir: "本机模式（连接 rein-server 后启用本地 ONNX 缓存）",
    cache_ready: false,
    phase: "idle",
    files_done: 0,
    files_total: 5,
    downloaded_bytes: 0,
    total_bytes: 0,
    overall_downloaded_bytes: 0,
    overall_total_bytes: 0,
    overall_percent: 0,
    current_file: null,
    error: null,
    provider_id: null,
    provider_name: null,
    local_state: "not_loaded",
    local_model: LOCAL_MODEL_ID,
    local_dim: LOCAL_DIM,
    local_error: null,
    total_memory_count: totalMemories,
    cached_vectors: cachedVectors,
  };
  if (cfg.source !== "remote") return base;

  const pid = cfg.provider_id;
  const mid = cfg.model ?? "";
  const provider = pid ? snapshot.providers.providers.find((p) => p.id === pid) : undefined;
  const runtimeKey = pid ? `${pid}::${mid}` : "";
  const rtMatches = engine.embeddingRuntime.key === runtimeKey;
  if (!pid || !mid) {
    return { ...base, source: "remote", provider_id: pid, model: mid, dim: 0 };
  }
  if (!provider) {
    return {
      ...base,
      source: "remote",
      provider_id: pid,
      model: mid,
      dim: 0,
      state: "failed",
      error: "所选服务商不存在，请重新选择或切回本地内置模型",
    };
  }
  if (rtMatches && engine.embeddingRuntime.lastError) {
    return {
      ...base,
      source: "remote",
      provider_id: pid,
      provider_name: provider.name || provider.id,
      model: mid,
      dim: engine.embeddingRuntime.dim,
      state: "failed",
      error: engine.embeddingRuntime.lastError,
    };
  }
  return {
    ...base,
    source: "remote",
    active_backend: "remote_api",
    state: "ready",
    provider_id: pid,
    provider_name: provider.name || provider.id,
    model: mid,
    dim: rtMatches ? engine.embeddingRuntime.dim : 0,
  };
}

export const embeddingMethods = {
  async preinjectMemoriesForPrompt(
    this: LocalAiEngine,
    snapshot: LocalSnapshot,
    query: string,
  ): Promise<LocalMemory[]> {
    const valid = snapshot.memories.filter(
      (item) => item.content.trim().length > 0 && isMemoryVisible(item, this.nowMs()),
    );
    if (valid.length === 0 || query.trim().length === 0) return [];
    if (valid.length < MIN_CORPUS_FOR_CENTERING) {
      return valid.slice(0, PREINJECT_TOP_K);
    }
    const remoteScores = await computeRemoteScores(
      this,
      snapshot,
      query,
      valid.map((m) => m.content),
    );
    if (remoteScores !== null) {
      return topKFromScores(remoteScores, NEURAL_PREINJECT_MIN_SCORE, PREINJECT_TOP_K).map(
        (hit) => valid[hit.index],
      );
    }
    return selectPreinjectMemories(valid, query, { nowMs: this.nowMs() });
  },

  async searchMemoriesForTool(
    this: LocalAiEngine,
    snapshot: LocalSnapshot,
    query: string,
    limit: number,
  ): Promise<MemorySearchHitView[]> {
    if (limit <= 0 || query.trim().length === 0) return [];
    const capped = Math.max(1, Math.min(TOOL_MAX_LIMIT, Math.trunc(limit)));
    const valid = snapshot.memories.filter(
      (item) => item.content.trim().length > 0 && isMemoryVisible(item, this.nowMs()),
    );
    if (valid.length === 0) return [];
    const remoteScores = await computeRemoteScores(
      this,
      snapshot,
      query,
      valid.map((m) => m.content),
    );
    if (remoteScores !== null) {
      return topKFromScores(remoteScores, TOOL_MIN_SEMANTIC_SCORE, capped).map((hit) => ({
        memory_id: valid[hit.index].memory_id,
        content: valid[hit.index].content,
        score: Math.round(hit.score * 10_000) / 10_000,
      }));
    }
    const localHits = searchTopKMemories(valid, query, capped, { nowMs: this.nowMs() });
    return localHits.map((hit) => {
      const matched = valid.find((m) => m.content === hit.content);
      return {
        memory_id: matched?.memory_id ?? "",
        content: hit.content,
        score: hit.score,
      };
    });
  },

  async searchMemories(
    this: LocalAiEngine,
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<MemorySearchResponse> {
    const clean = query.trim();
    if (clean.length === 0) {
      throw new HostApiError("INVALID_REQUEST", 400, "检索词 query 不能为空");
    }
    const snapshot = await this.store.coreSnapshot();
    const mode = options?.mode === "preinject" ? "preinject" : "tool";
    if (mode === "preinject") {
      const hits = await this.preinjectMemoriesForPrompt(snapshot, clean);
      return {
        query: clean,
        mode,
        count: hits.length,
        results: hits.map((m) => ({ memory_id: m.memory_id, content: m.content, score: 1 })),
        recall_block: renderRecallBlock(hits),
      };
    }
    const results = await this.searchMemoriesForTool(
      snapshot,
      clean,
      options?.limit ?? TOOL_DEFAULT_LIMIT,
    );
    return {
      query: clean,
      mode,
      count: results.length,
      results,
      recall_block: null,
    };
  },

  async getMemoryEmbeddingStatus(this: LocalAiEngine): Promise<MemoryEmbeddingStatusView> {
    const snapshot = await this.store.coreSnapshot();
    return buildStatusView(this, snapshot);
  },

  async saveMemoryEmbeddingConfig(
    this: LocalAiEngine,
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingStatusView> {
    const source = input.source === "remote" ? "remote" : "local";
    const snapshot = await this.store.coreSnapshot();
    let nextConfig: LocalEmbeddingConfig;
    if (source === "local") {
      nextConfig = { source: "local", provider_id: null, model: null };
    } else {
      const pid = (input.provider_id ?? "").trim();
      const mid = (input.model ?? "").trim();
      if (!pid) throw new HostApiError("INVALID_REQUEST", 400, "请选择提供词嵌入的服务商");
      if (!mid) throw new HostApiError("INVALID_REQUEST", 400, "请选择或填写词嵌入模型 ID");
      if (!snapshot.providers.providers.some((p) => p.id === pid)) {
        throw new HostApiError("INVALID_REQUEST", 400, `服务商 \`${pid}\` 不存在，请先添加`);
      }
      nextConfig = { source: "remote", provider_id: pid, model: mid };
    }
    const now = this.nowMs();
    this.embeddingCache.clear();
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: { ...doc.providers, embedding: nextConfig },
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return buildStatusView(this, updated);
  },

  async loadLocalMemoryEmbedding(this: LocalAiEngine): Promise<MemoryEmbeddingStatusView> {
    throw new HostApiError(
      "LOCAL_MODE",
      0,
      "本地 ONNX 向量模型下载需要连接本机或自托管 rein-server；离线模式下已自动使用 384 维本地轻量语义兜底，或可切换为服务商 /embeddings（如本机 Ollama）。",
    );
  },

  async importLocalMemoryEmbedding(
    this: LocalAiEngine,
    _path: string,
  ): Promise<{ ok: boolean; files: string[]; status: MemoryEmbeddingStatusView }> {
    throw new HostApiError(
      "LOCAL_MODE",
      0,
      "本地 ONNX 向量模型导入需要连接本机或自托管 rein-server。",
    );
  },

  async testMemoryEmbedding(
    this: LocalAiEngine,
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingTestResult> {
    const started = Date.now();
    if (input.source !== "remote") {
      return {
        ok: true,
        message: "本机模式已启用 384 维确定性语义兜底；连接 rein-server 后可加载 ONNX multilingual-e5-small",
        latency_ms: Math.max(0, Date.now() - started),
        dim: LOCAL_DIM,
      };
    }
    const snapshot = await this.store.coreSnapshot();
    const current = embeddingConfigOf(snapshot);
    const pid = (input.provider_id ?? "").trim() || current.provider_id;
    const mid = (input.model ?? "").trim() || current.model;
    if (!pid || !mid) {
      return { ok: false, message: "请先选择服务商并填写词嵌入模型 ID", latency_ms: 0, dim: null };
    }
    const provider = snapshot.providers.providers.find((p) => p.id === pid);
    if (!provider) {
      return { ok: false, message: `服务商 \`${pid}\` 不存在`, latency_ms: 0, dim: null };
    }
    const key = `${pid}::${mid}`;
    try {
      const vecs = await fetchRemoteEmbeddings(provider, mid, ["hello"], this.fetchFn);
      const dim = vecs[0]?.length ?? 0;
      this.embeddingRuntime = { key, dim, lastError: null };
      return {
        ok: true,
        message: `词嵌入接口可用（${dim} 维）`,
        latency_ms: Math.max(0, Date.now() - started),
        dim,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.embeddingRuntime = { key, dim: 0, lastError: message };
      return {
        ok: false,
        message,
        latency_ms: Math.max(0, Date.now() - started),
        dim: null,
      };
    }
  },

  async rebuildMemoryEmbeddings(
    this: LocalAiEngine,
  ): Promise<{ ok: boolean; rebuilt: number; status: MemoryEmbeddingStatusView }> {
    this.embeddingCache.clear();
    const snapshot = await this.store.coreSnapshot();
    const docs = snapshot.memories.map((m) => m.content).filter((t) => t.trim().length > 0);
    const cfg = embeddingConfigOf(snapshot);
    if (cfg.source === "remote" && docs.length > 0) {
      const res = await computeRemoteScores(this, snapshot, "rebuild", docs);
      if (res === null) {
        throw new HostApiError(
          "EMBEDDING_FAILED",
          502,
          this.embeddingRuntime.lastError ?? "重建远程向量缓存失败",
        );
      }
    }
    return {
      ok: true,
      rebuilt: docs.length,
      status: buildStatusView(this, snapshot),
    };
  },
};
