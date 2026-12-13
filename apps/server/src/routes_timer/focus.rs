//! 番茄钟端点的子模块：focus

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::*;

/// 一段已经结束（或即将结束）的专注，用于写日程历史。
///
/// 字段都是**实际发生**的量，不是配置值：用户中途跳过时 `ended_at_ms` 早于计划终点，
/// 标题据此带「（中止）」。`planned_ms` 只用来判断这一段算不算跑满。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FocusSegment {
    /// 该段的真实起点（服务端在 `start` / `skip` 进专注时写入的 `started_at_server_ms`）。
    pub(crate) started_at_ms: i64,
    /// 该段的真实终点：跑满时等于 `ends_at_server_ms`，中止时等于命令到达的时刻。
    pub(crate) ended_at_ms: i64,
    /// 这一段计划持续多久（`config.focus_ms`）。
    pub(crate) planned_ms: i64,
}

impl FocusSegment {
    /// 实际专注了多久（暂停期间不计）。
    fn elapsed_ms(&self) -> i64 {
        // `ended_at_ms` 由构造处保证不早于 `started_at_ms`；这里仍然用 `max(0)` 兜住
        // 异常配置（例如历史里被改小的 `focus_ms`），不让一个负数进标题。
        (self.ended_at_ms - self.started_at_ms).max(0)
    }

    /// 是否跑满计划时长（中途跳过的是「中止」，不是「完成」）。
    fn is_complete(&self) -> bool {
        self.elapsed_ms() >= self.planned_ms
    }

    /// 日程条目标题。
    ///
    /// 换算与标题都委托给 [`rein_domain::focus`]：读侧（壳的今日记录、专注统计）
    /// 用的是同一组函数，两处各算一套就会出现「列表写 25 分钟、统计记 24 分钟」。
    fn title(&self) -> String {
        rein_domain::focus::focus_title(self.elapsed_ms(), self.is_complete())
    }

    /// 幂等键：由（固定流名 + 该段起点）派生，同一段永远得到同一个值。
    ///
    /// 长度远小于 `AgendaItem::validate` 的 200 字符上限；不含账号信息（流本身按账号隔离）。
    fn source_entity_id(&self) -> String {
        format!("focus:{}:{}", StreamId::timer(), self.started_at_ms)
    }

    /// 组装成日程条目。`revision = 1`：这是一条新建的投影，不是对已有条目的更新。
    fn agenda_item(&self, account_id: AccountId) -> Result<AgendaItem, DomainError> {
        let item = AgendaItem {
            id: EntityId::new(),
            account_id,
            source_plugin: PluginId::parse(FOCUS_SOURCE_PLUGIN)?,
            source_entity_id: self.source_entity_id(),
            series_id: None,
            title: self.title(),
            start_at_utc: Timestamp::from_millis(self.started_at_ms),
            end_at_utc: Timestamp::from_millis(self.ended_at_ms),
            time_zone: None,
            all_day: false,
            recurrence: None,
            status: AgendaStatus::Confirmed,
            priority: Priority::Normal,
            action_route: None,
            note: None,
            related_item_id: None,
            // 专注块不是训练记录。
            workout: None,
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
            revision: 1,
        };
        // 与日程写端点同一条规则：落库前用**读侧那一个** `validate` 校验一次，
        // 不让一条折叠器读不懂（或语义非法）的条目进入流。
        item.validate()?;
        Ok(item)
    }
}

/// 这条命令是否会结束一个专注段；是则返回该段的真实起止。
///
/// 只有 `skip`（以及解析成它的 `complete`）会结束当前阶段：
///
/// - `reset` / `start` 是**丢弃**当前会话，用户要求作废，不写历史；
/// - `pause` / `resume` 只改变计时状态，段还没结束；
/// - `update_config` 不碰当前进度；
/// - `skip` 在 `idle` 下是「开始专注」，没有段结束；
/// - `skip` 结束休息段时没有专注可记。
///
/// 返回 `None` 的另外两种情况：段短于 [`MIN_RECORDED_FOCUS_MS`]（误点），
/// 或文档缺少起点（损坏的历史快照，已由折叠路径计数报告）。
pub(crate) fn ending_focus_segment(
    doc: &TimerDoc,
    command: &TimerCommand,
    now: Timestamp,
) -> Option<FocusSegment> {
    if !matches!(command, TimerCommand::Skip) {
        return None;
    }
    if doc.status == TimerStatus::Idle {
        return None;
    }
    // 正计时：没有「计划时长」，段长就是已累计的读数。
    //
    // 用 `planned_ms = elapsed` 让这段算作**完整**段而不是中止段：用户是主动收尾的，
    // 它没有「该跑多久」这回事，把它记成「中途停下」会让今日账里的中断数凭空空涨。
    let (started_at_ms, elapsed_ms, planned_ms) = match doc.mode {
        TimerMode::CountUp => {
            let started_at_ms = doc.started_at_server_ms?.as_millis();
            let elapsed_ms = doc.elapsed_ms(now)?;
            (
                started_at_ms,
                elapsed_ms,
                elapsed_ms.max(MIN_RECORDED_FOCUS_MS),
            )
        }
        TimerMode::Focus => {
            let started_at_ms = doc.started_at_server_ms?.as_millis();
            let planned_ms = doc.config.duration_of(TimerMode::Focus);
            // 暂停中的段不随时间推进：已专注 = 计划时长 − 冻结的剩余时间。
            let elapsed_ms = match doc.status {
                TimerStatus::Running => {
                    // 跑满之后 `ends_at_server_ms` 已经过去：段在锚点处结束，等待用户按键的
                    // 时间不属于这段专注（否则「专注 25 分钟」会被写成「专注 47 分钟」）。
                    let ends_at_ms = doc
                        .ends_at_server_ms
                        .map_or_else(|| now.as_millis(), |ends| ends.as_millis());
                    ends_at_ms.min(now.as_millis()) - started_at_ms
                }
                TimerStatus::Paused => planned_ms - doc.remaining_ms_on_pause.unwrap_or(planned_ms),
                // 上面已经排除了 Idle；这里必须给出一个值而不是 panic。
                TimerStatus::Idle => return None,
            };
            (started_at_ms, elapsed_ms, planned_ms)
        }
        TimerMode::ShortBreak | TimerMode::LongBreak => return None,
    };
    if elapsed_ms < MIN_RECORDED_FOCUS_MS {
        return None;
    }
    // 段在计划终点之后不再延长（见上面的锚点注释）。
    let capped_ms = elapsed_ms.min(planned_ms.max(MIN_RECORDED_FOCUS_MS));
    Some(FocusSegment {
        started_at_ms,
        ended_at_ms: started_at_ms.saturating_add(capped_ms),
        planned_ms,
    })
}

/// 把一条专注记录追加到 `agenda:<账号>`，返回写入的权威事件（供扇出）。
///
/// 调用方必须持有写锁：它保证「结束这个专注段」的状态迁移与这条记录成对出现。
/// 失败只记日志并返回 `None`——番茄钟状态已经落库，把一次成功的阶段切换报成失败并不能
/// 补回这条记录（理由见模块文档）。
///
/// 这条写入**不经过** `AppState::write_limiter`：限流是给客户端命令用的（防止一个客户端
/// 把写路径打满），而这里是同一条用户命令的派生结果——给一次 `complete` 扣两次配额，
/// 会让用户在一个正常节奏的番茄钟循环里先撞上限流。
pub(crate) fn append_focus_record(
    service: &mut CommandService<Backend>,
    context: &CommandContext,
    segment: &FocusSegment,
) -> Option<EventEnvelope> {
    let item = match segment.agenda_item(context.account_id) {
        Ok(item) => item,
        Err(error) => {
            tracing::error!(
                account = %context.account_id,
                error = %error,
                "专注记录未通过领域校验，跳过写入"
            );
            return None;
        }
    };
    let payload = match serde_json::to_value(&item) {
        Ok(payload) => payload,
        Err(error) => {
            tracing::error!(
                account = %context.account_id,
                error = %error,
                "专注记录无法序列化，跳过写入"
            );
            return None;
        }
    };
    let submission = Submission {
        // 派生写入没有客户端操作键：每次生成一个新的，重放语义由上面的
        // 「一段专注只能结束一次」保证（见模块文档）。
        op_id: OpId::new(),
        stream_id: StreamId::agenda(context.account_id),
        kind: AGENDA_ITEM_UPSERTED.to_owned(),
        // 日程流没有整份文档版本；条目自己的 `revision` 在载荷里。
        expected_revision: None,
        // 把这条记录与触发它的番茄钟事件串起来，便于跨流排查。
        correlation_id: Some(StreamId::timer().to_string()),
        payload,
    };
    match service.submit(context, submission) {
        Ok(ack) if ack.status == AckStatus::Accepted => {
            tracing::debug!(
                account = %context.account_id,
                seq = ack.seq,
                source_entity_id = %item.source_entity_id,
                title = %item.title,
                "已写入一条专注记录"
            );
            ack.event
        }
        Ok(ack) => {
            tracing::warn!(
                account = %context.account_id,
                status = ?ack.status,
                "专注记录没有被接受，跳过"
            );
            None
        }
        Err(error) => {
            // 审计：只记「谁、为什么」，不记标题（用户数据）。
            tracing::error!(
                audit = true,
                account = %context.account_id,
                error = %error,
                "写入专注记录失败（番茄钟状态已保存）"
            );
            None
        }
    }
}
