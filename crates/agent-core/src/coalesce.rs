//! delta 合帧（见规范 4.7「Worker 写入」）。
//!
//! 服务端收到模型 delta 后按「20～50ms 或若干 token」合帧再写 `run.delta`，
//! 避免成千上万个 token 事件淹没会话流。
//!
//! 为什么 **delta 可以合并、终态不能合并**：
//!
//! - delta 是**幂等的文本追加**，前一个 delta 与后一个 delta 拼起来和原文等价，
//!   客户端只按 `seq` 去重、按顺序追加，合并不会改变可观察语义，只是减少帧数。
//! - 终态（`run.completed` / `run.interrupted`）与 `message.created` 是**事实**，
//!   不是文本：把它们塞进合帧缓冲区会因为“还没到上限”而延迟，甚至因为进程退出
//!   被整块丢弃，客户端就会永远停在 `running`。所以终态必须立即、单独发出，
//!   本模块用 [`DeltaCoalescer::push_final`] 把“先 flush 未合并 delta、再单独发
//!   终态”这件事固化成 API，调用方没有机会写错顺序。
//!
//! 三种上限（帧数 / 字符数 / 时间间隔）任一先到就吐出；三者都从缓冲区**第一条**
//! delta 开始计，因此一个长时间低频的流也会按时吐出，不会把延迟藏在“帧数不够”里。

use rein_domain::time::Timestamp;

/// 默认合帧帧数上限。
pub const DEFAULT_MAX_FRAMES: u64 = 16;
/// 默认合帧字符数上限。
pub const DEFAULT_MAX_CHARS: usize = 256;
/// 默认合帧时间间隔上限（毫秒）。
pub const DEFAULT_MAX_INTERVAL_MS: i64 = 40;

/// 合并后的一帧增量。
#[derive(Debug, Clone, PartialEq)]
pub struct CoalescedDelta {
    /// 本帧合并了多少条原始 delta。
    pub frames: u64,
    /// 第一帧原始 delta 的序号。
    pub first_seq: u64,
    /// 最后一帧原始 delta 的序号。
    pub last_seq: u64,
    /// 合并后的文本（按序拼接）。
    pub text: String,
}

impl CoalescedDelta {
    /// 是否为单一原始帧（没有发生合并）。
    #[must_use]
    pub const fn is_single(&self) -> bool {
        self.frames == 1 && self.first_seq == self.last_seq
    }
}

/// delta 合帧器。
///
/// 一个实例只服务一个 Run（`seq` 属于同一流）。跨 Run 复用会把不同流的序号
/// 混在一起，调用方必须每个 Run 新建一个。
#[derive(Debug, Clone)]
pub struct DeltaCoalescer {
    max_frames: u64,
    max_chars: usize,
    max_interval_ms: i64,
    frames: u64,
    chars: usize,
    first_seq: u64,
    last_seq: u64,
    text: String,
    opened_at: Option<Timestamp>,
}

impl Default for DeltaCoalescer {
    fn default() -> Self {
        Self::new(
            DEFAULT_MAX_FRAMES,
            DEFAULT_MAX_CHARS,
            DEFAULT_MAX_INTERVAL_MS,
        )
    }
}

impl DeltaCoalescer {
    /// 构造合帧器。
    ///
    /// 三个上限都会下限截断到 `1`：`0` 意味着“永远达不到上限”，合帧器会无限
    /// 累积并在进程退出时静默丢掉整段文本，这比多发几帧危险得多。
    #[must_use]
    pub fn new(max_frames: u64, max_chars: usize, max_interval_ms: i64) -> Self {
        Self {
            max_frames: max_frames.max(1),
            max_chars: max_chars.max(1),
            max_interval_ms: max_interval_ms.max(1),
            frames: 0,
            chars: 0,
            first_seq: 0,
            last_seq: 0,
            text: String::new(),
            opened_at: None,
        }
    }

    /// 压入一条 delta；达到任一上限时吐出合并帧。
    ///
    /// 空文本直接忽略（返回 `None`）且不影响时间起点，避免空 delta 制造无意义帧。
    /// `now` 由调用方传入，合帧器不读系统时钟。
    pub fn push(&mut self, seq: u64, text: &str, now: Timestamp) -> Option<CoalescedDelta> {
        if text.is_empty() {
            return None;
        }
        if self.text.is_empty() {
            self.first_seq = seq;
            self.opened_at = Some(now);
        }
        self.last_seq = seq;
        self.frames += 1;
        self.chars += text.chars().count();
        self.text.push_str(text);

        let elapsed = self.opened_at.map_or(0, |opened| {
            now.as_millis().saturating_sub(opened.as_millis())
        });
        if self.frames >= self.max_frames
            || self.chars >= self.max_chars
            || elapsed >= self.max_interval_ms
        {
            return self.take();
        }
        None
    }

    /// 强制吐出缓冲区剩余内容；缓冲区为空时返回 `None`（不产空帧）。
    pub fn flush(&mut self) -> Option<CoalescedDelta> {
        self.take()
    }

    /// 终态帧：先把待合并 delta 全部吐出，再**单独**返回终态文本。
    ///
    /// 返回值顺序即发送顺序：`[剩余 delta..., 终态帧]`。终态帧的 `frames == 1`、
    /// `first_seq == last_seq == seq`，它不参与任何合并，也不会被后续 `push` 影响。
    /// 终态文本为空时不产生终态帧——终态本身由 `run.completed`/`run.interrupted`
    /// 事件表达，不靠文本块。
    pub fn push_final(&mut self, seq: u64, text: &str) -> Vec<CoalescedDelta> {
        let mut out = Vec::new();
        if let Some(pending) = self.flush() {
            out.push(pending);
        }
        if !text.is_empty() {
            out.push(CoalescedDelta {
                frames: 1,
                first_seq: seq,
                last_seq: seq,
                text: text.to_owned(),
            });
        }
        out
    }

    /// 缓冲区是否为空（没有待发的 delta）。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// 缓冲区待发字符数。
    #[must_use]
    pub const fn pending_chars(&self) -> usize {
        self.chars
    }

    /// 取出并重置缓冲区。
    fn take(&mut self) -> Option<CoalescedDelta> {
        if self.text.is_empty() {
            return None;
        }
        let delta = CoalescedDelta {
            frames: self.frames,
            first_seq: self.first_seq,
            last_seq: self.last_seq,
            text: std::mem::take(&mut self.text),
        };
        self.frames = 0;
        self.chars = 0;
        self.first_seq = 0;
        self.last_seq = 0;
        self.opened_at = None;
        Some(delta)
    }
}
