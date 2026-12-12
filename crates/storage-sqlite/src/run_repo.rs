//! `storage-sqlite` 子模块：run_repo

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::sql::*;
#[allow(unused_imports)]
use crate::store::*;
#[allow(unused_imports)]
use crate::sync_repo::*;

impl RunRepository for SqliteStore {
    fn upsert_run(&mut self, account_id: AccountId, view: &RunView) -> Result<(), StorageError> {
        let conn = self.connection()?;
        write_run_row(&conn, account_id, view)
    }

    fn get_run(
        &self,
        account_id: AccountId,
        run_id: RunId,
    ) -> Result<Option<RunView>, StorageError> {
        let conn = self.connection()?;
        read_run(&conn, account_id, run_id)
    }

    fn list_runs(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
    ) -> Result<Vec<RunView>, StorageError> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_RUNS_BY_CONVERSATION)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![account_id.to_string(), conversation_id.to_string()],
                RunRow::read,
            )
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let row = row.map_err(|err| map_sqlite_error(&err))?;
            row.into_view()
        })
        .collect()
    }
}

/// `runs` 表的一行原始列。
///
/// 与 [`PendingRow`] 同理：先把文本列取出来再解析 ID，ID 解析失败按 `Corrupt` 报错，
/// 而不是让 `rusqlite` 的错误类型把“本地数据坏了”伪装成后端故障。
pub(crate) struct RunRow {
    run_id: String,
    conversation_id: String,
    status: String,
    text: String,
    last_seq: i64,
    updated_at: i64,
}

impl RunRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            run_id: row.get(0)?,
            conversation_id: row.get(1)?,
            status: row.get(2)?,
            text: row.get(3)?,
            last_seq: row.get(4)?,
            updated_at: row.get(5)?,
        })
    }

    fn into_view(self) -> Result<RunView, StorageError> {
        let last_seq = u64::try_from(self.last_seq)
            .map_err(|_| StorageError::Corrupt(format!("runs.last_seq 非法：{}", self.last_seq)))?;
        Ok(RunView {
            run_id: RunId::parse(&self.run_id)
                .map_err(|err| StorageError::Corrupt(format!("runs.run_id 非法：{err}")))?,
            conversation_id: ConversationId::parse(&self.conversation_id).map_err(|err| {
                StorageError::Corrupt(format!("runs.conversation_id 非法：{err}"))
            })?,
            status: self.status,
            text: self.text,
            last_seq,
            updated_at: Timestamp::from_millis(self.updated_at),
        })
    }
}

pub(crate) fn read_run(
    conn: &Connection,
    account_id: AccountId,
    run_id: RunId,
) -> Result<Option<RunView>, StorageError> {
    let row: Option<RunRow> = conn
        .query_row(
            SELECT_RUN,
            params![account_id.to_string(), run_id.to_string()],
            RunRow::read,
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    row.map(RunRow::into_view).transpose()
}

pub(crate) fn write_run_row(
    conn: &Connection,
    account_id: AccountId,
    view: &RunView,
) -> Result<(), StorageError> {
    let last_seq = i64::try_from(view.last_seq)
        .map_err(|_| StorageError::Serialization("run last_seq 超出 i64 范围".to_owned()))?;
    conn.execute(
        UPSERT_RUN,
        params![
            account_id.to_string(),
            view.run_id.to_string(),
            view.conversation_id.to_string(),
            view.status,
            view.text,
            last_seq,
            view.updated_at.as_millis(),
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 投影一条 `run.*` 事件。
///
/// # 四条不能交换的规则
///
/// 1. **流与载荷必须指向同一个 Run**：`run:{run_id}` 是序号流，载荷 `run_id` 是业务
///    对象。两者不一致时，事件可被投到 A 的流却写进 B 的文本，任何“择一采信”都会
///    污染另一个 Run。这里返回 [`StorageError::Unsupported`]，事务回滚、cursor 不前进。
/// 2. **delta 追加、snapshot 替换**：delta 是模型逐块吐出的增量，“拼接等于原文”，
///    重复投递由 cursor 挡住，追加即可；snapshot 是服务端认为的**完整**文本（合帧压缩、
///    重同步、上下文重建都用它），若也按追加处理，重同步一次文本就会翻倍。
/// 3. **终态保留文本**：`run.interrupted` / `run.completed` 携带空文本时**不清空**
///    已有投影。中断尤其重要——把半截输出抹掉，用户就无法区分“答完了”与“答到一半
///    断了”，也没法把已生成内容复制出来；B 中途打开也会看到一个空的“已中断”。
/// 4. **终态不可逆**：终态之后迟到的 `run.delta` 仍按 seq 权威**应用文本**（服务端
///    定序为准，丢弃会让文本永久缺一段），但**不把状态改回 running**：一旦回到
///    running，客户端会一直等一个永远不会到来的完成事件，会话永久停在“生成中”。
///
/// `run.started` 只表达“Worker 开始生成”，不改文本。
pub(crate) fn apply_run_event(
    tx: &Transaction<'_>,
    account_id: AccountId,
    stream_id: &StreamId,
    kind: &str,
    seq: u64,
    applied_at: i64,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let run_id = parse_run_id(payload_str(payload, "run_id")?)?;
    let conversation_id = parse_conversation_id(payload_str(payload, "conversation_id")?)?;

    // 规则 1：流前缀 `run:` 的后缀必须就是载荷里的 Run。
    let expected_stream = StreamId::run(run_id);
    if *stream_id != expected_stream {
        return Err(StorageError::Unsupported(format!(
            "run 事件流 {stream_id} 与载荷 run_id {run_id} 不一致（应为 {expected_stream}）"
        )));
    }

    // 账号校验沿用 agenda 路径：载荷显式声明账号时必须与事件账号一致，防串号。
    // run 载荷通常不带账号（账号来自已认证的 Run 记录），因此这里只做防御。
    if let Some(raw) = payload
        .get("account_id")
        .and_then(serde_json::Value::as_str)
    {
        let declared = AccountId::parse(raw).map_err(|err| {
            StorageError::Serialization(format!("run 事件载荷 account_id 非法：{err}"))
        })?;
        if declared != account_id {
            return Err(StorageError::Conflict(format!(
                "事件账号 {account_id} 与 run 载荷账号 {declared} 不一致"
            )));
        }
    }

    let incoming = match payload.get("text") {
        Some(serde_json::Value::String(text)) => Some(text.as_str()),
        Some(_) => {
            return Err(StorageError::Serialization(
                "run 事件载荷 text 必须是字符串".to_owned(),
            ));
        }
        None => None,
    };

    // 只读状态：判断“这一行在不在、是不是终态”，不需要把已累积的整段文本读进内存。
    // 这一步是 P4 的关键——delta 路径从此不再把 O(已生成长度) 的文本搬进 Rust。
    let status_before = read_run_status(tx, account_id, run_id)?;
    let target = RunProjection {
        account_id,
        run_id,
        conversation_id,
        // 投影水位与同一事务里的 `stream_cursors` 取同一个 seq：读取方不必再查一次
        // cursor 就知道“这段文本覆盖到哪条事件”。
        last_seq: seq,
        updated_at: applied_at,
    };

    match kind {
        // `run.started` 只表达“Worker 开始生成”，不改文本：有行就只推状态，没行就建一行空文本。
        rein_protocol::event::RUN_STARTED => {
            let status = running_unless_terminal(status_before.as_deref());
            if status_before.is_some() {
                touch_run(tx, &target, &status)?;
            } else {
                write_run_row(tx, account_id, &target.into_view(status, String::new()))?;
            }
        }
        // 规则 2：追加。文本在存储引擎里拼接（`text = text || ?`），
        // 不再“读全文 → push_str → 整行写回”，否则长回答的总写入量是 O(L²)。
        rein_protocol::event::RUN_DELTA => {
            let status = running_unless_terminal(status_before.as_deref());
            let delta = incoming.unwrap_or_default();
            if status_before.is_some() {
                append_run_text(tx, &target, &status, delta)?;
            } else {
                // 第一次见到这个 Run 就没有旧文本可追加，等价于“从空串开始”。
                write_run_row(tx, account_id, &target.into_view(status, delta.to_owned()))?;
            }
        }
        // 规则 2：替换。缺 `text` 视为载荷非法，而不是“替换成空串”——后者会静默
        // 清空整段回答，属于最难排查的数据损坏。
        rein_protocol::event::RUN_SNAPSHOT => {
            let text = incoming.ok_or_else(|| {
                StorageError::Serialization("run.snapshot 载荷缺少字符串 text".to_owned())
            })?;
            let status = running_unless_terminal(status_before.as_deref());
            if status_before.is_some() {
                replace_run_text(tx, &target, &status, text)?;
            } else {
                write_run_row(tx, account_id, &target.into_view(status, text.to_owned()))?;
            }
        }
        // 规则 3：`text` 非空时以它为准（Worker 的累积全文），为空时**保留**已有投影。
        // 保留的不是“省事”——中断时把半截输出抹掉，用户就分不清“答完了”与“答到一半
        // 断了”，也没法把已生成内容复制出来；B 中途打开会看到一个空的“已中断”。
        rein_protocol::event::RUN_COMPLETED | rein_protocol::event::RUN_INTERRUPTED => {
            let status = if kind == rein_protocol::event::RUN_COMPLETED {
                run_state::COMPLETED
            } else {
                run_state::INTERRUPTED
            }
            .to_owned();
            match incoming.unwrap_or_default() {
                text if !text.is_empty() => {
                    if status_before.is_some() {
                        replace_run_text(tx, &target, &status, text)?;
                    } else {
                        write_run_row(tx, account_id, &target.into_view(status, text.to_owned()))?;
                    }
                }
                // 空文本：只封存状态，`text` 一个字节都不动（走 `TOUCH_RUN`）。
                _ => {
                    if status_before.is_some() {
                        touch_run(tx, &target, &status)?;
                    } else {
                        write_run_row(tx, account_id, &target.into_view(status, String::new()))?;
                    }
                }
            }
        }
        other => {
            // 白名单保证走到这里的 kind 只有上面几种；显式分支是为了新增 kind 时
            // 编译器与测试都能提醒同步修改这一处。
            return Err(StorageError::Unsupported(format!(
                "非 run 事件种类：{other}"
            )));
        }
    }
    Ok(())
}

/// 一条 `run.*` 事件要写回的**元信息**部分（文本部分由各分支单独决定）。
///
/// 把公共字段集中在这里，`append` / `replace` / `touch` 三条语句只需要一个额外的
/// “文本怎么处理”参数，避免每个辅助函数都摊开七八个入参。
pub(crate) struct RunProjection {
    account_id: AccountId,
    run_id: RunId,
    conversation_id: ConversationId,
    last_seq: u64,
    updated_at: i64,
}

impl RunProjection {
    /// 组装成完整投影行，用于“本端第一次见到这个 Run”的插入路径。
    fn into_view(self, status: String, text: String) -> RunView {
        RunView {
            run_id: self.run_id,
            conversation_id: self.conversation_id,
            status,
            text,
            last_seq: self.last_seq,
            updated_at: Timestamp::from_millis(self.updated_at),
        }
    }
}

/// 读取 Run 投影的状态；没有这一行时返回 `None`。
pub(crate) fn read_run_status(
    tx: &Transaction<'_>,
    account_id: AccountId,
    run_id: RunId,
) -> Result<Option<String>, StorageError> {
    tx.query_row(
        SELECT_RUN_STATUS,
        params![account_id.to_string(), run_id.to_string()],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error(&err))
}

pub(crate) fn append_run_text(
    tx: &Transaction<'_>,
    target: &RunProjection,
    status: &str,
    delta: &str,
) -> Result<(), StorageError> {
    let last_seq = run_seq_column(target.last_seq)?;
    // 行在同一事务里刚刚确认存在（`read_run_status`），因此这里的 0 行更新不可达；
    // 不按“影响行数”分支，避免把不可达的 fallback 写成第二条合并规则。
    tx.execute(
        APPEND_RUN_TEXT,
        params![
            target.account_id.to_string(),
            target.conversation_id.to_string(),
            delta,
            status,
            last_seq,
            target.updated_at,
            target.run_id.to_string(),
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

pub(crate) fn replace_run_text(
    tx: &Transaction<'_>,
    target: &RunProjection,
    status: &str,
    text: &str,
) -> Result<(), StorageError> {
    let last_seq = run_seq_column(target.last_seq)?;
    tx.execute(
        REPLACE_RUN_TEXT,
        params![
            target.account_id.to_string(),
            target.conversation_id.to_string(),
            text,
            status,
            last_seq,
            target.updated_at,
            target.run_id.to_string(),
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 只推进状态与水位，保留已累积的文本。
pub(crate) fn touch_run(
    tx: &Transaction<'_>,
    target: &RunProjection,
    status: &str,
) -> Result<(), StorageError> {
    let last_seq = run_seq_column(target.last_seq)?;
    tx.execute(
        TOUCH_RUN,
        params![
            target.account_id.to_string(),
            target.conversation_id.to_string(),
            status,
            last_seq,
            target.updated_at,
            target.run_id.to_string(),
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// `last_seq` 是 `u64`，列是 `i64`；超出范围说明事件序号异常，按序列化错误拒绝。
pub(crate) fn run_seq_column(last_seq: u64) -> Result<i64, StorageError> {
    i64::try_from(last_seq)
        .map_err(|_| StorageError::Serialization("run last_seq 超出 i64 范围".to_owned()))
}

/// 非终态事件的目标状态：已进入终态的 Run 不会因为迟到事件回到 `running`。
///
/// 只依赖状态字符串而不是整行：delta 路径不再需要读出已累积的文本。
pub(crate) fn running_unless_terminal(status_before: Option<&str>) -> String {
    match status_before {
        Some(status) if run_state::is_terminal(status) => status.to_owned(),
        _ => run_state::RUNNING.to_owned(),
    }
}

pub(crate) fn payload_str<'a>(
    payload: &'a serde_json::Value,
    field: &str,
) -> Result<&'a str, StorageError> {
    payload
        .get(field)
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| StorageError::Serialization(format!("run 事件载荷缺少字符串 {field}")))
}
