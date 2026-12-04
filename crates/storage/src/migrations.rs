//! 迁移描述与版本校验。
//!
//! 迁移只向前（见规范 2.4）：回滚应用包不等于回滚数据库，因此这里不提供 down 迁移。
//! 每个后端把自己的迁移列表交给 [`validate_migrations`] 校验后再执行，
//! 保证版本号从 1 连续递增、没有重复或跳号，避免“某台设备少执行一条迁移”长期潜伏。

use crate::error::StorageError;

/// 一条不可变的数据库迁移。
///
/// `sql` 必须是可重复执行的建表/加索引语句集合；执行器负责把“执行 SQL + 写版本号”
/// 放进同一事务，因此这里不包含 `BEGIN`/`COMMIT`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    /// 从 1 开始的连续版本号，同时写入数据库的 `user_version`。
    pub version: u32,
    /// 可读名称，用于日志与故障定位。
    pub name: &'static str,
    /// 在事务内执行的 SQL 脚本。
    pub sql: &'static str,
}

/// 校验迁移列表版本号从 1 连续递增。
///
/// 空列表视为合法（尚未定义任何 schema）；其余情况必须严格等于 `1..=len`。
/// 只校验版本连续性：SQL 内容属于各后端的迁移编写责任，由执行器在事务中负责失败回滚。
pub fn validate_migrations(migrations: &[Migration]) -> Result<(), StorageError> {
    for (index, migration) in migrations.iter().enumerate() {
        let expected = u32::try_from(index)
            .map_err(|_| StorageError::Corrupt("迁移数量超出 u32 可表示范围".to_owned()))?;
        let expected = expected.saturating_add(1);
        if migration.version != expected {
            return Err(StorageError::Corrupt(format!(
                "迁移版本号必须从 1 连续递增：第 {index} 条应为版本 {expected}，实际为 {}",
                migration.version
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn migration(version: u32) -> Migration {
        Migration {
            version,
            name: "test",
            sql: "SELECT 1;",
        }
    }

    #[test]
    fn accepts_contiguous_versions_from_one() {
        assert!(validate_migrations(&[]).is_ok());
        assert!(validate_migrations(&[migration(1)]).is_ok());
        assert!(validate_migrations(&[migration(1), migration(2), migration(3)]).is_ok());
    }

    #[test]
    fn rejects_gaps_duplicates_and_wrong_start() {
        assert!(matches!(
            validate_migrations(&[migration(2)]),
            Err(StorageError::Corrupt(_))
        ));
        assert!(matches!(
            validate_migrations(&[migration(1), migration(3)]),
            Err(StorageError::Corrupt(_))
        ));
        assert!(matches!(
            validate_migrations(&[migration(1), migration(1)]),
            Err(StorageError::Corrupt(_))
        ));
        assert!(matches!(
            validate_migrations(&[migration(0), migration(1)]),
            Err(StorageError::Corrupt(_))
        ));
    }
}
