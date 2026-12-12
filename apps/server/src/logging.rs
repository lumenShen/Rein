//! 日志格式开关（`REIN_LOG_FORMAT=text|json`）。
//!
//! # 为什么需要 JSON 日志
//!
//! 本服务的日志里有两类消费者：人（排障时读 stderr）与机器（收集 `audit = true` 的
//! 安全事件）。人读的 `text` 格式一旦进了采集管道就退化成“只能全文检索的字符串”：
//! 想按 `reason` 聚合“这周被撤销了几台设备”、或按 `account_id` 关联一次越权尝试，
//! 都得对自由文本写正则。`json` 把同一批事件变成结构化字段，审计管道可以直接按字段过滤。
//!
//! 关键点：**审计语义不能因为换格式而丢失**。因此 JSON 输出里 `audit` 字段**恒定存在**
//! （非审计日志为 `false`），下游不需要用“字段缺失”来推断语义——缺失与 `false` 在
//! 采集端经常被当成同一件事，而它们在这里的含义完全不同。
//!
//! # 为什么是自定义 `FormatEvent`，而不是 `.json()`
//!
//! `tracing-subscriber` 的 `.json()` 需要启用 `json` feature。本仓库在根 `Cargo.toml`
//! 里给它的 feature 列表是 `["env-filter", "fmt"]`，**没有** `json`；而根 `Cargo.toml`
//! 与 `apps/server/Cargo.toml` 的系统依赖不在本次改动范围内。为了不在“加 feature”这件
//! 事上偷偷绕过评审，这里用 `fmt` feature 已经提供的 `FormatEvent` 扩展点自己输出 JSON
//! （`serde_json` 本来就是 `apps/server` 的依赖，没有新增任何第三方 crate）。
//!
//! 将来若启用 `json` feature，可以把 [`JsonEvent`] 换成 `.json()`；两者字段名不完全一致
//! （本实现是 `timestamp/level/target/message/audit`，官方 json 是
//! `timestamp/level/target/fields.message` 扁平化后的形式），替换时必须同步改
//! `tests/devices.rs` 里的断言与运维文档，不能只是“换个调用”。
//!
//! # 为什么非法取值必须拒绝启动
//!
//! 与 `REIN_ENV` / `REIN_AUTH_MODE` 同样的理由：`REIN_LOG_FORMAT=JSON`（大写）如果被
//! 静默当成 `text`，部署方会以为“审计日志已经是结构化的”，而采集管道实际只能拿到
//! 自由文本——等出事再去日志里按字段查时才发现字段根本不存在。默认值只出现在
//! “变量缺失”这一种情况。
//!
//! # 日志落盘（`REIN_LOG_SINK`）
//!
//! 默认 `stdout`（容器里由编排层收集）；`file:<path>` 追加写该文件，与
//! `REIN_LOG_FORMAT` **正交**（`text` 与 `json` 都能落盘）。
//!
//! 为什么需要落盘：`audit = true` 的事件（设备撤销、票据验签失败、策略拒绝）是审计证据。
//! 只写 stdout 时，容器的日志驱动由别人配置：默认的 `json-file` 会在轮转时丢历史，某些
//! 托管环境根本不保留 stderr。审计证据不能依赖“日志驱动恰好配好了”。
//!
//! 三条硬规则：
//!
//! 1. **启动时打开一次**：文件打不开（目录不存在、盘满、权限不足）就拒绝启动。等到第一条
//!    审计事件才发现写不进去，等于“审计静默失效”，而这恰恰是最需要它的时候。
//! 2. **追加而不是截断**（`append(true).create(true)`）：重启不能把上一次运行留下的审计
//!    记录抹掉。轮转由外部工具负责（与 `docs/deployment.md` 的 `logrotate` 条目一致）。
//! 3. **空路径与未知取值拒绝启动**：`REIN_LOG_SINK=file:` 如果被当成 `stdout`，部署方会以为
//!    文件里有日志，实际全在容器标准输出里被轮转掉。
//!
//! 文件句柄用 `Arc<Mutex<File>>` + 自定义 [`MakeWriter`]：`tracing_subscriber` 要求
//! writer 是 `'static`，而订阅者只安装一次、需要能被多个线程同时写；`Arc<Mutex<_>>` 保证
//! 每次只写一条完整的日志行，又不引入第三方依赖（`tracing-appender` 不在允许的依赖表里）。

use std::fmt;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Map, Number, Value};
use tracing::Subscriber as TracingSubscriber;
use tracing::field::{Field, Visit};
use tracing::{Event, Subscriber};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::format::{FormatEvent, FormatFields, Writer};
use tracing_subscriber::fmt::time::{FormatTime, SystemTime};
use tracing_subscriber::fmt::{FmtContext, MakeWriter};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::util::SubscriberInitExt;

/// 环境变量：日志输出格式（`text` 默认 / `json`）。
pub const ENV_LOG_FORMAT: &str = "REIN_LOG_FORMAT";

/// 面向人的行文本格式（默认）。
pub const LOG_FORMAT_TEXT: &str = "text";

/// 面向采集管道的单行 JSON 格式。
pub const LOG_FORMAT_JSON: &str = "json";

/// 环境变量：日志输出目标（`stdout` 默认 / `file:<path>`）。
pub const ENV_LOG_SINK: &str = "REIN_LOG_SINK";

/// 默认输出目标：标准输出（容器与 `systemd` 都会收）。
pub const LOG_SINK_STDOUT: &str = "stdout";

/// 落盘目标的取值前缀。
pub const LOG_SINK_FILE_PREFIX: &str = "file:";

/// 可接受的取值，出现在“取值非法”的拒绝消息里。
pub const ACCEPTED_LOG_SINK_VALUES: [&str; 2] = [LOG_SINK_STDOUT, "file:<path>"];

/// 日志输出目标。
///
/// `File` 保存的是**路径**而不是句柄：解析与打开分开，`parse` 可以做纯函数测试，
/// 而“打开失败即拒绝启动”发生在 [`open_sink`]（`main` 在安装订阅者之前调用）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum LogSink {
    /// 标准输出（默认）。
    #[default]
    Stdout,
    /// 追加写入该文件。
    File(PathBuf),
}

impl LogSink {
    /// 解析 `REIN_LOG_SINK` 的取值。
    ///
    /// - 未设置 / 空串 → [`LogSink::Stdout`]：这不是安全开关，空值没有“更危险的第二种含义”，
    ///   与 `REIN_LOG_FORMAT` / `REIN_SERVER_STORE` 的宽松处一致；
    /// - `stdout` → 标准输出；
    /// - `file:<path>` → 落盘；`file:` 之后为空 → [`LogSinkError::EmptyPath`]；
    /// - 其他前缀 → [`LogSinkError::Unknown`]（列出可接受值）。
    ///
    /// # Errors
    ///
    /// 未知取值的或 `file:` 后为空时返回错误。
    pub fn parse(raw: Option<&str>) -> Result<Self, LogSinkError> {
        let Some(raw) = raw else {
            return Ok(Self::Stdout);
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed == LOG_SINK_STDOUT {
            return Ok(Self::Stdout);
        }
        let Some(path) = trimmed.strip_prefix(LOG_SINK_FILE_PREFIX) else {
            return Err(LogSinkError::Unknown {
                raw: trimmed.to_owned(),
            });
        };
        let path = path.trim();
        if path.is_empty() {
            return Err(LogSinkError::EmptyPath);
        }
        Ok(Self::File(PathBuf::from(path)))
    }

    /// 从环境变量读取（不做 I/O：打开在 [`open_sink`]）。
    ///
    /// # Errors
    ///
    /// 取值未识别、`file:` 后为空，或环境变量不是合法 UTF-8（Windows 上可能出现）。
    pub fn from_env() -> Result<Self, LogSinkError> {
        match std::env::var(ENV_LOG_SINK) {
            Ok(raw) => Self::parse(Some(&raw)),
            Err(std::env::VarError::NotPresent) => Ok(Self::Stdout),
            Err(std::env::VarError::NotUnicode(_)) => Err(LogSinkError::NotUnicode),
        }
    }

    /// 启动摘要用的取值：`stdout` 或 `file:<path>`。
    #[must_use]
    pub fn as_str(&self) -> String {
        match self {
            Self::Stdout => LOG_SINK_STDOUT.to_owned(),
            Self::File(path) => format!("{LOG_SINK_FILE_PREFIX}{}", path.display()),
        }
    }
}

impl fmt::Display for LogSink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.as_str())
    }
}

/// `REIN_LOG_SINK` 的取值/打开错误。
///
/// `Display` 就是拒绝启动时打印的那一行：说清改哪个变量、允许哪些取值，或哪个文件打不开。
#[derive(Debug)]
pub enum LogSinkError {
    /// 未识别的取值（原样回显）。
    Unknown {
        /// 原始取值。
        raw: String,
    },
    /// `file:` 之后没有路径。
    EmptyPath,
    /// 环境变量不是合法 UTF-8。
    NotUnicode,
    /// 打开日志文件失败（启动时只尝试一次）。
    Open {
        /// 目标路径。
        path: PathBuf,
        /// 底层 I/O 错误。
        source: io::Error,
    },
}

impl fmt::Display for LogSinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unknown { raw } => write!(
                f,
                "{ENV_LOG_SINK}={raw} 无法识别：只接受 {LOG_SINK_STDOUT} 或 {LOG_SINK_FILE_PREFIX}<path>"
            ),
            Self::EmptyPath => write!(
                f,
                "{ENV_LOG_SINK}={LOG_SINK_FILE_PREFIX} 后缺少文件路径：拒绝启动\
                 （空路径无法打开日志文件，审计事件会静默丢失）"
            ),
            Self::NotUnicode => write!(
                f,
                "{ENV_LOG_SINK} 不是合法的 UTF-8 字符串：拒绝启动（日志目标必须是明文配置）"
            ),
            Self::Open { path, source } => write!(
                f,
                "打开日志文件 {} 失败: {source}：拒绝启动\
                 （落盘失败必须在启动期暴露，而不是等第一条审计事件才发现写不进去）",
                path.display()
            ),
        }
    }
}

impl std::error::Error for LogSinkError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Open { source, .. } => Some(source),
            Self::Unknown { .. } | Self::EmptyPath | Self::NotUnicode => None,
        }
    }
}

/// 日志输出格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LogFormat {
    /// 人类可读的行文本（默认）。
    #[default]
    Text,
    /// 每行一个 JSON 对象。
    Json,
}

impl LogFormat {
    /// 线上名（启动摘要里显示的就是它）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Text => LOG_FORMAT_TEXT,
            Self::Json => LOG_FORMAT_JSON,
        }
    }

    /// 解析 `REIN_LOG_FORMAT` 的取值。
    ///
    /// 纯函数：不读环境变量，因此“哪些写法算合法”可以被单测钉住（Rust 2024 里
    /// `std::env::set_var` 是 `unsafe`，测试无法安全地改环境变量）。
    ///
    /// # Errors
    ///
    /// 未识别的取值（含大小写不符，如 `JSON`）一律返回 [`LogFormatError`]。
    pub fn parse(raw: Option<&str>) -> Result<Self, LogFormatError> {
        match raw.map(str::trim) {
            // 未设置与空串都落到默认值：这里不是安全开关，空值没有“更危险”的第二含义。
            None | Some("") | Some(LOG_FORMAT_TEXT) => Ok(Self::Text),
            Some(LOG_FORMAT_JSON) => Ok(Self::Json),
            Some(other) => Err(LogFormatError {
                detail: format!("实际为 {other:?}"),
            }),
        }
    }
}

impl fmt::Display for LogFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// `REIN_LOG_FORMAT` 的取值错误。
///
/// `Display` 就是拒绝启动时打印的那一行，所以它必须说清“改哪个变量、允许哪些值”。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogFormatError {
    detail: String,
}

impl LogFormatError {
    /// 给部署方看的具体原因。
    #[must_use]
    pub fn detail(&self) -> &str {
        &self.detail
    }
}

impl fmt::Display for LogFormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{ENV_LOG_FORMAT} 取值非法: {}（只接受 {LOG_FORMAT_TEXT} 或 {LOG_FORMAT_JSON}）",
            self.detail
        )
    }
}

impl std::error::Error for LogFormatError {}

/// 从环境变量读取日志格式。
///
/// # Errors
///
/// 取值未识别，或环境变量不是合法 UTF-8（Windows 上可能出现）。
pub fn read_log_format() -> Result<LogFormat, LogFormatError> {
    match std::env::var(ENV_LOG_FORMAT) {
        Ok(raw) => LogFormat::parse(Some(&raw)),
        Err(std::env::VarError::NotPresent) => Ok(LogFormat::Text),
        Err(error) => Err(LogFormatError {
            detail: error.to_string(),
        }),
    }
}

/// 按格式与输出目标安装全局订阅者（`main` 在读完配置后调用一次）。
///
/// `output` 必须是 [`open_sink`] 已经打开好的目标：文件打开失败要能在安装订阅者**之前**
/// 变成非零退出码，而不是让进程起来之后每条日志都写失败。
///
/// `RUST_LOG` 非法时不 panic，退回 `info`：配置写错不该让服务起不来，而日志级别写错
/// 最坏只是“多/少几行日志”，不会改变任何安全属性。
pub fn init(format: LogFormat, output: LogOutput) {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    // 全局订阅者只能安装一次。装配写错（重复安装）时只报告，不 panic：日志系统不该成为
    // 进程崩溃的原因，而且此时 stderr 仍然可用。
    if let Err(error) = subscriber_for(format, output, filter).try_init() {
        eprintln!("{}: 安装日志订阅者失败: {error}", crate::SERVICE_NAME);
    }
}

/// 构造一个把日志写到 `writer` 的订阅者（测试与嵌入式装配用）。
///
/// 不安装为全局：测试需要**多个**用例各自捕获自己的输出，而全局订阅者只能安装一次。
/// 使用方用 `tracing::subscriber::with_default(subscriber, || { ... })` 包住被测代码。
#[must_use]
pub fn subscriber_for<W>(
    format: LogFormat,
    writer: W,
    filter: EnvFilter,
) -> Box<dyn TracingSubscriber + Send + Sync + 'static>
where
    W: for<'writer> MakeWriter<'writer> + Send + Sync + 'static,
{
    match format {
        LogFormat::Text => Box::new(
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_writer(writer)
                .finish(),
        ),
        LogFormat::Json => Box::new(
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .event_format(JsonEvent)
                .with_writer(writer)
                .finish(),
        ),
    }
}

/// 构造一个把日志写成 JSON 的订阅者（等价于
/// `subscriber_for(LogFormat::Json, writer, filter)`，保留给既有测试与嵌入式调用方）。
///
/// 不安装为全局，理由同 [`subscriber_for`]。
#[must_use]
pub fn json_subscriber<W>(
    writer: W,
    filter: EnvFilter,
) -> Box<dyn TracingSubscriber + Send + Sync + 'static>
where
    W: for<'writer> MakeWriter<'writer> + Send + Sync + 'static,
{
    subscriber_for(LogFormat::Json, writer, filter)
}

/// 已打开的日志输出目标。
///
/// 枚举而不是 `Box<dyn MakeWriter>`：`MakeWriter` 有 `for<'a>` 生命周期约束，装箱后每次
/// 取 writer 都要一次动态分派；两个变体的静态分派更直白，也让“文件句柄只有一份”这件事
/// 在类型上可见（[`FileSink`] 内部是 `Arc`，克隆共享同一个句柄）。
#[derive(Debug, Clone)]
pub enum LogOutput {
    /// 标准输出。
    Stdout,
    /// 追加写文件。
    File(FileSink),
}

impl LogOutput {
    /// 打开输出目标。
    ///
    /// `file:` 只在这里打开一次（`append(true).create(true)`）：
    /// - `append` 而不是截断：重启不得抹掉上一次运行的审计记录；
    /// - 打开失败立即返回错误（`main` 转成非零退出码），见模块文档的三条硬规则。
    ///
    /// # Errors
    ///
    /// 文件打不开时返回 [`LogSinkError::Open`]（父目录不存在、权限不足、盘满等）。
    pub fn open(sink: &LogSink) -> Result<Self, LogSinkError> {
        match sink {
            LogSink::Stdout => Ok(Self::Stdout),
            LogSink::File(path) => {
                let file = OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open(path)
                    .map_err(|source| LogSinkError::Open {
                        path: path.clone(),
                        source,
                    })?;
                Ok(Self::File(FileSink::new(file)))
            }
        }
    }
}

/// 打开 [`LogSink`] 的便捷入口（`main` 用）。
///
/// # Errors
///
/// 同 [`LogOutput::open`]。
pub fn open_sink(sink: &LogSink) -> Result<LogOutput, LogSinkError> {
    LogOutput::open(sink)
}

impl<'a> MakeWriter<'a> for LogOutput {
    type Writer = LogLineWriter<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        match self {
            Self::Stdout => LogLineWriter::Stdout(io::stdout()),
            Self::File(sink) => LogLineWriter::File(sink.lock()),
        }
    }
}

/// 文件句柄的共享包装：`Arc<Mutex<File>>` 让订阅者满足 `'static + Send + Sync`。
#[derive(Debug, Clone)]
pub struct FileSink {
    file: Arc<Mutex<File>>,
}

impl FileSink {
    /// 用已打开的文件构造（启动期由 [`LogOutput::open`] 调用）。
    #[must_use]
    pub fn new(file: File) -> Self {
        Self {
            file: Arc::new(Mutex::new(file)),
        }
    }

    /// 取写锁。
    ///
    /// 锁中毒说明“写日志的时候有人 panic”：日志链路不能因此静默停摆，继续写比丢日志好
    /// （`into_inner` 拿到的文件仍然可用）。
    fn lock(&self) -> MutexGuard<'_, File> {
        self.file.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 单条日志的写入句柄（每行取一次锁，写完即释放）。
#[derive(Debug)]
pub enum LogLineWriter<'a> {
    /// 标准输出。
    Stdout(io::Stdout),
    /// 文件（持锁期间写入，保证同一行不会被别的线程撕开）。
    File(MutexGuard<'a, File>),
}

impl io::Write for LogLineWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            // `Stdout` 自己有行缓冲，多线程下的整行原子性由它保证。
            Self::Stdout(out) => out.write(buf),
            Self::File(guard) => {
                // `&File` 实现了 `io::Write`（std 提供）：拿共享引用写，不需要 `&mut File`，
                // 也不会改变 `append` 模式的定位语义。
                let mut file: &File = guard;
                file.write(buf)
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Stdout(out) => out.flush(),
            Self::File(guard) => {
                let mut file: &File = guard;
                file.flush()
            }
        }
    }
}

/// 把一条事件写成单行 JSON 的 [`FormatEvent`]。
///
/// 字段固定为 `timestamp / level / target / message / audit`，事件自带的其它字段原样
/// 平铺在后面。刻意**不**输出 span 上下文：本服务的审计日志都是单点事件（谁、为什么、
/// 对哪个对象），把 span 树再序列化一遍只会让每行体积翻倍。
#[derive(Debug, Clone, Copy, Default)]
struct JsonEvent;

impl<S, N> FormatEvent<S, N> for JsonEvent
where
    S: Subscriber + for<'lookup> LookupSpan<'lookup>,
    N: for<'writer> FormatFields<'writer> + 'static,
{
    fn format_event(
        &self,
        _ctx: &FmtContext<'_, S, N>,
        mut writer: Writer<'_>,
        event: &Event<'_>,
    ) -> fmt::Result {
        let metadata = event.metadata();
        let mut fields = JsonFields::default();
        event.record(&mut fields);
        let (message, audit, extra) = fields.into_parts();

        let mut object = Map::new();
        object.insert("timestamp".to_owned(), Value::String(timestamp()));
        object.insert(
            "level".to_owned(),
            Value::String(metadata.level().to_string()),
        );
        object.insert(
            "target".to_owned(),
            Value::String(metadata.target().to_owned()),
        );
        object.insert("message".to_owned(), Value::String(message));
        // `audit` 恒存在：审计管道按 `audit == true` 过滤，不需要区分“字段缺失”与
        // “字段是 false”——那两种状态在采集端经常被混为一谈。
        object.insert("audit".to_owned(), Value::Bool(audit));
        for (name, value) in extra {
            // 事件字段与固定字段重名时加 `field.` 前缀：一条日志绝不能覆盖 `level`
            // 或 `timestamp`，否则采集端会把攻击者可控的字符串当成结构化元数据。
            let key = if object.contains_key(&name) {
                format!("field.{name}")
            } else {
                name
            };
            object.insert(key, value);
        }

        let line = serde_json::to_string(&Value::Object(object)).map_err(|_| fmt::Error)?;
        writeln!(writer, "{line}")
    }
}

/// 事件字段的收集器。
///
/// `message` 与 `audit` 单独取出来：前者要提升为顶层字段，后者要保证“缺省也要输出
/// `false`”。其余字段原样保留类型（字符串/数字/布尔），而不是统统转成字符串——
/// 把 `audit` 变成 `"true"` 正是采集端最容易踩的坑。
#[derive(Debug, Default)]
struct JsonFields {
    message: Option<String>,
    audit: Option<bool>,
    extra: Vec<(String, Value)>,
}

impl JsonFields {
    /// 拆成（消息、审计标记、其余字段）。
    fn into_parts(self) -> (String, bool, Vec<(String, Value)>) {
        (
            self.message.unwrap_or_default(),
            self.audit.unwrap_or(false),
            self.extra,
        )
    }

    fn push(&mut self, name: &str, value: Value) {
        match (name, &value) {
            ("message", Value::String(text)) => self.message = Some(text.clone()),
            ("audit", Value::Bool(flag)) => self.audit = Some(*flag),
            _ => self.extra.push((name.to_owned(), value)),
        }
    }
}

impl Visit for JsonFields {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.push(field.name(), Value::String(value.to_owned()));
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.push(field.name(), Value::Bool(value));
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.push(field.name(), Value::from(value));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.push(field.name(), Value::from(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        // NaN / Infinity 不是合法 JSON 数字：退回字符串，宁可类型不一致也不丢字段
        // （丢字段会让“这条日志为什么少了它”变成一个无法回答的问题）。
        let encoded =
            Number::from_f64(value).map_or_else(|| Value::String(value.to_string()), Value::Number);
        self.push(field.name(), encoded);
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        // `message` 也是通过 `record_debug` 送进来的（`fmt::Arguments` 的 Debug 与
        // Display 输出一致），因此这里必须走 `push` 才能把它提升为顶层 `message`。
        self.push(field.name(), Value::String(format!("{value:?}")));
    }
}

/// 当前时间的 RFC3339 文本（由 `tracing-subscriber` 自带的计时器渲染）。
///
/// 自己拿 `SystemTime` 而不是新增日期库：`tracing-subscriber` 已经实现了这个格式，
/// 而“为一行时间戳引入 `chrono` / `time`”与仓库“不新增第三方依赖”的约定冲突。
fn timestamp() -> String {
    let mut buffer = String::new();
    let mut writer = Writer::new(&mut buffer);
    // 计时失败（系统时间异常）不该让整条日志消失：时间留空，事件本身照常输出。
    if SystemTime.format_time(&mut writer).is_err() {
        return String::new();
    }
    buffer.trim_end().to_owned()
}
