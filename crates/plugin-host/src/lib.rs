//! # Rein 插件宿主
//!
//! 负责插件清单登记、四态判定、Host API 静态目录与逐次授权检查。
//!
//! 边界（见规范 5.1、5.2）：
//! - 本 crate 不加载第三方原生库，也不执行插件代码；UI 模块由沙箱渲染层负责。
//! - 数据访问一律经 [`host_api::GrantTable::authorize`] 按 `(账号, 插件)` 检查，
//!   撤销立即生效，授权不跨账号继承。
//! - 账号、设备与资源归属由宿主绑定；插件传入的这些字段不可信。
//! - 插件包的路径规则、体积上限与内容哈希见 [`package`]：它只证明「清单与字节
//!   一致」，不证明「谁构建了这份包」。公钥签名与撤销列表尚未实现，不能用
//!   该模块冒充发布级信任。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod error;
pub mod host_api;
pub mod package;
pub mod registry;
pub mod signature;

pub use error::PluginError;
pub use host_api::{GrantTable, HOST_APIS, HostApi, HostApiCatalog, budget_for, check_payload};
pub use package::{
    DEFAULT_LIMITS, PackageFile, PackageLimits, PackageManifest, PackageViolation, sha256_hex,
    validate_manifest, verify_files,
};
pub use registry::{PluginRecord, PluginRegistry};
