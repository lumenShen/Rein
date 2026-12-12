//! # 插件包完整性与路径校验
//!
//! 本模块回答两个彼此独立的问题：
//!
//! 1. 清单自身是否形状合法、自洽（[`validate_manifest`]）——不需要包字节；
//! 2. 手上这片字节是否与清单声明**逐字节一致**（[`verify_files`]）。
//!
//! 两者都返回**全部**违规而不是遇到第一个就停下：打包工具需要一次列出所有问题，
//! 否则每修一处还要重跑一遍，实际使用中会被绕开。
//!
//! ## 必须先说清楚：这不是签名
//!
//! 本模块用 SHA-256 只做**一致性**校验。SHA-256 是对称的，任何人只要改了字节就能
//! 顺手把清单里的哈希改成新值；因此它只能证明「清单与字节一致」，**不能**证明
//! 「这份包是谁构建的」。换句话说：
//!
//! - 能挡住：传输/落盘过程中的损坏、局部篡改（字节被改而清单未同步改）、路径穿越、
//!   压缩炸弹式的体积与文件数爆炸、清单内部不一致（`total_bytes` 与 `files` 打架）。
//! - 挡不住：恶意发布者伪造一整套「自洽的清单 + 符合清单的字节」。他能做到，因为
//!   这里没有秘密，也没有可信的第三方身份。
//!
//! 真正的发布级信任需要**公钥签名**（例如 Ed25519：私钥在发布方，公钥随宿主内置
//! 或随信任链下发）以及**撤销列表**（包被攻破后让旧版本失效）。这两者当前**未实现**，
//! 也**不能**用本模块冒充：把 SHA-256 改叫「签名」只会让审核与用户误判风险等级。
//! 等签名落地时，`PackageManifest` 应当多出一个由宿主用内置公钥验证的签名字段，
//! 而 [`validate_manifest`] 仍然只负责形状与自洽，不承担身份证明。
//!
//! ## 路径规则为什么这么严
//!
//! 插件包最终要解压到某台设备的目录里。路径来自包本身，属于不可信输入；一旦放进
//! 「拼出目标路径再写盘」的代码，`../` 就是任意文件写入。所以这里的规则是闭集，
//! 不做「尽量」判断：
//!
//! - 绝对路径（`/x`、`\x`、`C:/x`、`\\server\share`、`//server/share`）全部拒绝：
//!   `root.join(path)` 遇到绝对路径会直接丢弃 `root`，写出包目录。
//! - 任何 `..` 段都拒绝（`../a`、`a/../b`、`a/..`）：即使规范化后仍落在包内，也
//!   意味着「清单里的路径」与「实际写入的路径」不是同一个字符串，白名单、去重与
//!   卸载时的删除逻辑都会对不上。
//! - 反斜杠一律拒绝，只接受 `/`：Windows 上 `a\b` 与 `a/b` 指向同一文件却是两个
//!   字符串。允许两种拼法，就等于允许同一份包在不同环节被当成不同路径，去重与
//!   路径白名单可被绕过；统一分隔符还让唯一一份清单在 Windows/macOS/Linux 上
//!   语义一致。
//! - Windows 保留设备名（`CON`、`NUL`、`COM1`…，含 `con.txt` 这种带扩展名形式）
//!   拒绝：这些名字在 Windows 上被映射到设备而不是文件，写入会失败或产生
//!   意料之外的设备交互；带扩展名的形式同样被系统识别，所以必须按「首个 `.`
//!   之前的部分」判断。段尾的 `.` 与空格也拒绝，因为 Windows 会静默截断，
//!   `con ` 与 `con` 会变成同一个东西。
//! - 空段、`.` 段、控制字符与 `: * ? " < > |` 拒绝：它们在 Windows 上非法或会被
//!   静默改写，导致「校验时的路径」与「落盘后的路径」不一致。
//!
//! 长度、深度、文件数与体积上限见 [`PackageLimits`]：这些是防「压缩炸弹式」包
//! 的硬边界，必须在解压/哈希之前就生效，否则攻击者可以先用一个巨大的包把内存
//! 或磁盘吃光。

use std::collections::{BTreeMap, BTreeSet};

use rein_domain::ids::PluginId;
use rein_domain::version::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 包清单中的一个文件条目。
///
/// `path` 是**相对包内根目录**的路径，固定用 `/` 分隔，规则见模块文档；
/// `sha256` 是 64 位小写十六进制；`size` 是字节数。三者必须互相吻合，
/// 任何一项对不上都会在 [`validate_manifest`]/[`verify_files`] 中报出。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageFile {
    /// 相对路径，`/` 分隔，不含 `..`、不绝对、不以 `/` 结尾。
    pub path: String,
    /// 内容 SHA-256，小写十六进制 64 位。
    pub sha256: String,
    /// 内容字节数。
    pub size: u64,
}

/// 插件包清单。
///
/// 它描述「这个包应该由哪些文件、各是什么内容组成」，是校验的唯一依据。
/// 注意：清单本身不可信，一切字段都要先过 [`validate_manifest`]。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageManifest {
    /// 插件身份，必须能被 [`PluginId::parse`] 接受（与领域层同一套规则）。
    pub plugin_id: String,
    /// 包版本，语义与 `rein_domain::version::Version` 一致（`主.次.修订`）。
    pub version: String,
    /// 入口文件路径，必须出现在 `files` 中。
    pub entry: String,
    /// 全部文件条目。
    pub files: Vec<PackageFile>,
    /// 全部文件字节数之和，必须等于 `files` 中 `size` 的总和。
    pub total_bytes: u64,
}

/// 包校验的硬上限。
///
/// 默认值见 [`DEFAULT_LIMITS`]：[`PackageLimits::default`] 与之一致，调用方可以
/// 只改一两个字段：
///
/// ```text
/// let limits = PackageLimits { max_file_bytes: 1024, ..PackageLimits::default() };
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PackageLimits {
    /// 文件条目数量上限。
    pub max_files: usize,
    /// 单文件字节上限。
    pub max_file_bytes: u64,
    /// 整包字节上限。
    pub max_total_bytes: u64,
    /// 单个相对路径的字节长度上限。
    pub max_path_len: usize,
    /// 路径段数上限。
    pub max_path_depth: usize,
}

/// 默认上限：2048 个文件、单文件 8 MiB、整包 64 MiB、路径 256 字节、16 层。
///
/// 取值覆盖正常的前端产物（入口 + 若干资源块），同时把「一个包塞进整个
/// node_modules 或上万个文件」的包挡在哈希与解压之前。
pub const DEFAULT_LIMITS: PackageLimits = PackageLimits {
    max_files: 2_048,
    max_file_bytes: 8 * 1024 * 1024,
    max_total_bytes: 64 * 1024 * 1024,
    max_path_len: 256,
    max_path_depth: 16,
};

impl Default for PackageLimits {
    fn default() -> Self {
        DEFAULT_LIMITS
    }
}

/// 一条包违规。
///
/// 违规是「问题清单」而不是错误链：校验会尽量把所有问题一起报出来，
/// 便于打包工具一次修复。文本面向开发者与打包工具，用户可见文案由上层决定。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PackageViolation {
    /// 文件条目数量超过 [`PackageLimits::max_files`]。
    #[error("文件数量超限: count={count} limit={limit}")]
    TooManyFiles { count: usize, limit: usize },

    /// 单个文件超过 [`PackageLimits::max_file_bytes`]。
    #[error("单文件超限: path={path} size={size} limit={limit}")]
    FileTooLarge { path: String, size: u64, limit: u64 },

    /// 整包声明体积超过 [`PackageLimits::max_total_bytes`]。
    #[error("整包超限: total={total} limit={limit}")]
    PackageTooLarge { total: u64, limit: u64 },

    /// 路径长度超过 [`PackageLimits::max_path_len`]。
    #[error("路径过长: path={path} len={len} limit={limit}")]
    PathTooLong {
        path: String,
        len: usize,
        limit: usize,
    },

    /// 路径段数超过 [`PackageLimits::max_path_depth`]。
    #[error("路径过深: path={path} depth={depth} limit={limit}")]
    PathTooDeep {
        path: String,
        depth: usize,
        limit: usize,
    },

    /// 路径是绝对路径（含盘符、UNC、根斜杠开头）。
    #[error("路径为绝对路径: {path}")]
    AbsolutePath { path: String },

    /// 路径含 `..` 段。
    #[error("路径含穿越段 '..': {path}")]
    PathTraversal { path: String },

    /// 同一路径在清单中出现多次。
    #[error("路径重复: {path}")]
    DuplicatePath { path: String },

    /// 路径违反形状规则，`reason` 指出具体是哪一条。
    #[error("路径非法: path={path} reason={reason}")]
    InvalidPath { path: String, reason: &'static str },

    /// 实际字节的 SHA-256 与清单不一致（字节被改，或清单被改）。
    #[error("哈希不匹配: {path}")]
    HashMismatch { path: String },

    /// 实际字节数与清单声明不一致。
    #[error("大小不匹配: path={path} declared={declared} actual={actual}")]
    SizeMismatch {
        path: String,
        declared: u64,
        actual: u64,
    },

    /// 清单声明了该文件，但包里没有。
    #[error("缺少文件: {path}")]
    MissingFile { path: String },

    /// 包里有清单没声明的文件。
    #[error("多余文件: {path}")]
    UnexpectedFile { path: String },

    /// 入口文件不在 `files` 中，包无法装载。
    #[error("入口文件不在清单中: {entry}")]
    EntryNotFound { entry: String },

    /// 清单声明的总体积与各文件 `size` 之和不一致。
    #[error("总体积不一致: declared={declared} actual={actual}")]
    TotalMismatch { declared: u64, actual: u64 },

    /// 兜底违规：清单字段不满足格式约束（`plugin_id` 无法解析、`version` 不是
    /// `主.次.修订`），`reason` 给出可直接定位的原因。
    ///
    /// 之所以没有为每个字段单独开一种变体，是因为这些失败只影响「清单是否
    /// 可被信任」，处理方式一致：整包拒绝并回传原因。
    #[error("清单字段非法: {reason}")]
    LimitExceeded { reason: &'static str },
}

/// 计算单文件内容的 SHA-256，返回 64 位小写十六进制。
///
/// 打包侧与校验侧共用这一个实现，避免两边对「哈希怎么算、怎么编码」产生分歧。
#[must_use]
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    // 手写十六进制而不是依赖 `LowerHex` 实现：编码格式属于**清单契约**，
    // 由本模块自己保证稳定（64 位小写），不随依赖版本变化。
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut hex = String::with_capacity(64);
    for byte in digest.iter() {
        let byte = *byte;
        hex.push(char::from(HEX[usize::from(byte >> 4)]));
        hex.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    hex
}

/// 只校验清单自身的形状与一致性（不需要包字节）。
///
/// 覆盖：身份字段可解析、文件数与各类体积上限、每条路径的规则、路径不重复、
/// `total_bytes` 与 `files` 自洽、`entry` 存在。
///
/// 返回的违规顺序是确定的（先清单级，再按 `files` 顺序逐条），便于测试与
/// 打包工具输出稳定的报告。空列表表示清单可用，但不代表字节可信——
/// 字节一致性必须再调用 [`verify_files`]。
#[must_use]
pub fn validate_manifest(
    manifest: &PackageManifest,
    limits: &PackageLimits,
) -> Vec<PackageViolation> {
    let mut violations = Vec::new();

    // 身份字段：领域层是唯一权威，这里只借用它的规则，避免两套「合法 ID」定义。
    if PluginId::parse(manifest.plugin_id.as_str()).is_err() {
        violations.push(PackageViolation::LimitExceeded {
            reason: "plugin_id 不是合法的插件标识（见 PluginId::parse）",
        });
    }
    if Version::parse(&manifest.version).is_err() {
        violations.push(PackageViolation::LimitExceeded {
            reason: "version 必须是 主.次.修订 形式的数字版本",
        });
    }

    if manifest.files.len() > limits.max_files {
        violations.push(PackageViolation::TooManyFiles {
            count: manifest.files.len(),
            limit: limits.max_files,
        });
    }

    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut declared_total: u64 = 0;
    for file in &manifest.files {
        // 用饱和加法：清单是外部输入，`size` 之和可以在 u64 上溢出，
        // 溢出回绕会让「超限」与「体积一致」两项检查同时失效。
        declared_total = declared_total.saturating_add(file.size);

        if file.size > limits.max_file_bytes {
            violations.push(PackageViolation::FileTooLarge {
                path: file.path.clone(),
                size: file.size,
                limit: limits.max_file_bytes,
            });
        }
        violations.extend(check_path(&file.path, limits));
        // 去重按大小写敏感比较：清单里的路径与哈希一一对应，把 `A.js` 与 `a.js`
        // 合并会让两个不同内容的条目争抢同一个落盘位置。
        if !seen.insert(file.path.as_str()) {
            violations.push(PackageViolation::DuplicatePath {
                path: file.path.clone(),
            });
        }
    }

    if declared_total > limits.max_total_bytes {
        violations.push(PackageViolation::PackageTooLarge {
            total: declared_total,
            limit: limits.max_total_bytes,
        });
    }
    if manifest.total_bytes != declared_total {
        violations.push(PackageViolation::TotalMismatch {
            declared: manifest.total_bytes,
            actual: declared_total,
        });
    }
    if !manifest
        .files
        .iter()
        .any(|file| file.path == manifest.entry)
    {
        violations.push(PackageViolation::EntryNotFound {
            entry: manifest.entry.clone(),
        });
    }

    violations
}

/// 校验一片实际文件字节与清单一致，返回**全部**违规。
///
/// `files` 是「路径 → 字节」列表；路径按字符串精确匹配（大小写敏感），
/// 不做任何规范化，因此调用方必须先通过 [`validate_manifest`] 确认路径规则，
/// 否则 `a\b` 与 `a/b` 这类别名会在这里对不上而报成「缺失 + 多余」。
///
/// 检查项：清单声明但缺失（[`PackageViolation::MissingFile`]）、字节数不符
/// （[`PackageViolation::SizeMismatch`]）、哈希不符
/// （[`PackageViolation::HashMismatch`]）、包里多余
/// （[`PackageViolation::UnexpectedFile`]）。
///
/// 体积上限不在这里检查：`limits` 属于清单层，且校验方通常已经拿到内存中的
/// 字节，限制它也就失去了防解压炸弹的意义（那一步必须在读盘/解压时做）。
#[must_use]
pub fn verify_files(manifest: &PackageManifest, files: &[(&str, &[u8])]) -> Vec<PackageViolation> {
    let mut violations = Vec::new();

    // 同一路径重复给出时保留最后一份：清单层的重复由 validate_manifest 负责，
    // 这里只做内容比对，不重复报同类问题。
    let provided: BTreeMap<&str, &[u8]> = files.iter().copied().collect();

    for declared in &manifest.files {
        let Some(bytes) = provided.get(declared.path.as_str()) else {
            violations.push(PackageViolation::MissingFile {
                path: declared.path.clone(),
            });
            continue;
        };
        let actual = bytes.len() as u64;
        // 大小与哈希都查：大小不符也继续算哈希，这样一次就能看出「只是截断」
        // 还是「内容被换」。
        if actual != declared.size {
            violations.push(PackageViolation::SizeMismatch {
                path: declared.path.clone(),
                declared: declared.size,
                actual,
            });
        }
        if sha256_hex(bytes) != declared.sha256 {
            violations.push(PackageViolation::HashMismatch {
                path: declared.path.clone(),
            });
        }
    }

    for (path, _) in files {
        if !manifest.files.iter().any(|file| file.path == *path) {
            violations.push(PackageViolation::UnexpectedFile {
                path: (*path).to_owned(),
            });
        }
    }

    violations
}

/// 校验单个相对路径，返回该路径上的**全部**问题。
///
/// 绝对路径直接返回：它是致命错误，继续做段级检查只会刷出噪音。
fn check_path(path: &str, limits: &PackageLimits) -> Vec<PackageViolation> {
    let mut violations = Vec::new();

    if is_absolute(path) {
        violations.push(PackageViolation::AbsolutePath {
            path: path.to_owned(),
        });
        return violations;
    }
    if path.is_empty() {
        violations.push(invalid(path, "路径为空"));
        return violations;
    }

    if path.len() > limits.max_path_len {
        violations.push(PackageViolation::PathTooLong {
            path: path.to_owned(),
            len: path.len(),
            limit: limits.max_path_len,
        });
    }
    // 反斜杠：Windows 上 `a\b` 与 `a/b` 指向同一文件却是两个字符串。
    // 允许两种拼法等于允许「校验用的路径」与「写盘用的路径」不一致，
    // 去重、白名单与卸载删除都可能被绕过，所以统一要求 `/`。
    if path.contains('\\') {
        violations.push(invalid(path, "路径必须使用 '/' 分隔，不得包含反斜杠"));
    }
    if path.chars().any(|c| c < '\u{20}') {
        violations.push(invalid(path, "路径包含控制字符"));
    }
    if path
        .chars()
        .any(|c| matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        violations.push(invalid(path, "路径包含 Windows 非法字符 : * ? \" < > |"));
    }

    let mut depth = 0_usize;
    let mut has_empty = false;
    let mut has_dot = false;
    let mut has_traversal = false;
    let mut has_reserved = false;
    let mut has_trailing = false;
    for segment in path.split('/') {
        if segment.is_empty() {
            has_empty = true;
            continue;
        }
        depth += 1;
        if segment == "." {
            has_dot = true;
        } else if segment == ".." {
            has_traversal = true;
        } else {
            // 保留名按「首个 `.` 之前的部分」判断：`con.txt` 在 Windows 上同样被
            // 当成设备 `CON`，只查完整段名会漏掉这种带扩展名的写法。
            if is_reserved_name(segment) {
                has_reserved = true;
            }
            // 段尾的 `.` 或空格会被 Windows 静默截断，`con ` 变成 `con`、
            // `a.` 变成 `a`，仍然构成别名，故一并拒绝。
            if segment.ends_with('.') || segment.ends_with(' ') {
                has_trailing = true;
            }
        }
    }

    if has_empty {
        violations.push(invalid(path, "路径含空段（首尾斜杠或连续斜杠）"));
    }
    if has_dot {
        violations.push(invalid(path, "路径含 '.' 段，必须是规范化路径"));
    }
    if has_traversal {
        violations.push(PackageViolation::PathTraversal {
            path: path.to_owned(),
        });
    }
    if has_reserved {
        violations.push(invalid(
            path,
            "路径含 Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）",
        ));
    }
    if has_trailing {
        violations.push(invalid(
            path,
            "路径段以 '.' 或空格结尾（Windows 会静默截断，形成别名）",
        ));
    }
    if depth > limits.max_path_depth {
        violations.push(PackageViolation::PathTooDeep {
            path: path.to_owned(),
            depth,
            limit: limits.max_path_depth,
        });
    }

    violations
}

fn invalid(path: &str, reason: &'static str) -> PackageViolation {
    PackageViolation::InvalidPath {
        path: path.to_owned(),
        reason,
    }
}

/// 是否绝对路径：`/x`、`\x`、`C:/x`、`c:x`、`\\server\share`、`//server/share`。
///
/// 盘符判断不看后面是否跟 `/`：`C:x` 是「当前盘上的相对路径」，在包场景里同样
/// 会跳出包目录，必须一起拒绝。
fn is_absolute(path: &str) -> bool {
    if path.starts_with('/') || path.starts_with('\\') {
        return true;
    }
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// 是否是 Windows 保留设备名（大小写不敏感，含带扩展名与段尾空格的形式）。
fn is_reserved_name(segment: &str) -> bool {
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    // `split` 至少产出一个元素，`unwrap_or` 只是避免在非测试代码里出现 `unwrap`。
    let base = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches(' ');
    RESERVED.iter().any(|name| base.eq_ignore_ascii_case(name))
}
