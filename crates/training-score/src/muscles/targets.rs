// 动作库的 `target` → 肌群。
//
// ## 为什么需要它
//
// 名字规则（`rules.rs`）能覆盖中文口语名，但覆盖不了**动作库自己的英文标签**：
// 1324 条动作里 `target` 只有 19 个取值，这是最可靠的肌群来源——比从名字里猜准。
//
// 例子：`器械推肩` 这种 v2 里的名字，中文规则匹配不到（没有「推肩」这个词），
// 于是「主攻肌群」为空 → 恢复项、容量项、同类外推全部失效，建议直接给 `None`。
// 而动作库里同名动作的 `target` 是 `delts`，一句话就能定到三角肌。
//
// ## 一对多
//
// 一个 `target` 往往对应多块肌肉，但**只有一块是主攻**：`pectorals` 的主攻是
// 胸大肌（下部），上部是辅助。主攻被用来做恢复与容量判断，辅助只影响容量统计，
// 所以分错主攻会比漏标更糟——这里的规则一律取「这个部位最常被理解的肌肉」。

use std::collections::BTreeMap;

use super::keys::{Level, MuscleKey};

/// 把动作库的英文 `target` 翻成肌群表。
///
/// 返回空表表示「这个 target 不是力量肌群」（例如 `cardiovascular system`），
/// 调用方应当退回名字规则或直接不做推荐。
pub fn muscles_from_target(target: &str) -> BTreeMap<MuscleKey, Level> {
    let mut map = BTreeMap::new();
    let mut put = |muscle: MuscleKey, level: Level| {
        map.insert(muscle, level);
    };
    match target.trim().to_ascii_lowercase().as_str() {
        "abs" => {
            put(MuscleKey::Abs, Level::Primary);
            put(MuscleKey::Obliques, Level::Assist);
        }
        "pectorals" => {
            put(MuscleKey::ChestLow, Level::Primary);
            put(MuscleKey::ChestUp, Level::Assist);
        }
        "biceps" => {
            put(MuscleKey::Biceps, Level::Primary);
            put(MuscleKey::Forearm, Level::Assist);
        }
        "triceps" => put(MuscleKey::Triceps, Level::Primary),
        "delts" => {
            // 「肩」在训练语境里默认指三角肌前束（推类动作的主攻），侧后束算辅助。
            put(MuscleKey::DeltAnt, Level::Primary);
            put(MuscleKey::DeltLat, Level::Assist);
            put(MuscleKey::DeltPost, Level::Assist);
        }
        "lats" => {
            put(MuscleKey::Lats, Level::Primary);
            put(MuscleKey::TeresMajor, Level::Assist);
        }
        "upper back" => {
            put(MuscleKey::Rhomboids, Level::Primary);
            put(MuscleKey::TrapsMid, Level::Assist);
            put(MuscleKey::TeresMajor, Level::Assist);
        }
        "traps" => {
            put(MuscleKey::TrapsUp, Level::Primary);
            put(MuscleKey::TrapsMid, Level::Assist);
        }
        "spine" => put(MuscleKey::LowerBack, Level::Primary),
        "glutes" => {
            put(MuscleKey::GluteMax, Level::Primary);
            put(MuscleKey::GluteMed, Level::Assist);
        }
        "abductors" => put(MuscleKey::GluteMed, Level::Primary),
        "adductors" => put(MuscleKey::Adductors, Level::Primary),
        "quads" => {
            put(MuscleKey::QuadsRec, Level::Primary);
            put(MuscleKey::QuadsLat, Level::Assist);
            put(MuscleKey::QuadsMed, Level::Assist);
        }
        "hamstrings" => put(MuscleKey::Hamstrings, Level::Primary),
        "calves" => {
            put(MuscleKey::Calves, Level::Primary);
            put(MuscleKey::Soleus, Level::Assist);
        }
        "forearms" => put(MuscleKey::Forearm, Level::Primary),
        "serratus anterior" => put(MuscleKey::SerratusAnt, Level::Primary),
        // 肩胛提肌与上斜方同区，库里没有独立键：归到上斜方，比丢掉强。
        "levator scapulae" => put(MuscleKey::TrapsUp, Level::Primary),
        // 有氧：不是力量肌群。
        _ => {}
    }
    map
}
