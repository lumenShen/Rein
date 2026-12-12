//! `server-store` 子模块：internal

use crate::imports::*;

/// 校验迁移表：版本号必须从 1 连续递增。
///
/// 不连续意味着有迁移被误删或写错版本号，执行时会静默跳过一段 schema，
/// 必须在这里拒绝而不是“尽量执行”。
pub(crate) fn validate_migrations(migrations: &[Migration]) -> Result<(), StoreError> {
    for (index, migration) in migrations.iter().enumerate() {
        let expected = u32::try_from(index)
            .map_err(|_| StoreError::Corrupt("迁移数量超出 u32 可表示范围".to_owned()))?
            .saturating_add(1);
        if migration.version != expected {
            return Err(StoreError::Corrupt(format!(
                "迁移版本号必须从 1 连续递增：第 {index} 条应为版本 {expected}，实际为 {}",
                migration.version
            )));
        }
    }
    Ok(())
}

pub(crate) fn user_version(conn: &Connection) -> Result<u32, StoreError> {
    let raw: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| map_sqlite_error(&error))?;
    u32::try_from(raw).map_err(|_| StoreError::Corrupt(format!("PRAGMA user_version 非法: {raw}")))
}
