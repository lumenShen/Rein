//! 进程级指标（Prometheus 文本格式）与 `GET /metrics` 的数据来源。
//!
//! # 为什么自己实现，而不是引入 `prometheus` 之类的 crate
//!
//! 需要的只有“几个原子计数 + 两张带标签的表 + 一段文本渲染”，而依赖必须落在
//! `scripts/check-layering.mjs` 评审过的允许表里：多一个第三方 crate 就多一份版本、
//! 许可与供应链成本，还会把“指标暴露了什么”藏进别人的实现。这里用
//! [`std::sync::atomic`] 与一把 [`Mutex`]`<`[`BTreeMap`]`>` 就够，且 `BTreeMap`
//! 让渲染顺序天然稳定——测试可以直接断言整段输出，而不是断言“包含某一行”。
//!
//! # 为什么标签表用互斥量而不是无锁结构
//!
//! 标签值是运行期字符串（会话 ID、拒绝原因），无锁实现需要固定容量哈希表或 hazard
//! pointer。指标写入是纳秒级操作、不在写路径的瓶颈上，一把短临界区互斥量换来的可读性
//! 更重要。约束：**临界区里只做 map 读写**，不做 I/O、不调用外部回调，否则会把所有
//! 写命令串行化到这把锁后面。
//!
//! # 输出规则（三条，顺序稳定）
//!
//! 1. **带标签的计数器**（`rein_commands_total`、`rein_policy_rejections_total`）：
//!    只输出出现过的 series。没发生过的 `result` / `reason` 不输出——一个恒为 0 的
//!    series 会让人误以为“这个分支被检查过且没有命中”，而实际上它可能从未被执行到。
//! 2. **无标签计数器**（`rein_events_appended_total`、`rein_runs_*_total`）：始终输出，
//!    包括 0。这类 series 的“存在”本身就是事实（进程一直在观察它），0 是真实计数，
//!    而且提前出现能让 `rate()` 在第一次自增时就有基线。
//! 3. **队列深度**（`rein_subscriber_queue_depth`）：按会话输出**当前**积压，包括 0
//!    （“这个会话现在是空的”是有意义的观测值）。会话断开时调用 [`Metrics::clear_session`]
//!    删除该 series——标签表只增不减就是内存泄漏，也会让 `/metrics` 里堆积死连接。
//!
//! 标签值按 Prometheus 文本格式要求转义 `\`、`"`、`\n`（见 [`escape_label_value`]）：
//! 会话 ID 由服务端生成、通常安全，但标签值一旦来自运行期就不能假设“不含引号”。

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

/// [`CommandOutcome`] 的变体数（原子量数组的长度）。
///
/// 与 [`CommandOutcome::ALL`] 的一致性由单元测试保证：新增变体却忘了改这里，
/// 数组索引会越界 panic，测试会立刻失败。
const OUTCOME_COUNT: usize = 5;

/// [`RunMetric`] 的变体数（原子量数组的长度）。
const RUN_COUNT: usize = 3;

/// 一条写命令的最终结果。
///
/// 与 [`rein_protocol::AckStatus`] 不是一回事：ACK 只有三种状态，而指标必须区分
/// “策略拒绝”（调用方发错了种类，改请求就能成功）与“限流命中”（等待即可重试），
/// 否则排障时两类完全不同的故障会混成一个 `rejected` 计数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandOutcome {
    /// 首次接受并落库。
    Accepted,
    /// 幂等命中：`op_id` 已处理过，未重复写入。
    Duplicate,
    /// 其它原因被拒绝（revision 冲突、归属不符、后端故障……）。
    Rejected,
    /// 被命令策略拒绝（种类不在白名单内、种类与流不匹配、载荷形状非法）。
    Policy,
    /// 触发写入限流。
    RateLimited,
}

impl CommandOutcome {
    /// 全部结果，顺序即 `/metrics` 的输出顺序（也即 `result` 标签的取值顺序）。
    pub const ALL: [Self; OUTCOME_COUNT] = [
        Self::Accepted,
        Self::Duplicate,
        Self::Rejected,
        Self::Policy,
        Self::RateLimited,
    ];

    /// 原子量数组的下标。
    const fn index(self) -> usize {
        match self {
            Self::Accepted => 0,
            Self::Duplicate => 1,
            Self::Rejected => 2,
            Self::Policy => 3,
            Self::RateLimited => 4,
        }
    }

    /// `rein_commands_total{result="..."}` 的标签值。
    #[must_use]
    pub const fn as_label(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Duplicate => "duplicate",
            Self::Rejected => "rejected",
            Self::Policy => "policy",
            Self::RateLimited => "rate_limited",
        }
    }
}

/// 一次 Run 的生命周期事件（用于 `/metrics` 的三个计数器）。
///
/// 中断与完成必须分开计数：把中断算进完成会掩盖“模型调用失败却被当成成功”的故障，
/// 而那正是 `run.interrupted` 这条协议事件存在的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunMetric {
    /// 写入了 `run.started`。
    Started,
    /// 写入了 `run.completed`。
    Completed,
    /// 写入了 `run.interrupted`。
    Interrupted,
}

impl RunMetric {
    /// 原子量数组的下标。
    const fn index(self) -> usize {
        match self {
            Self::Started => 0,
            Self::Completed => 1,
            Self::Interrupted => 2,
        }
    }
}

/// 进程级指标。线程安全，`&self` 就能记录与渲染。
#[derive(Debug)]
pub struct Metrics {
    /// 进程启动时刻，用于 `rein_uptime_seconds`。
    started_at: Instant,
    /// 按 [`CommandOutcome`] 分桶的命令计数。
    commands: [AtomicU64; OUTCOME_COUNT],
    /// 已追加到事件日志的权威事件数。
    events_appended: AtomicU64,
    /// 已下发的订阅补发分页数。
    replay_pages: AtomicU64,
    /// 按 [`RunMetric`] 分桶的 Run 计数。
    runs: [AtomicU64; RUN_COUNT],
    /// 策略拒绝原因 → 次数。键必须是 `&'static str`：拒绝原因是编译期枚举的映射，
    /// 不接受运行期字符串（否则标签值可以被客户端内容污染）。
    policy_rejections: Mutex<BTreeMap<&'static str, u64>>,
    /// 会话 → 推送队列当前积压。
    queue_depth: Mutex<BTreeMap<String, usize>>,
}

impl Metrics {
    /// 用进程启动时刻构造。
    ///
    /// 传入 [`Instant`] 而不是在内部取：进程启动到“指标开始计时”之间的时间差应当算进
    /// 启动开销，而不是凭空消失。
    #[must_use]
    pub fn new(started_at: Instant) -> Self {
        Self {
            started_at,
            commands: std::array::from_fn(|_| AtomicU64::new(0)),
            events_appended: AtomicU64::new(0),
            replay_pages: AtomicU64::new(0),
            runs: std::array::from_fn(|_| AtomicU64::new(0)),
            policy_rejections: Mutex::new(BTreeMap::new()),
            queue_depth: Mutex::new(BTreeMap::new()),
        }
    }

    /// 记录一次命令结果。
    pub fn record_command(&self, outcome: CommandOutcome) {
        self.commands[outcome.index()].fetch_add(1, Ordering::Relaxed);
    }

    /// 记录一次策略拒绝（`reason` 是稳定的线上标签值，例如 `stream_kind_mismatch`）。
    pub fn record_policy_rejection(&self, reason: &'static str) {
        let mut table = self
            .policy_rejections
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *table.entry(reason).or_insert(0) += 1;
    }

    /// 记录一条已追加的权威事件（命令写入与 Run 写入共用）。
    pub fn record_event_appended(&self) {
        self.events_appended.fetch_add(1, Ordering::Relaxed);
    }

    /// 记录一页订阅补发。
    pub fn record_replay_page(&self) {
        self.replay_pages.fetch_add(1, Ordering::Relaxed);
    }

    /// 记录一次 Run 生命周期事件。
    pub fn record_run(&self, event: RunMetric) {
        self.runs[event.index()].fetch_add(1, Ordering::Relaxed);
    }

    /// 更新某会话的推送队列积压。
    pub fn set_queue_depth(&self, session: &str, depth: usize) {
        let mut table = self
            .queue_depth
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        table.insert(session.to_owned(), depth);
    }

    /// 会话断开时删除它的队列深度 series。
    ///
    /// 不调用就会泄漏：`queue_depth` 的键是会话 ID，每个新连接都会产生新键，
    /// 而 `/metrics` 会把它们全部渲染出来——既涨内存，也让死连接的“积压”永远停在
    /// 断开那一刻的值，误导排障。
    pub fn clear_session(&self, session: &str) {
        let mut table = self
            .queue_depth
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        table.remove(session);
    }

    /// 渲染成 Prometheus 文本格式（`text/plain; version=0.0.4`）。
    ///
    /// 顺序固定：命令结果 → 事件 → 策略拒绝 → 补发分页 → Run 三种终态 → 队列深度 →
    /// 运行时长。固定顺序让 `curl` 出来的文本可 diff，也让测试能断言整段内容。
    #[must_use]
    pub fn render(&self) -> String {
        let mut out = String::new();

        // 1) 命令结果（带标签，只输出出现过的 series）。
        let mut commands = String::new();
        for outcome in CommandOutcome::ALL {
            let count = self.commands[outcome.index()].load(Ordering::Relaxed);
            if count == 0 {
                continue;
            }
            let _ = writeln!(
                commands,
                "rein_commands_total{{result=\"{}\"}} {count}",
                escape_label_value(outcome.as_label())
            );
        }
        push_family(
            &mut out,
            "rein_commands_total",
            "counter",
            "已处理的命令数（按结果）",
            &commands,
        );

        // 2) 事件追加：无标签，恒输出（0 是真实计数，见模块文档）。
        push_scalar(
            &mut out,
            "rein_events_appended_total",
            "已追加到事件日志的权威事件数",
            self.events_appended.load(Ordering::Relaxed),
        );

        // 3) 策略拒绝（带标签，BTreeMap 保证按原因字典序输出）。
        let mut rejections = String::new();
        {
            let table = self
                .policy_rejections
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            for (reason, count) in table.iter() {
                let _ = writeln!(
                    rejections,
                    "rein_policy_rejections_total{{reason=\"{}\"}} {count}",
                    escape_label_value(reason)
                );
            }
        }
        push_family(
            &mut out,
            "rein_policy_rejections_total",
            "counter",
            "被命令策略拒绝的次数（按原因）",
            &rejections,
        );

        push_scalar(
            &mut out,
            "rein_replay_pages_total",
            "已下发的订阅补发分页数",
            self.replay_pages.load(Ordering::Relaxed),
        );
        push_scalar(
            &mut out,
            "rein_runs_started_total",
            "已开始（run.started 已落库）的 Run 数",
            self.runs[RunMetric::Started.index()].load(Ordering::Relaxed),
        );
        push_scalar(
            &mut out,
            "rein_runs_completed_total",
            "已正常完成的 Run 数",
            self.runs[RunMetric::Completed.index()].load(Ordering::Relaxed),
        );
        push_scalar(
            &mut out,
            "rein_runs_interrupted_total",
            "被中断的 Run 数（中断不计入完成）",
            self.runs[RunMetric::Interrupted.index()].load(Ordering::Relaxed),
        );

        // 4) 队列深度（带标签 gauge，按会话字典序）。
        let mut depths = String::new();
        {
            let table = self
                .queue_depth
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            for (session, depth) in table.iter() {
                let _ = writeln!(
                    depths,
                    "rein_subscriber_queue_depth{{session=\"{}\"}} {depth}",
                    escape_label_value(session)
                );
            }
        }
        push_family(
            &mut out,
            "rein_subscriber_queue_depth",
            "gauge",
            "会话推送队列当前积压条数（会话断开后不再出现）",
            &depths,
        );

        // 5) 运行时长：恒输出，它是指标端点的“存活证明”。
        let mut uptime = String::new();
        let _ = writeln!(
            uptime,
            "rein_uptime_seconds {}",
            self.started_at.elapsed().as_secs()
        );
        push_family(
            &mut out,
            "rein_uptime_seconds",
            "gauge",
            "进程已运行秒数",
            &uptime,
        );

        out
    }
}

/// 写入一个指标族（HELP / TYPE + 样本）。
///
/// `samples` 为空时整族都不输出：只有在真的有样本时才声明类型，避免出现
/// “声明了 `rein_commands_total` 却一行样本都没有”的空族。
fn push_family(out: &mut String, name: &str, kind: &str, help: &str, samples: &str) {
    if samples.is_empty() {
        return;
    }
    let _ = writeln!(out, "# HELP {name} {help}");
    let _ = writeln!(out, "# TYPE {name} {kind}");
    out.push_str(samples);
}

/// 写入一个无标签计数器（恒输出，见模块文档第 2 条）。
fn push_scalar(out: &mut String, name: &str, help: &str, value: u64) {
    let _ = writeln!(out, "# HELP {name} {help}");
    let _ = writeln!(out, "# TYPE {name} counter");
    let _ = writeln!(out, "{name} {value}");
}

/// 按 Prometheus 文本格式转义标签值。
///
/// 规范只要求转义反斜杠、双引号与换行（`\` → `\\`，`"` → `\"`，换行 → `\n`）。
/// 不做转义会让一个含 `"` 的标签值把整段指标“截断”成非法文本，抓取端会整批丢弃——
/// 一个会话 ID 就能让全部指标消失。
fn escape_label_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 变体数与数组长度必须一致，否则记录时会索引越界。
    #[test]
    fn outcome_tables_cover_every_variant() {
        assert_eq!(CommandOutcome::ALL.len(), OUTCOME_COUNT);
        let mut labels: Vec<&'static str> = CommandOutcome::ALL
            .iter()
            .map(|each| each.as_label())
            .collect();
        let listed = labels.len();
        labels.sort_unstable();
        labels.dedup();
        assert_eq!(labels.len(), listed, "result 标签值不能重复");
        assert_eq!(RUN_COUNT, 3);
    }

    #[test]
    fn empty_metrics_still_report_uptime_and_scalar_counters() {
        let metrics = Metrics::new(Instant::now());
        let text = metrics.render();
        assert!(text.contains("rein_uptime_seconds "), "运行时长必须恒输出");
        assert!(text.contains("rein_events_appended_total 0"));
        assert!(text.contains("rein_runs_interrupted_total 0"));
        // 带标签的计数器在没有任何样本时整族不出现。
        assert!(!text.contains("rein_commands_total"));
        assert!(!text.contains("rein_policy_rejections_total"));
        assert!(!text.contains("rein_subscriber_queue_depth"));
    }

    #[test]
    fn render_is_stable_and_ordered() {
        let metrics = Metrics::new(Instant::now());
        metrics.record_command(CommandOutcome::RateLimited);
        metrics.record_command(CommandOutcome::Accepted);
        metrics.record_command(CommandOutcome::Accepted);
        metrics.record_policy_rejection("stream_kind_mismatch");
        metrics.record_policy_rejection("invalid_payload");
        metrics.record_policy_rejection("stream_kind_mismatch");
        metrics.record_event_appended();
        metrics.record_replay_page();
        metrics.record_run(RunMetric::Started);
        metrics.record_run(RunMetric::Completed);
        metrics.set_queue_depth("sess_2", 0);
        metrics.set_queue_depth("sess_1", 2);

        let text = metrics.render();
        let mut lines: Vec<&str> = text.lines().filter(|line| !line.starts_with('#')).collect();
        // 最后一行是运行时长（随机器速度变化），单独断言前缀，其余逐行比对。
        let uptime = lines.pop().expect("至少有一行样本");
        assert!(
            uptime.starts_with("rein_uptime_seconds "),
            "运行时长必须是最后一个指标，实际: {uptime}"
        );
        assert_eq!(
            lines,
            vec![
                "rein_commands_total{result=\"accepted\"} 2",
                "rein_commands_total{result=\"rate_limited\"} 1",
                "rein_events_appended_total 1",
                "rein_policy_rejections_total{reason=\"invalid_payload\"} 1",
                "rein_policy_rejections_total{reason=\"stream_kind_mismatch\"} 2",
                "rein_replay_pages_total 1",
                "rein_runs_started_total 1",
                "rein_runs_completed_total 1",
                "rein_runs_interrupted_total 0",
                "rein_subscriber_queue_depth{session=\"sess_1\"} 2",
                "rein_subscriber_queue_depth{session=\"sess_2\"} 0",
            ],
            "指标顺序与内容必须稳定，便于 diff 与抓取"
        );
    }

    #[test]
    fn label_values_are_escaped() {
        assert_eq!(escape_label_value("sess_1"), "sess_1");
        assert_eq!(escape_label_value("a\"b"), "a\\\"b");
        assert_eq!(escape_label_value("a\\b"), "a\\\\b");
        assert_eq!(escape_label_value("a\nb"), "a\\nb");

        let metrics = Metrics::new(Instant::now());
        // 会话 ID 在服务端生成，但这里刻意构造一个含引号与反斜杠的键：转义缺失时
        // 整段指标会变成非法文本，抓取端会整批丢弃。
        metrics.set_queue_depth("sess_\"x\"\\y\nz", 3);
        let text = metrics.render();
        assert!(
            text.contains("rein_subscriber_queue_depth{session=\"sess_\\\"x\\\"\\\\y\\nz\"} 3"),
            "标签值必须被转义，实际输出: {text}"
        );
    }

    #[test]
    fn cleared_session_disappears_from_render() {
        let metrics = Metrics::new(Instant::now());
        metrics.set_queue_depth("sess_1", 4);
        assert!(metrics.render().contains("sess_1"));
        metrics.clear_session("sess_1");
        assert!(!metrics.render().contains("sess_1"));
    }
}
