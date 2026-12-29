// 长期记忆的两阶段选择性注入与宽松检索（纯 TS、零依赖、离线确定性）。
//
// 与服务端 `crates/agent-core/src/memory_select.rs` 规则对齐：
// 1. 预注入：纯语义门控，彻底不用 BM25/词法归一化分支（避免单次撞词放大误注）；
//    N >= 4 做库内均值居中余弦；N < 4 冷启动直接放行小库（取消 0.82 基线死锁）；
//    不设 0.5×best 相对截断，最多 5 条，160 字单条截断 + 800 字总预算 + 保守提醒头。
// 2. 工具检索（`search_memory`）：宽松 Top-K，绝不复用预注入严阈值，返回候选交模型甄别。
// 3. 停用词原则：不维护内容词停用表——「杭州」「父亲」「喜欢」「周末」全部保留为特征。

export const MIN_CORPUS_FOR_CENTERING = 4;
/** 本地确定性哈希向量空间下的预注入门控阈值（与 Rust LOCAL_HASH_PREINJECT_MIN_SCORE 一致）。 */
export const LOCAL_HASH_PREINJECT_MIN_SCORE = 0.13;
export const PREINJECT_TOP_K = 5;
export const PREINJECT_ITEM_CHARS = 160;
export const PREINJECT_BUDGET_CHARS = 800;
export const TOOL_DEFAULT_LIMIT = 5;
export const TOOL_MAX_LIMIT = 20;
export const TOOL_MIN_SEMANTIC_SCORE = 0.01;

export const RECALL_HEADER =
  "【相关长期记忆（自动召回，可能过时）】\n" +
  "以下内容来自过去的对话，可能与当前情况不一致；若与用户当前说法冲突，以当前说法为准。";

export interface MemoryCandidate {
  readonly content: string;
  /** 以下为可选可见性字段：存在时自动过滤，缺省视为可见（本机记忆即如此）。 */
  readonly status?: string;
  readonly deleted?: boolean;
  readonly sensitive?: boolean;
  readonly sensitivity?: string;
  readonly expires_at?: number | string | null;
  readonly account_id?: string;
}

/** 与 Rust `visible_items` / `visible_to` 对齐的候选可见性判断（过滤已删除/敏感/过期/跨账号）。 */
export function isMemoryVisible(
  item: MemoryCandidate,
  nowMs: number = Date.now(),
  accountId?: string,
): boolean {
  if (item.deleted === true) return false;
  if (typeof item.status === "string" && item.status.toLowerCase() !== "active") return false;
  if (item.sensitive === true) return false;
  if (typeof item.sensitivity === "string" && item.sensitivity.toLowerCase() === "sensitive") {
    return false;
  }
  if (item.expires_at !== null && item.expires_at !== undefined) {
    const exp =
      typeof item.expires_at === "number" ? item.expires_at : Date.parse(item.expires_at);
    if (Number.isFinite(exp) && exp <= nowMs) return false;
  }
  if (
    accountId &&
    typeof item.account_id === "string" &&
    item.account_id.length > 0 &&
    item.account_id !== accountId
  ) {
    return false;
  }
  return true;
}

export interface MemorySearchHit {
  readonly content: string;
  readonly score: number;
}

const VECTOR_DIM = 384;
const MASK_64 = (1n << 64n) - 1n;
const UTF8_ENCODER = new TextEncoder();

/** 与 Rust `add_feature` 完全一致的 FNV-1a 64 + Murmur3 fmix64 哈希。 */
function hashFeature64(feature: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (const byte of UTF8_ENCODER.encode(feature)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & MASK_64;
  }
  hash ^= hash >> 33n;
  hash = (hash * 0xff51afd7ed558ccdn) & MASK_64;
  hash ^= hash >> 33n;
  hash = (hash * 0xc4ceb9fe1a85ec53n) & MASK_64;
  hash ^= hash >> 33n;
  return hash;
}

function splitRuns(text: string): string[] {
  const runs: string[] = [];
  let current = "";
  let currentAscii = false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isHan = code >= 0x4e00 && code <= 0x9fff;
    const isAscii = (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
    if (isHan || isAscii) {
      if (current.length > 0 && currentAscii !== isAscii) {
        runs.push(current);
        current = "";
      }
      currentAscii = isAscii;
      current += ch;
    } else if (current.length > 0) {
      runs.push(current);
      current = "";
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

const PARTICLE_SINGLETONS = new Set(["的", "了", "吗", "呢", "吧", "啊"]);

function addFeature(vec: Float32Array, feature: string, weight: number): void {
  const h = hashFeature64(feature);
  const index = Number(h % BigInt(VECTOR_DIM));
  const sign = ((h >> 40n) & 1n) === 0n ? 1 : -1;
  vec[index] += sign * weight;
}

/** 计算单段文本的 384 维 L2 归一化特征向量（与 Rust LocalHashEmbedder 同一向量空间）。 */
export function embedTextLocal(text: string): Float32Array {
  const vec = new Float32Array(VECTOR_DIM);
  for (const run of splitRuns(text.toLowerCase())) {
    if (/^[a-z0-9]+$/.test(run)) {
      addFeature(vec, run, 2.0);
      continue;
    }
    const chars = [...run];
    if (chars.length === 1) {
      if (!PARTICLE_SINGLETONS.has(chars[0])) addFeature(vec, run, 0.8);
      continue;
    }
    for (let i = 0; i + 2 <= chars.length; i += 1) {
      addFeature(vec, chars[i] + chars[i + 1], 1.0);
    }
    for (let i = 0; i + 3 <= chars.length; i += 1) {
      addFeature(vec, chars[i] + chars[i + 1] + chars[i + 2], 1.4);
    }
  }
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm > Number.EPSILON) {
    for (let i = 0; i < vec.length; i += 1) vec[i] = Math.fround(vec[i] / norm);
  }
  return vec;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 1e-12 || nb <= 1e-12) return 0;
  return Math.max(-1, Math.min(1, dot / Math.sqrt(na * nb)));
}

/** 纯语义分：N >= 4 库内均值居中余弦；N < 4 原始余弦（不扣 0.82 基线）。 */
export function semanticScores(
  queryVec: ArrayLike<number>,
  docVecs: readonly ArrayLike<number>[],
): number[] {
  if (docVecs.length < MIN_CORPUS_FOR_CENTERING) {
    return docVecs.map((doc) => cosineSimilarity(queryVec, doc));
  }
  const mean = new Float32Array(queryVec.length);
  for (const doc of docVecs) {
    for (let i = 0; i < mean.length; i += 1) mean[i] += doc[i] / docVecs.length;
  }
  const centeredQuery = new Float32Array(queryVec.length);
  for (let i = 0; i < mean.length; i += 1) centeredQuery[i] = queryVec[i] - mean[i];
  const centeredDocs = docVecs.map((doc) => {
    const shifted = new Float32Array(mean.length);
    for (let i = 0; i < mean.length; i += 1) shifted[i] = doc[i] - mean[i];
    return shifted;
  });
  return centeredDocs.map((doc) => cosineSimilarity(centeredQuery, doc));
}

/** 与 Rust `top_k_from_scores` 一致的纯分数筛选（`score >= minScore`，降序，同分按原序稳定）。 */
export function topKFromScores(
  scores: readonly number[],
  minScore: number,
  limit: number,
): { index: number; score: number }[] {
  return scores
    .map((score, index) => ({ score, index }))
    .filter((item) => Number.isFinite(item.score) && item.score >= minScore)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, limit));
}

function topKIndices(scores: readonly number[], minScore: number, limit: number): number[] {
  return topKFromScores(scores, minScore, limit).map((item) => item.index);
}

/**
 * 第一阶段：对话前选择性预注入。
 * 候选必须先由调用方过滤到当前账号可见（已删除/过期/跨账号不可混入）。
 */
export function selectPreinjectMemories<T extends MemoryCandidate>(
  memories: readonly T[],
  query: string,
  options?: { readonly nowMs?: number; readonly accountId?: string },
): T[] {
  const valid = memories.filter(
    (item) =>
      item.content.trim().length > 0 &&
      isMemoryVisible(item, options?.nowMs ?? Date.now(), options?.accountId),
  );
  if (valid.length === 0 || query.trim().length === 0) return [];
  // 冷启动小库（N=1~3）直接放行，杜绝扣 0.82 基线后的 0/20 死锁。
  if (valid.length < MIN_CORPUS_FOR_CENTERING) {
    return valid.slice(0, PREINJECT_TOP_K);
  }
  const queryVec = embedTextLocal(query);
  const docVecs = valid.map((item) => embedTextLocal(item.content));
  const scores = semanticScores(queryVec, docVecs);
  return topKIndices(scores, LOCAL_HASH_PREINJECT_MIN_SCORE, PREINJECT_TOP_K).map(
    (index) => valid[index],
  );
}

/** 第二阶段：`search_memory` 工具的宽松 Top-K（绝不套 0.45/0.55 死线）。 */
export function searchTopKMemories<T extends MemoryCandidate>(
  memories: readonly T[],
  query: string,
  limit: number = TOOL_DEFAULT_LIMIT,
  options?: { readonly nowMs?: number; readonly accountId?: string },
): MemorySearchHit[] {
  if (limit <= 0 || query.trim().length === 0) return [];
  const valid = memories.filter(
    (item) =>
      item.content.trim().length > 0 &&
      isMemoryVisible(item, options?.nowMs ?? Date.now(), options?.accountId),
  );
  if (valid.length === 0) return [];
  const queryVec = embedTextLocal(query);
  const docVecs = valid.map((item) => embedTextLocal(item.content));
  const scores = semanticScores(queryVec, docVecs);
  return topKIndices(scores, TOOL_MIN_SEMANTIC_SCORE, Math.min(TOOL_MAX_LIMIT, Math.trunc(limit))).map(
    (index) => ({
      content: valid[index].content,
      score: Math.round(scores[index] * 10000) / 10000,
    }),
  );
}

/** 把预注入命中包装为保守提醒块；无命中返回 null。 */
export function renderRecallBlock(matches: readonly MemoryCandidate[]): string | null {
  let block = RECALL_HEADER;
  let used = [...block].length;
  let included = 0;
  for (const item of matches) {
    const content = item.content.trim();
    if (content.length === 0) continue;
    const truncated = [...content].slice(0, PREINJECT_ITEM_CHARS).join("");
    const line = `\n- ${truncated}`;
    const lineChars = [...line].length;
    if (used + lineChars > PREINJECT_BUDGET_CHARS) continue;
    used += lineChars;
    block += line;
    included += 1;
  }
  return included === 0 ? null : block;
}
