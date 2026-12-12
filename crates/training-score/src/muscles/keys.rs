//! 肌群表的子模块：keys

#[allow(unused_imports)]
use super::*;

/// 肌群键：与 v2 三视图 SVG 的 `data-m` 分区一一对应。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MuscleKey {
    /// 胸锁乳突肌（颈）
    Scm,
    /// 三角肌前束
    DeltAnt,
    /// 三角肌中束
    DeltLat,
    /// 三角肌后束
    DeltPost,
    /// 斜方肌上束
    TrapsUp,
    /// 斜方肌中束
    TrapsMid,
    /// 斜方肌下束
    TrapsLow,
    /// 背阔肌
    Lats,
    /// 竖脊肌（下背）
    LowerBack,
    /// 胸大肌上束（锁骨部）
    ChestUp,
    /// 胸大肌下束（胸骨部）
    ChestLow,
    /// 腹直肌
    Abs,
    /// 腹斜肌
    Obliques,
    /// 肱二头肌
    Biceps,
    /// 肱三头肌
    Triceps,
    /// 前臂肌群
    Forearm,
    /// 臀大肌
    GluteMax,
    /// 臀中肌
    GluteMed,
    /// 股外侧肌
    QuadsLat,
    /// 股直肌
    QuadsRec,
    /// 股内侧肌
    QuadsMed,
    /// 内收肌群
    Adductors,
    /// 腘绳肌
    Hamstrings,
    /// 腓肠肌
    Calves,
    /// 比目鱼肌
    Soleus,
    /// 胫骨前肌
    Tibialis,
    /// 大圆肌
    TeresMajor,
    /// 菱形肌
    Rhomboids,
    /// 肩袖肌群
    RotatorCuff,
    /// 前锯肌
    SerratusAnt,
    /// 髂腰肌
    Iliopsoas,
    /// 臀小肌
    GluteMin,
    /// 股中间肌
    VastusIntermedius,
    /// 肩胛提肌
    LevatorScapulae,
    /// 胫骨后肌
    TibialisPost,
    /// 腓骨肌群
    Fibularis,
    /// 跖肌
    Plantaris,
    /// 腘肌
    Popliteus,
    /// 股方肌
    QuadratusFemoris,
}

/// 激活档位：3 主攻 / 2 辅助 / 1 稳定。
///
/// 序列化成 v2 的数字 1/2/3（`workout_sets` / 动作库的 `muscles` 就是数字）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Level {
    Stable = 1,
    Assist = 2,
    Primary = 3,
}

impl Level {
    /// 数字 → 档位；1..=3 之外返回 `None`。
    #[must_use]
    pub fn from_number(n: u8) -> Option<Self> {
        match n {
            1 => Some(Self::Stable),
            2 => Some(Self::Assist),
            3 => Some(Self::Primary),
            _ => None,
        }
    }

    /// 档位 → 数字。
    #[must_use]
    pub fn number(self) -> u8 {
        self as u8
    }
}

impl Serialize for Level {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(self.number())
    }
}

impl<'de> Deserialize<'de> for Level {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let n = u8::deserialize(deserializer)?;
        Self::from_number(n).ok_or_else(|| D::Error::custom("肌群激活档位只能是 1/2/3"))
    }
}
