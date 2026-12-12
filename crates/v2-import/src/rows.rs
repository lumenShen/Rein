//! 把 SQLite 的行读成“带行号的值”，再按列解码。
//!
//! ## 为什么要先取 `Value` 再解码
//!
//! SQLite 是动态类型：同一列在不同行里可能是 TEXT、INTEGER 或 BLOB（v2 是
//! `CREATE TABLE` 里没写 `STRICT` 的老库）。直接在 `query_map` 的闭包里 `row.get::<String>()`
//! 一旦遇到类型不符，错误里只剩 “InvalidColumnType”，既没有表名也没有行号——用户拿到
//! 这种错误完全无从下手。因此：
//!
//! 1. `query_map` 只做一件事：把整行搬成 [`Value`]（不会因列类型失败）；
//! 2. 第一列固定是**数值定位符**（`todos`/`pomodoro_sessions` 用 id，`ai_chat_messages`
//!    用 seq），有了它，后续任何一列解不出来都能报出“哪张表、哪一行、哪一列”。

use rusqlite::types::Value;
use rusqlite::{Connection, Params};

use crate::ImportError;

/// 一行原始值。`values[0]` 是定位符，其余与 SQL 的列顺序一致。
pub(crate) struct RawRow {
    table: &'static str,
    /// 数值定位符（主键 id 或 `seq`）；拿不到时是 `-1`。
    pub(crate) row: i64,
    values: Vec<Value>,
}

impl RawRow {
    /// 读文本列。NULL → `None`。
    pub(crate) fn text(&self, index: usize, column: &str) -> Result<Option<String>, ImportError> {
        match self.value(index, column)? {
            Value::Null => Ok(None),
            Value::Text(text) => Ok(Some(text.clone())),
            // 数字写进文本列在 v2 的库并非不可能（比如手工改过的 `date`），按字面转。
            Value::Integer(number) => Ok(Some(number.to_string())),
            Value::Real(number) => Ok(Some(number.to_string())),
            Value::Blob(_) => Err(self.error(column, "是二进制（BLOB），无法当作文本")),
        }
    }

    /// 读整数列。NULL → `None`；REAL 取整；TEXT 尝试解析。
    pub(crate) fn integer(&self, index: usize, column: &str) -> Result<Option<i64>, ImportError> {
        match self.value(index, column)? {
            Value::Null => Ok(None),
            Value::Integer(number) => Ok(Some(*number)),
            Value::Real(number) => Ok(Some(*number as i64)),
            Value::Text(text) => text
                .trim()
                .parse::<i64>()
                .map(Some)
                .map_err(|_| self.error(column, &format!("是文本 {text:?}，不是整数"))),
            Value::Blob(_) => Err(self.error(column, "是二进制（BLOB），无法当作整数")),
        }
    }

    /// 读浮点列（v2 的 `focus_min` 是 REAL）。NULL → `None`。
    pub(crate) fn real(&self, index: usize, column: &str) -> Result<Option<f64>, ImportError> {
        match self.value(index, column)? {
            Value::Null => Ok(None),
            Value::Real(number) => Ok(Some(*number)),
            Value::Integer(number) => Ok(Some(*number as f64)),
            Value::Text(text) => text
                .trim()
                .parse::<f64>()
                .map(Some)
                .map_err(|_| self.error(column, &format!("是文本 {text:?}，不是数字"))),
            Value::Blob(_) => Err(self.error(column, "是二进制（BLOB），无法当作数字")),
        }
    }

    fn value(&self, index: usize, column: &str) -> Result<&Value, ImportError> {
        self.values
            .get(index)
            .ok_or_else(|| self.error(column, "列不存在（SQL 与解码下标不一致）"))
    }

    fn error(&self, column: &str, detail: &str) -> ImportError {
        ImportError::decode(self.table, self.row, format!("列 `{column}` {detail}"))
    }
}

/// 执行查询并搬运成 [`RawRow`]。
///
/// `sql` 的第一个 select 列必须是数值定位符（见模块文档）。
pub(crate) fn fetch(
    conn: &Connection,
    table: &'static str,
    sql: &str,
    params: impl Params,
) -> Result<Vec<RawRow>, ImportError> {
    let mut statement = conn.prepare(sql).map_err(|error| {
        ImportError::decode(table, -1, format!("SQL 无法准备（{sql}）：{error}"))
    })?;
    let mut rows = statement
        .query(params)
        .map_err(|error| ImportError::decode(table, -1, format!("查询失败：{error}")))?;

    let mut out = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| ImportError::decode(table, -1, format!("读取下一行失败：{error}")))?
    {
        let count = row.as_ref().column_count();
        let mut values = Vec::with_capacity(count);
        for index in 0..count {
            values.push(row.get::<_, Value>(index).map_err(|error| {
                ImportError::decode(table, -1, format!("第 {index} 列读取失败：{error}"))
            })?);
        }
        let row_id = values.first().and_then(locator).unwrap_or(-1);
        out.push(RawRow {
            table,
            row: row_id,
            values,
        });
    }
    Ok(out)
}

/// 定位符列 → 整数；非数字（例如 `ai_chats.id` 是 TEXT）退化为 `-1`。
fn locator(value: &Value) -> Option<i64> {
    match value {
        Value::Integer(number) => Some(*number),
        Value::Real(number) => Some(*number as i64),
        Value::Text(text) => text.trim().parse().ok(),
        Value::Null | Value::Blob(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(script: &str, sql: &str) -> Vec<RawRow> {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(script).unwrap();
        fetch(&conn, "t", sql, []).unwrap()
    }

    #[test]
    fn nulls_and_numbers_in_text_columns_are_tolerated() {
        let rows = rows(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b TEXT); \
             INSERT INTO t (id, a, b) VALUES (1, NULL, 42);",
            "SELECT id, a, b FROM t",
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].row, 1);
        assert_eq!(rows[0].text(1, "a").unwrap(), None);
        assert_eq!(rows[0].text(2, "b").unwrap().as_deref(), Some("42"));
    }

    #[test]
    fn blobs_are_reported_with_table_row_and_column() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT); \
             INSERT INTO t (id, a) VALUES (7, x'00ff');",
        )
        .unwrap();
        let rows = fetch(&conn, "t", "SELECT id, a FROM t", []).unwrap();
        let error = rows[0].text(1, "a").unwrap_err();
        let text = error.to_string();
        assert!(text.contains("row=7"), "{text}");
        assert!(text.contains("`a`"), "{text}");
    }

    #[test]
    fn text_locators_fall_back_to_minus_one() {
        let rows = rows(
            "CREATE TABLE t (id TEXT PRIMARY KEY, a TEXT); \
             INSERT INTO t (id, a) VALUES ('abc', 'x');",
            "SELECT id, a FROM t",
        );
        assert_eq!(rows[0].row, -1);
        assert_eq!(rows[0].text(1, "a").unwrap().as_deref(), Some("x"));
    }
}
