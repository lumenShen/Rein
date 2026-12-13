//! 本地落盘：一场训练一个追加文件。
//!
//! 为什么是追加文件而不是数据库：
//! - 训练中每来一条样本就写一行，1 Hz、90 分钟只有 5 400 行；
//! - 追加不会因为「进程被杀」把已写内容弄坏，最多丢最后一行；
//! - 没有依赖，nshm 的 Android 构建不用额外带 SQLite。
//!
//! 文件格式（每场一个 `<id>.csv`，UTF-8）：
//!
//! ```text
//! #rein-hr-v1
//! 1700000000000,72,1,1000
//! 1700000001000,73,,-
//! ```
//!
//! 四列依次是 `at_ms,bpm,contact,rr_ms`；`contact` 用 `1`/`0`/空 表示
//! 有/没有/未上报，`rr_ms` 空表示设备没给。列数固定、没有引号转义，因为
//! 这里的值全是整数或空——出现别的字符说明文件被外部改过，读取时跳过该行。

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use crate::core::stats::Sample;

/// 文件头：换格式时改它，旧文件仍能按自己的版本解析。
pub const HEADER: &str = "#rein-hr-v1";

/// 一场记录的本地存储。
#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    /// 打开（必要时创建）目录。
    ///
    /// # Errors
    ///
    /// 目录创建失败、或路径不是目录。
    pub fn open(dir: impl Into<PathBuf>) -> io::Result<Self> {
        let dir = dir.into();
        fs::create_dir_all(&dir)?;
        if !dir.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::NotADirectory,
                "心率数据目录不是目录",
            ));
        }
        Ok(Self { dir })
    }

    /// 数据目录。
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// 一场记录的文件路径。`id` 只允许 `[A-Za-z0-9_-]`，防止路径穿越。
    #[must_use]
    pub fn path_for(&self, id: &str) -> Option<PathBuf> {
        if id.is_empty()
            || id.len() > 96
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return None;
        }
        Some(self.dir.join(format!("{id}.csv")))
    }

    /// 追加一个样本并落盘（每行一次 `sync_data`）。
    ///
    /// # Errors
    ///
    /// `id` 非法、目录不可写、磁盘已满。
    pub fn append(&self, id: &str, sample: &Sample) -> io::Result<()> {
        let path = self
            .path_for(id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "心率记录 id 非法"))?;
        let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
        if file.metadata()?.len() == 0 {
            writeln!(file, "{HEADER}")?;
        }
        let contact = match sample.contact {
            Some(true) => "1",
            Some(false) => "0",
            None => "",
        };
        let rr = sample
            .rr_ms
            .map(|value| value.to_string())
            .unwrap_or_default();
        writeln!(file, "{},{},{contact},{rr}", sample.at_ms, sample.bpm)?;
        // 训练中进程随时可能被系统回收：不 fsync 的话最后几秒会消失。
        file.sync_data()?;
        Ok(())
    }

    /// 读回一场记录；文件不存在时返回空。
    ///
    /// # Errors
    ///
    /// `id` 非法或读失败。坏行被跳过，不会让整场记录读不出来。
    pub fn read(&self, id: &str) -> io::Result<Vec<Sample>> {
        let path = self
            .path_for(id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "心率记录 id 非法"))?;
        let file = match File::open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut samples = Vec::new();
        for line in BufReader::new(file).lines() {
            let line = line?;
            if line.starts_with('#') || line.trim().is_empty() {
                continue;
            }
            if let Some(sample) = parse_line(&line) {
                samples.push(sample);
            }
        }
        Ok(samples)
    }

    /// 已有的记录 id，按文件名排序。
    ///
    /// # Errors
    ///
    /// 目录不可读。
    pub fn sessions(&self) -> io::Result<Vec<String>> {
        let mut ids = Vec::new();
        for entry in fs::read_dir(&self.dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(id) = name.strip_suffix(".csv")
                && self.path_for(id).is_some()
            {
                ids.push(id.to_owned());
            }
        }
        ids.sort();
        Ok(ids)
    }

    /// 删除一场记录；不存在也算成功（调用方可重试）。
    ///
    /// # Errors
    ///
    /// `id` 非法或删除失败（不是「不存在」）。
    pub fn remove(&self, id: &str) -> io::Result<()> {
        let path = self
            .path_for(id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "心率记录 id 非法"))?;
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }
}

fn parse_line(line: &str) -> Option<Sample> {
    let mut parts = line.split(',');
    let at_ms = parts.next()?.trim().parse::<i64>().ok()?;
    let bpm = parts.next()?.trim().parse::<u16>().ok()?;
    let contact = match parts.next()?.trim() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    };
    let rr_ms = parts.next().and_then(|raw| raw.trim().parse::<u16>().ok());
    if at_ms <= 0 || !(25..=250).contains(&bpm) {
        return None;
    }
    Some(Sample::new(at_ms, bpm, contact, rr_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_store() -> (Store, PathBuf) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("时钟")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("rein-hr-{}-{nanos}", std::process::id()));
        let store = Store::open(&dir).expect("目录");
        (store, dir)
    }

    #[test]
    fn append_read_and_list() {
        let (store, dir) = temp_store();
        let samples = [
            Sample::new(1_700_000_000_000, 72, Some(true), Some(1_000)),
            Sample::new(1_700_000_001_000, 73, Some(false), None),
            Sample::new(1_700_000_002_000, 74, None, Some(800)),
        ];
        for sample in &samples {
            store.append("hrs_abc-123", sample).expect("追加");
        }
        let back = store.read("hrs_abc-123").expect("读取");
        assert_eq!(back, samples.to_vec());
        assert_eq!(store.sessions().expect("列表"), vec!["hrs_abc-123"]);
        assert!(store.read("missing").expect("缺失文件").is_empty());
        store.remove("hrs_abc-123").expect("删除");
        assert!(store.sessions().expect("列表").is_empty());
        store.remove("hrs_abc-123").expect("重复删除幂等");
        fs::remove_dir_all(dir).expect("清理");
    }

    #[test]
    fn file_has_a_version_header() {
        let (store, dir) = temp_store();
        store
            .append("s1", &Sample::new(1_700_000_000_000, 72, None, None))
            .expect("追加");
        let text = fs::read_to_string(store.path_for("s1").expect("路径")).expect("读文件");
        assert!(text.starts_with(HEADER), "{text}");
        fs::remove_dir_all(dir).expect("清理");
    }

    #[test]
    fn bad_lines_are_skipped() {
        let (store, dir) = temp_store();
        let path = store.path_for("s2").expect("路径");
        fs::write(
            &path,
            format!("{HEADER}\nnot,a,row\n1700000000000,72,1,1000\n1700000000001,0,1,\n"),
        )
        .expect("写");
        let back = store.read("s2").expect("读取");
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].bpm, 72);
        fs::remove_dir_all(dir).expect("清理");
    }

    #[test]
    fn ids_cannot_escape_the_directory() {
        let (store, _dir) = temp_store();
        assert!(store.path_for("../escape").is_none());
        assert!(store.path_for("").is_none());
        assert!(store.path_for("a/b").is_none());
        assert!(store.path_for("a.b").is_none());
        assert!(store.path_for("hrs_0000-abcd").is_some());
    }
}
