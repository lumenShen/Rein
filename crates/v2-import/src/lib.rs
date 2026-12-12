//! # Rein v2 → v3 数据迁移（规划器 + 写入器）
//!
//! 把旧版 Rein（Vue 3 + Tauri，下称 **v2**）的 `todos` / `ai_chats` / `ai_chat_messages` /
//! `pomodoro_sessions` 读出来，产出 v3 的写入计划，并（可选地）按计划写进 v3 库。营养
//! （`meal_logs` + `foods`）与运动（`workouts` / `workout_sessions` / `workout_sets` /
//! `workout_plans`）是**可选域**：表存在才迁，缺表只跳过该域并在报告里说明。映射规则逐条
//! 来自 `docs/v2-migration-analysis.md` §2 与 §10，本 crate 不发明新语义。
//!
//! ## 运动域有两套表
//!
//! v2 的健身功能分两代：第一版的 `workouts`（简单记录）与 0002 / 0013 / 0003 的
//! `workout_sessions` + `workout_sets` + `workout_plans`（会话、逐组明细、计划模板）。
//! 一次跟着课程完成的训练会**同时**留下简单版与详细版两条记录，判重与容量摘要见
//! `workout` 模块；`workout_plans` 是“以后怎么做”的模板，**不迁成日程**（只计数）。
//!
//! ## 三条硬约束
//!
//! 1. **只读打开 v2 库**：v2 库里是用户唯一的原始数据，工具跑在用户的机器上、库可能正在被
//!    旧版应用使用。用 [`rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY`] 打开，任何 SQL 写入
//!    都会在 SQLite 层被拒绝——包括将来有人不小心加了 `UPDATE` / `PRAGMA journal_mode`。
//! 2. **确定性 ID**：`AgendaItem::id` / `ConversationId` / `MessageId` 都由
//!    `v2:<table>:<row>` 这种稳定种子哈希派生（实现见 `ids` 模块），不使用随机 UUID。同一个库、
//!    同样的选项，两次规划得到逐字段相同的计划；重复导入同一份数据也天然幂等。
//! 3. **不静默丢数据**：已知语义损失（`todos.notes`、`status='done'`、消息的图片/结构化
//!    载荷、`meal_logs.note`）在 [`ImportReport`] 里逐条计数。
//!
//! ## 可选域：缺表不是错误
//!
//! 营养与运动是 v2 后期才有的功能，用户从更老的版本升级上来的库本来就没有这两组表
//! （见 `schema` 模块的“必填表与可选表”与 `docs/v2-migration-analysis.md` §8）。因此：
//!
//! - 四张核心表缺任何一张仍是 [`ImportError::Schema`]（那才是“选错了库”）；
//! - `meal_logs` / `foods` 缺表或缺列时**降级**：跳过营养域、在
//!   [`ImportReport::nutrition_unavailable`] 里写明原因，`plan_import` 照样返回 `Ok`；
//! - 运动域同理：`workouts` 与 `workout_sessions` 都不可用时跳过整个运动域，原因写进
//!   [`ImportReport::fitness_unavailable`]；`workout_sets` / `workout_plans` 只是增强项，
//!   缺了只少“容量摘要”与“模板计数”。
//!
//! ## 边界
//!
//! 本 crate 分两半：
//!
//! - [`plan_import`] **只读 v2、只产出计划**，不碰 v3；
//! - [`write::apply_plan`] 把计划写进 v3：只用 `rein-server-store` 的公开接口，判重与
//!   转换逻辑全部留在本 crate 里（见 `write` 模块文档）。
//!
//! 两半都可以单独使用（先规划、后落库），合起来就是 `v2-migrate` 这条命令。
//! [`ImportOptions::dry_run`] 在规划阶段没有行为差异（规划本身就是只读的）；
//! 真正的“只算不写”是 [`ApplyOptions::dry_run`]。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod agenda;
mod campus;
mod conversation;
mod error;
mod fitness;
mod ids;
mod nutrition;
mod plan;
mod rows;
mod schema;
mod timeconv;
mod workout;
pub mod write;

pub use error::ImportError;
pub use plan::{ImportOptions, ImportPlan, ImportReport, PlannedConversation, PlannedMessage};
pub use write::{Applied, ApplyError, ApplyOptions, ApplyReport, apply_plan};

use std::path::Path;

/// 读取 v2 库，产出 v3 的写入计划。**只读 v2，绝不写它。**
///
/// # Errors
///
/// - [`ImportError::Open`]：文件不存在、不是文件、或被其它进程独占而无法只读打开；
/// - [`ImportError::Schema`]：**四张核心表**缺表 / 缺列（用户拿到的常常不是 v2 的库）——
///   消息里写明缺了哪张表、哪一列。营养 / 运动是可选域，缺表不报错，见模块文档；
/// - [`ImportError::Decode`]：某一行存在但取值无法解释（例如时间列是二进制）。
pub fn plan_import(v2_db: &Path, options: &ImportOptions) -> Result<ImportPlan, ImportError> {
    // 打开后立刻校验结构：宁可在第一步就告诉用户“这不是 v2 的库”，也不要读到一半才发现
    // todos 没有 start_min 列。
    let conn = schema::open_read_only(v2_db)?;
    schema::verify(&conn)?;

    let mut report = ImportReport::default();
    let (mut agenda, todo_ids) = agenda::plan_todos(&conn, options, &mut report)?;
    // 专注块要指回它服务的待办，所以必须拿到 `todo.id → EntityId` 的映射。
    let focus_blocks = agenda::plan_focus_blocks(&conn, options, &mut report, &todo_ids)?;
    let focus_block_count = focus_blocks.len();
    agenda.extend(focus_blocks);

    // 营养 / 运动是可选域：老版本的 v2 库没有这两组表是**正常**的，缺表只降级（跳过该域
    // 并写进报告），不当作“选错了库”（见模块文档“可选域”与 §8 可卸载性）。
    let optional = schema::verify_optional(&conn)?;
    let meals = if optional.nutrition.is_available() {
        nutrition::plan(&conn, options, &mut report)?
    } else {
        report.nutrition_unavailable = optional.nutrition.reason().map(str::to_owned);
        Vec::new()
    };
    let meal_count = meals.len();
    agenda.extend(meals);
    let workouts = if optional.fitness.is_available() {
        workout::plan(&conn, options, &mut report, &optional.fitness_tables)?
    } else {
        report.fitness_unavailable = optional.fitness.reason().map(str::to_owned);
        Vec::new()
    };
    let workout_count = workouts.len();
    agenda.extend(workouts);

    // 课程表也是可选域：教务同步是后期加的功能，老库里没有这三张表。
    let campus_items = campus::plan_campus(&conn, options, &mut report, &optional.campus)?;
    agenda.extend(campus_items);

    let mut conversations = conversation::plan(&conn, options, &mut report)?;

    // 排序只为了“同一份输入 → 同一份输出”以及让计划可读：SQL 的 ORDER BY 已经定序，
    // 这里再按时间排序，避免同一天内 todo / 专注块 / 餐次 / 运动交错时顺序取决于表扫描顺序。
    agenda.sort_by(|left, right| {
        left.start_at_utc
            .cmp(&right.start_at_utc)
            .then_with(|| left.source_entity_id.cmp(&right.source_entity_id))
    });
    conversations.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.conversation_id.cmp(&right.conversation_id))
    });

    // 计数直接取产物的长度，而不是在映射过程中累加：报告里的数字必须与计划里的条目数
    // 严格一致，否则“迁移了 100 条”这种结论就无法被复核。
    report.agenda_items = agenda.len();
    report.focus_blocks = focus_block_count;
    report.meal_items = meal_count;
    report.workout_items = workout_count;
    report.conversations = conversations.len();
    report.messages = conversations.iter().map(|chat| chat.messages.len()).sum();

    Ok(ImportPlan {
        agenda,
        conversations,
        report,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// 每个测试一个空 SQLite 文件；这里只用于验证“空库直接报 Schema”，不建任何表。
    #[test]
    fn empty_database_is_rejected_with_the_missing_table_name() {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path: PathBuf = std::env::temp_dir().join(format!(
            "rein-v2-import-lib-{}-{unique}.sqlite",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        // 建一个 0 字节的“库”，SQLite 会把它当成合法空库。
        rusqlite::Connection::open(&path).unwrap().close().unwrap();

        let options = ImportOptions {
            utc_offset_minutes: 0,
            account_id: rein_domain::ids::AccountId::new(),
            dry_run: true,
        };
        let error = plan_import(&path, &options).unwrap_err();
        let text = error.to_string();
        assert!(matches!(error, ImportError::Schema(_)), "{text}");
        assert!(text.contains("todos"), "{text}");

        let _ = std::fs::remove_file(&path);
    }
}
