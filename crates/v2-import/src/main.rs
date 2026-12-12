//! `v2-migrate`：把 Rein v2 的 SQLite 数据迁移进 v3 的库。
//!
//! ```text
//! v2-migrate --v2 <v2.db> --v3 <v3.db> --account <acc_...> [--offset-minutes 480] [--dry-run] [--report-json]
//! ```
//!
//! 两段式，与库里的两个函数一一对应：
//!
//! 1. [`plan_import`] **只读** v2 库（`SQLITE_OPEN_READ_ONLY`），产出 [`ImportPlan`] 与
//!    [`ImportReport`]；
//! 2. [`apply_plan`] 打开/创建 v3 库，按计划写事件，产出 [`ApplyReport`]。
//!
//! ## 退出码
//!
//! | 码 | 含义 | 用户该做什么 |
//! |---|---|---|
//! | `0` | 成功（包括“全部已存在、本次什么也没写”） | 无 |
//! | `2` | `--v2` 指向的不是 v2 的库 | 换一个库文件：最常见的错误是选了 v3 的库 |
//! | `1` | 其它错误（路径、账号、存储故障、某条数据坏掉） | 看 stderr 的具体原因 |
//!
//! ## 为什么没有 `--force` / `--overwrite`
//!
//! 幂等性靠判重（`source_entity_id` / `conversation_id` / 会话内 `seq`），不是靠“先清空
//! 再写”。一个能跳过判重的开关等于把“重复导入产生重复数据”变成一个可选项，而重复的
//! 消息在事件溯源里是无法事后区分的（两条事件都是合法事实）。需要重来时删掉 v3 库重跑，
//! 那是一次显式的、用户自己做的决定。
//!
//! ## `--report-json`
//!
//! stdout 只放一份 JSON（`{"dry_run": bool, "import": {...}, "apply": {...}}`），人类可读
//! 的信息全部改走 stderr。这样 `v2-migrate ... --report-json | jq .apply` 不会被日志污染。

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use rein_domain::ids::AccountId;
use rein_server_store::{ServerStore, StoreError};
use rein_v2_import::{
    ApplyError, ApplyOptions, ApplyReport, ImportError, ImportOptions, ImportReport, apply_plan,
    plan_import,
};
use serde::Serialize;
use thiserror::Error;

/// 命令行错误。分类标准是**退出码与用户能做什么**（见模块文档）。
#[derive(Debug, Error)]
enum CliError {
    /// 参数不合法：打印用法提示，退出码 1（不是“选错库”，不该是 2）。
    #[error("{0}\n\n用 `v2-migrate --help` 查看用法。")]
    Usage(String),

    /// 规划阶段失败。只有 [`ImportError::Schema`] 会映射成退出码 2。
    #[error(transparent)]
    Import(#[from] ImportError),

    /// v3 库打不开、迁移（建表/升级）失败。
    #[error("v3 库不可用：{0}")]
    Store(#[from] StoreError),

    /// 写入阶段失败：错误里已带“已写入 N 条，可重跑”。
    #[error(transparent)]
    Apply(#[from] ApplyError),

    /// 创建目录 / 写 stdout / stderr 失败。
    #[error("I/O 失败：{0}")]
    Io(#[from] std::io::Error),

    /// 报告无法序列化（结构固定，正常不会发生）。
    #[error("报告无法序列化为 JSON：{0}")]
    Json(#[from] serde_json::Error),
}

impl CliError {
    /// 进程退出码。
    const fn exit_code(&self) -> u8 {
        match self {
            // 选错库是用户最常见的错误（顺手选了 v3 的库或别的 SQLite 文件），
            // 单独给一个码，脚本才能据此提示“请重新选择 v2 库”。
            Self::Import(ImportError::Schema(_)) => 2,
            _ => 1,
        }
    }
}

/// 解析后的命令行。
#[derive(Debug)]
struct Args {
    v2: PathBuf,
    v3: PathBuf,
    account: AccountId,
    offset_minutes: i32,
    dry_run: bool,
    report_json: bool,
    /// 内嵌图片的解码输出目录（`--attachments-dir`）。缺省不导出图片。
    attachments_dir: Option<PathBuf>,
}

/// 解析结果：要么是“请打印帮助”，要么是可以执行的参数。
enum Parsed {
    Help,
    Run(Box<Args>),
}

fn main() -> ExitCode {
    match run(std::env::args_os().skip(1).collect()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            // 错误永远走 stderr：`--report-json` 时 stdout 必须只有 JSON。
            eprintln!("v2-migrate: {error}");
            ExitCode::from(error.exit_code())
        }
    }
}

/// 真正的入口。返回 `Err` 时由 [`main`] 负责退出码。
fn run(arguments: Vec<OsString>) -> Result<(), CliError> {
    let args = match parse_args(arguments)? {
        Parsed::Help => {
            write_help(&mut std::io::stdout().lock())?;
            return Ok(());
        }
        Parsed::Run(args) => *args,
    };

    // 规划：只读 v2。先做这一步，`--v2` 选错库时**不会**碰 v3——否则用户会在一个
    // 本该只读的失败路径上发现 v3 文件已经被建出来了。
    let import_options = ImportOptions {
        utc_offset_minutes: args.offset_minutes,
        account_id: args.account,
        dry_run: args.dry_run,
    };
    let plan = plan_import(&args.v2, &import_options)?;

    // 写入：打开/创建 v3 并应用计划。
    let mut store = open_v3(&args.v3, args.dry_run)?;
    let apply_options = ApplyOptions {
        account_id: args.account,
        dry_run: args.dry_run,
        attachments_dir: args.attachments_dir.clone(),
    };
    let apply_report = apply_plan(&mut store, &plan, &apply_options)?;

    // 输出。`--report-json`：stdout 只放 JSON，人类可读信息改到 stderr。
    if args.report_json {
        let mut stderr = std::io::stderr().lock();
        write_human(&mut stderr, &args, &plan.report, &apply_report)?;
        let document = ReportJson {
            dry_run: args.dry_run,
            import: &plan.report,
            apply: &apply_report,
        };
        let mut stdout = std::io::stdout().lock();
        writeln!(stdout, "{}", serde_json::to_string_pretty(&document)?)?;
        stdout.flush()?;
    } else {
        let mut stdout = std::io::stdout().lock();
        write_human(&mut stdout, &args, &plan.report, &apply_report)?;
        stdout.flush()?;
    }
    Ok(())
}

/// 打开（必要时创建）v3 库并跑完 schema 迁移。
///
/// `ServerStore::open` 刻意**不**创建父目录：库被建到意外路径（工作目录拼错）时，
/// 进程会“成功启动”并把数据写进一个马上被清掉的临时目录。但这里的路径是用户在命令行
/// 上显式给的，帮他建出父目录比让他对着一句“父目录不存在”猜要好。迁移本身幂等
/// （`migrate` 重复调用不会重复建表），所以对已经存在的 v3 库也安全。
///
/// `dry_run` 时**不写任何东西**，连库文件都不建：
///
/// - v3 还不存在：用一个内存库代表“空库”，报告里的“将要写”就是全量；
/// - v3 存在但 `user_version = 0`（还没迁移过）：同样当空库算，不顺手把它升级了；
/// - v3 已经是迁移过的库：直接读它的现状（不调用 `migrate`，那会写 schema）。
fn open_v3(path: &Path, dry_run: bool) -> Result<ServerStore, CliError> {
    if dry_run {
        if !path.exists() {
            return empty_store();
        }
        let store = ServerStore::open(path)?;
        return if store.schema_version()? == 0 {
            empty_store()
        } else {
            Ok(store)
        };
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
        && !parent.is_dir()
    {
        std::fs::create_dir_all(parent)?;
    }
    let store = ServerStore::open(path)?;
    // 新库要建表，旧库要升级到最新 schema（含投影回填）。
    store.migrate()?;
    Ok(store)
}

/// 一个只在内存里的空 v3 库（dry-run 用）。
fn empty_store() -> Result<ServerStore, CliError> {
    let store = ServerStore::open_in_memory()?;
    store.migrate()?;
    Ok(store)
}

/// `--report-json` 的文档形状。
#[derive(Debug, Serialize)]
struct ReportJson<'a> {
    /// 本次是否只算不写。为真时 `apply` 里的数字是“将要写”。
    dry_run: bool,
    /// 规划阶段的报告（v2 里有什么、哪些语义损失是有意的）。
    import: &'a ImportReport,
    /// 写入阶段的报告（写了多少、因为已存在跳过了多少）。
    apply: &'a ApplyReport,
}

/// 人类可读的两份报告。
fn write_human(
    writer: &mut dyn Write,
    args: &Args,
    import: &ImportReport,
    apply: &ApplyReport,
) -> Result<(), std::io::Error> {
    writeln!(writer, "== v2 → v3 迁移 ==")?;
    writeln!(writer, "v2 库（只读）：{}", args.v2.display())?;
    writeln!(writer, "v3 库：{}", args.v3.display())?;
    writeln!(writer, "账号：{}", args.account)?;
    writeln!(writer)?;
    writeln!(writer, "{import}")?;
    writeln!(writer)?;
    writeln!(writer, "{apply}")?;
    writeln!(writer)?;
    if args.dry_run {
        writeln!(
            writer,
            "dry-run：以上“写入”是“将要写入”，v3 库没有被改动。去掉 --dry-run 再运行即可落库。"
        )?;
    } else if apply.wrote_anything() {
        writeln!(
            writer,
            "迁移完成。重复运行不会产生重复数据：已存在的条目与消息会被跳过。"
        )?;
    } else {
        writeln!(
            writer,
            "本次没有写入任何东西：v3 里已经存在同样的条目与消息（幂等，未产生重复）。"
        )?;
    }
    Ok(())
}

/// 帮助文本。
fn write_help(writer: &mut dyn Write) -> Result<(), std::io::Error> {
    write!(
        writer,
        "\
v2-migrate — 把 Rein v2（Vue 3 + Tauri）的数据迁移进 v3 库

用法：
  v2-migrate --v2 <v2.db> --v3 <v3.db> --account <acc_...> [选项]

必填：
  --v2 <path>              v2 的 SQLite 库（只读打开，绝不写它）
  --v3 <path>              v3 的库；不存在则创建（父目录不存在时自动创建）
  --account <acc_...>      目标账号（迁移出来的条目都归它）

选项：
  --offset-minutes <i32>   解释 v2 本地墙钟时间用的 UTC 偏移，默认 0；东八区传 480
  --dry-run                只统计将要写什么，不写 v3（连库文件都不会创建）
  --report-json            stdout 只输出 JSON 报告，人类可读信息改到 stderr
  --attachments-dir <dir>  把 v2 聊天里的内嵌图片解码到这个目录
                           （不进 v3 的库：v3 消息模型只有文本。
                           跑完可以打开这个文件夹把图取走）
  -h, --help               显示本帮助

退出码：
  0  成功（包括“全部已存在、本次什么也没写”）
  2  --v2 指向的不是 v2 的库（最常见的错误：选成了 v3 的库）
  1  其它错误

幂等：
  同一份 v2 库可以重复运行：日程按 source_entity_id、会话按 conversation_id、
  消息按会话内 seq 判重，已经迁过的条目与消息会被跳过，不产生重复数据。
  刻意没有 --force / --overwrite：能跳过判重的开关会让“重复导入”变成可选项。
"
    )
}

/// 解析命令行。
///
/// 只支持 `--flag value` 与 `-h` / `--help`：迁移命令的参数很少，引号与等号式的写法
/// （`--v2=path`）对 Windows 路径只增加歧义（路径本身可能带 `=`），不值得支持。
fn parse_args(arguments: Vec<OsString>) -> Result<Parsed, CliError> {
    let mut v2: Option<PathBuf> = None;
    let mut v3: Option<PathBuf> = None;
    let mut account: Option<AccountId> = None;
    let mut offset_minutes: Option<i32> = None;
    let mut dry_run = false;
    let mut report_json = false;
    let mut attachments_dir: Option<PathBuf> = None;

    let mut iter = arguments.into_iter();
    while let Some(raw) = iter.next() {
        let flag = raw.to_string_lossy().into_owned();
        match flag.as_str() {
            "-h" | "--help" => return Ok(Parsed::Help),
            "--dry-run" => dry_run = true,
            "--report-json" => report_json = true,
            "--attachments-dir" => {
                let value = next_value(&mut iter, &flag)?;
                set_once(
                    &mut attachments_dir,
                    PathBuf::from(&value),
                    "--attachments-dir",
                )?;
            }
            "--v2" => {
                let value = next_value(&mut iter, &flag)?;
                set_once(&mut v2, PathBuf::from(&value), "--v2")?;
            }
            "--v3" => {
                let value = next_value(&mut iter, &flag)?;
                set_once(&mut v3, PathBuf::from(&value), "--v3")?;
            }
            "--account" => {
                let value = next_value(&mut iter, &flag)?;
                let text = value.to_string_lossy();
                let parsed = AccountId::parse(&text).map_err(|error| {
                    CliError::Usage(format!("--account 不是合法的账号 ID：{error}"))
                })?;
                set_once(&mut account, parsed, "--account")?;
            }
            "--offset-minutes" => {
                let value = next_value(&mut iter, &flag)?;
                let text = value.to_string_lossy();
                let parsed = text.parse::<i32>().map_err(|error| {
                    CliError::Usage(format!(
                        "--offset-minutes 必须是整数（分钟，可为负）：{error}"
                    ))
                })?;
                // ±14 小时覆盖了现实中的全部时区；更大的值几乎一定是笔误
                // （例如把“分钟”写成了秒），让日期整体平移几天属于静默的错误数据。
                if !(-14 * 60..=14 * 60).contains(&parsed) {
                    return Err(CliError::Usage(format!(
                        "--offset-minutes 必须在 -840..=840 之间，实际 {parsed}"
                    )));
                }
                set_once(&mut offset_minutes, parsed, "--offset-minutes")?;
            }
            other => {
                return Err(CliError::Usage(format!(
                    "未知选项 `{other}`（没有 --force / --overwrite：迁移靠判重保证幂等）"
                )));
            }
        }
    }

    let v2 = required(v2, "--v2")?;
    let v3 = required(v3, "--v3")?;
    let account = required(account, "--account")?;
    if same_file(&v2, &v3) {
        return Err(CliError::Usage(
            "--v2 与 --v3 指向同一个文件：迁移不能写自己的输入".to_owned(),
        ));
    }

    Ok(Parsed::Run(Box::new(Args {
        v2,
        v3,
        account,
        offset_minutes: offset_minutes.unwrap_or(0),
        dry_run,
        report_json,
        attachments_dir,
    })))
}

/// 拒绝同一个选项出现两次：`--v3 a --v3 b` 里静默取后者会让用户以为写进了前者。
fn set_once<T>(slot: &mut Option<T>, value: T, flag: &str) -> Result<(), CliError> {
    if slot.is_some() {
        return Err(CliError::Usage(format!("选项 {flag} 重复出现")));
    }
    *slot = Some(value);
    Ok(())
}

/// 取一个选项的取值。
fn next_value(iter: &mut impl Iterator<Item = OsString>, flag: &str) -> Result<OsString, CliError> {
    iter.next()
        .ok_or_else(|| CliError::Usage(format!("选项 {flag} 缺少取值")))
}

/// 缺少必填参数。
fn required<T>(slot: Option<T>, flag: &str) -> Result<T, CliError> {
    slot.ok_or_else(|| CliError::Usage(format!("缺少必填参数 {flag}")))
}

/// 两个路径是否指向同一个文件。
///
/// 用 `canonicalize` 比较（解析 `..`、符号链接与 Windows 的短路径）；两边都必须能解析。
/// 目标文件还不存在时无法 canonicalize，退回字面比较——这也是最常见的情况（新建 v3 库），
/// 而字面相同就已经足够危险了。
fn same_file(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}
