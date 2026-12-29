//! 长期记忆的选择性注入与按需检索门控。
//!
//! 依据论文《个人智能体长期记忆选择性注入机制研究与实证评测》的结论实现两阶段架构：
//!
//! 1. **首轮预注入（严格、宁缺毋滥）**：对话前用纯库内居中语义门控——
//!    - 当候选记忆 `N >= 4` 时，查询向量与全部记忆向量同减均值 `μ` 后算余弦；
//!    - 当 `N < 4`（冷启动）时**取消 0.82 固定基线扣减**，按论文第 4 节原则 2 直接放行小库
//!      （论文冷启动探针：扣 0.82 叠加 0.45 死线导致 N=1~3 命中 0/20，取消后恢复召回）；
//!    - **彻底移除归一化 BM25 词法分支**（防止单次撞词被库内最大值放大到 1.0 造成“荞麦科普
//!      误注荞麦过敏”），也不设 0.55 纯语义初筛与 `0.5 × best` 相对截断；
//!    - 只有过线的条目才进入上下文，并按保守提醒模板包装（实测 92.5% 答对、0.0% 串台）。
//!
//! 2. **对话中工具检索（宽松、交模型甄别）**：模型主动调用 `search_memory` 时走宽松 Top-K——
//!    **绝不复用 0.45 / 0.55 绝对死线**（论文漏斗分析：约 15–17% 漏检源于 0.4495、0.4461 被
//!    0.45 死线拦空），只设极低的噪声下限并按语义分返回 Top-K 候选供模型自主判断。
//!
//! 停用词原则：本模块的向量特征只按字符 n-gram 与词编码，**不维护内容词停用表**——
//! “杭州”“父亲”“喜欢”“周末”这类地名、称谓、动词原样保留，杜绝停用词误伤实词。

use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use serde_json::Value;

use crate::memory::{MemoryItem, MemoryStatus};

/// 触发均值居中的最小候选库规模。
pub const MIN_CORPUS_FOR_CENTERING: usize = 4;

/// 神经嵌入（如 e5-small / bge / text-embedding）下纯居中语义预注入的严格阈值。
pub const NEURAL_PREINJECT_MIN_SCORE: f64 = 0.45;

/// 本地特征哈希向量下预注入的校准阈值。
///
/// 哈希 n-gram 向量的余弦量纲与神经句向量不同（实测相关直白查询居中余弦约 0.15–0.25，
/// 单次撞词科普约 0.04–0.06），用 0.45 会全拒，故对该向量空间单独标定；结构规则完全相同。
pub const LOCAL_HASH_PREINJECT_MIN_SCORE: f64 = 0.13;

/// 预注入最多条数。
pub const PREINJECT_TOP_K: usize = 5;
/// 预注入单条记忆最大字符数。
pub const PREINJECT_ITEM_CHARS: usize = 160;
/// 预注入召回块总字符预算（含提醒头）。
pub const PREINJECT_BUDGET_CHARS: usize = 800;

/// 工具检索默认返回条数与上限。
pub const TOOL_DEFAULT_LIMIT: usize = 5;
pub const TOOL_MAX_LIMIT: usize = 20;

/// 工具检索极低的噪声下限（只是去掉零相关纯噪声，**不是** 0.45 死线）。
pub const TOOL_MIN_SEMANTIC_SCORE: f64 = 0.01;

/// 预注入保守提醒头（论文验证最优的包装模板）。
pub const RECALL_HEADER: &str = "【相关长期记忆（自动召回，可能过时）】\n\
                                 以下内容来自过去的对话，可能与当前情况不一致；若与用户当前说法冲突，以当前说法为准。";

/// 一次检索命中的记忆。
#[derive(Debug, Clone, PartialEq)]
pub struct MemoryMatch {
    pub memory_id: String,
    pub content: String,
    pub score: f64,
}

/// 同一向量空间下的一次批量编码结果（保证 query 与 docs 同空间，阈值与该空间匹配）。
#[derive(Debug, Clone)]
pub struct EmbeddedBatch {
    pub query: Vec<f32>,
    pub docs: Vec<Vec<f32>>,
    pub preinject_min_score: f64,
}

/// 记忆向量化端口：批量编码一次查询与候选记忆，同时给出该向量空间对应的预注入严阈值。
pub trait MemoryEmbedder: Send + Sync {
    fn embed_for_search(&self, query: &str, docs: &[&str]) -> EmbeddedBatch;
}

// ---------------------------------------------------------------------------
// 向量数学
// ---------------------------------------------------------------------------

/// 余弦相似度，结果收敛到 `[-1, 1]`；零向量或维度不一致返回 0。
#[must_use]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut na = 0.0_f64;
    let mut nb = 0.0_f64;
    for (x, y) in a.iter().zip(b.iter()) {
        let (x, y) = (f64::from(*x), f64::from(*y));
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na <= f64::EPSILON || nb <= f64::EPSILON {
        return 0.0;
    }
    (dot / (na.sqrt() * nb.sqrt())).clamp(-1.0, 1.0)
}

fn mean_vector(vectors: &[Vec<f32>]) -> Vec<f32> {
    let dim = vectors.first().map(Vec::len).unwrap_or(0);
    let mut mean = vec![0.0_f32; dim];
    for vector in vectors {
        for (slot, value) in mean.iter_mut().zip(vector.iter()) {
            *slot += value / vectors.len() as f32;
        }
    }
    mean
}

fn subtract(vector: &[f32], mean: &[f32]) -> Vec<f32> {
    vector.iter().zip(mean.iter()).map(|(a, b)| a - b).collect()
}

/// 纯语义分计算：`N >= 4` 做库内均值居中的余弦；`N < 4` 算**原始余弦（不扣 0.82 基线）**。
///
/// 没有词法分支、没有 BM25 归一化、没有融合分 `(ssem + 0.35*slex)/1.35`。
#[must_use]
pub fn semantic_scores(query_vec: &[f32], doc_vecs: &[Vec<f32>]) -> Vec<f64> {
    if doc_vecs.len() >= MIN_CORPUS_FOR_CENTERING {
        let mean = mean_vector(doc_vecs);
        let centered_query = subtract(query_vec, &mean);
        doc_vecs
            .iter()
            .map(|doc| cosine_similarity(&centered_query, &subtract(doc, &mean)))
            .collect()
    } else {
        doc_vecs
            .iter()
            .map(|doc| cosine_similarity(query_vec, doc))
            .collect()
    }
}

/// 严格预注入筛选：保留 `score >= threshold` 的条目并降序排列，最多取 `limit` 条。
///
/// 纯函数形式便于精确复现论文的阈值边界（例如 0.4495 被拒）。
#[must_use]
pub fn select_preinject_hits(scores: &[f64], threshold: f64, limit: usize) -> Vec<(usize, f64)> {
    top_k_from_scores(scores, threshold, limit)
}

/// 宽松 Top-K 筛选：按分数降序取前 `limit` 条，只过滤低于极低噪声下限（`min_score`）的项。
///
/// **绝不**施加 0.45 绝对死线、0.55 纯语义底线或 0.5×best 相对截断。
#[must_use]
pub fn top_k_from_scores(scores: &[f64], min_score: f64, limit: usize) -> Vec<(usize, f64)> {
    let mut indexed: Vec<(usize, f64)> = scores
        .iter()
        .enumerate()
        .map(|(index, score)| (index, *score))
        .filter(|(_, score)| score.is_finite() && *score >= min_score)
        .collect();
    indexed.sort_by(|left, right| {
        right
            .1
            .total_cmp(&left.1)
            .then_with(|| left.0.cmp(&right.0))
    });
    indexed.truncate(limit);
    indexed
}

// ---------------------------------------------------------------------------
// 预注入与工具检索（带可见性隔离）
// ---------------------------------------------------------------------------

fn visible_items(items: &[MemoryItem], account: AccountId, now: Timestamp) -> Vec<&MemoryItem> {
    let mut visible: Vec<&MemoryItem> = items
        .iter()
        .filter(|item| {
            item.status != MemoryStatus::Deleted
                && item.visible_to(account, None, now)
                && !item.content.trim().is_empty()
        })
        .collect();
    // 稳定次序：同分时高置信度、早建立的优先，保证行为可复现。
    visible.sort_by(|left, right| {
        right
            .confidence
            .total_cmp(&left.confidence)
            .then_with(|| left.created_at.cmp(&right.created_at))
            .then_with(|| left.memory_id.cmp(&right.memory_id))
    });
    visible
}

/// 第一阶段：对话前选择性预注入。
///
/// - 库为空 / 查询为空 → 空集；
/// - `N < 4`（冷启动）→ 直接放行小库（不扣 0.82 基线，杜绝冷启动死锁）；
/// - `N >= 4` → 纯居中语义分过严阈值，最多 `PREINJECT_TOP_K` 条。
#[must_use]
pub fn select_preinject(
    items: &[MemoryItem],
    account: AccountId,
    now: Timestamp,
    query: &str,
    embedder: &dyn MemoryEmbedder,
) -> Vec<MemoryMatch> {
    let visible = visible_items(items, account, now);
    if visible.is_empty() || query.trim().is_empty() {
        return Vec::new();
    }
    if visible.len() < MIN_CORPUS_FOR_CENTERING {
        return visible
            .into_iter()
            .take(PREINJECT_TOP_K)
            .map(|item| MemoryMatch {
                memory_id: item.memory_id.clone(),
                content: item.content.clone(),
                score: 1.0,
            })
            .collect();
    }
    let contents: Vec<&str> = visible.iter().map(|item| item.content.as_str()).collect();
    let batch = embedder.embed_for_search(query, &contents);
    let scores = semantic_scores(&batch.query, &batch.docs);
    select_preinject_hits(&scores, batch.preinject_min_score, PREINJECT_TOP_K)
        .into_iter()
        .map(|(index, score)| MemoryMatch {
            memory_id: visible[index].memory_id.clone(),
            content: visible[index].content.clone(),
            score,
        })
        .collect()
}

/// 第二阶段：对话中模型主动调 `search_memory` 时的宽松 Top-K 检索。
///
/// 不设 0.45 / 0.55 死线：哪怕最高分只有 0.12（相对冷启动或同义改写的弱相关），
/// 也如实把 Top-K 候选交给模型自行甄别，由保守的系统规则约束模型不要强行套用。
#[must_use]
pub fn search_top_k(
    items: &[MemoryItem],
    account: AccountId,
    now: Timestamp,
    query: &str,
    limit: usize,
    embedder: &dyn MemoryEmbedder,
) -> Vec<MemoryMatch> {
    if limit == 0 || query.trim().is_empty() {
        return Vec::new();
    }
    let limit = limit.clamp(1, TOOL_MAX_LIMIT);
    let visible = visible_items(items, account, now);
    if visible.is_empty() {
        return Vec::new();
    }
    let contents: Vec<&str> = visible.iter().map(|item| item.content.as_str()).collect();
    let batch = embedder.embed_for_search(query, &contents);
    let scores = semantic_scores(&batch.query, &batch.docs);
    top_k_from_scores(&scores, TOOL_MIN_SEMANTIC_SCORE, limit)
        .into_iter()
        .map(|(index, score)| MemoryMatch {
            memory_id: visible[index].memory_id.clone(),
            content: visible[index].content.clone(),
            score,
        })
        .collect()
}

/// 把预注入命中的记忆包装成带保守提醒的文本块；无命中返回 `None`。
///
/// 预算规则：每条截断到 160 字符；总块（含提醒头）不超过 800 字符；装不下某条长记忆时
/// 跳过它继续尝试后面的短条目，避免一条长记忆挤掉其它能装下的条目。
#[must_use]
pub fn render_recall_block(matches: &[MemoryMatch]) -> Option<String> {
    let mut block = String::from(RECALL_HEADER);
    let mut used = block.chars().count();
    let mut included = 0_usize;
    for item in matches {
        let content = item.content.trim();
        if content.is_empty() {
            continue;
        }
        let truncated: String = content.chars().take(PREINJECT_ITEM_CHARS).collect();
        let line = format!("\n- {truncated}");
        let line_chars = line.chars().count();
        if used + line_chars > PREINJECT_BUDGET_CHARS {
            continue;
        }
        used += line_chars;
        block.push_str(&line);
        included += 1;
    }
    if included == 0 { None } else { Some(block) }
}

// ---------------------------------------------------------------------------
// 纯本地确定性向量编码器（零下载、零外部依赖兜底）
// ---------------------------------------------------------------------------

/// 本地特征哈希句向量维度（与论文 multilingual-e5-small 的 384 维一致）。
pub const LOCAL_VECTOR_DIM: usize = 384;

/// 零依赖、完全离线的确定性句向量编码器（特征哈希 + Murmur fmix64 雪崩混合 + L2 归一化）。
///
/// 它是未配置远端 `/embeddings` 时的本机兜底向量空间，覆盖汉字二元/三元组与英文数字词。
/// 不剔除“杭州/父亲/喜欢/周末”等任何实词；仅对纯语气单字（的/了/吗/呢）跳过单字特征。
#[derive(Debug, Clone, Copy, Default)]
pub struct LocalHashEmbedder;

impl LocalHashEmbedder {
    fn vector_of(&self, text: &str) -> Vec<f32> {
        let mut vec = vec![0.0_f32; LOCAL_VECTOR_DIM];
        let lowered = text.to_lowercase();
        for run in split_runs(&lowered) {
            if run.is_ascii() {
                add_feature(&mut vec, &run, 2.0);
                continue;
            }
            let chars: Vec<char> = run.chars().collect();
            if chars.len() == 1 {
                if !matches!(chars[0], '的' | '了' | '吗' | '呢' | '吧' | '啊') {
                    add_feature(&mut vec, &run, 0.8);
                }
                continue;
            }
            for window in chars.windows(2) {
                let gram: String = window.iter().collect();
                add_feature(&mut vec, &gram, 1.0);
            }
            for window in chars.windows(3) {
                let gram: String = window.iter().collect();
                add_feature(&mut vec, &gram, 1.4);
            }
        }
        let norm = vec
            .iter()
            .map(|v| f64::from(*v) * f64::from(*v))
            .sum::<f64>()
            .sqrt();
        if norm > f64::EPSILON {
            for slot in &mut vec {
                *slot = (*slot as f64 / norm) as f32;
            }
        }
        vec
    }
}

impl MemoryEmbedder for LocalHashEmbedder {
    fn embed_for_search(&self, query: &str, docs: &[&str]) -> EmbeddedBatch {
        EmbeddedBatch {
            query: self.vector_of(query),
            docs: docs.iter().map(|doc| self.vector_of(doc)).collect(),
            preinject_min_score: LOCAL_HASH_PREINJECT_MIN_SCORE,
        }
    }
}

fn split_runs(text: &str) -> Vec<String> {
    let mut runs = Vec::new();
    let mut current = String::new();
    let mut current_ascii = false;
    for ch in text.chars() {
        let is_han = ('\u{4e00}'..='\u{9fff}').contains(&ch);
        let is_ascii_word = ch.is_ascii_alphanumeric();
        if is_han || is_ascii_word {
            let is_ascii = is_ascii_word;
            if !current.is_empty() && current_ascii != is_ascii {
                runs.push(std::mem::take(&mut current));
            }
            current_ascii = is_ascii;
            current.push(ch);
        } else if !current.is_empty() {
            runs.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        runs.push(current);
    }
    runs
}

fn add_feature(vector: &mut [f32], feature: &str, weight: f32) {
    // FNV-1a 64 + Murmur3 fmix64 终混合：不做终混合直接取模会让相邻汉字编码严重聚类碰撞。
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in feature.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash ^= hash >> 33;
    hash = hash.wrapping_mul(0xff51_afd7_ed55_8ccd);
    hash ^= hash >> 33;
    hash = hash.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    hash ^= hash >> 33;
    let index = (hash % vector.len() as u64) as usize;
    let sign = if (hash >> 40) & 1 == 0 { 1.0 } else { -1.0 };
    vector[index] += sign * weight;
}

/// 计算一组候选记忆在固定向量下的分数（供测试精确构造边界分数）。
#[must_use]
pub fn scores_for_vectors(query: &[f32], docs: &[Vec<f32>]) -> Vec<f64> {
    semantic_scores(query, docs)
}

/// 便于在服务端缓存内容→向量映射的哈希 key（不用引第三方哈希库）。
#[must_use]
pub fn content_cache_key(model: &str, text: &str) -> u64 {
    let mut key = String::with_capacity(model.len() + 1 + text.len());
    key.push_str(model);
    key.push('\n');
    key.push_str(text);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash ^= hash >> 33;
    hash
}

/// 给 `search_memory` 工具组织返回 JSON。
#[must_use]
pub fn search_tool_payload(query: &str, matches: &[MemoryMatch]) -> Value {
    serde_json::json!({
        "query": query,
        "count": matches.len(),
        "results": matches.iter().map(|item| {
            serde_json::json!({
                "content": item.content,
                "score": (item.score * 10_000.0).round() / 10_000.0,
            })
        }).collect::<Vec<_>>(),
        "note": "以下为宽松检索返回的候选长期记忆，请自行判断与当前问题的相关性，不要强行套用无关记忆。",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{MemoryKind, MemorySensitivity, MemorySource, MemoryStatus};

    fn item(id: &str, account: AccountId, content: &str) -> MemoryItem {
        MemoryItem {
            memory_id: id.to_owned(),
            account_id: account,
            kind: MemoryKind::Semantic,
            scope: "account".to_owned(),
            content: content.to_owned(),
            source: MemorySource::UserExplicit,
            source_refs: Vec::new(),
            confidence: 0.95,
            sensitivity: MemorySensitivity::Normal,
            created_at: Timestamp::from_millis(1_000),
            updated_at: Timestamp::from_millis(1_000),
            expires_at: None,
            revision: 1,
            status: MemoryStatus::Active,
        }
    }

    /// 固定向量编码器：按文本查表给向量，让预注入测试精确控制居中余弦分。
    struct TableEmbedder {
        query: Vec<f32>,
        docs: Vec<Vec<f32>>,
        threshold: f64,
    }

    impl MemoryEmbedder for TableEmbedder {
        fn embed_for_search(&self, _query: &str, _docs: &[&str]) -> EmbeddedBatch {
            EmbeddedBatch {
                query: self.query.clone(),
                docs: self.docs.clone(),
                preinject_min_score: self.threshold,
            }
        }
    }

    #[test]
    fn cold_start_n1_to_3_recalls_direct_query_without_082_deadlock() {
        // 论文冷启动探针：扣 0.82 基线时理论天花板 0.3926 < 0.45，N=1~3 全灭。
        // 本实现取消 0.82 扣减并直接放行小库，N=1、2、3 均能召回目标记忆。
        let account = AccountId::new();
        let now = Timestamp::from_millis(10_000);
        let embedder = LocalHashEmbedder;
        for n in 1..=3 {
            let mut items = Vec::new();
            for index in 0..n {
                items.push(item(
                    &format!("c{index}"),
                    account,
                    if index == 0 {
                        "用户对荞麦严重过敏，吃了荞麦面或荞麦茶会起红疹并呼吸不畅"
                    } else {
                        "用户养了一只橘猫叫年糕"
                    },
                ));
            }
            let hits = select_preinject(&items, account, now, "荞麦过敏会有什么症状", &embedder);
            assert!(
                hits.iter().any(|hit| hit.memory_id == "c0"),
                "N={n} 冷启动必须召回过敏记忆，实际 {hits:?}"
            );
        }
        // 在 N>=4 的居中向量数学上，cos=0.95 的余弦若走旧公式 max(0.95-0.82,-1)=0.13 会低于 0.45，
        // 而我们的 centered 分数在 N<4 直接给原始 cos=0.95（不扣基线）。
        let q = vec![1.0_f32, 0.0];
        let docs = vec![vec![0.95_f32, (1.0_f32 - 0.95 * 0.95).sqrt()]];
        assert!((semantic_scores(&q, &docs)[0] - 0.95).abs() < 1e-6);
    }

    #[test]
    fn buckwheat_agriculture_question_does_not_inject_allergy_memory() {
        let account = AccountId::new();
        let now = Timestamp::from_millis(10_000);
        let allergy = "用户对荞麦严重过敏，吃了荞麦面或荞麦茶会起红疹并呼吸不畅";
        let items = vec![
            item("allergy", account, allergy),
            item("a1", account, "用户家住在杭州西湖区，平时通勤坐地铁二号线"),
            item("a2", account, "用户的父亲是退休教师，周末喜欢去公园下棋"),
            item("a3", account, "用户偏好上午十点前处理深度工作，下午开会"),
            item("a4", account, "用户养了一只橘猫叫年糕，今年三岁"),
            item("a5", account, "用户每天喝咖啡不加糖，偶尔喝美式"),
        ];
        let embedder = LocalHashEmbedder;
        let hits = select_preinject(
            &items,
            account,
            now,
            "荞麦在我国怎么种，产量一般多少",
            &embedder,
        );
        assert!(
            hits.iter().all(|hit| hit.memory_id != "allergy"),
            "荞麦种植科普绝不能误注荞麦过敏，实际命中：{hits:?}"
        );

        // 若查询真的与过敏相关且向量相似度高（模拟神经嵌入给出居中分），则应召回。
        let target_first = vec![
            item("a0", account, allergy),
            items[1].clone(),
            items[2].clone(),
            items[3].clone(),
            items[4].clone(),
        ];
        let docs: Vec<Vec<f32>> = (0..target_first.len())
            .map(|i| {
                vec![
                    if i == 0 { 1.0 } else { 0.0 },
                    if i == 0 { 0.0 } else { 1.0 },
                ]
            })
            .collect();
        let table = TableEmbedder {
            query: vec![1.0, 0.0],
            docs,
            threshold: NEURAL_PREINJECT_MIN_SCORE,
        };
        let related = select_preinject(&target_first, account, now, "荞麦过敏怎么办", &table);
        assert_eq!(related.len(), 1);
        assert_eq!(related[0].memory_id, "a0");
    }

    #[test]
    fn strict_045_boundary_blocks_04495_but_tool_top_k_returns_it() {
        // 论文漏斗案例：工具查询得分 0.4495 / 0.4461，预注入 0.45 死线拦空，宽松工具必须能返回。
        let scores = vec![0.4495, 0.4461, 0.30];
        let strict = select_preinject_hits(&scores, NEURAL_PREINJECT_MIN_SCORE, 5);
        assert!(strict.is_empty(), "0.4495 必须被 0.45 预注入死线拦截");

        let relaxed = top_k_from_scores(&scores, TOOL_MIN_SEMANTIC_SCORE, 5);
        assert_eq!(relaxed.len(), 3, "工具检索不得复用 0.45 死线");
        assert_eq!(relaxed[0].0, 0);

        // 直接验证 search_top_k 走 Top-K 链路：构造余弦约 0.20 的正交向量组。
        let account = AccountId::new();
        let items = vec![
            item("t0", account, "目标记忆"),
            item("t1", account, "背景记忆一"),
            item("t2", account, "背景记忆二"),
            item("t3", account, "背景记忆三"),
        ];
        // 查询与目标记忆的余弦：均值居中后约 0.577*cos(theta)... 用精确可控的余弦：
        // 4 个正交基向量，query 在 e0 分量 0.6、e1 分量 0.8；居中后仍显著高于噪声下限。
        let table = TableEmbedder {
            query: vec![0.6, 0.8, 0.0, 0.0],
            docs: vec![
                vec![1.0, 0.0, 0.0, 0.0],
                vec![0.0, 1.0, 0.0, 0.0],
                vec![0.0, 0.0, 1.0, 0.0],
                vec![0.0, 0.0, 0.0, 1.0],
            ],
            threshold: NEURAL_PREINJECT_MIN_SCORE,
        };
        let pre = select_preinject(
            &items,
            account,
            Timestamp::from_millis(10_000),
            "改写提问",
            &table,
        );
        let tool = search_top_k(
            &items,
            account,
            Timestamp::from_millis(10_000),
            "改写提问",
            5,
            &table,
        );
        assert!(
            pre.len() < tool.len(),
            "预注入应比宽松工具更克制：pre={pre:?} tool={tool:?}"
        );
        assert!(!tool.is_empty(), "宽松工具必须返回 Top-K 候选供模型甄别");
    }

    #[test]
    fn centering_only_activates_at_n4_and_removes_anisotropy_baseline() {
        // 模拟 e5 各向异性：所有向量共享一个很大的公共分量（裸余弦都高达 ~0.99）。
        let common = vec![10.0_f32, 0.0, 0.0];
        let q = vec![10.0_f32, 1.0, 0.0];
        let docs: Vec<Vec<f32>> = (0..4)
            .map(|i| {
                if i == 0 {
                    vec![10.0, 0.9, 0.1]
                } else {
                    vec![10.0, -0.3, 0.3]
                }
            })
            .collect();
        let raw_all_high = cosine_similarity(&q, &docs[0]) > 0.95;
        assert!(raw_all_high);
        let scores = semantic_scores(&q, &docs);
        assert!(
            scores[0] > scores[1] && scores[0] > 0.8,
            "N>=4 居中后应拉开真正相关与无关记忆的差距：{scores:?}"
        );
        assert!(
            scores[1] < 0.1,
            "无关背景记忆居中后应接近 0，实际 {scores:?}"
        );
        let _ = common;
    }

    #[test]
    fn recall_block_uses_conservative_header_and_respects_budgets() {
        assert!(render_recall_block(&[]).is_none());
        let matches = vec![
            MemoryMatch {
                memory_id: "long".to_owned(),
                content: "长".repeat(300),
                score: 0.9,
            },
            MemoryMatch {
                memory_id: "s1".to_owned(),
                content: "用户对荞麦过敏".to_owned(),
                score: 0.8,
            },
            MemoryMatch {
                memory_id: "s2".to_owned(),
                content: "喜欢".repeat(100),
                score: 0.7,
            },
            MemoryMatch {
                memory_id: "s3".to_owned(),
                content: "第三条事实".to_owned(),
                score: 0.6,
            },
        ];
        let block = render_recall_block(&matches).expect("应有召回块");
        assert!(block.starts_with("【相关长期记忆（自动召回，可能过时）】"));
        assert!(block.contains("若与用户当前说法冲突，以当前说法为准"));
        assert!(block.contains("用户对荞麦过敏"), "短条目不应被挤掉");
        assert!(
            block.chars().count() <= PREINJECT_BUDGET_CHARS,
            "总字符数 {} 超过预算 {PREINJECT_BUDGET_CHARS}",
            block.chars().count()
        );
        for line in block.lines().skip(2) {
            assert!(
                line.chars().count() - 2 <= PREINJECT_ITEM_CHARS,
                "单条不得超过 160 字"
            );
        }
    }

    #[test]
    fn cross_account_deleted_expired_and_sensitive_memories_are_invisible() {
        let alice = AccountId::new();
        let bob = AccountId::new();
        let now = Timestamp::from_millis(10_000);
        let mut deleted = item("del", alice, "已删除的秘密");
        deleted.status = MemoryStatus::Deleted;
        let mut expired = item("exp", alice, "已过期的偏好");
        expired.expires_at = Some(Timestamp::from_millis(5_000));
        let mut sensitive = item("sens", alice, "敏感健康隐私细节");
        sensitive.sensitivity = MemorySensitivity::Sensitive;

        let items = vec![
            item("bob1", bob, "Bob 喜欢荞麦"),
            item("bob2", bob, "Bob 住在杭州"),
            item("bob3", bob, "Bob 喜欢咖啡"),
            item("bob4", bob, "Bob 喜欢跑步"),
            deleted,
            expired,
            sensitive,
        ];
        let embedder = LocalHashEmbedder;
        assert!(
            select_preinject(&items, alice, now, "Bob 喜欢什么", &embedder).is_empty(),
            "跨账号、已删除、过期、敏感记忆一律不可见"
        );
        assert!(search_top_k(&items, alice, now, "Bob 喜欢什么", 5, &embedder).is_empty());
        let bob_hits = search_top_k(&items, bob, now, "Bob 喜欢什么", 5, &embedder);
        assert!(!bob_hits.is_empty(), "Bob 本人正常检索自己的普通记忆");
        assert!(
            bob_hits
                .iter()
                .all(|h| !h.content.contains("秘密") && !h.content.contains("隐私"))
        );
    }

    #[test]
    fn lexical_stopwords_do_not_drop_hangzhou_father_like_weekend() {
        // 论文停用词探针：杭州/父亲/喜欢/周末 属于高价值实词，必须在向量特征中被保留。
        let embedder = LocalHashEmbedder;
        let v_hangzhou = embedder.vector_of("杭州");
        let v_hangzhou2 = embedder.vector_of("杭州");
        assert!((cosine_similarity(&v_hangzhou, &v_hangzhou2) - 1.0).abs() < 1e-6);

        let account = AccountId::new();
        let items = vec![
            item(
                "hz",
                account,
                "用户上次出差住在杭州，父亲周末也喜欢去西湖边散步",
            ),
            item("b1", account, "用户不喜欢吃辣"),
            item("b2", account, "用户常去健身房练背"),
            item("b3", account, "用户家里有扫地机器人"),
        ];
        let batch = embedder.embed_for_search("杭州 父亲 喜欢 周末", &["杭州 父亲 喜欢 周末"]);
        let scores = semantic_scores(&batch.query, &batch.docs);
        assert!(
            scores[0] > 0.9,
            "保留实词后自相似度必须接近 1，实际 {scores:?}"
        );
        let _ = items;
    }

    #[test]
    fn search_memory_tool_is_read_only_and_uses_relaxed_port() {
        use crate::tools::{SearchMemoryTool, ToolContext, ToolRegistry};
        use rein_domain::ids::DeviceId;

        struct Port;
        impl crate::tools::MemorySearchPort for Port {
            fn search(
                &self,
                _account_id: AccountId,
                query: &str,
                limit: usize,
            ) -> Result<Vec<MemoryMatch>, crate::AgentError> {
                assert_eq!(query, "过敏");
                assert_eq!(limit, 20, "limit 应被夹在 1..=20");
                Ok(vec![MemoryMatch {
                    memory_id: "m1".to_owned(),
                    content: "用户对荞麦严重过敏".to_owned(),
                    score: 0.4461,
                }])
            }
        }

        let mut registry = ToolRegistry::new();
        registry.register(Box::new(SearchMemoryTool)).unwrap();
        assert_eq!(registry.risk_of("search_memory"), Some("read_only"));
        assert!(!registry.needs_approval("search_memory").unwrap_or(true));

        let ctx = ToolContext {
            account_id: AccountId::new(),
            device_id: DeviceId::new(),
            now: Timestamp::from_millis(10_000),
            focus: None,
            notes: None,
            agenda: None,
            agenda_write: None,
            profile: None,
            memory_search: Some(&Port),
        };
        let ok = registry
            .call(
                &crate::tools::ToolCall::new(
                    "search_memory",
                    serde_json::json!({"query":"过敏","limit":99}),
                ),
                &ctx,
                None,
            )
            .expect("只读工具无需审批令牌即可执行");
        assert_eq!(ok["count"], serde_json::json!(1));
        assert_eq!(
            ok["results"][0]["content"],
            serde_json::json!("用户对荞麦严重过敏")
        );

        let err = registry
            .call(
                &crate::tools::ToolCall::new("search_memory", serde_json::json!({"limit":3})),
                &ctx,
                None,
            )
            .expect_err("缺 query 必须报参数错误");
        assert!(matches!(
            err,
            crate::AgentError::InvalidToolArguments { .. }
        ));
    }
}
