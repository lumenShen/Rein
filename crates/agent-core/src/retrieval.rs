//! 长记忆检索层（内存占位实现，见规范 5.4「AI 长记忆」）。
//!
//! 本模块只负责**检索语义**：可见性过滤、分类/置信度过滤、打分与稳定排序。
//! 它不碰存储、索引与向量库：生产实现应把 [`MemoryIndex`] 换成真正的倒排/向量
//! 索引，但**可见性过滤必须先于任何打分**，因为一旦向量召回把别的账号或别的
//! 插件的记忆带进上下文，后面的过滤器已经晚了（内容可能已被模型读到或写进日志）。
//!
//! 为什么检索**必须先过 [`MemoryItem::visible_to`]**：
//!
//! - `validate()` 只校验结构与置信度，**不**检查账号、状态与过期时间；
//! - 跨账号隔离优先于一切排序与相关性：账号不符的记忆即使语义最相关也不能出现；
//! - `Deleted` 是“忘记此事”的结果，索引里可能还有残影，必须在检索出口再挡一次；
//! - 敏感记忆默认不用于跨插件检索，只有作用域完全一致（`plugin_scope == scope`）才可见；
//! - 过期记忆（`expires_at <= now`）不得进入模型上下文。
//!
//! 所以 [`MemoryIndex::search`] 的第一道过滤器就是 `visible_to`，之后才看
//! `kinds`、`min_confidence` 与文本匹配。
//!
//! 打分优先级（规范 5.4：作用域精确匹配 > 置信度 > 更新时间新）用权重实现为
//! 严格字典序：作用域 `0.55`、置信度 `0.30`、新鲜度 `0.15`，因此
//! 作用域精确命中的最低分（0.55）也高于未命中项的理论最高分（0.45），
//! 而置信度的最大贡献（0.30）又高于新鲜度（0.15）。

use std::collections::BTreeMap;

use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;

use crate::error::AgentError;
use crate::memory::{MemoryItem, MemoryKind, MemoryStatus};

/// 作用域精确匹配权重。必须大于置信度与新鲜度权重之和，才能保证字典序。
const SCOPE_WEIGHT: f32 = 0.55;
/// 置信度权重。
const CONFIDENCE_WEIGHT: f32 = 0.30;
/// 新鲜度权重。
const RECENCY_WEIGHT: f32 = 0.15;
/// 新鲜度衰减窗口：30 天后不再贡献分数。
const RECENCY_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// “较新”的展示阈值：7 天。
const RECENT_WINDOW_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// 检索查询。
///
/// `plugin_scope` 是**当前调用方的作用域**（例如 `plugin:rein.timetable`），
/// 不是过滤条件：它决定敏感记忆是否可见，并参与“作用域精确匹配”打分。
#[derive(Debug, Clone, PartialEq)]
pub struct MemoryQuery {
    /// 检索发起账号；跨账号记忆一律不可见。
    pub account_id: AccountId,
    /// 当前插件/会话作用域；`None` 表示无已知作用域（敏感记忆因此不可见）。
    pub plugin_scope: Option<String>,
    /// 分类过滤；空表示不过滤。
    pub kinds: Vec<MemoryKind>,
    /// 置信度下限（含），默认 `0.0`。
    pub min_confidence: f32,
    /// 文本查询词；`None` 或空串表示不做文本过滤。
    pub text: Option<String>,
    /// 结果上限；`0` 表示不返回任何结果（不是“不限”）。
    pub limit: usize,
}

impl MemoryQuery {
    /// 以默认值构造账号级查询（无作用域、不过滤、`limit = 20`）。
    #[must_use]
    pub fn new(account_id: AccountId) -> Self {
        Self {
            account_id,
            plugin_scope: None,
            kinds: Vec::new(),
            min_confidence: 0.0,
            text: None,
            limit: 20,
        }
    }

    /// 校验查询参数。
    ///
    /// # Errors
    ///
    /// `min_confidence` 不是 `0.0..=1.0` 内的有限数（含 `NaN`）时返回
    /// [`AgentError::InvalidQuery`]。
    pub fn validate(&self) -> Result<(), AgentError> {
        if !(0.0..=1.0).contains(&self.min_confidence) {
            return Err(AgentError::InvalidQuery(
                "min_confidence 必须位于 0.0..=1.0 且不能是 NaN",
            ));
        }
        Ok(())
    }
}

/// 带分数与命中原因的记忆条目。
#[derive(Debug, Clone, PartialEq)]
pub struct ScoredMemory {
    /// 命中的记忆。
    pub item: MemoryItem,
    /// 综合得分，落在 `0.0..=1.0`。
    pub score: f32,
    /// 中文命中原因，便于 UI 解释“为什么这条记忆进入了上下文”。
    pub reason: String,
}

/// 内存记忆索引。
///
/// `memory_id` 全局唯一（`mem_<uuid>`）。重复插入同一 `memory_id` 属于
/// “同一账号的更新覆盖”；不同账号用同一 `memory_id` 覆盖会被拒绝，
/// 避免一次错误的写入把记忆“搬家”到别的账号。
#[derive(Debug, Default, Clone)]
pub struct MemoryIndex {
    items: BTreeMap<String, MemoryItem>,
}

impl MemoryIndex {
    /// 空索引。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 插入或覆盖记忆。
    ///
    /// # Errors
    ///
    /// - 结构与置信度非法：[`MemoryItem::validate`] 的错误；
    /// - 同一 `memory_id` 已被其它账号占用：[`AgentError::MemoryNotFound`]。
    ///
    /// 跨账号冲突**故意**复用“不存在”这个错误：`MemoryNotFound` 与 `forget`/`correct`
    /// 的失败语义一致，避免调用方通过错误类型判断“这个 id 在别的账号下是否存在”，
    /// 从而把索引变成跨账号探测工具。
    pub fn insert(&mut self, item: MemoryItem) -> Result<(), AgentError> {
        item.validate()?;
        if let Some(existing) = self.items.get(&item.memory_id)
            && existing.account_id != item.account_id
        {
            // 不接受、不覆盖，也不透露占用者的任何信息。
            return Err(AgentError::MemoryNotFound);
        }
        self.items.insert(item.memory_id.clone(), item);
        Ok(())
    }

    /// 按 id 取记忆（含已删除项，供审计/管理视图使用；检索**不**走这里）。
    #[must_use]
    pub fn get(&self, memory_id: &str) -> Option<&MemoryItem> {
        self.items.get(memory_id)
    }

    /// 索引中的条目数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// 索引是否为空。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// 检索。
    ///
    /// 查询参数非法（[`MemoryQuery::validate`]）时返回空集而不是 panic：
    /// 服务端不能因为一个坏查询崩掉整条连接。需要区分“空结果”与“参数非法”时
    /// 用 [`MemoryIndex::search_checked`]。
    #[must_use]
    pub fn search(&self, query: &MemoryQuery, now: Timestamp) -> Vec<ScoredMemory> {
        self.search_checked(query, now).unwrap_or_default()
    }

    /// 检索（返回结构化错误版本）。
    ///
    /// 过滤顺序固定：`visible_to` → `kinds` → `min_confidence` → 文本匹配，
    /// 然后打分、按 `(score desc, updated_at desc, id asc)` 排序并截断 `limit`。
    ///
    /// # Errors
    ///
    /// 查询参数非法时返回 [`AgentError::InvalidQuery`]。
    pub fn search_checked(
        &self,
        query: &MemoryQuery,
        now: Timestamp,
    ) -> Result<Vec<ScoredMemory>, AgentError> {
        query.validate()?;
        if query.limit == 0 {
            return Ok(Vec::new());
        }

        // 文本查询词统一小写一次，循环内只对内容做小写化。
        // 说明：这只是内存占位的子串匹配，生产实现替换为倒排索引或向量检索。
        let needle = query
            .text
            .as_deref()
            .map(str::to_lowercase)
            .filter(|needle| !needle.is_empty());

        let mut hits: Vec<ScoredMemory> = Vec::new();
        for item in self.items.values() {
            // 第一道也是唯一不可绕过的一道：账号 / 删除 / 过期 / 敏感作用域。
            if !item.visible_to(query.account_id, query.plugin_scope.as_deref(), now) {
                continue;
            }
            if !query.kinds.is_empty() && !query.kinds.contains(&item.kind) {
                continue;
            }
            if item.confidence < query.min_confidence {
                continue;
            }
            let text_hit = match &needle {
                Some(needle) => item.content.to_lowercase().contains(needle.as_str()),
                None => false,
            };
            if needle.is_some() && !text_hit {
                continue;
            }
            hits.push(score_item(item, query, now, text_hit));
        }

        // 稳定排序：分数降序 → 更新时间降序 → id 升序。三个键全序，结果可复现。
        hits.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| b.item.updated_at.cmp(&a.item.updated_at))
                .then_with(|| a.item.memory_id.cmp(&b.item.memory_id))
        });
        hits.truncate(query.limit);
        Ok(hits)
    }

    /// “忘记此事”：把记忆标记为 [`MemoryStatus::Deleted`]。
    ///
    /// 返回是否命中该账号的这条记忆。账号不符或不存在都返回 `false`——
    /// 不区分“不存在”与“属于别人”，避免通过返回值探测其它账号的 `memory_id`。
    /// 已删除时重复调用返回 `true`（幂等，不重复改时间戳以外的东西）。
    ///
    /// 真正的“忘记”还要处理索引、派生摘要与备份；本层只负责主记录状态。
    ///
    /// # Errors
    ///
    /// 当前实现不产生错误；保留 `Result` 是为了给未来的索引同步留出失败通道。
    pub fn forget(
        &mut self,
        account_id: AccountId,
        memory_id: &str,
        now: Timestamp,
    ) -> Result<bool, AgentError> {
        let Some(item) = self.items.get_mut(memory_id) else {
            return Ok(false);
        };
        if item.account_id != account_id {
            return Ok(false);
        }
        if item.status == MemoryStatus::Deleted {
            return Ok(true);
        }
        item.status = MemoryStatus::Deleted;
        item.updated_at = now;
        item.revision = item.revision.saturating_add(1);
        Ok(true)
    }

    /// “更正”：用新内容替换旧内容。
    ///
    /// 语义（规范 5.4：用户更正优先于旧记忆）：
    /// - 内容替换；
    /// - `confidence`、`status`、`source`、账号与作用域**保持不变**——更正不改
    ///   记忆的可信度与归属，来源的重新判定应由调用方用完整条目重新 `insert`；
    /// - `updated_at` 推进到 `now`，`revision` 自增；
    /// - 旧版本进入历史由存储层负责，本层只保留最新一份。
    ///
    /// # Errors
    ///
    /// - 新内容为空白：[`AgentError::EmptyMemory`]；
    /// - 记忆不存在、属于其它账号或已 `Deleted`：[`AgentError::MemoryNotFound`]。
    ///   已删除记忆视为不存在，不能被“更正”复活。
    pub fn correct(
        &mut self,
        account_id: AccountId,
        memory_id: &str,
        new_content: &str,
        now: Timestamp,
    ) -> Result<MemoryItem, AgentError> {
        if new_content.trim().is_empty() {
            return Err(AgentError::EmptyMemory);
        }
        let Some(item) = self.items.get_mut(memory_id) else {
            return Err(AgentError::MemoryNotFound);
        };
        if item.account_id != account_id || item.status == MemoryStatus::Deleted {
            return Err(AgentError::MemoryNotFound);
        }
        item.content = new_content.to_owned();
        item.updated_at = now;
        item.revision = item.revision.saturating_add(1);
        Ok(item.clone())
    }
}

/// 给一条已经通过可见性与过滤条件的记忆打分。
fn score_item(
    item: &MemoryItem,
    query: &MemoryQuery,
    now: Timestamp,
    text_hit: bool,
) -> ScoredMemory {
    let scope_exact = query.plugin_scope.as_deref() == Some(item.scope.as_str());
    let confidence = item.confidence.clamp(0.0, 1.0);
    let age_ms = now
        .as_millis()
        .saturating_sub(item.updated_at.as_millis())
        .max(0);
    let recency = if age_ms >= RECENCY_WINDOW_MS {
        0.0
    } else {
        1.0 - (age_ms as f32 / RECENCY_WINDOW_MS as f32)
    };

    let scope_part = if scope_exact { SCOPE_WEIGHT } else { 0.0 };
    let score =
        (scope_part + CONFIDENCE_WEIGHT * confidence + RECENCY_WEIGHT * recency).clamp(0.0, 1.0);

    let mut parts: Vec<String> = Vec::new();
    if scope_exact {
        parts.push(format!("作用域精确匹配 {}", item.scope));
    }
    if text_hit {
        parts.push("内容命中查询词".to_owned());
    }
    parts.push(format!("置信度 {confidence:.2}"));
    if age_ms <= RECENT_WINDOW_MS {
        parts.push("7 天内更新".to_owned());
    } else if age_ms < RECENCY_WINDOW_MS {
        parts.push("30 天内更新".to_owned());
    } else {
        parts.push("更新时间较早".to_owned());
    }

    ScoredMemory {
        item: item.clone(),
        score,
        reason: parts.join("；"),
    }
}
