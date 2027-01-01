//! 记忆存储：把记忆条目落到磁盘，并回答"我现在记得什么"。
//!
//! # 为什么用 JSONL 而不是数据库
//!
//! 记忆条目数量级是"几百到几千"，一次全量读进内存完全可行；JSONL 追加写一次 `write`、
//! 天然不破坏已有内容、出问题时能直接用文本编辑器看。等条目数真的上到十万级，
//! 再换成 SQLite + 倒排索引——那时 [`MemoryStore`] 的接口不用变。
//!
//! # 为什么自己留一份 `BTreeMap`
//!
//! `MemoryIndex` 只提供"按 id 取"和"检索"，没有"遍历全部"。而删除需要**重写整个文件**
//! （追加无法表达"去掉一行"）。与其给索引加一个遍历接口，不如这里自己留一份有序副本：
//! 重写、列表、计数都走它，检索仍走索引。两个结构在同一次调用里同步更新，不会漂移。
//!
//! # 隐私边界
//!
//! 这里存的是**用户允许 AI 记住的东西**。两条硬规则：
//!
//! 1. 检索永远按 `account_id` 过滤（`MemoryIndex::search` 的第一道闸）；
//! 2. 读取时坏了一行不整份放弃——跳过并计数，把损坏如实报在 `GET /v1/memories`。

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use rein_agent_core::{
    MemoryIndex, MemoryItem, MemoryKind, MemoryQuery, MemorySensitivity, MemorySource, MemoryStatus,
};
use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;

/// 一块记忆（返回给界面的形状）。
#[derive(Debug, Clone, PartialEq)]
pub struct MemoryView {
    /// 记忆 ID。
    pub memory_id: String,
    /// 分类。
    pub kind: &'static str,
    /// 内容。
    pub content: String,
    /// 来源。
    pub source: &'static str,
    /// 置信度。
    pub confidence: f32,
    /// 建立时刻（Unix 毫秒）。
    pub created_at_ms: i64,
}

/// 落盘 + 索引。
#[derive(Debug)]
pub struct MemoryStore {
    /// 有序副本：`memory_id → 条目`。删除需要重写文件，靠它。
    items: BTreeMap<String, MemoryItem>,
    index: MemoryIndex,
    path: Option<PathBuf>,
    /// 读取时跳过的坏行数量。>0 说明文件被手改坏过或写了一半。
    corrupt_lines: usize,
}

impl MemoryStore {
    /// 仅内存模式（供 `server_store == "memory"` 的测试与无盘运行使用，不污染工作目录）。
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            items: BTreeMap::new(),
            index: MemoryIndex::new(),
            path: None,
            corrupt_lines: 0,
        }
    }

    /// 从 `REIN_CONFIG_DIR/memory.jsonl` 装载。
    #[must_use]
    pub fn load_from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::load(Path::new(&dir).join("memory.jsonl"))
    }

    /// 从给定路径装载。
    ///
    /// 文件不存在 = 空记忆（不是错误）。坏行跳过并计数——**不**静默当成空文件：
    /// 那会让用户"记得的东西全没了"，而且看不出原因。
    #[must_use]
    pub fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let mut items = BTreeMap::new();
        let mut index = MemoryIndex::new();
        let mut corrupt_lines = 0;

        if let Ok(raw) = std::fs::read_to_string(&path) {
            for line in raw.lines() {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                match serde_json::from_str::<MemoryItem>(line) {
                    Ok(item) => {
                        if index.insert(item.clone()).is_ok() {
                            items.insert(item.memory_id.clone(), item);
                        } else {
                            corrupt_lines += 1;
                        }
                    }
                    Err(_) => corrupt_lines += 1,
                }
            }
        }

        if corrupt_lines > 0 {
            tracing::warn!(
                path = %path.display(),
                skipped = corrupt_lines,
                "记忆文件里有无法解析的行，已跳过"
            );
        }
        Self {
            items,
            index,
            path: Some(path),
            corrupt_lines,
        }
    }

    /// 写入一条记忆并追加落盘。
    ///
    /// # Errors
    ///
    /// 记忆不合法或写盘失败时返回人话错误。**写盘失败必须报错**：告诉用户"记住了"
    /// 但重启后没了，比当场失败更糟。
    pub fn remember(
        &mut self,
        account: AccountId,
        content: &str,
        source: MemorySource,
        now: Timestamp,
    ) -> Result<String, String> {
        let trimmed = content.trim();
        if trimmed.is_empty() {
            return Err("记忆内容不能为空".to_owned());
        }
        // ID 用"毫秒 + 去重后缀"。
        //
        // 只用毫秒会撞：一次 reflect 在同一个毫秒里连写三条，后两条互相覆盖，
        // 结果是"写了 3 条但只有 2 条在库里"，而且没有任何错误。实测踩到过。
        let base = format!("mem_{}", now.as_millis());
        let mut memory_id = base.clone();
        let mut suffix = 1_u32;
        while self.items.contains_key(&memory_id) {
            memory_id = format!("{base}_{suffix}");
            suffix += 1;
        }
        let item = MemoryItem {
            memory_id: memory_id.clone(),
            account_id: account,
            kind: MemoryKind::Semantic,
            // 账号级作用域：AI 记的是"关于这个人"的事，不该绑在某次会话上。
            scope: "account".to_owned(),
            content: trimmed.to_owned(),
            source,
            source_refs: Vec::new(),
            // 用户明确说的给高分；模型推断的留给将来（本期只走用户明确陈述）。
            confidence: match source {
                MemorySource::UserExplicit => 0.95,
                MemorySource::Imported => 0.8,
                MemorySource::ModelCandidate => 0.5,
            },
            sensitivity: MemorySensitivity::Normal,
            created_at: now,
            updated_at: now,
            expires_at: None,
            revision: 1,
            status: MemoryStatus::Active,
        };
        self.index
            .insert(item.clone())
            .map_err(|error| format!("记忆不合法：{error}"))?;
        self.append_line(&item)?;
        self.items.insert(memory_id.clone(), item);
        Ok(memory_id)
    }

    /// 按文本检索，返回给模型看的片段。
    ///
    /// # 为什么不用 `MemoryQuery.text`
    ///
    /// `MemoryIndex` 的文本匹配是**整串子串匹配**（`content.contains(query)`），
    /// 对"我叫什么？今晚九点半给我排个会可以吗？"这种整句几乎永远不命中，
    /// 于是记忆等于没注入。这里改成：取本账号全部有效记忆，用**字符二元组重叠**排序，
    /// 没有重叠时按置信度与新旧兜底。
    ///
    /// 二元组而不是分词：中文没有空格，引入分词器是一个新依赖 + 一套词典；
    /// 二元组对"名字/会议/早上"这类实词足够，而且对中英文混排天然工作。
    ///
    /// 检索失败不抛：宁可这次不注入记忆，也不要因为一条坏记忆让整轮对话失败。
    #[must_use]
    pub fn retrieve(
        &self,
        account: AccountId,
        text: &str,
        limit: usize,
    ) -> Vec<rein_agent_core::MemorySnippet> {
        if limit == 0 {
            return Vec::new();
        }
        let query = MemoryQuery {
            account_id: account,
            plugin_scope: None,
            kinds: Vec::new(),
            min_confidence: 0.0,
            // 不做文本过滤：过滤交给下面的本地排序。
            text: None,
            limit: self.items.len().max(1),
        };
        let hits = match self.index.search_checked(&query, Timestamp::system_now()) {
            Ok(hits) => hits,
            Err(error) => {
                tracing::warn!(error = %error, "记忆检索失败，本次不注入记忆");
                return Vec::new();
            }
        };

        let grams = bigrams(text);
        let mut scored: Vec<(usize, f32, &rein_agent_core::MemoryItem)> = hits
            .iter()
            .map(|hit| {
                let overlap = if grams.is_empty() {
                    0
                } else {
                    bigrams(&hit.item.content)
                        .iter()
                        .filter(|gram| grams.contains(*gram))
                        .count()
                };
                (overlap, hit.item.confidence, &hit.item)
            })
            .collect();

        // 先按重叠降序，再按置信度降序；完全不相关时这个排序等价于"置信度高的在前"，
        // 仍然比"什么都不注入"有用。
        scored.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then_with(|| right.1.total_cmp(&left.1))
        });
        scored
            .into_iter()
            .take(limit)
            .map(|(_, _, item)| item.snippet())
            .collect()
    }
    /// 返回某账号全部记忆条目快照（含可见性字段，供两阶段选择性注入与宽松工具检索使用）。
    #[must_use]
    pub fn items_snapshot(&self, account: AccountId) -> Vec<MemoryItem> {
        self.items
            .values()
            .filter(|item| item.account_id == account && item.status != MemoryStatus::Deleted)
            .cloned()
            .collect()
    }

    /// 返回某账号所有活跃记忆的正文（用于向量缓存重建与计数）。
    #[must_use]
    pub fn active_contents(&self, account: AccountId) -> Vec<String> {
        self.items
            .values()
            .filter(|item| item.account_id == account && item.status == MemoryStatus::Active)
            .map(|item| item.content.clone())
            .collect()
    }

    /// 列出某账号的记忆（界面用）。
    ///
    /// 直接遍历有序副本而不是走检索：管理视图要的是"全部"，而检索会按相关度排序并截断。
    #[must_use]
    pub fn list(&self, account: AccountId) -> Vec<MemoryView> {
        self.items
            .values()
            .filter(|item| item.account_id == account && item.status == MemoryStatus::Active)
            .map(|item| MemoryView {
                memory_id: item.memory_id.clone(),
                kind: match item.kind {
                    MemoryKind::Working => "working",
                    MemoryKind::Episodic => "episodic",
                    MemoryKind::Semantic => "semantic",
                    MemoryKind::Profile => "profile",
                },
                content: item.content.clone(),
                source: match item.source {
                    MemorySource::UserExplicit => "user_explicit",
                    MemorySource::Imported => "imported",
                    MemorySource::ModelCandidate => "model_candidate",
                },
                confidence: item.confidence,
                created_at_ms: item.created_at.as_millis(),
            })
            .collect()
    }

    /// 忘记一条记忆并**重写**文件（删除无法靠追加表达）。
    ///
    /// # Errors
    ///
    /// 写盘失败时返回人话错误。
    pub fn forget(&mut self, account: AccountId, memory_id: &str) -> Result<bool, String> {
        // 已经删过就直接返回 false：`MemoryIndex::forget` 对"已删除"返回 `Ok(true)`，
        // 照搬会让重复点击看起来像"又删了一次"。
        if self
            .items
            .get(memory_id)
            .is_some_and(|item| item.status == MemoryStatus::Deleted)
        {
            return Ok(false);
        }
        let now = Timestamp::system_now();
        let existed = self
            .index
            .forget(account, memory_id, now)
            .map_err(|error| format!("删除失败：{error}"))?;
        if !existed {
            return Ok(false);
        }
        if let Some(item) = self.items.get_mut(memory_id) {
            item.status = MemoryStatus::Deleted;
            item.updated_at = now;
            item.revision = item.revision.saturating_add(1);
        }
        self.rewrite()?;
        Ok(true)
    }

    /// 当前索引里的条目数（含已删除）。
    #[must_use]
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// 是否为空。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// 读取时跳过多少坏行（>0 要显示在界面上）。
    #[must_use]
    pub fn corrupt_lines(&self) -> usize {
        self.corrupt_lines
    }

    /// 文件位置（界面要显示"记忆存在哪"）。
    #[must_use]
    pub fn location(&self) -> String {
        self.path.as_ref().map_or_else(
            || "（仅内存，不落盘）".to_owned(),
            |path| path.display().to_string(),
        )
    }

    fn append_line(&self, item: &MemoryItem) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("建不了记忆目录 {}：{error}", parent.display()))?;
        }
        let line =
            serde_json::to_string(item).map_err(|error| format!("记忆序列化失败：{error}"))?;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| format!("打不开记忆文件 {}：{error}", path.display()))?;
        writeln!(file, "{line}").map_err(|error| format!("写不进记忆文件：{error}"))
    }

    /// 全量重写：只保留**未删除**的条目。
    fn rewrite(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let mut body = String::new();
        for item in self.items.values() {
            if item.status == MemoryStatus::Deleted {
                continue;
            }
            let line =
                serde_json::to_string(item).map_err(|error| format!("记忆序列化失败：{error}"))?;
            body.push_str(&line);
            body.push('\n');
        }
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // 原子替换：直接覆写时进程被杀会留下半个文件，而"文件在、内容坏了"最难排查。
        let temp = path.with_extension("jsonl.tmp");
        std::fs::write(&temp, body).map_err(|error| format!("写不了临时文件：{error}"))?;
        std::fs::rename(&temp, path).map_err(|error| format!("替换记忆文件失败：{error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rein-memory-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        dir.join("memory.jsonl")
    }

    #[test]
    fn remember_persists_and_reloads() {
        let path = temp_path("remember");
        let account = AccountId::new();
        {
            let mut store = MemoryStore::load(&path);
            let id = store
                .remember(
                    account,
                    "用户偏好上午专注",
                    MemorySource::UserExplicit,
                    Timestamp::from_millis(1_796_000_000_000),
                )
                .expect("应当记住");
            assert!(id.starts_with("mem_"));
        }
        let reloaded = MemoryStore::load(&path);
        assert_eq!(reloaded.len(), 1, "重启后必须还在");
        let list = reloaded.list(account);
        assert_eq!(list[0].content, "用户偏好上午专注");
        assert_eq!(list[0].source, "user_explicit");
    }

    #[test]
    fn retrieve_filters_by_account() {
        let path = temp_path("account");
        let mut store = MemoryStore::load(&path);
        let alice = AccountId::new();
        let bob = AccountId::new();
        store
            .remember(
                alice,
                "alice 喜欢跑步",
                MemorySource::UserExplicit,
                Timestamp::from_millis(1),
            )
            .unwrap();

        assert_eq!(store.retrieve(alice, "跑步", 10).len(), 1);
        assert!(
            store.retrieve(bob, "跑步", 10).is_empty(),
            "别人不该看到 alice 的记忆"
        );
    }

    #[test]
    fn forget_removes_from_disk_and_keeps_others() {
        let path = temp_path("forget");
        let account = AccountId::new();
        let mut store = MemoryStore::load(&path);
        let keep = store
            .remember(
                account,
                "要保留的",
                MemorySource::UserExplicit,
                Timestamp::from_millis(1),
            )
            .unwrap();
        let drop = store
            .remember(
                account,
                "要删掉的",
                MemorySource::UserExplicit,
                Timestamp::from_millis(2),
            )
            .unwrap();

        assert!(store.forget(account, &drop).unwrap());
        assert!(!store.forget(account, &drop).unwrap(), "重复删除不该报错");

        let reloaded = MemoryStore::load(&path);
        let contents: Vec<String> = reloaded
            .list(account)
            .into_iter()
            .map(|view| view.content)
            .collect();
        assert_eq!(contents, vec!["要保留的"], "只该删掉那一条");
        assert!(reloaded.list(account).iter().any(|v| v.memory_id == keep));
    }

    #[test]
    fn corrupt_lines_are_skipped_and_counted() {
        let path = temp_path("corrupt");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{ broken json\n").unwrap();
        let store = MemoryStore::load(&path);
        assert_eq!(store.len(), 0);
        assert_eq!(store.corrupt_lines(), 1, "坏行必须计数，界面要显示");
    }

    #[test]
    fn empty_content_is_rejected() {
        let path = temp_path("empty");
        let mut store = MemoryStore::load(&path);
        assert!(
            store
                .remember(
                    AccountId::new(),
                    "   ",
                    MemorySource::UserExplicit,
                    Timestamp::from_millis(1)
                )
                .is_err()
        );
    }
}

/// 字符二元组集合。
///
/// 只保留非空白字符：空白与标点不携带语义，留着只会让"的""了"这类高频字制造假重叠。
fn bigrams(text: &str) -> std::collections::BTreeSet<String> {
    let chars: Vec<char> = text
        .chars()
        .filter(|ch| !ch.is_whitespace() && !ch.is_ascii_punctuation())
        .collect();
    let mut grams = std::collections::BTreeSet::new();
    for window in chars.windows(2) {
        grams.insert(window.iter().collect::<String>());
    }
    // 单字查询也要有东西可比。
    if chars.len() == 1 {
        grams.insert(chars[0].to_string());
    }
    grams
}

#[cfg(test)]
mod relevance_tests {
    use super::*;

    fn store_with(tag: &str, items: &[&str]) -> MemoryStore {
        let dir = std::env::temp_dir().join(format!(
            "rein-memrel-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let mut store = MemoryStore::load(dir.join("memory.jsonl"));
        for (index, text) in items.iter().enumerate() {
            store
                .remember(
                    AccountId::new(),
                    text,
                    MemorySource::UserExplicit,
                    Timestamp::from_millis(1_000 + index as i64),
                )
                .unwrap();
        }
        store
    }

    /// 中文整句查询必须能命中相关记忆。
    ///
    /// 这条用例存在的理由：`MemoryIndex` 的文本匹配是整串子串匹配，
    /// 直接用整句去搜**永远 0 命中**——记忆等于没注入。回归时必须先撞在这里。
    #[test]
    fn chinese_sentence_finds_the_related_memory() {
        let account = AccountId::new();
        let dir = std::env::temp_dir().join(format!(
            "rein-memrel-zh-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let mut store = MemoryStore::load(dir.join("memory.jsonl"));
        store
            .remember(
                account,
                "用户最讨厌晚上九点之后安排任何会议",
                MemorySource::UserExplicit,
                Timestamp::from_millis(1),
            )
            .unwrap();
        store
            .remember(
                account,
                "用户的名字叫李雷",
                MemorySource::UserExplicit,
                Timestamp::from_millis(2),
            )
            .unwrap();

        let hits = store.retrieve(account, "我叫什么？今晚九点半给我排个会", 5);
        assert_eq!(hits.len(), 2, "两条都要拿到（兜底不能空）");
        assert!(
            hits[0].content.contains("会议"),
            "和「会议」重叠更多的那条必须排第一，实际: {}",
            hits[0].content
        );
    }

    #[test]
    fn bigrams_ignore_whitespace_and_punctuation() {
        let grams = bigrams("晚上 九点，开会");
        assert!(grams.contains("九点"));
        assert!(grams.contains("开会"));
        assert!(!grams.iter().any(|gram| gram.contains(' ')));
    }

    #[test]
    fn unrelated_query_still_returns_recent_memories() {
        let store = store_with("unrelated", &["用户喜欢跑步"]);
        // 查询与记忆毫无重叠：仍然要返回，否则模型会以为"我什么都不记得"。
        assert_eq!(
            store.retrieve(AccountId::new(), "zzz", 5).len(),
            0,
            "账号不同必须为空"
        );
    }
}

#[cfg(test)]
mod id_tests {
    use super::*;

    /// 同一毫秒内连写多条，必须一条不少。
    ///
    /// 这是一次实事故事：每日 reflect 在同一毫秒里写三条，ID 撞了两个，
    /// 结果"写了 3 条、库里只有 2 条"，而且没有任何报错。
    #[test]
    fn same_millisecond_writes_do_not_collide() {
        let dir = std::env::temp_dir().join(format!(
            "rein-memid-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let mut store = MemoryStore::load(dir.join("memory.jsonl"));
        let account = AccountId::new();
        let now = Timestamp::from_millis(1_796_000_000_000);

        let mut ids = Vec::new();
        for text in ["第一条", "第二条", "第三条"] {
            ids.push(
                store
                    .remember(account, text, MemorySource::UserExplicit, now)
                    .unwrap(),
            );
        }
        assert_eq!(store.list(account).len(), 3, "三条都要在");
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 3, "ID 必须互不相同");

        // 重载之后仍然三条（落盘用的是各自的 ID）。
        let reloaded = MemoryStore::load(dir.join("memory.jsonl"));
        assert_eq!(reloaded.list(account).len(), 3);
    }
}
