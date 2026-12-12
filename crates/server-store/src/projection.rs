//! 日程 / 番茄钟投影表：把「每次读写都重放整条流」变成一次查询。
//!
//! # 问题
//!
//! 日程写端点每收一个 `POST /v1/agenda` 都要回答「这个 `item_id` 当前的 revision 是
//! 多少」，番茄钟写端点要回答「当前文档是什么」。在投影表之前，这两件事都是把
//! `agenda:<acc>` / `timer:main` 从 `seq = 0` 重放到高水位：1000 条历史 = 每次请求分页
//! 读 5 页、逐条解码 JSON。读端点（`GET /v1/agenda`、`GET /v1/timer`）同理，于是每次
//! 轮询都随历史线性变慢。
//!
//! 投影把「当前状态」直接落库：读是 `SELECT ... WHERE account_id = ?`（按主键/索引），
//! 写只需在事件同一事务里 upsert 一行。复杂度从 O(事件数) 降到 O(条目数)。
//!
//! # 为什么投影与事件在同一事务里更新
//!
//! 事件是**权威事实**，投影是它的**派生视图**。两者分开提交会留下「事件已提交、投影没
//! 更新」的窗口：这段时间里读端点如果信任投影，就会返回一份缺条目的快照，而缺的那条
//! 永远不会再出现（事件已经读过了）。同事务提交让「事件在 → 投影反映它」成为一个
//! 原子事实；崩溃只会回到「两者都没有」，由客户端重发与幂等表兜住。
//!
//! # 为什么回填与迁移在同一事务里
//!
//! 建表与回填分开会留下最坏的一种半成品：表建了、`user_version` 前进了、数据没回填。
//! 之后每次读都会因为「投影空而流非空」回退折叠——正确但慢，而且没人知道升级没做完。
//! 同事务保证升级要么完整生效，要么完全不生效（SQLite DDL 在事务内同样可回滚）。
//!
//! # 为什么投影不完整时必须回退而不是照用
//!
//! 投影可能因为三种原因落后于流：回填时跳过了坏载荷、写路径更新投影失败（只可能发生在
//! 解码层面，见下）、或数据被外部改动。落后的投影与完整投影在查询结果上**看起来一样**，
//! 调用方无法分辨。返回一份「看起来完整、实际缺条目」的快照，比慢一点走折叠严重得多：
//! 缺的条目不会自愈，用户会看到日程/番茄钟凭空少了一条。
//!
//! 因此读路径的判据是**高水位相等**（`MAX(seq) == streams.last_seq`，表为空而流为空也
//! 视为相等），不相等就回退折叠，并记 `warn!`（含账号与两个高水位）。宁可慢，不可错。
//!
//! # 为什么投影更新失败不回滚写入
//!
//! 写入口已经校验过载荷（`routes_agenda_write` / `routes_timer` 都用同一份领域 serde），
//! 所以「事件载荷解不开」只可能来自历史遗留数据或插件直写。事件本身仍然是权威事实：
//! 把它回滚掉等于因为一张派生视图读不懂就丢弃用户的操作。因此**解码失败**只记 `warn!`
//! 并跳过投影更新，后续读路径会因为高水位对不上而回退折叠，折叠会如实计数坏事件。
//!
//! 相反，**SQL 失败**（磁盘满、表被删）会整笔回滚：那不是「这条事件特殊」，而是整个库
//! 写不动了，继续提交只会留下无法解释的状态。

use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, EntityId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::TimerDoc;
use rein_protocol::EventEnvelope;
use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
use rusqlite::{Connection, OptionalExtension, params};

use crate::codec;
use crate::error::{StoreError, map_sqlite_error};
use crate::schema;

/// 投影里的一条日程条目。
///
/// `payload_json` 是**完整** [`AgendaItem`] 的 JSON（解码成功后重新序列化的结果，而不是
/// 事件原文）：保证读回来一定能再解码，也把未知字段挡在投影之外。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedAgendaItem {
    /// 条目 ID（`ent_<uuid>`）。
    pub item_id: EntityId,
    /// 完整条目的 JSON。
    pub payload_json: String,
    /// 条目自身的版本（写路径据此算下一个 revision）。
    pub revision: u64,
    /// 最后一次写入它的流序号。
    pub seq: u64,
    /// 最后写入时间（取事件的 `server_ts`，见 [`apply_event`] 的说明）。
    pub updated_at: Timestamp,
}

/// 投影里的番茄钟文档（每账号至多一行）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedTimer {
    /// 完整 [`TimerDoc`] 的 JSON。
    pub payload_json: String,
    /// 文档版本。
    pub revision: u64,
    /// 最后写入它的流序号。
    pub seq: u64,
    /// 最后写入时间（取事件的 `server_ts`）。
    pub updated_at: Timestamp,
}

/// 一次投影回填的统计。
///
/// `skipped` 是「载荷解不开、无法进入投影」的事件数：它们与读端点折叠时的
/// `corrupt_events` 是同一类事实。回填**不会**因为它们失败——一条坏载荷不该让整个库
/// 停在旧版本上。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BackfillReport {
    /// 成功写入投影的事件数（同一条目被多次 upsert 会各计一次）。
    pub applied: u64,
    /// 跳过的事件数（载荷/账号/ID 解不开，或 `seq` 非法）。
    pub skipped: u64,
}

/// 单条事件对投影的作用结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RowOutcome {
    /// 投影被更新（或删除了一条不存在的行，删除本就是幂等的）。
    Applied,
    /// 事件属于投影的 kind，但载荷解不开：跳过并计数。
    Skipped,
    /// 事件与投影无关（别的 kind，或不在投影管辖的流上）。
    Unrelated,
}

/// 把一条刚追加的事件折进投影（在调用方的事务里执行）。
///
/// `payload_json` 是 `serde_json::to_string(&event.payload)` 的结果，调用方已经算过一遍
/// （写事件时要用），传进来避免二次序列化。
///
/// 返回 `Err` **只**表示 SQL 失败；载荷层面的问题在这里就被吞成 `warn!`（原因见模块
/// 文档「为什么投影更新失败不回滚写入」）。
pub(crate) fn apply_event(
    conn: &Connection,
    event: &EventEnvelope,
    payload_json: &str,
) -> Result<(), StoreError> {
    let seq = u64_to_i64(event.seq, "events.seq")?;
    let outcome = apply_typed(
        conn,
        event.account_id,
        &event.stream_id,
        seq,
        event.kind.as_str(),
        payload_json,
        event.server_ts.as_millis(),
    )?;
    // 水位对**每一条**日程事件推进，包括删除与被跳过的坏载荷。
    //
    // 否则「投影是否追平」的判定会因为两种正常情况永久为假：删掉了一行（行没了，
    // `MAX(seq)` 退回）、或者一条载荷解不开（那一行根本没写）。两者的后果都是读路径
    // 永久回退到折叠——正确，但每次读都变成 O(事件数)。
    if !matches!(outcome, RowOutcome::Unrelated)
        && event.stream_id == StreamId::agenda(event.account_id)
    {
        let corrupt = matches!(outcome, RowOutcome::Skipped)
            .then_some(1i64)
            .unwrap_or(0);
        advance_watermark(conn, event.account_id, seq, corrupt)?;
    }
    Ok(())
}

/// 推进该账号的投影水位（永不回退），并累计被跳过的坏载荷数。
///
/// 坏载荷也要上报：投影路径不折叠，如果这里不记，`corrupt_events` 会变成 0，
/// 等于告诉调用方「这份快照没丢东西」——而实际上丢了一条。
fn advance_watermark(
    conn: &Connection,
    account: AccountId,
    seq: i64,
    corrupt: i64,
) -> Result<(), StoreError> {
    conn.execute(
        schema::UPSERT_PROJECTION_WATERMARK,
        params![account.to_string(), seq, corrupt],
    )
    .map_err(|error| map_sqlite_error(&error))?;
    Ok(())
}

/// 从 `events` 回填两张投影表（迁移 v3 的同一事务内调用）。
///
/// 逐行流式处理而不是先读进 Vec：生产库的事件数可能很大，而这里只关心三类事件。
/// 读 `events` 的同时写投影表是安全的（不同表、同一连接，SQLite 允许）。
pub(crate) fn backfill(conn: &Connection) -> Result<BackfillReport, StoreError> {
    let mut applied: u64 = 0;
    let mut skipped: u64 = 0;
    let mut stmt = conn
        .prepare(schema::SELECT_PROJECTION_EVENTS)
        .map_err(|error| map_sqlite_error(&error))?;
    let mut rows = stmt
        .query(params![
            AGENDA_ITEM_UPSERTED,
            AGENDA_ITEM_DELETED,
            TIMER_CHANGED
        ])
        .map_err(|error| map_sqlite_error(&error))?;
    loop {
        let row = rows.next().map_err(|error| map_sqlite_error(&error))?;
        let Some(row) = row else {
            break;
        };
        let account_raw: String = row.get(0).map_err(|error| map_sqlite_error(&error))?;
        let stream_raw: String = row.get(1).map_err(|error| map_sqlite_error(&error))?;
        let seq_raw: i64 = row.get(2).map_err(|error| map_sqlite_error(&error))?;
        let kind: String = row.get(3).map_err(|error| map_sqlite_error(&error))?;
        let payload: String = row.get(4).map_err(|error| map_sqlite_error(&error))?;
        let server_ts: i64 = row.get(5).map_err(|error| map_sqlite_error(&error))?;

        // 行级解码问题一律「跳过并计数」：迁移不能因为一条坏数据而失败（见模块文档）。
        let Some(outcome) = parse_row(
            &account_raw,
            &stream_raw,
            seq_raw,
            server_ts,
            &kind,
            &payload,
        ) else {
            skipped = skipped.saturating_add(1);
            continue;
        };
        let (account, stream, seq) = outcome;
        match apply_typed(conn, account, &stream, seq, &kind, &payload, server_ts)? {
            RowOutcome::Applied => applied = applied.saturating_add(1),
            RowOutcome::Skipped => skipped = skipped.saturating_add(1),
            RowOutcome::Unrelated => {}
        }
    }
    drop(rows);
    drop(stmt);
    Ok(BackfillReport { applied, skipped })
}

/// 回填时的一行：把 `events` 的文本列解析成领域类型。
///
/// 解析失败返回 `None`（调用方计入 `skipped`）并记 `warn!`：这一行的身份（账号/流/序号）
/// 都坏了，投影无法把它归位；但它是历史里已经存在的事实，不能让迁移停下。
fn parse_row(
    account_raw: &str,
    stream_raw: &str,
    seq_raw: i64,
    server_ts: i64,
    kind: &str,
    payload: &str,
) -> Option<(AccountId, StreamId, i64)> {
    let account = match AccountId::parse(account_raw) {
        Ok(account) => account,
        Err(error) => {
            tracing::warn!(
                account = %account_raw,
                seq = seq_raw,
                error = %error,
                "回填投影：事件账号无法解析，跳过"
            );
            return None;
        }
    };
    if !matches!(u64::try_from(seq_raw), Ok(seq) if seq > 0) {
        tracing::warn!(
            account = %account,
            seq = seq_raw,
            "回填投影：事件序号非法（必须 > 0），跳过"
        );
        return None;
    }
    if server_ts < 0 {
        tracing::warn!(
            account = %account,
            seq = seq_raw,
            "回填投影：事件时间戳为负，跳过"
        );
        return None;
    }
    let stream = match StreamId::parse(stream_raw) {
        Ok(stream) => stream,
        Err(error) => {
            tracing::warn!(
                account = %account,
                stream = %stream_raw,
                seq = seq_raw,
                kind,
                error = %error,
                "回填投影：事件流无法解析，跳过"
            );
            return None;
        }
    };
    if payload.trim().is_empty() {
        tracing::warn!(account = %account, seq = seq_raw, kind, "回填投影：载荷为空，跳过");
        return None;
    }
    Some((account, stream, seq_raw))
}

/// 按 kind 把一条事件作用到投影上。
///
/// 流归属是正确性的一部分：折叠只看得见 `agenda:<本账号>` / `timer:main`，投影必须与它
/// 一致。否则一条被写到别的流上的 `agenda.item_upserted` 会让投影多出一个折叠永远看不到
/// 的条目，而「投影 vs 折叠」的等价性正是回退策略成立的前提。
fn apply_typed(
    conn: &Connection,
    account: AccountId,
    stream: &StreamId,
    seq: i64,
    kind: &str,
    payload_json: &str,
    server_ts: i64,
) -> Result<RowOutcome, StoreError> {
    match kind {
        AGENDA_ITEM_UPSERTED => {
            if *stream != StreamId::agenda(account) {
                tracing::warn!(
                    account = %account,
                    stream = %stream,
                    seq,
                    "投影：agenda.item_upserted 不在本账号的日程流上，忽略"
                );
                return Ok(RowOutcome::Unrelated);
            }
            let Some(item) = decode_agenda_item(payload_json, account, seq) else {
                return Ok(RowOutcome::Skipped);
            };
            upsert_agenda(conn, account, seq, &item, server_ts)?;
            Ok(RowOutcome::Applied)
        }
        AGENDA_ITEM_DELETED => {
            if *stream != StreamId::agenda(account) {
                tracing::warn!(
                    account = %account,
                    stream = %stream,
                    seq,
                    "投影：agenda.item_deleted 不在本账号的日程流上，忽略"
                );
                return Ok(RowOutcome::Unrelated);
            }
            let Some(item_id) = decode_deleted_id(payload_json, account, seq) else {
                return Ok(RowOutcome::Skipped);
            };
            conn.execute(
                schema::DELETE_AGENDA_PROJECTION,
                params![account.to_string(), item_id.to_string(), seq],
            )
            .map_err(|error| map_sqlite_error(&error))?;
            Ok(RowOutcome::Applied)
        }
        TIMER_CHANGED => {
            if *stream != StreamId::timer() {
                tracing::warn!(
                    account = %account,
                    stream = %stream,
                    seq,
                    "投影：timer.changed 不在 timer:main 上，忽略"
                );
                return Ok(RowOutcome::Unrelated);
            }
            let Some(doc) = decode_timer_doc(payload_json, account, seq) else {
                return Ok(RowOutcome::Skipped);
            };
            upsert_timer(conn, account, seq, &doc, server_ts)?;
            Ok(RowOutcome::Applied)
        }
        _ => Ok(RowOutcome::Unrelated),
    }
}

/// 解码一条 `agenda.item_upserted` 的载荷；失败只记日志并返回 `None`。
fn decode_agenda_item(payload_json: &str, account: AccountId, seq: i64) -> Option<AgendaItem> {
    let item: AgendaItem = match serde_json::from_str(payload_json) {
        Ok(item) => item,
        Err(error) => {
            tracing::warn!(
                account = %account,
                seq,
                error = %error,
                "投影：agenda.item_upserted 载荷无法解码，跳过（事件仍是权威事实）"
            );
            return None;
        }
    };
    // 与 `routes_agenda::AgendaFold` 的账号校验一致：载荷账号对不上说明数据被写串了。
    if item.account_id != account {
        tracing::warn!(
            account = %account,
            item_account = %item.account_id,
            seq,
            "投影：日程条目账号与事件账号不一致，跳过"
        );
        return None;
    }
    Some(item)
}

/// 解码一条 `agenda.item_deleted` 的载荷（`{"id": "..."}`，两种 ID 写法都认）。
fn decode_deleted_id(payload_json: &str, account: AccountId, seq: i64) -> Option<EntityId> {
    let value: serde_json::Value = match serde_json::from_str(payload_json) {
        Ok(value) => value,
        Err(error) => {
            tracing::warn!(account = %account, seq, error = %error, "投影：删除载荷无法解码，跳过");
            return None;
        }
    };
    let Some(raw) = value.get("id").and_then(serde_json::Value::as_str) else {
        tracing::warn!(account = %account, seq, "投影：删除载荷缺少字符串 id，跳过");
        return None;
    };
    // 与读侧 `parse_entity_id` 同规则：领域 serde 是裸 UUID，协议示例带 `ent_` 前缀。
    match EntityId::parse(raw).or_else(|_| EntityId::parse(&format!("{}{raw}", EntityId::PREFIX))) {
        Ok(id) => Some(id),
        Err(error) => {
            tracing::warn!(account = %account, seq, raw, error = %error, "投影：删除载荷的 id 无法解析，跳过");
            None
        }
    }
}

/// 解码一条 `timer.changed` 的载荷（裸快照，其次 `{"doc": ...}` 包装）。
fn decode_timer_doc(payload_json: &str, account: AccountId, seq: i64) -> Option<TimerDoc> {
    let doc = match serde_json::from_str::<TimerDoc>(payload_json) {
        Ok(doc) => doc,
        Err(bare_error) => {
            let value: serde_json::Value = serde_json::from_str(payload_json).ok()?;
            let Some(inner) = value.get("doc") else {
                tracing::warn!(
                    account = %account,
                    seq,
                    error = %bare_error,
                    "投影：timer.changed 载荷不是合法的番茄钟快照，跳过"
                );
                return None;
            };
            match serde_json::from_value::<TimerDoc>(inner.clone()) {
                Ok(doc) => doc,
                Err(wrapped_error) => {
                    tracing::warn!(
                        account = %account,
                        seq,
                        bare = %bare_error,
                        wrapped = %wrapped_error,
                        "投影：timer.changed 载荷不是合法的番茄钟快照，跳过"
                    );
                    return None;
                }
            }
        }
    };
    // 与 `routes_timer::decode_timer_doc` 一致：`doc_id` 对不上说明快照属于别的文档。
    if doc.doc_id != StreamId::timer() {
        tracing::warn!(
            account = %account,
            seq,
            doc_id = %doc.doc_id,
            "投影：timer.changed 的 doc_id 不是 timer:main，跳过"
        );
        return None;
    }
    Some(doc)
}

/// 写入一条日程投影。
///
/// `updated_at` 取事件的 `server_ts` 而不是当前时钟：回填与在线写入因此得到同一个值，
/// 投影内容对同一段历史是确定的（测试与运维核对都依赖这一点）。
fn upsert_agenda(
    conn: &Connection,
    account: AccountId,
    seq: i64,
    item: &AgendaItem,
    server_ts: i64,
) -> Result<(), StoreError> {
    let Ok(revision) = i64::try_from(item.revision) else {
        tracing::warn!(
            account = %account,
            seq,
            revision = item.revision,
            "投影：条目 revision 超出 SQLite INTEGER 范围，跳过"
        );
        return Ok(());
    };
    let payload_json = match serde_json::to_string(item) {
        Ok(payload_json) => payload_json,
        Err(error) => {
            tracing::warn!(
                account = %account,
                seq,
                error = %error,
                "投影：条目无法重新序列化，跳过"
            );
            return Ok(());
        }
    };
    conn.execute(
        schema::UPSERT_AGENDA_PROJECTION,
        params![
            account.to_string(),
            item.id.to_string(),
            payload_json,
            revision,
            seq,
            server_ts
        ],
    )
    .map_err(|error| map_sqlite_error(&error))?;
    Ok(())
}

/// 写入番茄钟投影。
fn upsert_timer(
    conn: &Connection,
    account: AccountId,
    seq: i64,
    doc: &TimerDoc,
    server_ts: i64,
) -> Result<(), StoreError> {
    let Ok(revision) = i64::try_from(doc.revision) else {
        tracing::warn!(
            account = %account,
            seq,
            revision = doc.revision,
            "投影：番茄钟 revision 超出 SQLite INTEGER 范围，跳过"
        );
        return Ok(());
    };
    let payload_json = match serde_json::to_string(doc) {
        Ok(payload_json) => payload_json,
        Err(error) => {
            tracing::warn!(
                account = %account,
                seq,
                error = %error,
                "投影：番茄钟文档无法重新序列化，跳过"
            );
            return Ok(());
        }
    };
    conn.execute(
        schema::UPSERT_TIMER_PROJECTION,
        params![account.to_string(), payload_json, revision, seq, server_ts],
    )
    .map_err(|error| map_sqlite_error(&error))?;
    Ok(())
}

/// 读该账号的日程投影；`limit == 0` 表示不设上限。
pub(crate) fn read_agenda(
    conn: &Connection,
    account: AccountId,
    limit: usize,
) -> Result<Vec<ProjectedAgendaItem>, StoreError> {
    let limit_i64 = if limit == 0 {
        // SQLite 的 `LIMIT -1` = 不设上限（见 `SELECT_AGENDA_PROJECTION` 的说明）。
        -1
    } else {
        i64::try_from(limit).unwrap_or(i64::MAX)
    };
    let mut stmt = conn
        .prepare(schema::SELECT_AGENDA_PROJECTION)
        .map_err(|error| map_sqlite_error(&error))?;
    let rows = stmt
        .query_map(params![account.to_string(), limit_i64], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| map_sqlite_error(&error))?;
    let mut collected = Vec::new();
    for row in rows {
        collected.push(row.map_err(|error| map_sqlite_error(&error))?);
    }
    drop(stmt);

    let mut items = Vec::with_capacity(collected.len());
    for (raw_id, payload_json, revision, seq, updated_at) in collected {
        let item_id = EntityId::parse(&raw_id).map_err(|error| {
            StoreError::Corrupt(format!(
                "agenda_projection.item_id 无法解析为实体 ID: {error}"
            ))
        })?;
        items.push(ProjectedAgendaItem {
            item_id,
            payload_json,
            revision: u64_from_i64(revision, "agenda_projection.revision")?,
            seq: codec::seq_from_i64(seq, "agenda_projection.seq")?,
            updated_at: Timestamp::from_millis(updated_at),
        });
    }
    Ok(items)
}

/// 读单条日程投影。不存在时返回 `None`。
pub(crate) fn read_agenda_item(
    conn: &Connection,
    account: AccountId,
    item_id: EntityId,
) -> Result<Option<ProjectedAgendaItem>, StoreError> {
    let mut stmt = conn
        .prepare(schema::SELECT_AGENDA_ITEM)
        .map_err(|error| map_sqlite_error(&error))?;
    let mut rows = stmt
        .query_map(params![account.to_string(), item_id.to_string()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| map_sqlite_error(&error))?;
    let Some(row) = rows.next() else {
        return Ok(None);
    };
    let (raw_id, payload_json, revision, seq, updated_at) =
        row.map_err(|error| map_sqlite_error(&error))?;
    let parsed = EntityId::parse(&raw_id).map_err(|error| {
        StoreError::Corrupt(format!(
            "agenda_projection.item_id 无法解析为实体 ID: {error}"
        ))
    })?;
    Ok(Some(ProjectedAgendaItem {
        item_id: parsed,
        payload_json,
        revision: u64_from_i64(revision, "agenda_projection.revision")?,
        seq: codec::seq_from_i64(seq, "agenda_projection.seq")?,
        updated_at: Timestamp::from_millis(updated_at),
    }))
}

pub(crate) fn agenda_watermark(
    conn: &Connection,
    account: AccountId,
) -> Result<Option<(u64, u32)>, StoreError> {
    let stated: Option<(Option<i64>, Option<i64>)> = conn
        .query_row(
            schema::SELECT_PROJECTION_WATERMARK,
            params![account.to_string()],
            |row| Ok((row.get(0).ok(), row.get(1).ok())),
        )
        .optional()
        .map_err(|error| map_sqlite_error(&error))?;
    let Some((seq, corrupt)) = stated else {
        return Ok(None);
    };
    let Some(raw) = seq else {
        return Ok(None);
    };
    let seq = codec::seq_from_i64(raw, "projection_state.agenda_seq")?;
    let corrupt = corrupt.unwrap_or(0).max(0) as u32;
    Ok(Some((seq, corrupt)))
}

pub(crate) fn agenda_high_water(
    conn: &Connection,
    account: AccountId,
) -> Result<Option<u64>, StoreError> {
    // 优先读水位表：它把「删除」与「被跳过的坏载荷」也算了进去，因此不会因为它们
    // 而永久落后（v4 之前用 `MAX(seq)`，删除一次就再也追不上）。
    let stated: Option<i64> = conn
        .query_row(
            schema::SELECT_PROJECTION_WATERMARK,
            params![account.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| map_sqlite_error(&error))?;
    if let Some(raw) = stated {
        return Ok(Some(codec::seq_from_i64(
            raw,
            "projection_state.agenda_seq",
        )?));
    }
    // 没有水位行 = 这个账号还没写过日程事件。回退到 `MAX(seq)` 只为兼容
    // 「v4 之前建库、之后直接读」的极端情况。
    let raw: Option<i64> = conn
        .query_row(
            schema::SELECT_AGENDA_PROJECTION_HIGH_WATER,
            params![account.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| map_sqlite_error(&error))?
        .flatten();
    match raw {
        Some(raw) => Ok(Some(codec::seq_from_i64(raw, "agenda_projection.seq")?)),
        None => Ok(None),
    }
}

/// 单个条目的 `(revision, seq)`；条目不存在时 `None`。
pub(crate) fn agenda_item_revision(
    conn: &Connection,
    account: AccountId,
    item_id: EntityId,
) -> Result<Option<(u64, u64)>, StoreError> {
    let row: Option<(i64, i64)> = conn
        .query_row(
            schema::SELECT_AGENDA_PROJECTION_ITEM,
            params![account.to_string(), item_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| map_sqlite_error(&error))?;
    match row {
        Some((revision, seq)) => Ok(Some((
            u64_from_i64(revision, "agenda_projection.revision")?,
            codec::seq_from_i64(seq, "agenda_projection.seq")?,
        ))),
        None => Ok(None),
    }
}

/// 该账号的番茄钟投影；从未写入过时 `None`。
pub(crate) fn read_timer(
    conn: &Connection,
    account: AccountId,
) -> Result<Option<ProjectedTimer>, StoreError> {
    let row: Option<(String, i64, i64, i64)> = conn
        .query_row(
            schema::SELECT_TIMER_PROJECTION,
            params![account.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| map_sqlite_error(&error))?;
    let Some((payload_json, revision, seq, updated_at)) = row else {
        return Ok(None);
    };
    Ok(Some(ProjectedTimer {
        payload_json,
        revision: u64_from_i64(revision, "timer_projection.revision")?,
        seq: codec::seq_from_i64(seq, "timer_projection.seq")?,
        updated_at: Timestamp::from_millis(updated_at),
    }))
}

/// `i64` → `u64`，允许 0（revision 可以是 0：领域里 0 表示「从未写过的默认文档」）。
fn u64_from_i64(raw: i64, field: &str) -> Result<u64, StoreError> {
    u64::try_from(raw).map_err(|_| StoreError::Corrupt(format!("{field} 为负，实际 {raw}")))
}

/// `u64` → `i64`（SQLite INTEGER 是有符号 64 位）。
fn u64_to_i64(raw: u64, field: &str) -> Result<i64, StoreError> {
    i64::try_from(raw)
        .map_err(|_| StoreError::Corrupt(format!("{field} 超出 SQLite INTEGER 范围: {raw}")))
}
