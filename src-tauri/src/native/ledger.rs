use crate::error::{ReinError, Result};
use crate::modules::ledger::models::{LedgerEntry, LedgerSettings};
use crate::state::AppState;
use chrono::{Datelike, Months, NaiveDate};

const ENTRY_COLUMNS: &str = "id, kind, category, amount_cents, note, date, created_at";

fn entry_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LedgerEntry> {
    Ok(LedgerEntry {
        id: row.get(0)?,
        kind: row.get(1)?,
        category: row.get(2)?,
        amount_cents: row.get(3)?,
        note: row.get(4)?,
        date: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn settings_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LedgerSettings> {
    Ok(LedgerSettings {
        id: row.get(0)?,
        monthly_budget_cents: row.get(1)?,
        updated_at: row.get(2)?,
    })
}

fn month_start(date: &str) -> Result<NaiveDate> {
    let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| ReinError::coded("invalid_date", "日期格式应为 YYYY-MM-DD"))?;
    Ok(parsed.with_day(1).unwrap_or(parsed))
}

fn month_end(date: NaiveDate) -> NaiveDate {
    date.checked_add_months(Months::new(1))
        .and_then(|next| next.pred_opt())
        .unwrap_or(date)
}

/// 月度账本快照。窗口与 Vue store 一致：当前月 + 之前五个月。
pub(crate) fn load(state: &AppState, date: &str) -> Result<serde_json::Value> {
    let month = month_start(date)?;
    let start = month
        .checked_sub_months(Months::new(5))
        .ok_or_else(|| ReinError::Message("无法计算账本月份".into()))?;
    let end = month_end(month);
    let conn = state.db.lock();
    let mut statement = conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS} FROM ledger_entries \
         WHERE date BETWEEN ?1 AND ?2 ORDER BY date DESC, id DESC"
    ))?;
    let entries = statement
        .query_map(
            rusqlite::params![
                start.format("%Y-%m-%d").to_string(),
                end.format("%Y-%m-%d").to_string()
            ],
            entry_from_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let settings = conn
        .query_row(
            "SELECT id, monthly_budget_cents, updated_at FROM ledger_settings WHERE id = 1",
            [],
            settings_from_row,
        )
        .unwrap_or(LedgerSettings {
            id: 1,
            monthly_budget_cents: 0,
            updated_at: None,
        });
    Ok(serde_json::json!({
        "month": month.format("%Y-%m").to_string(),
        "entries": entries,
        "settings": settings,
    }))
}

impl crate::native::NativeStore {
    pub fn ledger_create(
        &self,
        kind: String,
        category: String,
        amount_cents: i64,
        note: Option<String>,
        date: String,
    ) -> Result<serde_json::Value> {
        if amount_cents <= 0 {
            return Err(ReinError::Message("金额必须大于 0".into()));
        }
        if kind != "expense" && kind != "income" {
            return Err(ReinError::Message("流水类型只能是支出或收入".into()));
        }
        NaiveDate::parse_from_str(&date, "%Y-%m-%d")
            .map_err(|_| ReinError::coded("invalid_date", "日期格式应为 YYYY-MM-DD"))?;
        {
            let conn = self.state.db.lock();
            conn.execute(
                "INSERT INTO ledger_entries (kind, category, amount_cents, note, date, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    kind,
                    category,
                    amount_cents,
                    note,
                    date,
                    chrono::Utc::now().to_rfc3339()
                ],
            )?;
        }
        Ok(self.route_data("/ledger", &date)?)
    }

    pub fn ledger_update(
        &self,
        id: i64,
        kind: String,
        category: String,
        amount_cents: i64,
        note: Option<String>,
        date: String,
    ) -> Result<serde_json::Value> {
        if amount_cents <= 0 {
            return Err(ReinError::Message("金额必须大于 0".into()));
        }
        {
            let conn = self.state.db.lock();
            let changed = conn.execute(
                "UPDATE ledger_entries SET kind = ?1, category = ?2, amount_cents = ?3, note = ?4, date = ?5 \
                 WHERE id = ?6",
                rusqlite::params![kind, category, amount_cents, note, date, id],
            )?;
            if changed == 0 {
                return Err(ReinError::coded("ledger_not_found", "流水不存在或已被删除"));
            }
        }
        Ok(self.route_data("/ledger", &date)?)
    }

    pub fn ledger_delete(&self, id: i64, date: String) -> Result<serde_json::Value> {
        {
            let conn = self.state.db.lock();
            conn.execute("DELETE FROM ledger_entries WHERE id = ?1", [id])?;
        }
        Ok(self.route_data("/ledger", &date)?)
    }

    pub fn ledger_set_budget(
        &self,
        monthly_budget_cents: i64,
        date: String,
    ) -> Result<serde_json::Value> {
        if monthly_budget_cents < 0 {
            return Err(ReinError::Message("预算不能为负数".into()));
        }
        {
            let conn = self.state.db.lock();
            conn.execute(
                "INSERT INTO ledger_settings (id, monthly_budget_cents, updated_at) VALUES (1, ?1, ?2) \
                 ON CONFLICT(id) DO UPDATE SET monthly_budget_cents = ?1, updated_at = ?2",
                rusqlite::params![monthly_budget_cents, chrono::Utc::now().to_rfc3339()],
            )?;
        }
        Ok(self.route_data("/ledger", &date)?)
    }
}
