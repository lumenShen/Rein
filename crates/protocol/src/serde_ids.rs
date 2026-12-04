//! 协议层的 ID 序列化适配。
//!
//! `rein-domain` 的 ID 是 UUIDv7 值对象；协议线上表示带类型前缀
//! （`acc_`、`dev_`、`op_`）与 `stream:kind` 形式，见规范 4.2 的示例。
//! 这里用 `Display` / `parse` 显式适配，不依赖领域类型内部的 serde 形状，
//! 并在反序列化时重新校验，避免非法 ID 从线上进入领域逻辑。

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use serde::{Deserialize, Deserializer, Serializer};

macro_rules! prefixed_id {
    ($module:ident, $ty:ty) => {
        pub(crate) mod $module {
            use super::*;

            pub(crate) fn serialize<S: Serializer>(
                value: &$ty,
                serializer: S,
            ) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(&value.to_string())
            }

            pub(crate) fn deserialize<'de, D: Deserializer<'de>>(
                deserializer: D,
            ) -> Result<$ty, D::Error> {
                let raw = String::deserialize(deserializer)?;
                <$ty>::parse(&raw).map_err(serde::de::Error::custom)
            }
        }
    };
}

macro_rules! prefixed_id_option {
    ($module:ident, $ty:ty) => {
        pub(crate) mod $module {
            use super::*;

            pub(crate) fn serialize<S: Serializer>(
                value: &Option<$ty>,
                serializer: S,
            ) -> Result<S::Ok, S::Error> {
                match value {
                    Some(id) => serializer.serialize_some(&id.to_string()),
                    None => serializer.serialize_none(),
                }
            }

            pub(crate) fn deserialize<'de, D: Deserializer<'de>>(
                deserializer: D,
            ) -> Result<Option<$ty>, D::Error> {
                match Option::<String>::deserialize(deserializer)? {
                    Some(raw) => <$ty>::parse(&raw)
                        .map(Some)
                        .map_err(serde::de::Error::custom),
                    None => Ok(None),
                }
            }
        }
    };
}

prefixed_id!(account, AccountId);
prefixed_id!(device, DeviceId);
prefixed_id_option!(device_option, DeviceId);
prefixed_id!(op, OpId);
prefixed_id_option!(op_option, OpId);
prefixed_id!(stream, StreamId);
prefixed_id_option!(stream_option, StreamId);

pub(crate) mod stream_vec {
    use super::*;

    pub(crate) fn serialize<S: Serializer>(
        value: &[StreamId],
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(value.iter().map(ToString::to_string))
    }

    pub(crate) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<StreamId>, D::Error> {
        Vec::<String>::deserialize(deserializer)?
            .into_iter()
            .map(|raw| StreamId::parse(&raw).map_err(serde::de::Error::custom))
            .collect()
    }
}
