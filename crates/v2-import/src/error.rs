//! 迁移工具的错误类型。
//!
//! 三类错误的区分标准是**用户能做什么**：
//!
//! - [`ImportError::Open`]：文件层面（不存在 / 不是文件 / 被占用）→ 用户改路径或关掉旧版应用；
//! - [`ImportError::Schema`]：结构层面（缺表缺列）→ 用户选错了库文件。因此消息必须写出
//!   **具体缺了哪张表**：用户最常见的错误就是顺手选了 v3 的库或别的 SQLite 文件；
//! - [`ImportError::Decode`]：某一行坏掉 → 用户需要知道是哪张表的哪一行，才能判断是否放弃
//!   这一行继续迁移。

use thiserror::Error;

/// v2 → v3 迁移的失败原因。
#[derive(Debug, Error)]
pub enum ImportError {
    /// 打不开 v2 数据库文件。
    #[error("无法打开 v2 数据库：{0}")]
    Open(#[source] std::io::Error),

    /// 库结构不是 v2 的样子：缺表或缺列。
    ///
    /// 消息里写明缺的表名 / 列名——用户拿到的常常不是 v2 的库（可能是 v3 的、或是别的
    /// SQLite 文件），只说“schema 不匹配”帮不上忙。
    #[error("这不是 Rein v2 的数据库：{0}")]
    Schema(String),

    /// 某一行的取值无法解释（例如本该是时间戳的列存了 BLOB）。
    ///
    /// `row` 是该表里能定位到这一行的数值：`todos` / `ai_chats` / `pomodoro_sessions`
    /// 用主键 id，`ai_chat_messages` 用会话内 `seq`；`-1` 表示行号未知（读到一半 SQL 层失败）。
    #[error("读取 v2 表 {table} 失败（row={row}）：{detail}")]
    Decode {
        table: String,
        row: i64,
        detail: String,
    },
}

impl ImportError {
    /// 构造一条 `Decode` 错误，避免每处都写三遍字段名。
    pub(crate) fn decode(table: &str, row: i64, detail: impl Into<String>) -> Self {
        Self::Decode {
            table: table.to_owned(),
            row,
            detail: detail.into(),
        }
    }

    /// 构造一条 `Schema` 错误。
    pub(crate) fn schema(detail: impl Into<String>) -> Self {
        Self::Schema(detail.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_message_carries_the_table_name() {
        let error = ImportError::schema("缺少表 `todos`");
        assert!(error.to_string().contains("todos"));
    }

    #[test]
    fn decode_message_carries_table_and_row() {
        let error = ImportError::decode("ai_chat_messages", 7, "role 是 BLOB");
        let text = error.to_string();
        assert!(text.contains("ai_chat_messages"), "{text}");
        assert!(text.contains("row=7"), "{text}");
    }
}
