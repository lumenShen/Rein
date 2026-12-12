//! 迁移计划的数据形状：选项、产物、报告。
//!
//! 计划里只有 v3 的领域类型（[`AgendaItem`]、[`ConversationId`]…）与基础类型，不引用任何
//! 存储实现：写不写、怎么写由调用方决定，这个 crate 的职责止于“把 v2 的行翻译成 v3 的值”。

use std::fmt;

use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, ConversationId, MessageId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

/// 迁移选项。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportOptions {
    /// 解释 v2 的本地日期时使用的 UTC 偏移（分钟）。v2 存的是本地墙钟时间。
    ///
    /// 例如东八区传 `480`。这个值只影响“本地日期 / 时刻 → UTC 毫秒”的换算，不影响带
    /// 偏移的 RFC3339 时间戳（那种字符串本身已是绝对时间）。
    pub utc_offset_minutes: i32,
    /// 目标账号；迁移产出的事件都归它。
    pub account_id: AccountId,
    /// 只导出计划不写任何东西。
    ///
    /// [`crate::plan_import`] 本身只读 v2、不写 v3，因此这个开关在规划阶段没有行为差异；
    /// 它是给后续“按计划写入”的步骤用的：为真时只打印 [`ImportReport`]，不落库。
    pub dry_run: bool,
}

/// 迁移报告。
///
/// 前六项是**产出规模**（`agenda_items` 是总数，其余三个是它的子集），中间是**语义损失
/// 与跳过**（见 `docs/v2-migration-analysis.md` §2.4：损失必须逐条报出来，不能静默），
/// 最后两项说明**可选域**（营养 / 运动）在库里到底有没有——`Some` 表示该域被跳过，
/// 原因原样写在这里。
///
/// 为什么 `dropped_meal_notes` / `dropped_workout_notes` 不并进 `dropped_notes`：待办备注、
/// 饮食备注与训练备注的补救办法完全不同（前者是“我写在任务上的那句话没了”，后者是“我记的
/// 这顿饭 / 这次训练附带的说明”），混在一个数字里用户没法判断损失的是哪一类。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportReport {
    /// 产出的日程条目数，**包含**专注块、餐次与运动（等于 [`ImportPlan::agenda`] 的长度）。
    pub agenda_items: usize,
    /// 产出的会话数。
    pub conversations: usize,
    /// 产出的消息数。
    pub messages: usize,
    /// 其中由 `pomodoro_sessions` 转成的专注块数（是 `agenda_items` 的子集）。
    pub focus_blocks: usize,
    /// 其中由 `meal_logs` 转成的餐次条目数（是 `agenda_items` 的子集）。
    pub meal_items: usize,
    /// 其中由运动域（`workouts` + `workout_sessions`）转成的运动条目数（是 `agenda_items`
    /// 的子集）。两套表合并后的数字：同一次训练只算一条。
    pub workout_items: usize,

    /// 语义损失：`todos.notes` 被丢弃的条数（v3 的日程条目没有正文）。
    pub dropped_notes: usize,
    /// 语义损失：`status='done'` 被映射成 `Cancelled` 的条数（v3 没有“已完成”）。
    pub done_as_completed: usize,
    /// 课程表展开出的条目数（一条上课安排 × 它覆盖的周数）。
    pub campus_items: usize,
    /// 因为没有迁而跳过的学期数（只迁最新一个学期）。
    pub campus_semesters_skipped: usize,
    /// 课程域不可用的原因（老库没有 `campus_*` 表）。
    pub campus_unavailable: Option<String>,
    /// `status='doing'` 迁成「进行中」的条数。
    ///
    /// 原先 `doing` 被抹平成 `Confirmed`，与「还没开始」无法区分。
    pub doing_as_in_progress: usize,
    /// 语义损失：带图片 / 结构化载荷的消息条数（v3 的消息模型只有文本）。
    pub dropped_attachments: usize,
    /// 语义损失：`meal_logs.note` 被丢弃的条数（与 [`Self::dropped_notes`] **分开计数**）。
    pub dropped_meal_notes: usize,
    /// 语义损失：`workouts.note` 被丢弃的条数（与待办 / 餐次备注**再分开计数**）。
    pub dropped_workout_notes: usize,
    /// 合并：v2 的简单版 `workouts` 与详细版 `workout_sessions` 指向同一次训练、只保留详细版
    /// 而跳过的简单版条数。
    ///
    /// 这不是“丢数据”：详细版带着逐组明细，比简单版信息更多。计数的意义是让用户知道
    /// “日程上的训练条数少于两张表的行数之和”，而不是以为迁丢了。
    pub workout_duplicates_merged: usize,
    /// 跳过：`workout_plans`（计划模板）的条数。
    ///
    /// 模板描述“以后要怎么做”，不是“已经做了什么”；迁成日程会造出没有发生过的训练。
    /// v3 的运动流（`workout.logged`）落地后再迁，见 `docs/trainnote-analysis.md` §4。
    pub workout_plans_skipped: usize,
    /// 归档：进入运动条目结构化明细（`AgendaItem::workout`）的逐组明细行数。
    ///
    /// 同一批行也参与标题里的训练容量；这个数字让用户知道“有多少组是逐组迁过来的”，
    /// 而不是只看到一条标题摘要。字段名保持不变以免破坏已有的报告解析。
    pub workout_sets_summarized: usize,
    /// 跳过：无法解释（时间缺失或非法）或不该迁（进行中的训练）的行数。
    ///
    /// 这是**所有域合计**：`todos` / `pomodoro_sessions` 的坏行、`status='active'` 的
    /// 训练、没有可用时间的餐次 / 简单版训练都算在里面。
    pub skipped_rows: usize,

    /// 营养域不可用的原因；`None` = `meal_logs` + `foods` 都在，已尝试迁移。
    ///
    /// `Some` 不是错误（`plan_import` 仍然成功）：老版本的 v2 库没有营养功能是正常的，
    /// 跳过该域并在报告里说明即可。
    pub nutrition_unavailable: Option<String>,
    /// 运动域不可用的原因；`None` = `workouts` 或 `workout_sessions` 至少一张可用。
    pub fitness_unavailable: Option<String>,
}

impl fmt::Display for ImportReport {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(formatter, "== v2 → v3 迁移报告 ==")?;
        writeln!(
            formatter,
            "日程条目 agenda_items：{}（其中专注块 focus_blocks：{} / 餐次 meal_items：{} / \
             运动 workout_items：{} / 课程 campus_items：{}）",
            self.agenda_items,
            self.focus_blocks,
            self.meal_items,
            self.workout_items,
            self.campus_items
        )?;
        writeln!(formatter, "会话 conversations：{}", self.conversations)?;
        writeln!(formatter, "消息 messages：{}", self.messages)?;
        writeln!(formatter, "-- 语义损失（文档 §2.4）--")?;
        writeln!(
            formatter,
            "丢弃的待办备注 dropped_notes：{}",
            self.dropped_notes
        )?;
        writeln!(
            formatter,
            "完成 → 已完成 done_as_completed：{}",
            self.done_as_completed
        )?;
        writeln!(formatter, "课程条目 campus_items：{}", self.campus_items)?;
        if let Some(reason) = self.campus_unavailable.as_deref() {
            writeln!(formatter, "课程域不可用：{reason}")?;
        }
        if self.campus_semesters_skipped > 0 {
            writeln!(
                formatter,
                "课程：只迁了最新学期，跳过 {} 个更早的学期",
                self.campus_semesters_skipped
            )?;
        }
        writeln!(
            formatter,
            "进行中 doing_as_in_progress：{}",
            self.doing_as_in_progress
        )?;
        writeln!(
            formatter,
            "丢弃的图片 / 载荷 dropped_attachments：{}",
            self.dropped_attachments
        )?;
        writeln!(
            formatter,
            "丢弃的餐次备注 dropped_meal_notes：{}",
            self.dropped_meal_notes
        )?;
        writeln!(
            formatter,
            "丢弃的训练备注 dropped_workout_notes：{}",
            self.dropped_workout_notes
        )?;
        writeln!(formatter, "-- 运动（v2 有两套健身表）--")?;
        writeln!(
            formatter,
            "合并的重复训练 workout_duplicates_merged：{}（简单版 workouts 与详细版会话是同一次，保留详细版）",
            self.workout_duplicates_merged
        )?;
        writeln!(
            formatter,
            "跳过的计划模板 workout_plans_skipped：{}（模板描述“以后怎么做”，不是日程；等 v3 的 workout 流落地后再迁）",
            self.workout_plans_skipped
        )?;
        writeln!(
            formatter,
            "归入训练明细的组数 workout_sets_summarized：{}",
            self.workout_sets_summarized
        )?;
        writeln!(formatter, "-- 可选域（老版本 v2 库没有它们是正常的）--")?;
        match &self.nutrition_unavailable {
            None => writeln!(
                formatter,
                "营养 nutrition：已迁移 {} 条餐次",
                self.meal_items
            )?,
            Some(reason) => writeln!(formatter, "营养 nutrition：跳过——{reason}")?,
        }
        match &self.fitness_unavailable {
            None => writeln!(
                formatter,
                "运动 fitness：已迁移 {} 条训练",
                self.workout_items
            )?,
            Some(reason) => writeln!(formatter, "运动 fitness：跳过——{reason}")?,
        }
        write!(formatter, "跳过的行 skipped_rows：{}", self.skipped_rows)
    }
}

/// v2 库的完整迁移计划。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportPlan {
    /// 日程条目（`todos` + `pomodoro_sessions` + `meal_logs` + 运动域两套表），
    /// 按开始时间升序。
    pub agenda: Vec<AgendaItem>,
    /// 会话，按创建时间升序；每个会话内的消息按 v2 的 `seq` 升序。
    pub conversations: Vec<PlannedConversation>,
    /// 规模与语义损失计数。
    pub report: ImportReport,
}

impl ImportPlan {
    /// 计划是否为空（空 v2 库的合法结果，不是错误）。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.agenda.is_empty() && self.conversations.is_empty()
    }
}

/// 一个待写入的会话。
///
/// `conversation_id` 由 `v2:chat:<id>` 稳定派生（见 crate 文档），因此重复导入落在同一个
/// 会话上；`source_chat_id` 保留 v2 的原始主键，便于对账与排查。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedConversation {
    /// 派生的 v3 会话标识。
    pub conversation_id: ConversationId,
    /// v2 `ai_chats.id` 原值。
    pub source_chat_id: String,
    /// 会话标题（超过 v3 存储上限 120 字符的部分已截断）。
    pub title: String,
    /// 创建时间（UTC 毫秒）。
    pub created_at: Timestamp,
    /// 最后更新时间（UTC 毫秒）。
    pub updated_at: Timestamp,
    /// 消息，按 `seq` 升序。
    pub messages: Vec<PlannedMessage>,
}

/// 一条待写入的消息。
///
/// `role` 与 `text` **原样**保留 v2 的值（文档 §2.2）；v2 的 `kind` 不参与映射——它描述的是
/// 渲染形态（`text` / `analysis` / `tools`…），v3 的消息只有正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedMessage {
    /// 派生的 v3 消息标识。
    pub message_id: MessageId,
    /// v2 `ai_chat_messages.id` 原值。
    pub source_message_id: String,
    /// 会话内序号，与 v2 的 `seq` 一致（升序写入，顺序错了会话看起来会像乱序）。
    pub seq: u64,
    /// 角色，原样：`user` / `assistant` / `system`。
    pub role: String,
    /// 正文；v2 里 `text` 为 NULL 的消息在这里是空串（例如只有工具调用的中间步骤）。
    pub text: String,
    /// 创建时间（UTC 毫秒）。
    pub created_at: Timestamp,
    /// 内嵌图片的 base64（v2 把截图直接存进消息行）。
    ///
    /// v3 的消息模型只有文本，所以这些图**不进库**，而是由写路径解码成文件
    /// 放到 `<attachments_dir>/` 下。这样内容不丢、用户能打开，也不改 v3 的表结构。
    /// 真正的接入（消息内联渲染）需要附件表 + 图片组件，属于独立批次。
    pub image_base64: Option<String>,
    /// 图片的 MIME，用于决定文件扩展名；缺失时按 PNG 处理。
    pub image_mime: Option<String>,
}
