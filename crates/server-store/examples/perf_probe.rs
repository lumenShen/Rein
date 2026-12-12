//! 性能基线探针：打印各端口操作的吞吐，用于优化前后对比。
//!
//! 只输出数字，不做断言——性能不是正确性，不应该让 CI 因机器波动而红。
//! 用法：
//! ```bash
//! cargo run --release -p rein-server-store --example perf_probe
//! ```
//! 想换规模：`REIN_PERF_N=5000`。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::time::Instant;

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_protocol::EventEnvelope;
use rein_server_core::{
    CommandContext, CommandService, ConversationPort, EventSink, Sequencer, Submission,
};
use rein_server_store::ServerStore;

fn n() -> usize {
    std::env::var("REIN_PERF_N")
        .ok()
        .and_then(|raw| raw.parse().ok())
        .filter(|value| *value > 0 && *value <= 200_000)
        .unwrap_or(1_000)
}

fn temp_db() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("rein-perf-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("server.db")
}

fn report(label: &str, count: usize, elapsed: std::time::Duration) {
    let secs = elapsed.as_secs_f64();
    let ops = count as f64 / secs.max(f64::MIN_POSITIVE);
    println!("{label:<28} n={count:<7} {:.3}s  {ops:.0} ops/s", secs);
}

fn main() {
    let count = n();
    let db = temp_db();
    let _ = std::fs::remove_file(&db);

    let mut store = ServerStore::open(&db).expect("打开库");
    store.migrate().expect("迁移");

    let account = AccountId::new();
    let conversation = ConversationId::new();
    store
        .register_conversation(account, conversation)
        .expect("登记会话");
    let stream = StreamId::conversation(conversation);

    // 1) 定序：一次独立事务
    let started = Instant::now();
    for _ in 0..count {
        store.next_seq(account, &stream).expect("定序");
    }
    report("next_seq (独立事务)", count, started.elapsed());

    // 2) 写入：每次 append 一个事务（与 CommandService 的真实节奏一致）
    let device = DeviceId::new();
    let started = Instant::now();
    for seq in 1..=count as u64 {
        let mut envelope = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            rein_protocol::EventKind::parse("message.created").unwrap(),
            rein_domain::time::Timestamp::from_millis(1_700_000_000_000 + seq as i64),
            serde_json::json!({ "text": "hello", "n": seq }),
        );
        envelope.actor_device_id = Some(device);
        store.append(&envelope).expect("写入");
    }
    report("append (独立事务)", count, started.elapsed());

    // 3) 补发：一次读一页
    let started = Instant::now();
    let mut cursor = 0u64;
    loop {
        let outcome = store.replay(account, &stream, cursor, 200).expect("补发");
        match outcome {
            rein_server_store::ReplayOutcome::Events {
                events,
                cursor: next,
                has_more,
            } => {
                cursor = next;
                if !has_more || events.is_empty() {
                    break;
                }
            }
            rein_server_store::ReplayOutcome::SnapshotRequired { .. } => break,
        }
    }
    report("replay (200/页)", count, started.elapsed());

    // 4) 归属查询
    let started = Instant::now();
    for _ in 0..count {
        let owner = store.conversation_owner(conversation);
        assert_eq!(owner, Some(account));
    }
    report("conversation_owner", count, started.elapsed());

    // 5) 端到端：CommandService 提交（幂等 + 定序 + 写入 + revision）
    let mut service = CommandService::new(store);
    let ctx = CommandContext {
        account_id: account,
        device_id: device,
        received_at: rein_domain::time::Timestamp::from_millis(1_700_000_000_000),
    };
    let started = Instant::now();
    for index in 0..count {
        let submission = Submission {
            op_id: OpId::new(),
            stream_id: stream.clone(),
            kind: "message.created".to_owned(),
            expected_revision: None,
            correlation_id: None,
            payload: serde_json::json!({ "text": "cmd", "i": index }),
        };
        service.submit(&ctx, submission).expect("提交");
    }
    report("CommandService::submit", count, started.elapsed());

    let _ = std::fs::remove_dir_all(db.parent().unwrap());
    println!("\n提示：改动前后用同一 REIN_PERF_N 对比；单机数字只用于相对比较。");
}
