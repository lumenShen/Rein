//! `server-store` 子模块：store

use crate::imports::*;

/// 服务端持久化后端。
pub struct ServerStore {
    pub(crate) conn: Mutex<Connection>,
    /// 数据库文件路径；内存库为 `None`（仅测试与一次性开发使用）。
    pub(crate) path: Option<PathBuf>,
    /// 最近一次迁移回填的统计（`v3` 首次生效时写入）。
    ///
    /// 单独留一份而不是只写日志：升级后「回填跳过了多少坏载荷」是运维需要确认的事实，
    /// 而日志是否保留取决于部署方的日志策略。它只描述**本进程**执行的迁移。
    pub(crate) last_backfill: Mutex<Option<BackfillReport>>,
}

impl fmt::Debug for ServerStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // 不打印连接：`rusqlite::Connection` 没有 `Debug`，路径已经足够定位是哪个库。
        f.debug_struct("ServerStore")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}
