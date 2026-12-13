//! Run Worker、delta 合帧与长记忆检索的集成测试。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::VecDeque;

use rein_agent_core::AgentError;
use rein_agent_core::coalesce::DeltaCoalescer;
use rein_agent_core::memory::{
    MemoryItem, MemoryKind, MemorySensitivity, MemorySource, MemoryStatus,
};
use rein_agent_core::retrieval::{MemoryIndex, MemoryQuery};
use rein_agent_core::run::{RunRecord, RunStatus};
use rein_agent_core::worker::{
    FinishReason, ModelClient, ModelRequest, ModelResponse, RunWorker, WorkerSignal,
};
use rein_domain::ids::{AccountId, ConversationId, RunId};
use rein_domain::time::Timestamp;

fn at(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

/// 固定时间基准：1_767_546_000_000 约为 2026-01-05，便于人读。
fn base() -> Timestamp {
    at(1_767_546_000_000)
}

fn new_run() -> RunRecord {
    RunRecord::new(RunId::new(), ConversationId::new(), at(1_000))
}

fn request() -> ModelRequest {
    ModelRequest {
        run_id: RunId::new(),
        prompt: "帮我总结今天的日程".to_owned(),
        context: Vec::new(),
        system: None,
    }
}

fn response(chunks: &[&str], finish: FinishReason) -> ModelResponse {
    ModelResponse {
        chunks: chunks.iter().map(|chunk| (*chunk).to_owned()).collect(),
        finish,
    }
}

/// 按脚本返回预先给定的响应，并记录每次请求，便于断言“Worker 真的调用了模型”。
struct FakeClient {
    responses: VecDeque<Result<ModelResponse, AgentError>>,
    seen: Vec<ModelRequest>,
}

impl FakeClient {
    fn new(responses: Vec<ModelResponse>) -> Self {
        Self {
            responses: responses.into_iter().map(Ok).collect(),
            seen: Vec::new(),
        }
    }

    fn from_results(responses: Vec<Result<ModelResponse, AgentError>>) -> Self {
        Self {
            responses: responses.into_iter().collect(),
            seen: Vec::new(),
        }
    }

    fn calls(&self) -> usize {
        self.seen.len()
    }
}

impl ModelClient for FakeClient {
    fn complete(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
        self.seen.push(request.clone());
        self.responses
            .pop_front()
            .unwrap_or(Err(AgentError::InvalidQuery("FakeClient 没有更多响应")))
    }
}

#[test]
fn worker_starts_only_from_queued() {
    // queued 可以启动，并进入 running。
    let run = new_run();
    let run_id = run.run_id;
    let worker = RunWorker::start(run, request(), at(2_000)).unwrap();
    assert_eq!(worker.run().status, RunStatus::Running);
    assert_eq!(worker.run().started_at, Some(at(2_000)));
    assert!(!worker.is_terminal());
    assert_eq!(worker.snapshot().seq, 0);
    assert_eq!(worker.snapshot().text, "");
    // 请求里的 run_id 被规范化成 RunRecord 的 id，不能错绑到别的 Run。
    assert_eq!(worker.run().run_id, run_id);

    // running 不能再启动（状态机拒绝 running → running）。
    let mut running = new_run();
    running.transition(RunStatus::Running, at(2_000)).unwrap();
    assert_eq!(
        RunWorker::start(running, request(), at(3_000)).unwrap_err(),
        AgentError::InvalidTransition {
            from: "running",
            to: "running"
        }
    );

    // 终态更不能再启动。
    let mut completed = new_run();
    completed.transition(RunStatus::Running, at(2_000)).unwrap();
    completed
        .transition(RunStatus::Completed, at(3_000))
        .unwrap();
    assert_eq!(
        RunWorker::start(completed, request(), at(4_000)).unwrap_err(),
        AgentError::TerminalImmutable {
            status: "completed"
        }
    );

    // 排队中直接取消的 Run 也不能被 Worker 领取。
    let mut cancelled = new_run();
    cancelled
        .transition(RunStatus::Cancelled, at(2_000))
        .unwrap();
    assert!(RunWorker::start(cancelled, request(), at(3_000)).is_err());
}

#[test]
fn worker_step_emits_delta_with_increasing_seq() {
    let mut client = FakeClient::new(vec![response(&["你好", "", "世界"], FinishReason::Stop)]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();

    let signals = worker.step(&mut client, at(3_000)).unwrap();
    // 空块被丢弃：2 条 delta + 1 条 Completed。
    assert_eq!(signals.len(), 3);
    assert_eq!(
        signals[0],
        WorkerSignal::Delta {
            text: "你好".to_owned(),
            seq: 1
        }
    );
    assert_eq!(
        signals[1],
        WorkerSignal::Delta {
            text: "世界".to_owned(),
            seq: 2
        }
    );
    assert!(signals[2].is_terminal());
    assert_eq!(
        signals[2],
        WorkerSignal::Completed {
            text: "你好世界".to_owned()
        }
    );

    // Worker 本地 seq 从 1 递增，与快照一致；不是服务端 seq。
    let snapshot = worker.snapshot();
    assert_eq!(snapshot.seq, 2);
    assert_eq!(snapshot.text, "你好世界");
    assert_eq!(client.calls(), 1);
    assert_eq!(client.seen[0].prompt, "帮我总结今天的日程");
}

#[test]
fn worker_stop_completes_and_records_text() {
    let mut client = FakeClient::new(vec![response(&["完整回答"], FinishReason::Stop)]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    worker.step(&mut client, at(3_000)).unwrap();

    assert_eq!(worker.run().status, RunStatus::Completed);
    assert_eq!(worker.run().ended_at, Some(at(3_000)));
    assert_eq!(worker.run().error, None, "正常完成不写错误原因");
    assert_eq!(worker.produced(), "完整回答");
    assert_eq!(worker.snapshot().status, RunStatus::Completed);
    assert_eq!(worker.snapshot().updated_at, at(3_000));
    assert!(worker.is_terminal());
}

#[test]
fn worker_error_finish_interrupts_and_keeps_partial_text() {
    let mut client = FakeClient::new(vec![response(&["半截回答"], FinishReason::Error)]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    let signals = worker.step(&mut client, at(3_000)).unwrap();

    // 已生成的文本必须先作为 delta 发出，再给出中断信号。
    assert_eq!(
        signals[0],
        WorkerSignal::Delta {
            text: "半截回答".to_owned(),
            seq: 1
        }
    );
    let WorkerSignal::Interrupted { text, reason } = &signals[1] else {
        panic!("FinishReason::Error 必须产出 Interrupted");
    };
    assert_eq!(text, "半截回答", "中断必须保留已生成文本");
    assert!(reason.contains("Error"), "原因应标明模型错误: {reason}");

    // 状态是 interrupted，不是 completed；文本保留在进程内。
    assert_eq!(worker.run().status, RunStatus::Interrupted);
    assert_eq!(worker.run().ended_at, Some(at(3_000)));
    assert_eq!(
        worker.run().error.as_deref(),
        Some(reason.as_str()),
        "中断原因写入 Run 记录"
    );
    assert_eq!(worker.snapshot().text, "半截回答");
    assert!(signals[1].is_terminal(), "中断是终态信号");
}

#[test]
fn worker_step_after_terminal_is_rejected() {
    let mut client = FakeClient::new(vec![
        response(&["答完"], FinishReason::Stop),
        response(&["不应被调用"], FinishReason::Stop),
    ]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    worker.step(&mut client, at(3_000)).unwrap();
    assert_eq!(
        worker.step(&mut client, at(4_000)),
        Err(AgentError::RunNotRunning)
    );
    assert_eq!(client.calls(), 1, "终态后不得再调用模型");

    let mut interrupted = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    interrupted.interrupt("超时", at(3_000)).unwrap();
    assert_eq!(
        interrupted.step(&mut client, at(4_000)),
        Err(AgentError::RunNotRunning)
    );
    assert_eq!(client.calls(), 1);
}

#[test]
fn worker_interrupt_is_idempotent() {
    let mut client = FakeClient::new(vec![response(&["部分"], FinishReason::Length)]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    // Length 只结束本次调用，Run 仍在 running。
    worker.step(&mut client, at(3_000)).unwrap();
    assert_eq!(worker.run().status, RunStatus::Running);
    assert_eq!(worker.snapshot().seq, 1);

    let first = worker.interrupt("模型断流", at(4_000)).unwrap();
    assert_eq!(
        first,
        WorkerSignal::Interrupted {
            text: "部分".to_owned(),
            reason: "模型断流".to_owned()
        }
    );

    // 重复中断：同一个结果、不报错、不重复文本、不覆盖首次时间戳。
    let second = worker.interrupt("另一个原因", at(5_000)).unwrap();
    assert_eq!(first, second);
    assert_eq!(worker.snapshot().text, "部分");
    assert_eq!(worker.snapshot().seq, 1, "中断不会追加 delta");
    assert_eq!(worker.snapshot().updated_at, at(4_000));
    assert_eq!(worker.run().ended_at, Some(at(4_000)));
    assert_eq!(worker.run().error.as_deref(), Some("模型断流"));
}

#[test]
fn worker_cancel_is_idempotent_and_keeps_text() {
    let mut client = FakeClient::new(vec![response(&["生成到一半"], FinishReason::Length)]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();
    worker.step(&mut client, at(3_000)).unwrap();

    let first = worker.cancel(at(4_000)).unwrap();
    assert_eq!(
        first,
        WorkerSignal::Interrupted {
            text: "生成到一半".to_owned(),
            reason: "用户取消".to_owned()
        }
    );
    assert_eq!(worker.run().status, RunStatus::Cancelled);
    assert_eq!(worker.run().ended_at, Some(at(4_000)));
    assert_eq!(worker.run().error, None, "取消不写错误原因");

    assert_eq!(worker.cancel(at(5_000)).unwrap(), first);
    // 取消后再次中断也返回同一停止信号，不会把状态改成 interrupted。
    assert_eq!(worker.interrupt("迟到的中断", at(6_000)).unwrap(), first);
    assert_eq!(worker.run().status, RunStatus::Cancelled);
    assert_eq!(worker.snapshot().text, "生成到一半");
}

#[test]
fn worker_snapshot_resumes_after_length() {
    let mut client = FakeClient::new(vec![
        response(&["第一段", "第二段"], FinishReason::Length),
        response(&["第三段"], FinishReason::Stop),
    ]);
    let run_id = RunId::new();
    let run = RunRecord::new(run_id, ConversationId::new(), at(1_000));
    let mut worker = RunWorker::start(run, request(), at(2_000)).unwrap();

    worker.step(&mut client, at(3_000)).unwrap();
    // B 中途打开会话时拿到的快照：可以据此渲染“生成中”的全文与序号。
    let snapshot = worker.snapshot();
    assert_eq!(snapshot.run_id, run_id);
    assert_eq!(snapshot.status, RunStatus::Running);
    assert_eq!(snapshot.seq, 2);
    assert_eq!(snapshot.text, "第一段第二段");

    // 继续生成：序号在快照基础上接着递增，文本累积。
    let signals = worker.step(&mut client, at(4_000)).unwrap();
    assert_eq!(
        signals[0],
        WorkerSignal::Delta {
            text: "第三段".to_owned(),
            seq: 3
        }
    );
    assert_eq!(
        signals[1],
        WorkerSignal::Completed {
            text: "第一段第二段第三段".to_owned()
        }
    );
    assert_eq!(worker.run().status, RunStatus::Completed);
}

#[test]
fn worker_client_error_propagates_without_terminal() {
    let mut client = FakeClient::from_results(vec![Err(AgentError::InvalidQuery("网络中断"))]);
    let mut worker = RunWorker::start(new_run(), request(), at(2_000)).unwrap();

    assert_eq!(
        worker.step(&mut client, at(3_000)),
        Err(AgentError::InvalidQuery("网络中断"))
    );
    // 模型调用失败不等于 Run 结束：状态留给调用方用 interrupt 显式形成终态。
    assert_eq!(worker.run().status, RunStatus::Running);
    assert!(!worker.is_terminal());

    let signal = worker.interrupt("模型调用失败", at(4_000)).unwrap();
    assert_eq!(
        signal,
        WorkerSignal::Interrupted {
            text: String::new(),
            reason: "模型调用失败".to_owned()
        }
    );
    assert_eq!(worker.run().status, RunStatus::Interrupted);
}

#[test]
fn coalescer_flushes_on_frame_limit() {
    let mut coalescer = DeltaCoalescer::new(3, 1_000, 10_000);
    assert!(coalescer.push(1, "a", at(0)).is_none());
    assert!(coalescer.push(2, "b", at(1)).is_none());
    let delta = coalescer.push(3, "c", at(2)).expect("达到帧数上限应吐出");
    assert_eq!(delta.frames, 3);
    assert_eq!(delta.first_seq, 1);
    assert_eq!(delta.last_seq, 3);
    assert_eq!(delta.text, "abc");
    assert!(!delta.is_single());
    assert!(coalescer.is_empty());
}

#[test]
fn coalescer_flushes_on_char_limit() {
    let mut coalescer = DeltaCoalescer::new(1_000, 5, 10_000);
    assert!(coalescer.push(1, "abc", at(0)).is_none());
    assert_eq!(coalescer.pending_chars(), 3);
    let delta = coalescer.push(2, "de", at(1)).expect("达到字符上限应吐出");
    assert_eq!(delta.text, "abcde");
    assert_eq!(delta.frames, 2);
    assert_eq!(delta.first_seq, 1);
    assert_eq!(delta.last_seq, 2);

    // 单帧超过字符上限时同样立即吐出，不会无限累积。
    let mut oversized = DeltaCoalescer::new(1_000, 4, 10_000);
    let delta = oversized
        .push(7, "一二三四五", at(0))
        .expect("超长单帧应吐出");
    assert_eq!(delta.frames, 1);
    assert!(delta.is_single());
}

#[test]
fn coalescer_flushes_on_interval() {
    let mut coalescer = DeltaCoalescer::new(1_000, 1_000, 100);
    assert!(coalescer.push(1, "a", at(0)).is_none());
    assert!(
        coalescer.push(2, "b", at(99)).is_none(),
        "不到时间间隔继续累积"
    );
    let delta = coalescer.push(3, "c", at(100)).expect("到达时间间隔应吐出");
    assert_eq!(delta.text, "abc");
    assert_eq!(delta.last_seq, 3);
    // 时间从缓冲区第一条 delta 起算，重置后重新计时。
    assert!(coalescer.push(4, "d", at(101)).is_none());
    let delta = coalescer.push(5, "e", at(201)).expect("重新计时后再次吐出");
    assert_eq!(delta.text, "de");
    assert_eq!(delta.first_seq, 4);
}

#[test]
fn coalescer_flush_drains_and_ignores_empty() {
    let mut coalescer = DeltaCoalescer::default();
    assert!(coalescer.flush().is_none(), "空缓冲不产帧");
    assert!(coalescer.push(1, "", at(0)).is_none(), "空文本不产帧");
    assert!(coalescer.is_empty());
    assert!(coalescer.push(2, "x", at(1)).is_none());
    assert!(coalescer.push(3, "", at(2)).is_none());
    assert_eq!(coalescer.pending_chars(), 1);

    let delta = coalescer.flush().expect("flush 应吐出剩余内容");
    assert_eq!(delta.text, "x");
    assert_eq!(delta.first_seq, 2);
    assert_eq!(delta.last_seq, 2);
    assert_eq!(delta.frames, 1);
    assert!(coalescer.flush().is_none(), "flush 之后缓冲为空");
}

#[test]
fn coalescer_final_frame_is_never_merged() {
    let mut coalescer = DeltaCoalescer::new(1_000, 1_000, 100_000);
    assert!(coalescer.push(1, "答", at(0)).is_none());
    assert!(coalescer.push(2, "案", at(1)).is_none());

    // 终态：先吐出未合并的 delta，再单独给终态帧；两者绝不合并。
    let frames = coalescer.push_final(3, "答案（完整）");
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0].text, "答案");
    assert_eq!(frames[0].frames, 2);
    assert_eq!(frames[1].text, "答案（完整）");
    assert_eq!(frames[1].frames, 1);
    assert_eq!(frames[1].first_seq, 3);
    assert_eq!(frames[1].last_seq, 3);
    assert!(coalescer.is_empty());

    // 没有待合并内容时，终态帧仍然单独一帧。
    let frames = coalescer.push_final(4, "完成");
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].text, "完成");
}

fn memory(
    memory_id: &str,
    account: AccountId,
    scope: &str,
    kind: MemoryKind,
    confidence: f32,
    updated_at: Timestamp,
) -> MemoryItem {
    MemoryItem {
        memory_id: memory_id.to_owned(),
        account_id: account,
        kind,
        scope: scope.to_owned(),
        content: format!("{memory_id} 的内容"),
        source: MemorySource::UserExplicit,
        source_refs: vec!["msg_1".to_owned()],
        confidence,
        sensitivity: MemorySensitivity::Normal,
        created_at: updated_at,
        updated_at,
        expires_at: None,
        revision: 1,
        status: MemoryStatus::Active,
    }
}

#[test]
fn retrieval_filters_deleted_expired_cross_account_and_sensitive() {
    let account = AccountId::new();
    let other = AccountId::new();
    let now = base();
    let scope = "plugin:rein.timetable";
    let mut index = MemoryIndex::new();

    index
        .insert(memory(
            "mem_ok",
            account,
            scope,
            MemoryKind::Semantic,
            0.9,
            now,
        ))
        .unwrap();
    index
        .insert(memory(
            "mem_other",
            other,
            scope,
            MemoryKind::Semantic,
            0.9,
            now,
        ))
        .unwrap();

    let mut deleted = memory(
        "mem_deleted",
        account,
        scope,
        MemoryKind::Semantic,
        0.9,
        now,
    );
    deleted.status = MemoryStatus::Deleted;
    index.insert(deleted).unwrap();

    let mut expired = memory(
        "mem_expired",
        account,
        scope,
        MemoryKind::Semantic,
        0.9,
        now,
    );
    expired.expires_at = Some(at(now.as_millis() - 1));
    index.insert(expired).unwrap();

    let mut sensitive = memory(
        "mem_sensitive",
        account,
        scope,
        MemoryKind::Semantic,
        0.9,
        now,
    );
    sensitive.sensitivity = MemorySensitivity::Sensitive;
    index.insert(sensitive).unwrap();

    // 无已知作用域：敏感记忆不可见，其它正常记忆可见。
    let query = MemoryQuery {
        plugin_scope: None,
        ..MemoryQuery::new(account)
    };
    let hits = index.search(&query, now);
    let ids: Vec<&str> = hits.iter().map(|hit| hit.item.memory_id.as_str()).collect();
    assert_eq!(ids, vec!["mem_ok"]);

    // 作用域不一致：敏感记忆仍然不可见。
    let query = MemoryQuery {
        plugin_scope: Some("plugin:rein.fitness".to_owned()),
        ..MemoryQuery::new(account)
    };
    let ids: Vec<String> = index
        .search(&query, now)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert_eq!(ids, vec!["mem_ok".to_owned()]);

    // 作用域完全一致：敏感记忆才进入结果。
    let query = MemoryQuery {
        plugin_scope: Some(scope.to_owned()),
        ..MemoryQuery::new(account)
    };
    let ids: Vec<String> = index
        .search(&query, now)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert_eq!(ids, vec!["mem_ok".to_owned(), "mem_sensitive".to_owned()]);

    // 过期时刻本身即不可见（严格边界）。
    let expired_at = at(now.as_millis() - 1);
    let ids: Vec<String> = index
        .search(&MemoryQuery::new(account), expired_at)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert!(!ids.contains(&"mem_expired".to_owned()));

    // 其它账号检索不到本账号记忆。
    let other_hits = index.search(&MemoryQuery::new(other), now);
    assert!(
        other_hits.iter().all(|hit| hit.item.account_id == other),
        "跨账号隔离：不得返回别人的记忆"
    );
    assert_eq!(other_hits.len(), 1);
    assert_eq!(other_hits[0].item.memory_id, "mem_other");
}

#[test]
fn retrieval_filters_kinds_and_confidence() {
    let account = AccountId::new();
    let now = base();
    let mut index = MemoryIndex::new();
    index
        .insert(memory(
            "mem_semantic",
            account,
            "account",
            MemoryKind::Semantic,
            0.9,
            now,
        ))
        .unwrap();
    index
        .insert(memory(
            "mem_episodic",
            account,
            "account",
            MemoryKind::Episodic,
            0.5,
            now,
        ))
        .unwrap();
    index
        .insert(memory(
            "mem_profile",
            account,
            "account",
            MemoryKind::Profile,
            0.99,
            now,
        ))
        .unwrap();

    // 空 kinds 表示不过滤。
    let all = index.search(&MemoryQuery::new(account), now);
    assert_eq!(all.len(), 3);

    let query = MemoryQuery {
        kinds: vec![MemoryKind::Semantic, MemoryKind::Profile],
        ..MemoryQuery::new(account)
    };
    let ids: Vec<String> = index
        .search(&query, now)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert_eq!(
        ids,
        vec!["mem_profile".to_owned(), "mem_semantic".to_owned()]
    );

    // min_confidence 是闭区间下限。
    let query = MemoryQuery {
        min_confidence: 0.9,
        ..MemoryQuery::new(account)
    };
    let ids: Vec<String> = index
        .search(&query, now)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert_eq!(
        ids,
        vec!["mem_profile".to_owned(), "mem_semantic".to_owned()]
    );

    let query = MemoryQuery {
        min_confidence: 0.99,
        kinds: vec![MemoryKind::Episodic],
        ..MemoryQuery::new(account)
    };
    assert!(index.search(&query, now).is_empty());
}

#[test]
fn retrieval_text_match_is_case_insensitive_and_limit_zero() {
    let account = AccountId::new();
    let now = base();
    let mut index = MemoryIndex::new();
    let mut python = memory("mem_py", account, "account", MemoryKind::Semantic, 0.9, now);
    python.content = "用户偏好 Python 而不是 Java".to_owned();
    let mut fitness = memory(
        "mem_fit",
        account,
        "account",
        MemoryKind::Semantic,
        0.9,
        now,
    );
    fitness.content = "每周三次力量训练".to_owned();
    index.insert(python).unwrap();
    index.insert(fitness).unwrap();

    let query = MemoryQuery {
        text: Some("python".to_owned()),
        ..MemoryQuery::new(account)
    };
    let hits = index.search(&query, now);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].item.memory_id, "mem_py");
    assert!(hits[0].reason.contains("命中"));

    // 中文子串匹配。
    let query = MemoryQuery {
        text: Some("力量训练".to_owned()),
        ..MemoryQuery::new(account)
    };
    assert_eq!(index.search(&query, now).len(), 1);

    // 空查询词等价于不过滤。
    let query = MemoryQuery {
        text: Some(String::new()),
        ..MemoryQuery::new(account)
    };
    assert_eq!(index.search(&query, now).len(), 2);

    // limit == 0 返回空，不 panic。
    let query = MemoryQuery {
        limit: 0,
        ..MemoryQuery::new(account)
    };
    assert!(index.search(&query, now).is_empty());
    assert!(index.search_checked(&query, now).unwrap().is_empty());

    // limit 截断发生在排序之后：只保留分数最高的那条。
    let query = MemoryQuery {
        limit: 1,
        ..MemoryQuery::new(account)
    };
    assert_eq!(index.search(&query, now).len(), 1);
}

#[test]
fn retrieval_scores_are_bounded_and_ordered() {
    let account = AccountId::new();
    let now = base();
    let scope = "plugin:rein.timetable";
    let mut index = MemoryIndex::new();
    // 作用域精确匹配但置信度、更新时间都更差。
    index
        .insert(memory(
            "mem_scoped",
            account,
            scope,
            MemoryKind::Semantic,
            0.2,
            at(now.as_millis() - 20 * 24 * 60 * 60 * 1000),
        ))
        .unwrap();
    // 置信度更高、更新时间更新，但作用域不匹配。
    index
        .insert(memory(
            "mem_fresh",
            account,
            "account",
            MemoryKind::Semantic,
            1.0,
            now,
        ))
        .unwrap();
    // 完全不匹配，用于确认即使三项最好也排在作用域精确匹配之后。
    index
        .insert(memory(
            "mem_old",
            account,
            "phone",
            MemoryKind::Semantic,
            1.0,
            at(now.as_millis() - 40 * 24 * 60 * 60 * 1000),
        ))
        .unwrap();

    let query = MemoryQuery {
        plugin_scope: Some(scope.to_owned()),
        ..MemoryQuery::new(account)
    };
    let hits = index.search(&query, now);
    assert_eq!(hits.len(), 3);
    // 作用域精确匹配优先于置信度与新鲜度。
    assert_eq!(hits[0].item.memory_id, "mem_scoped");
    assert!(hits[0].reason.contains("作用域精确匹配"));
    // 置信度优先于更新时间。
    assert_eq!(hits[1].item.memory_id, "mem_fresh");
    assert_eq!(hits[2].item.memory_id, "mem_old");

    for hit in &hits {
        assert!(
            (0.0..=1.0).contains(&hit.score),
            "分数必须落在 0..=1: {}",
            hit.score
        );
        assert!(!hit.reason.is_empty());
    }
    assert!(hits[0].score > hits[1].score);
    assert!(hits[1].score > hits[2].score);

    // 完全相同的打分键按 id 升序稳定排序。
    let mut tied = MemoryIndex::new();
    tied.insert(memory(
        "mem_b",
        account,
        "account",
        MemoryKind::Semantic,
        0.5,
        now,
    ))
    .unwrap();
    tied.insert(memory(
        "mem_a",
        account,
        "account",
        MemoryKind::Semantic,
        0.5,
        now,
    ))
    .unwrap();
    let ids: Vec<String> = tied
        .search(&MemoryQuery::new(account), now)
        .into_iter()
        .map(|hit| hit.item.memory_id)
        .collect();
    assert_eq!(ids, vec!["mem_a".to_owned(), "mem_b".to_owned()]);

    // 非法查询给出结构化错误，search 退化为空集而不是 panic。
    let bad = MemoryQuery {
        min_confidence: f32::NAN,
        ..MemoryQuery::new(account)
    };
    assert!(matches!(bad.validate(), Err(AgentError::InvalidQuery(_))));
    assert!(index.search_checked(&bad, now).is_err());
    assert!(index.search(&bad, now).is_empty());
}

#[test]
fn retrieval_forget_is_scoped_and_idempotent() {
    let account = AccountId::new();
    let other = AccountId::new();
    let now = base();
    let mut index = MemoryIndex::new();
    index
        .insert(memory(
            "mem_1",
            account,
            "account",
            MemoryKind::Semantic,
            0.9,
            now,
        ))
        .unwrap();

    // 别的账号 forget 不生效，也不泄露记录是否存在。
    assert!(
        !index
            .forget(other, "mem_1", at(now.as_millis() + 1))
            .unwrap()
    );
    assert_eq!(
        index.get("mem_1").map(|item| item.status),
        Some(MemoryStatus::Active)
    );
    assert!(!index.forget(account, "mem_missing", now).unwrap());

    // 正确账号 forget 后检索立即过滤（可见性由 visible_to 兜底）。
    assert!(
        index
            .forget(account, "mem_1", at(now.as_millis() + 10))
            .unwrap()
    );
    assert_eq!(
        index.get("mem_1").map(|item| item.status),
        Some(MemoryStatus::Deleted)
    );
    assert_eq!(
        index.get("mem_1").map(|item| item.updated_at),
        Some(at(now.as_millis() + 10))
    );
    assert!(index.search(&MemoryQuery::new(account), now).is_empty());

    // 重复忘记是幂等的：仍然命中，不会失败。
    assert!(
        index
            .forget(account, "mem_1", at(now.as_millis() + 20))
            .unwrap()
    );
    assert_eq!(
        index.get("mem_1").map(|item| item.updated_at),
        Some(at(now.as_millis() + 10)),
        "重复忘记不覆盖首次忘记时间"
    );
}

#[test]
fn retrieval_correct_replaces_content_and_keeps_metadata() {
    let account = AccountId::new();
    let other = AccountId::new();
    let now = base();
    let mut index = MemoryIndex::new();
    let original = memory(
        "mem_1",
        account,
        "plugin:rein.timetable",
        MemoryKind::Semantic,
        0.8,
        now,
    );
    index.insert(original.clone()).unwrap();

    let corrected = index
        .correct(
            account,
            "mem_1",
            "每周四第 5-6 节上数据结构",
            at(now.as_millis() + 1_000),
        )
        .unwrap();
    assert_eq!(corrected.content, "每周四第 5-6 节上数据结构");
    assert_eq!(corrected.confidence, original.confidence, "置信度保持不变");
    assert_eq!(corrected.status, MemoryStatus::Active, "状态保持不变");
    assert_eq!(corrected.source, original.source);
    assert_eq!(corrected.account_id, original.account_id);
    assert_eq!(corrected.scope, original.scope, "作用域不可被更正改变");
    assert_eq!(corrected.revision, original.revision + 1);
    assert_eq!(corrected.updated_at, at(now.as_millis() + 1_000));
    assert_eq!(index.get("mem_1"), Some(&corrected));

    // 跨账号更正视为不存在。
    assert_eq!(
        index.correct(other, "mem_1", "别人的更正", now),
        Err(AgentError::MemoryNotFound)
    );
    assert_eq!(
        index.correct(account, "mem_missing", "更正", now),
        Err(AgentError::MemoryNotFound)
    );
    // 空白内容拒绝。
    assert_eq!(
        index.correct(account, "mem_1", "   ", now),
        Err(AgentError::EmptyMemory)
    );
    // 已删除记忆不能被更正复活。
    index.forget(account, "mem_1", now).unwrap();
    assert_eq!(
        index.correct(account, "mem_1", "复活尝试", now),
        Err(AgentError::MemoryNotFound)
    );
}

#[test]
fn index_validates_insert_and_rejects_cross_account_overwrite() {
    let account = AccountId::new();
    let other = AccountId::new();
    let now = base();
    let mut index = MemoryIndex::new();
    assert!(index.is_empty());

    let mut empty = memory("mem_1", account, "account", MemoryKind::Semantic, 0.9, now);
    empty.content = "  ".to_owned();
    assert_eq!(index.insert(empty), Err(AgentError::EmptyMemory));

    let mut bad_confidence = memory("mem_1", account, "account", MemoryKind::Semantic, 1.5, now);
    assert_eq!(
        index.insert(bad_confidence.clone()),
        Err(AgentError::InvalidConfidence(1.5))
    );
    // 校验失败的条目不得进入索引。
    assert!(index.is_empty());

    bad_confidence.confidence = 0.4;
    index.insert(bad_confidence).unwrap();
    // 同账号重复 id 是更新覆盖。
    let mut updated = memory("mem_1", account, "account", MemoryKind::Semantic, 0.6, now);
    updated.content = "更新后的内容".to_owned();
    index.insert(updated.clone()).unwrap();
    assert_eq!(index.len(), 1);
    assert_eq!(index.get("mem_1"), Some(&updated));

    // 其它账号不能用一个相同 id 的条目把记忆“搬走”，也不能借此判断该 id 是否存在。
    let steal = memory("mem_1", other, "account", MemoryKind::Semantic, 0.9, now);
    assert_eq!(index.insert(steal), Err(AgentError::MemoryNotFound));
    assert_eq!(
        index.get("mem_1").map(|item| item.account_id),
        Some(account)
    );
}
