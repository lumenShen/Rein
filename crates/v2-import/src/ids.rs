//! 确定性 ID：同一条 v2 行永远派生出同一个 v3 标识。
//!
//! ## 为什么不用 `EntityId::new()`（随机 UUIDv7）
//!
//! 迁移工具的核心承诺是**幂等**：用户可能先跑一次看看报告（`dry_run`），再跑一次真正
//! 导入；也可能因为中途断网、换机器、重装 v3 而重复导入同一份 v2 数据。随机 ID 会让每次
//! 导入都产生“同一件事的另一条日程”，时间轴越导越乱。而 v3 的去重键是
//! `source_plugin + source_entity_id + occurrence_key`，只要 `EntityId` 稳定，重复导入
//! 就是覆盖写而不是新增。
//!
//! ## 做法
//!
//! 种子是稳定字符串（`v2:todo:42` / `v2:chat:<id>` / `v2:msg:<id>` / `v2:focus:7`）：
//!
//! 1. FNV-1a（128 位）把种子压成 128 位——**不是**加密哈希：这里只需要“同输入同输出”和
//!    可忽略的碰撞概率（数万条数据、128 位输出，碰撞概率约 10⁻³⁰ 量级），不需要抗篡改；
//!    引入 sha2 会让这个只读工具多背一个依赖，收益为零。
//! 2. 按 UUIDv7 的字节布局拼出来：高 48 位是条目的时间戳，第 7 字节高 4 位写版本号 7，
//!    第 9 字节高 2 位写变体 `10`，其余位来自哈希。这样派生的 ID **仍然按时间可排序**，
//!    与 v3 其它实体 ID 的形态一致（日志、数据库里看不出“迁移来的 ID 长得不一样”）。
//! 3. 用 `EntityId::parse` / `ConversationId::parse` / `MessageId::parse` 走一遍领域层的
//!    校验，而不是绕过去直接塞字节：前缀与格式规则只在领域层定义一次。
//!
//! 时间戳超出 48 位（公元 10889 年之后，或 1970 年之前）时夹到边界——`v2` 的脏数据不该
//! 让整次迁移失败，而 ID 的稳定性只依赖“同样的输入得到同样的输出”。

use rein_domain::ids::{ConversationId, EntityId, MessageId};
use rein_domain::time::Timestamp;

use crate::ImportError;

/// UUIDv7 的时间戳字段是 48 位。
const MAX_UUID_V7_MILLIS: i64 = 0x0000_FFFF_FFFF_FFFF;

const FNV_OFFSET_128: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
const FNV_PRIME_128: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

/// 由稳定种子与条目时间派生日程实体 ID。
pub(crate) fn entity_id(seed: &str, at: Timestamp) -> Result<EntityId, ImportError> {
    parse_prefixed(EntityId::PREFIX, EntityId::parse, seed, at)
}

/// 由稳定种子与会话创建时间派生会话 ID。
pub(crate) fn conversation_id(seed: &str, at: Timestamp) -> Result<ConversationId, ImportError> {
    parse_prefixed(ConversationId::PREFIX, ConversationId::parse, seed, at)
}

/// 由稳定种子与消息时间派生消息 ID。
pub(crate) fn message_id(seed: &str, at: Timestamp) -> Result<MessageId, ImportError> {
    parse_prefixed(MessageId::PREFIX, MessageId::parse, seed, at)
}

/// 拼出 `<前缀><uuid>` 再交给领域层的解析函数做一次校验。
fn parse_prefixed<T, F>(prefix: &str, parse: F, seed: &str, at: Timestamp) -> Result<T, ImportError>
where
    F: FnOnce(&str) -> Result<T, rein_domain::DomainError>,
{
    let raw = format!("{prefix}{}", stable_uuid(seed, at));
    parse(&raw).map_err(|error| ImportError::decode("v2:id", -1, error.to_string()))
}

/// 稳定 UUIDv7 字符串（8-4-4-4-12）。
fn stable_uuid(seed: &str, at: Timestamp) -> String {
    let hash = fnv1a_128(seed.as_bytes()).to_be_bytes();
    let millis = at.as_millis().clamp(0, MAX_UUID_V7_MILLIS);
    let stamp = u64::try_from(millis).unwrap_or_default().to_be_bytes();

    let mut bytes = [0_u8; 16];
    bytes[0..6].copy_from_slice(&stamp[2..8]);
    // version = 7（UUIDv7）
    bytes[6] = 0x70 | (hash[0] & 0x0f);
    bytes[7] = hash[1];
    // variant = 10xx（RFC 4122）
    bytes[8] = 0x80 | (hash[2] & 0x3f);
    bytes[9..16].copy_from_slice(&hash[9..16]);

    let mut text = format!("{:032x}", u128::from_be_bytes(bytes));
    // 从前往后插入分隔符：8-4-4-4-12 的标准位置。
    for index in [8, 13, 18, 23] {
        text.insert(index, '-');
    }
    text
}

/// FNV-1a（128 位）。参数取自 RFC 草案的 FNV 规范。
fn fnv1a_128(bytes: &[u8]) -> u128 {
    let mut hash = FNV_OFFSET_128;
    for byte in bytes {
        hash ^= u128::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME_128);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_domain::ids::EntityId;

    fn at(millis: i64) -> Timestamp {
        Timestamp::from_millis(millis)
    }

    #[test]
    fn same_seed_and_time_give_the_same_id() {
        let first = entity_id("v2:todo:42", at(1_772_355_600_000)).unwrap();
        let second = entity_id("v2:todo:42", at(1_772_355_600_000)).unwrap();
        assert_eq!(first, second);
    }

    #[test]
    fn different_seeds_give_different_ids() {
        let todo = entity_id("v2:todo:42", at(1_772_355_600_000)).unwrap();
        let focus = entity_id("v2:focus:42", at(1_772_355_600_000)).unwrap();
        assert_ne!(todo, focus);
    }

    #[test]
    fn ids_are_uuid_v7_shaped_and_sort_by_time() {
        let earlier = entity_id("v2:todo:1", at(1_000_000)).unwrap();
        let later = entity_id("v2:todo:2", at(2_000_000)).unwrap();
        assert_eq!(earlier.as_uuid().get_version_num(), 7);
        assert!(earlier < later);
        // 前缀由领域层拼出来，不能丢。
        assert!(earlier.to_string().starts_with(EntityId::PREFIX));
    }

    #[test]
    fn negative_timestamps_are_clamped_not_wrapped() {
        let id = entity_id("v2:todo:1", at(-1)).unwrap();
        assert!(id.to_string().starts_with("ent_00000000-"));
    }
}
