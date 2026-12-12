//! `rein-server` 服务端子模块：fanout

#[allow(unused_imports)]
use crate::consts::*;
#[allow(unused_imports)]
use crate::frame_error::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::session::*;
#[allow(unused_imports)]
use crate::socket::*;
#[allow(unused_imports)]
use crate::state::*;

impl AppState {
    /// 注册会话的唤醒通道（握手成功后调用）。
    pub fn register_waker(&self, session_id: &str, waker: tokio::sync::mpsc::UnboundedSender<()>) {
        let mut wakers = self.wakers.lock().unwrap_or_else(PoisonError::into_inner);
        wakers.insert(session_id.to_owned(), waker);
    }

    /// 注销会话的唤醒通道（连接结束时调用）。
    pub fn remove_waker(&self, session_id: &str) {
        let mut wakers = self.wakers.lock().unwrap_or_else(PoisonError::into_inner);
        wakers.remove(session_id);
    }

    /// 连接结束时的统一清理：唤醒通道、指标、订阅表与队列。
    ///
    /// 三件事必须一起做，而且顺序无关但**都不能漏**：
    /// - `remove_waker`：否则会向已死的连接发信号；
    /// - `clear_session`：否则 `/metrics` 会永远保留这条连接当年那一刻的
    ///   `rein_subscriber_queue_depth`，标签表只增不减就是内存泄漏（见
    ///   [`Metrics::clear_session`]）；
    /// - `Hub::unregister`：否则会继续向死连接推送、并长期占着积压。
    ///
    /// 抽成一个方法而不是散在 [`serve_socket`] 的收尾里，是为了让测试能直接调用
    /// **生产路径上的同一段代码**来验证“断开后指标消失”，而不是在测试里手抄一遍。
    pub fn end_session(&self, session: &Session) {
        self.remove_waker(&session.session_id);
        self.metrics.clear_session(&session.session_id);
        {
            let mut hub = self.hub.lock().unwrap_or_else(PoisonError::into_inner);
            hub.unregister(&session.session_id);
        }
        tracing::debug!(
            session_id = %session.session_id,
            account_id = %session.account_id,
            device_id = %session.device_id,
            "会话结束"
        );
    }

    /// 通知某会话“队列里有新数据”。
    ///
    /// 信号丢失不是数据丢失：连接层每轮都会 drain，而且下一次信号会再触发一次。
    fn wake(&self, session_id: &str) {
        let wakers = self.wakers.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(sender) = wakers.get(session_id) else {
            return;
        };
        if let Err(error) = sender.send(()) {
            // 接收端已关闭（连接正在结束）：队列会随会话注销一起回收。
            tracing::debug!(session_id, error = %error, "会话唤醒失败，连接可能已关闭");
        }
    }

    /// 在持有写锁的情况下以可变方式访问后端（保留窗口裁剪、快照写入等维护操作）。
    ///
    /// `CommandService` 是“后端 + 无状态逻辑”的组合，换出再放回不会改变可见状态；
    /// 整个过程持有同一把锁，其它请求看不到中间的空后端。
    ///
    /// # `f` panic 时后端不会丢
    ///
    /// 曾经这里只写了“`f` 不允许 panic”：真 panic 时 `*guard = CommandService::new(backend)`
    /// 根本不会执行，后端随栈展开被丢弃，而互斥量里留下的是一个**空**后端。全仓的加锁
    /// 都用 [`PoisonError::into_inner`] 继续取值，于是进程会带着空后端继续对外服务：
    /// 写入的 seq 从 1 重新开始、补发全部变成“未知流”，客户端永久错乱。
    ///
    /// 现在用 [`std::panic::catch_unwind`] 把“放回后端”放在 `f` 之外执行：无论 `f` 是否
    /// panic，后端句柄都会被写回 `guard`，之后再用 [`std::panic::resume_unwind`] 让 panic
    /// 继续向上传播（调用方的错误处理语义不变）。因此**这把锁中毒不再等于“后端丢失”**：
    /// 中毒只是标记“有人 panic 过”，后端内容仍然在（可能停留在 `f` 执行到一半的状态，
    /// 但句柄不会消失）。
    ///
    /// 约束：`panic = "abort"` 的构建下 `catch_unwind` 无从生效——那种构建里 panic 直接
    /// 终止进程，不存在“带着空后端继续跑”的窗口。
    pub fn with_backend_mut<T>(&self, f: impl FnOnce(&mut Backend) -> T) -> T {
        let mut guard = self.command.lock().unwrap_or_else(PoisonError::into_inner);
        let service = std::mem::replace(&mut *guard, CommandService::new(Backend::memory()));
        let mut backend = service.into_ports();
        // `AssertUnwindSafe`：后端的所有权在这一层，`f` 拿到的只是 `&mut`；
        // 即使 `f` panic，我们也会先把后端放回再重新抛出，不会观测到撕裂状态之外的副作用。
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&mut backend)));
        *guard = CommandService::new(backend);
        match result {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    /// 只读访问后端（补发、快照查询、高水位）。
    pub(crate) fn with_ports<T>(&self, f: impl FnOnce(&Backend) -> T) -> T {
        let service = self.command.lock().unwrap_or_else(PoisonError::into_inner);
        f(service.ports())
    }

    /// 把权威事件扇出到同账号、同频道的其它会话。
    ///
    /// 发送者被排除：它已经从 ACK 的 `event` 字段拿到权威事件，再投递一次只会触发客户端去重。
    /// 没有订阅者时什么都不做——事件已提交，客户端靠 cursor 补发。
    ///
    /// # 为什么唤醒集合必须来自发布返回值
    ///
    /// 曾经这里是两次加锁：先取订阅者快照，再发布。两次加锁之间完成注册的会话会
    /// **被入队、却不在快照里**，事件于是躺在它的队列里，直到下一次写入（或该客户端
    /// 恰好自己发一帧）才会被看见。现在入队与待唤醒列表在 [`Hub::publish_report_excluding`]
    /// 的同一次可变借用里一起产出，不存在“入了队却没人唤醒”的窗口。
    pub fn fanout(&self, sender_session_id: &str, event: &EventEnvelope) -> PublishReport {
        let (outcome, depths) = {
            let mut hub = self.hub.lock().unwrap_or_else(PoisonError::into_inner);
            let outcome = hub.publish_report_excluding(event, Some(sender_session_id));
            // 队列深度必须在**同一次**可变借用里读出：分开加锁会读到“别的写入已经追加过”
            // 的深度，指标与这批事件就对不上了。
            let depths: Vec<(String, usize)> = outcome
                .notified
                .iter()
                .map(|session_id| (session_id.clone(), hub.mailbox_len(session_id)))
                .collect();
            (outcome, depths)
        };
        for (session_id, depth) in &depths {
            self.metrics.set_queue_depth(session_id, *depth);
        }
        for session_id in &outcome.notified {
            // 即使本轮 `queued == 0`（例如全部被合并/丢弃），也要唤醒：
            // 会话需要看到 needs_snapshot / overflow 并在下一轮处理。
            self.wake(session_id);
        }
        if outcome.report.has_overflow() {
            tracing::warn!(
                channel = %event.channel,
                overflowed = outcome.report.overflowed,
                "会话队列溢出：关键事件无法入队，相关连接将被关闭并要求重连"
            );
        }
        outcome.report
    }

    /// 取走会话队列里的一批事件，并转换成要发送的帧。
    ///
    /// 三种结果：
    /// - 溢出（`Critical` 事件放不下）：回 `error` 帧并要求关闭连接，绝不静默丢弃；
    /// - 需要快照（普通事件被丢）：丢弃**该频道**已排队的残段，按频道发 `resync_required`；
    /// - 正常：按入队顺序发 `event` 帧。
    ///
    /// # 为什么清理必须按频道
    ///
    /// `snapshot_requests` 只描述“哪几个频道出现了序号空洞”。一次 `run.delta` 合并会让
    /// `run:*` 不可信，但同一会话订阅的 `agenda:*` 队列完全连续。若按整会话清空，那些
    /// 其它频道已排队的事件会静默消失，而它们既不会收到 `resync_required`，也没有后续
    /// 事件提示缺口——客户端只能等到该频道下一次跳号才发现。因此这里只按 `stream_id`
    /// 丢弃被标记频道的事件（含本批已出队的），其余照常发送。
    pub fn drain_mailbox(&self, session_id: &str, now: Timestamp) -> DrainOutcome {
        let (events, snapshot_channels, overflowed, pending) = {
            let mut hub = self.hub.lock().unwrap_or_else(PoisonError::into_inner);
            let events = hub.drain(session_id, DRAIN_BATCH);
            let overflowed = hub.take_overflow(session_id);
            let snapshot_channels = hub.take_snapshot_requests(session_id);
            if !snapshot_channels.is_empty() {
                // 队列里已经有了缺口，继续发送该频道的残段只会让客户端把洞当成完整历史；
                // 但只清这些频道，其它频道的排队事件没有任何缺口。
                let discarded = hub.discard_channels(session_id, &snapshot_channels);
                if discarded > 0 {
                    tracing::debug!(
                        session_id,
                        channels = snapshot_channels.len(),
                        discarded,
                        "按频道丢弃已排队残段（其余频道不受影响）"
                    );
                }
            }
            // 出队之后的剩余积压就是“这条连接现在落后多少条”，与事件出队在同一次借用里
            // 读出，避免指标落后于真实队列状态。
            let pending = hub.mailbox_len(session_id);
            (events, snapshot_channels, overflowed, pending)
        };
        self.metrics.set_queue_depth(session_id, pending);
        if overflowed {
            return DrainOutcome {
                frames: vec![ServerFrame::Error(ProtocolServerError {
                    code: ErrorCode::ResyncRequired,
                    message: "订阅队列积压，请重连并按 cursor 重新同步".to_owned(),
                    retryable: false,
                    request_id: Some(session_id.to_owned()),
                    retry_after_ms: None,
                })],
                close: true,
            };
        }
        let mut frames = Vec::new();
        if snapshot_channels.is_empty() {
            frames.extend(events.into_iter().map(ServerFrame::Event));
        } else {
            // 本批已经出队的事件里，属于“有缺口频道”的同样不能再发（否则客户端会在缺口
            // 之后收到旧 seq）；其它频道的事件是完整连续的，必须保留。
            let (stale, fresh): (Vec<_>, Vec<_>) = events
                .into_iter()
                .partition(|event| snapshot_channels.contains(&event.stream_id));
            drop(stale);
            frames.extend(fresh.into_iter().map(ServerFrame::Event));
            tracing::warn!(
                session_id,
                channels = snapshot_channels.len(),
                "慢客户端丢事件：改发 resync_required，要求重新快照"
            );
            frames.extend(snapshot_channels.into_iter().map(|channel| {
                ServerFrame::ResyncRequired(ResyncRequired {
                    v: PROTOCOL_VERSION,
                    channel,
                    reason: ResyncReason::CursorExpired,
                    server_ts: now,
                })
            }));
        }
        DrainOutcome {
            frames,
            close: false,
        }
    }

    /// 处理单个频道的订阅：注册扇出关系，并按 cursor 补发事件或要求重同步。
    ///
    /// 顺序不可交换：**先注册再补发**。反过来的话，补发期间写入的新事件既不在补发结果里，
    /// 也不在订阅关系里，客户端会停在“补发完成但缺最后几条”的状态，直到下一次写入才暴露。
    ///
    /// 注册与补发之间存在极小的重叠窗口：同一条事件可能既出现在补发结果里、又被扇出进队列。
    /// 这是至少一次语义的已知代价，由客户端按 `(stream_id, seq)` 去重（与 outbox 重投一致）。
    pub fn subscribe_channel(
        &self,
        session: &Session,
        request_id: &str,
        subscription: Subscription,
        now: Timestamp,
    ) -> Vec<ServerFrame> {
        let Subscription {
            channel,
            kind,
            cursor,
            ..
        } = subscription;
        {
            let mut hub = self.hub.lock().unwrap_or_else(PoisonError::into_inner);
            hub.register(session.account_id, channel.as_str(), &session.session_id);
        }
        let requested = cursor.unwrap_or(0);
        let last_seq = match self.with_ports(|ports| ports.last_seq(session.account_id, &channel)) {
            Ok(last_seq) => last_seq,
            // 读不到高水位时不能猜：猜 0 会把“已追平”的客户端误判成重新同步，
            // 猜大了会让客户端以为还落后。直接回错误帧，让客户端重试。
            Err(error) => {
                return vec![protocol_error_frame(&CoreServerError::from(error), session)];
            }
        };
        // 只有 `requested == last_seq` 才是“已追平”，这是唯一允许回 `ready` 的条件。
        // 三个分支必须严格区分，不能再用 `requested >= last_seq` 的宽松判断：
        //
        // - `requested == last_seq`：客户端与服务端对“已应用到哪”认知一致，回 ready；
        // - `requested > last_seq`：客户端声称应用过服务端**从未产生**的 seq（换实例、
        //   内存后端重启、回滚都会造成）。此时回 ready 是最坏的谎话——客户端以为已追平，
        //   之后每条新事件都会因 `seq > cursor + 1` 被判 Gap，而重连后 cursor 依旧领先，
        //   这条流就永久无法前进。必须显式要求重新同步。
        // - `requested < last_seq`：落后，按保留窗口补发。
        if requested == last_seq {
            return vec![ServerFrame::SubscriptionReady(SubscriptionReady {
                v: PROTOCOL_VERSION,
                request_id: request_id.to_owned(),
                channel,
                state: ReadyState::Ready,
                cursor: requested,
            })];
        }
        if requested > last_seq {
            // 服务端没有该流的历史（`last_seq == 0`）时客户端却声称有 cursor：
            // 与补发路径对未知流的判定保持一致，按“本地状态不可信”处理；
            // 已知流但 cursor 越界则按窗口超限处理（客户端快照后重建即可）。
            let reason = if last_seq == 0 {
                ReplayGap::UnknownStream
            } else {
                ReplayGap::WindowExceeded
            };
            tracing::info!(
                channel = %channel,
                requested,
                last_seq,
                reason = %reason,
                "客户端 cursor 超过服务端高水位：要求重新同步，绝不回 ready"
            );
            return vec![
                ServerFrame::ResyncRequired(ResyncRequired {
                    v: PROTOCOL_VERSION,
                    channel: channel.clone(),
                    reason: resync_reason(reason),
                    server_ts: now,
                }),
                ServerFrame::SubscriptionReady(SubscriptionReady {
                    v: PROTOCOL_VERSION,
                    request_id: request_id.to_owned(),
                    channel,
                    state: ReadyState::ResyncRequired,
                    cursor: last_seq,
                }),
            ];
        }
        let outcome = self.with_ports(|ports| {
            ports.replay_page(session.account_id, &channel, requested, REPLAY_PAGE_LIMIT)
        });
        match outcome {
            Ok(ReplayResult::Events(ReplayPage {
                events,
                cursor,
                has_more,
            })) => {
                // 只计非空分页：空页是“客户端已经追平”的正常结果，计进去会让
                // `rein_replay_pages_total` 随重连次数虚高，失去“补发压力”的含义。
                if !events.is_empty() {
                    self.metrics.record_replay_page();
                }
                if has_more {
                    tracing::debug!(
                        channel = %channel,
                        cursor,
                        "补发达到单页上限，客户端应按 cursor 继续请求"
                    );
                }
                let mut frames: Vec<ServerFrame> =
                    events.into_iter().map(ServerFrame::Event).collect();
                frames.push(ServerFrame::SubscriptionReady(SubscriptionReady {
                    v: PROTOCOL_VERSION,
                    request_id: request_id.to_owned(),
                    channel,
                    state: ReadyState::Ready,
                    cursor,
                }));
                frames
            }
            Ok(ReplayResult::SnapshotRequired { cursor, reason }) => {
                let context = ResyncContext {
                    channel,
                    kind,
                    cursor,
                    reason,
                };
                self.snapshot_or_resync(session, request_id, context, now)
            }
            Err(error) => vec![protocol_error_frame(&CoreServerError::from(error), session)],
        }
    }

    /// 增量不可用时的两种出口：有快照就发快照，没有就要求客户端重同步。
    ///
    /// 绝不返回裁剪剩下的部分历史：客户端会把残段当成完整状态，之后每个 `seq` 判断都错。
    ///
    /// # 快照必须还能接上保留窗口
    ///
    /// 快照本身也可能“过期”：快照在 `seq = 3`，事件已经被裁到 `retained_from = 6`。
    /// 此时下发快照会让客户端从 3 继续订阅 → `start = 4 < 6` → 再次 `Trimmed` → 再次拿到
    /// 同一份快照 → **无限重同步循环**，且协议里没有任何位置告诉它“不可恢复”。因此下发前
    /// 必须校验 `snapshot.seq + 1 >= retained_from`（快照之后的第一条事件仍在窗口内）；
    /// 不满足时只发 `resync_required`（原因用 `local_state_unusable`：客户端持有的快照已不可用），
    /// 让客户端改走业务层重新生成快照，而不是在同一份过期快照上打转。
    fn snapshot_or_resync(
        &self,
        session: &Session,
        request_id: &str,
        context: ResyncContext,
        now: Timestamp,
    ) -> Vec<ServerFrame> {
        let ResyncContext {
            channel,
            kind,
            cursor,
            reason,
        } = context;
        let channel = &channel;
        let snapshot = self.with_ports(|ports| ports.snapshot_for(session.account_id, channel));
        match snapshot {
            Ok(Some(snapshot)) => {
                // 读不到保留水位时不下发快照：`retained_from` 的用途正是判断“这份快照还能不能接上”，
                // 读不到就无从判断，发出去可能让客户端陷入无限重同步。
                let retained_from = match self
                    .with_ports(|ports| ports.retained_from_seq(session.account_id, channel))
                {
                    Ok(retained_from) => retained_from,
                    Err(error) => {
                        return vec![protocol_error_frame(&CoreServerError::from(error), session)];
                    }
                };
                if snapshot.seq.saturating_add(1) < retained_from {
                    // 用同一份快照反复重订阅只会得到同一个 Trimmed，客户端永远追不平。
                    tracing::warn!(
                        channel = %channel,
                        snapshot_seq = snapshot.seq,
                        retained_from,
                        "快照落后于保留窗口，无法补齐缺口：只要求重新同步，不下发过期快照"
                    );
                    return vec![
                        ServerFrame::ResyncRequired(ResyncRequired {
                            v: PROTOCOL_VERSION,
                            channel: channel.clone(),
                            reason: ResyncReason::LocalStateUnusable,
                            server_ts: now,
                        }),
                        ServerFrame::SubscriptionReady(SubscriptionReady {
                            v: PROTOCOL_VERSION,
                            request_id: request_id.to_owned(),
                            channel: channel.clone(),
                            state: ReadyState::ResyncRequired,
                            cursor,
                        }),
                    ];
                }
                // revision 读不到时不下发快照：快照帧里 `revision: None` 会让客户端以为
                // “该流从未建立 revision”，随后的乐观写入就会用错凭据。
                let revision = match self
                    .with_ports(|ports| ports.current_revision(session.account_id, channel))
                {
                    Ok(revision) => revision,
                    Err(error) => {
                        return vec![protocol_error_frame(&CoreServerError::from(error), session)];
                    }
                };
                vec![
                    ServerFrame::Snapshot(Snapshot {
                        v: PROTOCOL_VERSION,
                        channel: channel.clone(),
                        kind,
                        revision,
                        cursor: snapshot.seq,
                        payload: snapshot.payload,
                    }),
                    ServerFrame::SubscriptionReady(SubscriptionReady {
                        v: PROTOCOL_VERSION,
                        request_id: request_id.to_owned(),
                        channel: channel.clone(),
                        state: ReadyState::Ready,
                        cursor: snapshot.seq,
                    }),
                ]
            }
            Ok(None) => {
                tracing::info!(
                    channel = %channel,
                    cursor,
                    reason = %reason,
                    "增量已淘汰且没有快照，要求客户端重新同步"
                );
                vec![
                    ServerFrame::ResyncRequired(ResyncRequired {
                        v: PROTOCOL_VERSION,
                        channel: channel.clone(),
                        reason: resync_reason(reason),
                        server_ts: now,
                    }),
                    ServerFrame::SubscriptionReady(SubscriptionReady {
                        v: PROTOCOL_VERSION,
                        request_id: request_id.to_owned(),
                        channel: channel.clone(),
                        state: ReadyState::ResyncRequired,
                        cursor,
                    }),
                ]
            }
            Err(error) => vec![protocol_error_frame(&CoreServerError::from(error), session)],
        }
    }
}
