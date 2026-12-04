//! 语义化版本（`major.minor.patch`）。
//!
//! 插件清单、宿主 API 与最低应用版本都用它做兼容判断；只支持三段数字，
//! 预发布标签在 v2 初期不使用（需要时提升协议版本，而不是放宽解析）。

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::error::DomainError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
}

impl Version {
    #[must_use]
    pub const fn new(major: u64, minor: u64, patch: u64) -> Self {
        Self {
            major,
            minor,
            patch,
        }
    }

    pub fn parse(raw: &str) -> Result<Self, DomainError> {
        let mut parts = raw.split('.');
        let (Some(major), Some(minor), Some(patch), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(DomainError::InvalidVersion(raw.to_owned()));
        };
        let parse_part = |part: &str| -> Result<u64, DomainError> {
            if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) || part.len() > 9 {
                return Err(DomainError::InvalidVersion(raw.to_owned()));
            }
            part.parse::<u64>()
                .map_err(|_| DomainError::InvalidVersion(raw.to_owned()))
        };
        Ok(Self {
            major: parse_part(major)?,
            minor: parse_part(minor)?,
            patch: parse_part(patch)?,
        })
    }

    /// 宿主 API 主版本兼容：清单声明的主版本必须与当前宿主一致。
    #[must_use]
    pub fn is_same_major(self, other: Self) -> bool {
        self.major == other.major
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

impl TryFrom<String> for Version {
    type Error = DomainError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value)
    }
}

impl From<Version> for String {
    fn from(value: Version) -> Self {
        value.to_string()
    }
}

impl Serialize for Version {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for Version {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_orders_versions() {
        let v = Version::parse("2.0.0").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (2, 0, 0));
        assert!(Version::parse("2.0.1").unwrap() > v);
        assert!(Version::parse("1.99.99").unwrap() < v);
        assert_eq!(v.to_string(), "2.0.0");
    }

    #[test]
    fn rejects_invalid_versions() {
        for bad in ["2.0", "2.0.0.1", "v2.0.0", "2..0", "2.0.0-beta", ""] {
            assert!(Version::parse(bad).is_err(), "应拒绝 {bad}");
        }
    }

    #[test]
    fn serde_round_trip_is_string() {
        let v = Version::parse("1.2.3").unwrap();
        let json = serde_json::to_string(&v).unwrap();
        assert_eq!(json, "\"1.2.3\"");
        assert_eq!(serde_json::from_str::<Version>(&json).unwrap(), v);
        assert!(serde_json::from_str::<Version>("\"1.2\"").is_err());
    }
}
