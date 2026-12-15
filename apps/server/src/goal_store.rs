//! 目标循环（EffiBuddy `/goal` 的 Rein 版本）：一个目标自动一轮接一轮推进，直到
//! 模型调用 `goal` 报告完成、报告必须由用户处理，或用户停止。
//!
//! 与 EffiBuddy 的差异只有一处：**没有轮次上限**。宿主按“上一轮结束、目标还没
//! 提交结果”自然续跑；不再有一个 20 轮的预算把任务腰斩。用户随时可以停止，模型
//! 也可以在目标达成后自行结束——这比一个拍脑袋的数字更可靠。
//!
//! 每一轮仍是一个独立的 Run（有各自的消息、事件与终态）。这样界面能逐轮看到
//! 进度，服务重启也不会留下一个永远 running 的假 Run。目标记录落盘在
//! `<REIN_CONFIG_DIR>/goals.json`；重启后“运行中”的目标会变成可恢复的“等待中”，
//! 而不是自动烧模型。
//!
//! 状态只由宿主改：模型通过 `goal` 工具提交的是**意图**，真正的 `Finished` /
//! `Waiting` 由这里写入。模型不能自己决定循环生死。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rein_domain::ids::{AccountId, ConversationId, RunId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

/// 目标状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    /// 循环可以自动开始下一轮。
    Running,
    /// 模型报告必须由用户处理（或应用重启后待恢复）。
    Waiting,
    /// 目标已完成并验证。
    Finished,
    /// 用户停止，或某一轮失败后暂停。
    Stopped,
}

impl GoalStatus {
    /// 是否还能自动续跑。
    #[must_use]
    pub const fn auto_runs(self) -> bool {
        matches!(self, Self::Running)
    }

    /// 是否可以向模型暴露 `goal` 工具。
    #[must_use]
    pub const fn loop_open(self) -> bool {
        matches!(self, Self::Running | Self::Waiting)
    }

    /// 是否允许用户点击“继续”。
    #[must_use]
    pub const fn resumable(self) -> bool {
        matches!(self, Self::Waiting | Self::Stopped)
    }

    /// 给界面看的人话标签。
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Running => "运行中",
            Self::Waiting => "等待你处理",
            Self::Finished => "已完成",
            Self::Stopped => "已暂停",
        }
    }
}

/// 一条目标循环记录。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GoalRecord {
    pub goal_id: String,
    #[serde(skip_serializing, default)]
    pub account_id: AccountId,
    pub conversation_id: ConversationId,
    /// 用户原话，模型不得改写目标本身。
    pub objective: String,
    pub status: GoalStatus,
    /// 当前（或最后一轮）轮次，从 1 起。
    pub round: u32,
    /// 完成总结 / 阻塞原因 / 停止原因。
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub active_run: Option<RunId>,
    #[serde(default)]
    pub created_at_ms: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
}

impl GoalRecord {
    /// 状态的人话标签。
    #[must_use]
    pub const fn status_label(&self) -> &'static str {
        self.status.label()
    }

    /// 给模型的系统提示段：每轮都要让模型知道目标原文与当前轮次。
    ///
    /// 模型不需要自己判断“要不要继续”——循环由宿主自动推进，它只需要做事并
    /// 在完成/被阻塞时调用 `goal`。
    #[must_use]
    pub fn system_section(&self) -> String {
        format!(
            "## Goal loop（第 {round} 轮，无轮次上限）\n\
             用户启动了目标循环。宿主会在每一轮结束后自动继续，你不需要问“要不要继续”。\n\
             目标（用户原话）：\n{objective}\n\
             规则：\n\
             1. 每一轮都要有实质进展；不要只复述计划，也不要重复上一轮已完成的工作。\n\
             2. 目标完全达成并验证后，调用 `goal` 工具，action=finish，在 summary 里写交付物与验证方式。\n\
             3. 只有当下一步确实必须由用户做（密码、登录、需要本人去做的操作、只有他能提供的文件）时，\n\
                才调用 `goal`，action=blocked，在 reason 里写清楚用户要做什么。循环会暂停等待他。\n\
             4. 绝不要为了提前结束而报告 finish，也不要停下来问要不要继续。\n",
            round = self.round,
            objective = self.objective.trim(),
        )
    }

    /// 一轮结束但尚未提交目标结果时，给下一轮用的提示（不写入用户消息，只交给模型）。
    #[must_use]
    pub fn continuation_prompt(&self) -> String {
        format!(
            "[Goal loop · 第 {round} 轮]\n\
             上一轮结束时没有提交目标结果，宿主自动继续循环。\n\n\
             目标（用户原话）：\n{objective}\n\n\
             这一轮请先用最便宜的可信方式确认当前真实状态（文件是否存在、测试是否通过、上一次结果是什么），不要假设上一轮已经完成。然后做下一件实质工作。\n\
             达成并验证后调用 `goal`（action=finish）；只有必须由用户处理时才调用 `goal`（action=blocked）。",
            round = self.round,
            objective = self.objective.trim(),
        )
    }

    /// 用户处理后点击“继续”时给模型的提示。
    #[must_use]
    pub fn resume_prompt(&self) -> String {
        let reason = self.note.as_deref().unwrap_or("（之前没有记录原因）");
        format!(
            "[Goal loop · 第 {round} 轮 · 用户已处理阻塞]\n\
             用户已经处理了下面的阻塞，请继续目标。\n\n\
             目标（用户原话）：\n{objective}\n\n\
             之前的阻塞：\n{reason}\n\n\
             重新确认被阻塞的状态，然后继续。达成后调用 `goal`（action=finish）；如果又出现新的、只能由用户处理的问题，再次 action=blocked。",
            round = self.round,
            objective = self.objective.trim(),
        )
    }
}

/// 一次成功 Run 结束后决定是否继续。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalContinuation {
    pub goal: GoalRecord,
    pub prompt: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct GoalDoc {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    goals: Vec<StoredGoal>,
}

#[derive(Debug, Serialize, Deserialize)]
struct StoredGoal {
    account_id: AccountId,
    #[serde(flatten)]
    record: GoalRecord,
}

/// 目标循环存储。
#[derive(Debug)]
pub struct GoalStore {
    /// `(账号, 会话) → 该会话最近的一条目标`。每条会话最多一条，重新 `/goal` 覆盖旧的。
    goals: BTreeMap<(AccountId, ConversationId), GoalRecord>,
    path: Option<PathBuf>,
}

impl GoalStore {
    /// 仅内存（测试 / memory 后端且没配配置目录）。
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            goals: BTreeMap::new(),
            path: None,
        }
    }

    /// 从 `REIN_CONFIG_DIR/goals.json` 装载。
    #[must_use]
    pub fn load_from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::load(Path::new(&dir).join("goals.json"))
    }

    /// 从给定文件装载。
    ///
    /// 重启会把 `Running` 改成 `Waiting`：上一个进程的 Run 已经不存在了，继续
    /// “自动运行”只会制造一个永远查不到 active_run 的循环。把恢复权交回用户。
    #[must_use]
    pub fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let doc = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<GoalDoc>(&raw).ok())
            .unwrap_or_default();
        let mut goals = BTreeMap::new();
        for stored in doc.goals {
            let mut record = stored.record;
            record.account_id = stored.account_id;
            if record.status == GoalStatus::Running {
                record.status = GoalStatus::Waiting;
                record.active_run = None;
                record.note = Some("应用重启，目标循环已暂停；点击「继续」可恢复".to_owned());
            }
            goals.insert((stored.account_id, record.conversation_id), record);
        }
        Self {
            goals,
            path: Some(path),
        }
    }

    /// 落盘路径（界面显示用）。
    #[must_use]
    pub fn path(&self) -> String {
        self.path.as_ref().map_or_else(
            || "（仅内存，不落盘）".to_owned(),
            |path| path.display().to_string(),
        )
    }

    /// 新建一个目标（覆盖该会话旧目标）。轮次从 1 开始。
    pub fn start(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
        objective: &str,
        now: Timestamp,
    ) -> GoalRecord {
        let record = GoalRecord {
            goal_id: format!("goal_{}", RunId::new().as_uuid().simple()),
            account_id: account,
            conversation_id: conversation,
            objective: objective.trim().to_owned(),
            status: GoalStatus::Running,
            round: 1,
            note: None,
            active_run: None,
            created_at_ms: now.as_millis(),
            updated_at_ms: now.as_millis(),
        };
        self.goals.insert((account, conversation), record.clone());
        self.persist();
        record
    }

    /// 某会话当前的目标。
    #[must_use]
    pub fn for_conversation(
        &self,
        account: AccountId,
        conversation: ConversationId,
    ) -> Option<GoalRecord> {
        self.goals.get(&(account, conversation)).cloned()
    }

    /// 某账号的全部目标（界面列表）。
    #[must_use]
    pub fn list(&self, account: AccountId) -> Vec<GoalRecord> {
        self.goals
            .values()
            .filter(|goal| goal.account_id == account)
            .cloned()
            .collect()
    }

    /// 按 goal_id 找（同时校验账号，避免跨账号探测）。
    #[must_use]
    pub fn get(&self, account: AccountId, goal_id: &str) -> Option<GoalRecord> {
        self.goals
            .values()
            .find(|goal| goal.account_id == account && goal.goal_id == goal_id)
            .cloned()
    }

    /// 把某个 Run 绑到目标上：下一轮只会在该 Run 正常结束后触发。
    pub fn attach_run(&mut self, account: AccountId, goal_id: &str, run_id: RunId, now: Timestamp) {
        if let Some(goal) = self
            .goals
            .values_mut()
            .find(|goal| goal.account_id == account && goal.goal_id == goal_id)
        {
            goal.active_run = Some(run_id);
            goal.updated_at_ms = now.as_millis();
            self.persist();
        }
    }

    /// 模型调用 `goal` 工具后的宿主记录。返回更新后的目标。
    pub fn report_by_run(
        &mut self,
        account: AccountId,
        run_id: RunId,
        action: &str,
        text: &str,
        now: Timestamp,
    ) -> Option<GoalRecord> {
        let goal = self.goals.values_mut().find(|goal| {
            goal.account_id == account
                && goal.active_run == Some(run_id)
                && goal.status == GoalStatus::Running
        })?;
        let text = text.trim().to_owned();
        match action {
            "finish" => {
                goal.status = GoalStatus::Finished;
                goal.note = Some(text);
            }
            "blocked" => {
                goal.status = GoalStatus::Waiting;
                goal.note = Some(text);
            }
            _ => return None,
        }
        goal.updated_at_ms = now.as_millis();
        let record = goal.clone();
        self.persist();
        Some(record)
    }

    /// 一个 Run 正常结束后：如果目标仍在运行且未提交结果，推进到下一轮。
    ///
    /// 返回下一轮的提示；调用方负责启动新 Run 并用 [`GoalStore::attach_run`] 绑定。
    pub fn after_successful_run(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
        run_id: RunId,
        now: Timestamp,
    ) -> Option<GoalContinuation> {
        let goal = self.goals.get_mut(&(account, conversation))?;
        if goal.active_run != Some(run_id) || !goal.status.auto_runs() {
            return None;
        }
        goal.round = goal.round.saturating_add(1);
        goal.active_run = None;
        goal.note = None;
        goal.updated_at_ms = now.as_millis();
        let record = goal.clone();
        self.persist();
        let prompt = record.continuation_prompt();
        Some(GoalContinuation {
            goal: record,
            prompt,
        })
    }

    /// 本 Run 失败/取消/中断：暂停目标循环，不拿坏掉的状态烧下一轮。
    pub fn pause_by_run(
        &mut self,
        account: AccountId,
        run_id: RunId,
        reason: &str,
        now: Timestamp,
    ) -> Option<GoalRecord> {
        let goal = self
            .goals
            .values_mut()
            .find(|goal| goal.account_id == account && goal.active_run == Some(run_id))?;
        if goal.status == GoalStatus::Running {
            goal.status = GoalStatus::Stopped;
            goal.note = Some(reason.to_owned());
            goal.updated_at_ms = now.as_millis();
            let record = goal.clone();
            self.persist();
            Some(record)
        } else {
            None
        }
    }

    /// 用户停止目标循环。
    pub fn stop(
        &mut self,
        account: AccountId,
        goal_id: &str,
        now: Timestamp,
    ) -> Option<GoalRecord> {
        let goal = self
            .goals
            .values_mut()
            .find(|goal| goal.account_id == account && goal.goal_id == goal_id)?;
        goal.status = GoalStatus::Stopped;
        goal.note = Some("用户停止了目标循环".to_owned());
        goal.active_run = None;
        goal.updated_at_ms = now.as_millis();
        let record = goal.clone();
        self.persist();
        Some(record)
    }

    /// 用户点击“继续”：恢复一个被阻塞或暂停的目标，轮次加一。
    pub fn resume(
        &mut self,
        account: AccountId,
        goal_id: &str,
        now: Timestamp,
    ) -> Result<GoalRecord, String> {
        let goal = self
            .goals
            .values_mut()
            .find(|goal| goal.account_id == account && goal.goal_id == goal_id)
            .ok_or_else(|| "目标不存在".to_owned())?;
        if !goal.status.resumable() {
            return Err(format!(
                "目标当前状态是「{}」，不能继续",
                goal.status.label()
            ));
        }
        goal.status = GoalStatus::Running;
        goal.round = goal.round.saturating_add(1);
        goal.active_run = None;
        goal.updated_at_ms = now.as_millis();
        let record = goal.clone();
        // 清理的是“要用户处理”的原因，但保留文本作为下一轮 resume_prompt 的上下文。
        self.persist();
        Ok(record)
    }

    /// 停止该账号所有仍在运行的目标（例如用户关闭“目标循环”连接器）。
    ///
    /// 返回被停掉的目标（调用方据此取消它们正在跑的 Run）。
    pub fn stop_running(&mut self, account: AccountId, now: Timestamp) -> Vec<GoalRecord> {
        let mut stopped = Vec::new();
        for goal in self.goals.values_mut() {
            if goal.account_id == account && goal.status.auto_runs() {
                goal.status = GoalStatus::Stopped;
                goal.note = Some("目标循环连接器已关闭，目标已暂停".to_owned());
                goal.updated_at_ms = now.as_millis();
                stopped.push(goal.clone());
            }
        }
        self.persist();
        stopped
    }

    fn persist(&self) {
        let Some(path) = &self.path else {
            return;
        };
        if let Some(parent) = path.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                tracing::warn!(error = %error, "建不了目标循环目录");
                return;
            }
        }
        let doc = GoalDoc {
            version: 1,
            goals: self
                .goals
                .values()
                .map(|record| StoredGoal {
                    account_id: record.account_id,
                    record: record.clone(),
                })
                .collect(),
        };
        match serde_json::to_string_pretty(&doc) {
            Ok(serialized) => {
                let temp = path.with_extension(format!("json.tmp-{}", std::process::id()));
                if let Err(error) = std::fs::write(&temp, serialized) {
                    tracing::warn!(error = %error, "写目标循环文件失败");
                } else if let Err(error) = std::fs::rename(&temp, path) {
                    tracing::warn!(error = %error, "替换目标循环文件失败");
                }
            }
            Err(error) => tracing::warn!(error = %error, "目标循环序列化失败"),
        }
    }
}

impl GoalRecord {
    /// 给 HTTP 响应的 JSON（带上界面需要的标签）。
    #[must_use]
    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "goal_id": self.goal_id,
            "conversation_id": self.conversation_id.to_string(),
            "objective": self.objective,
            "status": serde_json::to_value(self.status).unwrap_or(serde_json::Value::Null),
            "status_label": self.status_label(),
            "round": self.round,
            "note": self.note,
            "active_run": self.active_run.map(|id| id.to_string()),
            "created_at_ms": self.created_at_ms,
            "updated_at_ms": self.updated_at_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(ms: i64) -> Timestamp {
        Timestamp::from_millis(ms)
    }

    #[test]
    fn goal_rounds_are_not_capped() {
        let mut store = GoalStore::in_memory();
        let account = AccountId::new();
        let conversation = ConversationId::new();
        let mut goal = store.start(account, conversation, "写完报告", at(0));
        for _ in 0..200 {
            let run = RunId::new();
            store.attach_run(account, &goal.goal_id, run, at(1));
            let next = store
                .after_successful_run(account, conversation, run, at(2))
                .expect("没有上限，必须继续");
            assert_eq!(next.goal.round, goal.round + 1);
            goal = next.goal;
        }
        assert!(
            store
                .for_conversation(account, conversation)
                .unwrap()
                .status
                .auto_runs()
        );
    }

    #[test]
    fn goal_reports_control_the_loop_and_are_not_model_decided() {
        let mut store = GoalStore::in_memory();
        let account = AccountId::new();
        let conversation = ConversationId::new();
        let goal = store.start(account, conversation, "目标", at(0));
        let run = RunId::new();
        store.attach_run(account, &goal.goal_id, run, at(1));
        store
            .report_by_run(account, run, "blocked", "需要用户扫码登录", at(2))
            .unwrap();
        assert!(
            store
                .after_successful_run(account, conversation, run, at(3))
                .is_none()
        );
        let resumed = store.resume(account, &goal.goal_id, at(4)).unwrap();
        assert_eq!(resumed.status, GoalStatus::Running);
        assert_eq!(resumed.round, 2);
        let run2 = RunId::new();
        store.attach_run(account, &goal.goal_id, run2, at(5));
        let done = store
            .report_by_run(account, run2, "finish", "已经完成", at(6))
            .unwrap();
        assert_eq!(done.status, GoalStatus::Finished);
        assert!(
            store
                .after_successful_run(account, conversation, run2, at(7))
                .is_none()
        );
    }

    #[test]
    fn failed_run_pauses_the_loop() {
        let mut store = GoalStore::in_memory();
        let account = AccountId::new();
        let conversation = ConversationId::new();
        let goal = store.start(account, conversation, "目标", at(0));
        let run = RunId::new();
        store.attach_run(account, &goal.goal_id, run, at(1));
        store.pause_by_run(account, run, "模型调用失败", at(2));
        assert!(
            store
                .after_successful_run(account, conversation, run, at(3))
                .is_none()
        );
        let current = store.for_conversation(account, conversation).unwrap();
        assert_eq!(current.status, GoalStatus::Stopped);
        assert_eq!(current.note.as_deref(), Some("模型调用失败"));
    }

    #[test]
    fn restart_pauses_running_goals_instead_of_burning_tokens() {
        let path = std::env::temp_dir().join(format!(
            "rein-goals-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let account = AccountId::new();
        let conversation = ConversationId::new();
        {
            let mut store = GoalStore::load(&path);
            store.start(account, conversation, "目标", at(0));
        }
        let reloaded = GoalStore::load(&path);
        let goal = reloaded.for_conversation(account, conversation).unwrap();
        assert_eq!(goal.status, GoalStatus::Waiting);
        assert!(goal.active_run.is_none());
        assert!(goal.note.unwrap().contains("重启"));
    }

    #[test]
    fn json_contains_ui_fields() {
        let record = GoalRecord {
            goal_id: "goal_1".to_owned(),
            account_id: AccountId::new(),
            conversation_id: ConversationId::new(),
            objective: "目标".to_owned(),
            status: GoalStatus::Running,
            round: 3,
            note: None,
            active_run: None,
            created_at_ms: 1,
            updated_at_ms: 2,
        };
        let value = record.json();
        assert_eq!(value["status"], json!("running"));
        assert_eq!(value["status_label"], json!("运行中"));
    }
}
