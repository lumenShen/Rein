//! 把 [`ImportPlan`] 写进 v3 库：幂等、可重跑、按 v2 的既有顺序落事件。
//!
//! [`crate::plan_import`] 只读 v2、产出计划；本模块负责把计划变成 v3 的**事件**。写入只用
//! `rein-server-store` 已有的公开接口（`Sequencer::next_seq` + `EventSink::append`、
//! `register_conversation`、`upsert_conversation` 与若干只读查询），不给 `server-store`
//! 加任何“给迁移用”的方法——那会让迁移逻辑长进主干，卸载时牵动核心
//! （`docs/v2-migration-analysis.md` §8）。
//!
//! ## 三个决定
//!
//! ### 1. 判重按 `source_entity_id` / `conversation_id` / 会话内 `seq`
//!
//! 迁移工具的核心承诺是“同一份 v2 库跑几次，v3 里都只有一份数据”。判重键必须来自 v2 的
//! 原始主键，而不是标题、时间这类会被用户改动的字段：
//!
//! - 日程：v2 的 `todos.id` / `pomodoro_sessions.id` / `meal_logs.id` / `workouts.id` /
//!   `workout_sessions.id` 变成 `v2:todo:<id>` / `v2:focus:<id>` / `v2:meal:<id>` /
//!   `v2:workout:<id>` / `v2:workout_session:<id>`，写在 `AgendaItem::source_entity_id` 里。
//!   现状从 `agenda_projection` 读（投影与事件在同一事务里维护，见
//!   `server-store::projection`），因此“投影里有这个 `source_entity_id`”等价于“这个来源
//!   实体已经迁过”。五个前缀互不相同（`v2:workout:` 与 `v2:workout_session:` 也不同），
//!   因此判重不需要看 `source_plugin`；
//! - 会话：`v2:chat:<id>` 稳定派生出 `ConversationId`，判重就是“索引表里有没有这一行”；
//! - 消息：v3 的 `seq` 由该会话流自己递增，写入顺序与计划顺序一一对应（第 i 条消息落第
//!   i 个序号），所以“第 i 个序号已存在”就是“第 i 条消息已写”。
//!
//! ### 2. 不回滚：事件溯源下“重跑”比“补偿”便宜
//!
//! 整份计划是一串 `ServerStore` 的短事务，中途失败时已经提交的部分**不回滚**：
//!
//! - 回滚需要跨多个端口方法的长事务，而 `server-store` 的事务边界在方法内部（调用方没有
//!   `UnitOfWork`，这是它的明确设计），迁移工具无权也没法把多个方法包进一个事务；
//! - 即使能回滚，收益也只是“失败后库更干净”——下一次重跑照样会跳过已写入的部分；
//! - 反过来，强行补偿（删事件/删投影）会绕过存储层的校验与投影维护，把一次“可重跑”
//!   的失败变成一次不可解释的数据损坏。
//!
//! 因此错误里携带**已写入条数**，调用方看到 `... 已写入 N 条 ... 可重跑` 就知道：修好
//! 原因后原样再跑一遍即可。
//!
//! ### 3. 先会话、后消息
//!
//! `message.created` 只能落在 `conv:<conversation_id>` 流上，而 v3 的写路径要求会话先
//! 登记归属（`conversations` 表是授权依据）并有列表索引行（`conversation_index` 是侧栏
//! 的数据源）。消息先写、会话后补会让“会话存在但读不到 / 读得到但发不了”的中间态持续
//! 到下一次重跑；顺序反过来就只是“空会话”，用户看到的是个空对话而不是一个错误。
//!
//! ## 写入时序
//!
//! ```text
//! 只读探测已有数据 → 逐条日程（校验 → 判重 → next_seq → append）
//!                  → 逐个会话（判重 → register_conversation → upsert_conversation ×2）
//!                  → 按计划既有顺序逐条 message.created
//! ```
//!
//! ## 一个已知边界：消息判重看 `seq`，不看消息内容
//!
//! 迁移只往一条全新的 `conv:` 流末尾追加，序号因此严格是 `1..=N`；`next_seq` 与 `append`
//! 是两步提交（端口形状决定），崩在两步之间会留下“已分配序号、事件没写”的空洞，所以
//! 已写条数按 `高水位 − 空洞数` 算，而不是直接取高水位——否则崩一次就会永久跳过一条
//! 消息。如果同一个会话在迁移之前就已经有别人写的消息，那些序号也会被算作“已存在”，
//! 这是“不覆盖、不重排”的代价；真实的 v2→v3 迁移不会遇到（v3 库里本来没有这些会话）。

use std::collections::HashSet;
use std::fmt;
use std::path::Path;
use std::time::Duration;

use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, ConversationId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, EventKind, MESSAGE_CREATED};
use rein_server_core::{EventSink, Sequencer, ServerError};
use rein_server_store::{RegistrationError, ServerStore, StoreError};
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use thiserror::Error;

use crate::plan::{ImportPlan, PlannedConversation, PlannedMessage};

/// 写入选项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyOptions {
    /// 目标账号：日程事件落在 `agenda:<account>`、会话事件落在 `conv:<conversation>`。
    ///
    /// 单独传而不从计划里取：计划里的每个条目也带着账号，两者不一致时宁可拒绝写入，
    /// 也不要把 A 账号的条目写进 B 账号的事件流（读路径会按账号比对载荷，届时只会
    /// 变成一堆读不出来的坏数据）。
    pub account_id: AccountId,
    /// 只统计不写。
    ///
    /// 为真时仍然读库（要判断“哪些已经存在”才能给出准确的“将要写多少”），但**不产生
    /// 任何写入**：不分配序号、不追加事件、不写归属与索引。
    pub dry_run: bool,
    /// 内嵌图片的解码输出目录。
    ///
    /// `None` 表示不导出图片（v2 的截图会被丢弃，与旧行为一致）。
    ///
    /// 为什么不写进 v3 的库：v3 的消息模型只有文本，要内联显示需要附件表、
    /// 内容寻址与级联回收——那是独立批次的基础设施。先落成文件，内容不丢、
    /// 用户能打开，且完全不动 v3 的表结构。
    pub attachments_dir: Option<std::path::PathBuf>,
}

/// 已经写进 v3 的条数（用于失败时的进度说明）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Applied {
    /// 已写入的日程条目。
    pub agenda: usize,
    /// 已写入的会话（含归属、索引）。
    pub conversations: usize,
    /// 已写入的消息。
    pub messages: usize,
}

impl Applied {
    /// 本次调用实际写入的总条数。
    #[must_use]
    pub const fn total(&self) -> usize {
        self.agenda
            .saturating_add(self.conversations)
            .saturating_add(self.messages)
    }
}

impl fmt::Display for Applied {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "已写入 {} 条（日程 {} / 会话 {} / 消息 {}），可重跑：已存在的条目与消息会被跳过",
            self.total(),
            self.agenda,
            self.conversations,
            self.messages
        )
    }
}

/// 一次写入的统计。
///
/// `*_written` 与 `*_skipped_existing` 是互补的两半：同一条目要么这次写进去，要么因为
/// v3 里已经有它而跳过。两者相加恒等于计划里的条目数，所以**第二次运行**必然满足
/// “写入全 0、跳过等于第一次的写入数”，这个等式就是幂等性本身。
///
/// `dry_run` 时 `*_written` 是“将要写”，不是“已经写”——库里什么也没发生。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplyReport {
    /// 本次写入（或 dry-run 下将要写入）的日程条目数。
    pub agenda_written: usize,
    /// 本次写入的会话数。
    pub conversations_written: usize,
    /// 本次写入的消息数。
    pub messages_written: usize,
    /// 导出成图片文件的数量。
    ///
    /// 这些图**不在 v3 的库里**，只在 `attachments_dir` 下。报告里必须给出这个数字，
    /// 否则用户会以为「消息迁过来了，图片当然也在」。
    pub attachments_written: usize,
    /// 解码失败或写文件失败的图片数（内容真的丢了）。
    pub attachments_failed: usize,
    /// 因为 `source_entity_id` 已存在而跳过的条目数（幂等）。
    pub agenda_skipped_existing: usize,
    /// 因为 `conversation_id` 已存在而跳过的会话数（幂等）。
    pub conversations_skipped_existing: usize,
    /// 因为会话内 `seq` 已存在而跳过的消息数（幂等）。
    ///
    /// 比 [`ApplyReport::agenda_skipped_existing`] 多出这一个字段，是因为“会话已存在、
    /// 但上次只写了一半消息”是**正常**的中间态：此时会话被跳过、缺失的消息仍要补写。
    /// 没有这个计数，跳过就是静默的，报告无法自证幂等。
    pub messages_skipped_existing: usize,
}

impl ApplyReport {
    /// 本次是否真的写了东西；全 0 表示“全部已存在，这是一次重复运行”。
    #[must_use]
    pub const fn wrote_anything(&self) -> bool {
        self.agenda_written
            .saturating_add(self.conversations_written)
            .saturating_add(self.messages_written)
            > 0
    }
}

impl fmt::Display for ApplyReport {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(formatter, "== v3 写入报告 ==")?;
        writeln!(
            formatter,
            "日程条目：写入 {} / 跳过（已存在）{}",
            self.agenda_written, self.agenda_skipped_existing
        )?;
        writeln!(
            formatter,
            "会话：写入 {} / 跳过（已存在）{}",
            self.conversations_written, self.conversations_skipped_existing
        )?;
        write!(
            formatter,
            "消息：写入 {} / 跳过（已存在）{}",
            self.messages_written, self.messages_skipped_existing
        )
    }
}

/// 写入 v3 的失败原因。
///
/// 三类变体的区分标准是**调用方能做什么**：
///
/// - [`ApplyError::Store`]：存储故障（磁盘、锁、损坏）→ 修好环境后重跑；
/// - [`ApplyError::AgendaInvalid`]：计划里的某条日程本身不合法 → 这是**计划**的问题，
///   重跑不会变好，必须先修计划（对 `plan_import` 的产物只可能是库被手工改坏）；
/// - [`ApplyError::ConversationFailed`]：某个会话（或其消息）写不进去 → 定位到具体的
///   v2 会话，便于用户判断是放弃这段对话还是修 v2 库后重跑。
///
/// 每个变体都带 [`Applied`] 进度：写入是按计划顺序一段段提交的，失败时前面的部分已经
/// 落库，错误消息里的“已写入 N 条，可重跑”就是给用户的处置办法。
#[derive(Debug, Error)]
pub enum ApplyError {
    /// 存储层报错（读判重所需的现状、写日程事件等）。
    #[error("写入 v3 失败：{source}；本次{written}")]
    Store {
        /// 存储层的原始错误。
        #[source]
        source: StoreError,
        /// 失败之前已经写进去的条数。
        written: Applied,
    },

    /// 日程条目没通过领域校验（或账号与目标账号不一致）。
    #[error("日程条目 `{source_entity_id}` 无法写入：{reason}；本次{written}")]
    AgendaInvalid {
        /// 出问题的条目在 v2 里的来源标识（`v2:todo:<id>` / `v2:focus:<id>`）。
        source_entity_id: String,
        /// 具体原因（领域错误原文）。
        reason: String,
        /// 失败之前已经写进去的条数。
        written: Applied,
    },

    /// 会话（或它的某条消息）写入失败。
    #[error("会话 `{source_chat_id}` 无法写入：{reason}；本次{written}")]
    ConversationFailed {
        /// v2 `ai_chats.id` 原值：用户能在 v2 里按它找到这段对话。
        source_chat_id: String,
        /// 具体原因（归属冲突、存储故障）。
        reason: String,
        /// 失败之前已经写进去的条数。
        written: Applied,
    },
}

impl ApplyError {
    /// 失败之前已经写进去的条数。
    #[must_use]
    pub const fn written(&self) -> Applied {
        match self {
            Self::Store { written, .. }
            | Self::AgendaInvalid { written, .. }
            | Self::ConversationFailed { written, .. } => *written,
        }
    }

    /// 错误消息里是否带了“已写入 N 条，可重跑”的处置说明。
    ///
    /// 存在的意义只是让调用方（与测试）能断言这条承诺没有被改掉。
    #[must_use]
    pub fn is_rerunnable(&self) -> bool {
        self.to_string().contains("可重跑")
    }
}

/// 把计划写进 v3。
///
/// # 为什么是 `&mut ServerStore`
///
/// `server-store` 的两个写入端口（`Sequencer::next_seq`、`EventSink::append`）都按端口
/// 形状要求 `&mut self`，而 `ServerStore` 没有提供 `&self` 的等价方法（它内部虽然有
/// `Mutex<Connection>`，但那是实现细节，不是公开契约）。所以写入器必须拿到可变借用。
///
/// # 幂等
///
/// 同一份计划可以反复应用：第二次返回的报告里 `*_written` 全为 0，`*_skipped_existing`
/// 等于第一次的写入数。判重依据见模块文档。
///
/// # Errors
///
/// 见 [`ApplyError`]：存储故障、某条日程不合法、某个会话写不进去。失败时已提交的部分
/// **不回滚**，错误里带着进度，修好原因后重跑即可。
pub fn apply_plan(
    store: &mut ServerStore,
    plan: &ImportPlan,
    options: &ApplyOptions,
) -> Result<ApplyReport, ApplyError> {
    // 只读探测一次现状：dry-run 同样要它才能算出“将要写多少”。探测放在写序列之前，
    // 而不是每条之前现查：日程条目数可能上千，逐条查投影是 O(n²)。
    let existing =
        Existing::load(store, options.account_id).map_err(|source| ApplyError::Store {
            source,
            written: Applied::default(),
        })?;

    let mut report = ApplyReport::default();
    let mut applied = Applied::default();

    // 日程：逐条校验 → 判重 → 追加 `agenda.item_upserted`。
    for item in &plan.agenda {
        validate_item(item, options.account_id, applied)?;
        if existing.agenda.contains(&item.source_entity_id) {
            report.agenda_skipped_existing += 1;
            continue;
        }
        if !options.dry_run {
            append_agenda(store, options.account_id, item).map_err(|source| ApplyError::Store {
                source,
                written: applied,
            })?;
            applied.agenda += 1;
        }
        report.agenda_written += 1;
    }

    // 会话：先归属、再索引，最后才按计划顺序逐条写消息。
    for conversation in &plan.conversations {
        let existed = existing
            .conversations
            .contains(&conversation.conversation_id);
        if existed {
            report.conversations_skipped_existing += 1;
        } else {
            if !options.dry_run {
                create_conversation(store, options.account_id, conversation).map_err(|reason| {
                    ApplyError::ConversationFailed {
                        source_chat_id: conversation.source_chat_id.clone(),
                        reason,
                        written: applied,
                    }
                })?;
                applied.conversations += 1;
            }
            report.conversations_written += 1;
        }

        // 会话已存在时仍要核对消息：上一次可能在中途失败，只写进去前几条。
        // 计划里的消息顺序就是写入顺序（不重排），所以“已写了几条”可以直接当索引用。
        let stream = StreamId::conversation(conversation.conversation_id);
        let already = if existed {
            written_messages(store, options.account_id, &stream).map_err(|source| {
                ApplyError::Store {
                    source,
                    written: applied,
                }
            })?
        } else {
            0
        };

        for (index, message) in conversation.messages.iter().enumerate() {
            // `index` 一定远小于 `u64::MAX`；溢出只可能来自构造出来的巨型计划。
            let position = u64::try_from(index).unwrap_or(u64::MAX);

            // 图片：解码成文件，不进库。
            //
            // **必须在「这条消息已存在就跳过」之前**：否则第一次没传
            // `--attachments-dir`、第二次补上时，消息全被判重跳过，图片就永远导不出来。
            // 导出本身是幂等的（同名覆盖），重复写没有代价。
            if !options.dry_run {
                if let Some(dir) = options.attachments_dir.as_deref() {
                    if message.image_base64.is_some() {
                        match write_attachment(dir, message) {
                            Ok(()) => report.attachments_written += 1,
                            // 解码失败不终止整次迁移：一条坏图片不该让几百条消息都进不去。
                            // 但要计数，让用户知道有多少张没拿到。
                            Err(_) => report.attachments_failed += 1,
                        }
                    }
                }
            }

            if position < already {
                report.messages_skipped_existing += 1;
                continue;
            }

            if !options.dry_run {
                append_message(
                    store,
                    options.account_id,
                    conversation.conversation_id,
                    message,
                )
                .map_err(|reason| ApplyError::ConversationFailed {
                    source_chat_id: conversation.source_chat_id.clone(),
                    reason,
                    written: applied,
                })?;
                applied.messages += 1;
            }
            report.messages_written += 1;
        }
    }

    Ok(report)
}

/// 领域校验 + 账号一致性检查。
///
/// 账号检查不交给 `AgendaItem::validate`（那是纯领域规则，`rein-domain` 不知道“目标账号”），
/// 但漏掉它会把 A 账号的条目写进 B 账号的流：`server-store` 的投影会在解码时发现
/// 载荷账号与事件账号不一致并跳过——事件留下了、投影没有，读路径每次都要折叠一遍。
fn validate_item(
    item: &AgendaItem,
    account: AccountId,
    written: Applied,
) -> Result<(), ApplyError> {
    if item.account_id != account {
        return Err(ApplyError::AgendaInvalid {
            source_entity_id: item.source_entity_id.clone(),
            reason: format!(
                "条目属于账号 {}，与目标账号 {account} 不一致",
                item.account_id
            ),
            written,
        });
    }
    item.validate().map_err(|error| ApplyError::AgendaInvalid {
        source_entity_id: item.source_entity_id.clone(),
        reason: error.to_string(),
        written,
    })
}

/// 追加一条 `agenda.item_upserted`。
///
/// 载荷是**完整** [`AgendaItem`] 的 JSON：服务端投影与客户端投影都按这个形状解码
/// （见 `server-store::projection` 与 `storage-sqlite` 的 `apply_agenda_upsert`）。
/// `revision` 原样保留计划里的值（迁移是补写历史，不伪造“服务端递增版本”）。
fn append_agenda(
    store: &mut ServerStore,
    account: AccountId,
    item: &AgendaItem,
) -> Result<(), StoreError> {
    let payload = serde_json::to_value(item)
        .map_err(|error| StoreError::Backend(format!("日程条目无法序列化为事件载荷：{error}")))?;
    let stream = StreamId::agenda(account);
    // `server_ts` 取“服务端接受这条历史的时间”= 现在。原始时间在载荷里
    // （`start_at_utc` / `end_at_utc`），读路径只看载荷；用原始时间当 server_ts 会让
    // 未来日期的任务带一个未来的事件时间，审计与保留策略都会据此误判。
    append_event(
        store,
        account,
        &stream,
        AGENDA_ITEM_UPSERTED,
        Timestamp::system_now(),
        payload,
    )
}

/// 创建会话：先登记归属，再写列表索引。
///
/// 两次 `upsert_conversation` 是**故意**的：索引行的 `created_at` 与 `updated_at` 语义
/// 不同（前者是“会话何时建立”，后者是“最近一次活动”），而公开接口一次只能给一个时刻。
/// 先按 `created_at` 插入（`touch_only = false`，冲突时保留首行），再按 `updated_at`
/// 推进活动时间（`touch_only = true`，绝不碰标题与创建时间）。
///
/// # Errors
///
/// 返回给人看的失败原因：会话已归属其他账号（迁移不能偷偷改归属）、或存储故障。
fn create_conversation(
    store: &mut ServerStore,
    account: AccountId,
    conversation: &PlannedConversation,
) -> Result<(), String> {
    // 归属冲突（`RegistrationError::OwnedByOther`）是数据层面的确定性拒绝：重跑多少次
    // 都不会变好，必须让用户看见是哪个 v2 会话撞上了别人（Display 已带会话 ID）。
    store
        .register_conversation(account, conversation.conversation_id)
        .map_err(|error: RegistrationError| format!("登记会话归属失败：{error}"))?;
    store
        .upsert_conversation(
            account,
            conversation.conversation_id,
            Some(&conversation.title),
            conversation.created_at,
            false,
        )
        .map_err(|error| format!("写入会话索引失败：{error}"))?;
    store
        .upsert_conversation(
            account,
            conversation.conversation_id,
            None,
            conversation.updated_at,
            true,
        )
        .map_err(|error| format!("推进会话最近活动时间失败：{error}"))?;
    Ok(())
}

/// v3 客户端能解码的消息角色（`rein_storage::repo::MessageRole::parse`）。
///
/// 与 `message.created` 载荷的约定一致：未知角色会让客户端把整条事件判成
/// `Unsupported` 并**停在原地不推进 cursor**——那一条坏消息会让它后面的所有消息都
/// 显示不出来。宁可迁移时停下来报错，也不要写一条会把会话“卡死”的事件。
const KNOWN_ROLES: [&str; 3] = ["user", "assistant", "system"];

/// 追加一条 `message.created`。
///
/// 载荷字段与客户端 `ConversationService::send_message` 构造的完全一致
/// （`message_id` / `conversation_id` / `role` / `text` / `created_at`）：
/// v3 客户端按这份形状投影消息，少一个字段那条消息就永远显示不出来。
fn append_message(
    store: &mut ServerStore,
    account: AccountId,
    conversation_id: ConversationId,
    message: &PlannedMessage,
) -> Result<(), String> {
    // 角色在 v2 里是自由文本（`role TEXT NOT NULL`）；v3 只认这三种。直接写进去不会
    // “看起来成功”——客户端会拒绝整条事件并停止推进 cursor（见 `KNOWN_ROLES` 的说明）。
    if !KNOWN_ROLES.contains(&message.role.as_str()) {
        return Err(format!(
            "消息 {} 的 role `{}` 不是 v3 能解码的角色（只支持 user / assistant / system）",
            message.source_message_id, message.role
        ));
    }
    let stream = StreamId::conversation(conversation_id);
    let payload = json!({
        "message_id": message.message_id.to_string(),
        "conversation_id": conversation_id.to_string(),
        "role": message.role,
        "text": message.text,
        "created_at": message.created_at.as_millis(),
    });
    append_event(
        store,
        account,
        &stream,
        MESSAGE_CREATED,
        Timestamp::system_now(),
        payload,
    )
    .map_err(|error| format!("写入消息失败：{error}"))
}

/// 分配序号并追加一条事件。
///
/// 这是 `server-store` 记录在案的写路径顺序（`next_seq → append`，见其模块文档的
/// “崩溃点”一节）：两步各自是一个短事务，崩在中间会留下序号空洞——那正是
/// [`written_messages`] 必须把空洞扣掉的原因。
fn append_event(
    store: &mut ServerStore,
    account: AccountId,
    stream: &StreamId,
    kind: &str,
    at: Timestamp,
    payload: serde_json::Value,
) -> Result<(), StoreError> {
    let parsed = EventKind::parse(kind)
        .map_err(|error| StoreError::Backend(format!("事件种类 `{kind}` 非法：{error}")))?;
    let seq = store
        .next_seq(account, stream)
        .map_err(|error| port_error(&error))?;
    let event = EventEnvelope::new(account, stream.clone(), seq, parsed, at, payload);
    EventSink::append(store, &event).map_err(|error| port_error(&error))
}

/// 把一条消息里的内嵌图片写到 `dir` 下。
///
/// 文件名用消息的来源 ID（`v2` 里的 `ai_chat_messages.id`），所以重跑迁移会**覆盖**
/// 同名文件而不是不断堆积——幂等性与消息本身一致。
///
/// 扩展名按 MIME 猜；`mime` 缺失或无法识别时用 `.png`（v2 的截图绝大多数是 PNG）。
fn write_attachment(dir: &std::path::Path, message: &PlannedMessage) -> Result<(), std::io::Error> {
    let Some(encoded) = message.image_base64.as_deref() else {
        return Ok(());
    };
    let decoded =
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded.trim())
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    std::fs::create_dir_all(dir)?;
    let extension = match message.image_mime.as_deref() {
        Some("image/jpeg" | "image/jpg") => "jpg",
        Some("image/webp") => "webp",
        Some("image/gif") => "gif",
        _ => "png",
    };
    let path = dir.join(format!("{}.{extension}", message.source_message_id));
    std::fs::write(path, decoded)
}

/// 端口错误折叠回 [`StoreError::Backend`]。
///
/// `Sequencer` / `EventSink` 按端口契约只能暴露 `rein-server-core::ServerError`，而
/// `ServerStore` 的实现全部从 `StoreError` 折叠而来（`StoreError::into_server_error`）：
/// 这里可能出现的只有存储故障，折回 `Backend` 不丢信息，也让 [`ApplyError`] 只需要
/// 暴露一个存储错误类型。
fn port_error(error: &ServerError) -> StoreError {
    StoreError::Backend(format!("端口调用失败：{error}"))
}

/// 会话流里已经写进去多少条消息。
///
/// 用「高水位 − 空洞数」而不是直接取高水位：`next_seq` 与 `append` 是两步提交，崩在
/// 两步之间会留下“序号已分配、事件没写”的空洞。按高水位判重会把一条本该补写的消息
/// 当成“已存在”，永久丢失它——这正是迁移工具最不能犯的错。
fn written_messages(
    store: &ServerStore,
    account: AccountId,
    stream: &StreamId,
) -> Result<u64, StoreError> {
    let high_water = store.last_seq(account, stream)?;
    if high_water == 0 {
        return Ok(0);
    }
    let gaps = store.gaps(account, stream)?;
    let missing = u64::try_from(gaps.len()).unwrap_or(u64::MAX);
    Ok(high_water.saturating_sub(missing))
}

/// v3 里已经存在的、与判重有关的现状。
#[derive(Debug)]
struct Existing {
    /// 投影里已有的 `source_entity_id`。
    agenda: HashSet<String>,
    /// 索引里已有的会话。
    conversations: HashSet<ConversationId>,
}

impl Existing {
    fn load(store: &ServerStore, account: AccountId) -> Result<Self, StoreError> {
        let mut agenda = HashSet::new();
        // `limit = 0` 表示不设上限。投影是**派生视图**，但它与事件在同一个事务里更新，
        // 所以只要写路径正常走过，投影里的 `source_entity_id` 就是完整的。投影万一落后
        // （有人删了行、或历史载荷解不开），最坏结果也只是多写一条事件：同一 `item_id`
        // 会覆盖 `(account_id, item_id)` 那一行，不会丢数据。
        for projected in store.agenda_projection(account, 0)? {
            // 投影里的载荷是写路径解码后重新序列化的 `AgendaItem`，正常情况下一定能解。
            // 解不开说明这一行是坏的（或来自更老的 schema）：当“不存在”处理，宁可多写
            // 一条幂等的 upsert（同 item_id 会覆盖同一行），也不要漏掉一条真数据。
            if let Ok(item) = serde_json::from_str::<AgendaItem>(&projected.payload_json) {
                agenda.insert(item.source_entity_id);
            }
        }
        let conversations = read_conversation_ids(store, account)?;
        Ok(Self {
            agenda,
            conversations,
        })
    }
}

/// 读出该账号已有的会话 ID。
///
/// 文件库直接只读查 `conversation_index`：公开的 [`ServerStore::list_conversations`] 被
/// `MAX_CONVERSATION_LIMIT`（500）截断，超过 500 个会话的 v2 库里，第 501 个之后会被
/// 误判成“新会话”——不会产生重复行（索引是 upsert），但报告会说谎，还会把用户可见的
/// `updated_at` 再推一遍。迁移是一次性的离线操作，多开一个只读连接换准确的判重是值得的。
///
/// 内存库（仅测试与一次性开发）没有第二个连接可开，退回公开接口；500 的上限对测试数据
/// 不构成问题。
fn read_conversation_ids(
    store: &ServerStore,
    account: AccountId,
) -> Result<HashSet<ConversationId>, StoreError> {
    if let Some(path) = store.path() {
        return read_conversation_ids_from_file(path, account);
    }
    let rows = store.list_conversations(account, 0)?;
    let mut ids = HashSet::with_capacity(rows.len());
    for row in rows {
        ids.insert(row.conversation_id);
    }
    Ok(ids)
}

/// 只读打开 v3 库，直接读索引表的会话 ID。
///
/// **只读**：这里不做任何写入，写入永远只经 `ServerStore`（否则会绕过投影维护与
/// revision 推进）。`SQLITE_OPEN_READ_ONLY` 让这一点在 SQLite 层就被保证。
fn read_conversation_ids_from_file(
    path: &Path,
    account: AccountId,
) -> Result<HashSet<ConversationId>, StoreError> {
    // 与 `ServerStore` 的表定义一一对应（`server-store::schema::MIGRATION_V2_SQL`）。
    const SELECT_IDS: &str = "SELECT conversation_id FROM conversation_index WHERE account_id = ?1";

    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(StoreError::from)?;
    // 与写路径共用同一份 busy 策略：迁移期间没有其它写者，但运维可能同时开着服务端。
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(StoreError::from)?;
    let mut stmt = conn.prepare(SELECT_IDS).map_err(StoreError::from)?;
    let rows = stmt
        .query_map(params![account.to_string()], |row| row.get::<_, String>(0))
        .map_err(StoreError::from)?;
    let mut ids = HashSet::new();
    for row in rows {
        let raw = row.map_err(StoreError::from)?;
        let id = ConversationId::parse(&raw).map_err(|error| {
            StoreError::Corrupt(format!(
                "conversation_index.conversation_id 无法解析为会话 ID：{error}"
            ))
        })?;
        ids.insert(id);
    }
    Ok(ids)
}
