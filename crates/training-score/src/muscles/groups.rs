//! 肌群表的子模块：groups

#[allow(unused_imports)]
use super::keys::*;
#[allow(unused_imports)]
use super::*;

/// 练够分的评估单位：10 个肌群。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScoreGroupKey {
    Chest,
    Back,
    Shoulder,
    Biceps,
    Triceps,
    Glutes,
    Quads,
    Hamstrings,
    Calves,
    Core,
}

/// 一个评估组：键、展示名、成员肌束。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScoreGroup {
    pub key: ScoreGroupKey,
    pub label: &'static str,
    pub members: &'static [MuscleKey],
}

/// 评估组表（顺序 = v2 的 `SCORE_GROUPS`，输出与界面都按它排）。
pub const SCORE_GROUPS: &[ScoreGroup] = &[
    ScoreGroup {
        key: ScoreGroupKey::Chest,
        label: "胸",
        members: &[MuscleKey::ChestUp, MuscleKey::ChestLow],
    },
    ScoreGroup {
        key: ScoreGroupKey::Back,
        label: "背",
        members: &[
            MuscleKey::Lats,
            MuscleKey::TrapsUp,
            MuscleKey::TrapsMid,
            MuscleKey::TrapsLow,
            MuscleKey::LowerBack,
            MuscleKey::TeresMajor,
            MuscleKey::Rhomboids,
            MuscleKey::SerratusAnt,
        ],
    },
    ScoreGroup {
        key: ScoreGroupKey::Shoulder,
        label: "肩",
        members: &[
            MuscleKey::DeltAnt,
            MuscleKey::DeltLat,
            MuscleKey::DeltPost,
            MuscleKey::RotatorCuff,
            MuscleKey::LevatorScapulae,
            MuscleKey::Scm,
        ],
    },
    ScoreGroup {
        key: ScoreGroupKey::Biceps,
        label: "二头",
        members: &[MuscleKey::Biceps, MuscleKey::Forearm],
    },
    ScoreGroup {
        key: ScoreGroupKey::Triceps,
        label: "三头",
        members: &[MuscleKey::Triceps],
    },
    ScoreGroup {
        key: ScoreGroupKey::Glutes,
        label: "臀",
        members: &[
            MuscleKey::GluteMax,
            MuscleKey::GluteMed,
            MuscleKey::GluteMin,
            MuscleKey::QuadratusFemoris,
        ],
    },
    ScoreGroup {
        key: ScoreGroupKey::Quads,
        label: "腿前",
        members: &[
            MuscleKey::QuadsRec,
            MuscleKey::QuadsLat,
            MuscleKey::QuadsMed,
            MuscleKey::VastusIntermedius,
            MuscleKey::Adductors,
        ],
    },
    ScoreGroup {
        key: ScoreGroupKey::Hamstrings,
        label: "腿后",
        members: &[MuscleKey::Hamstrings, MuscleKey::Popliteus],
    },
    ScoreGroup {
        key: ScoreGroupKey::Calves,
        label: "小腿",
        members: &[
            MuscleKey::Calves,
            MuscleKey::Soleus,
            MuscleKey::Tibialis,
            MuscleKey::TibialisPost,
            MuscleKey::Fibularis,
            MuscleKey::Plantaris,
        ],
    },
    ScoreGroup {
        key: ScoreGroupKey::Core,
        label: "核心",
        members: &[MuscleKey::Abs, MuscleKey::Obliques, MuscleKey::Iliopsoas],
    },
];

/// 全部评估组。
#[must_use]
pub fn score_groups() -> &'static [ScoreGroup] {
    SCORE_GROUPS
}

/// 细肌群 → 评估组（由 [`SCORE_GROUPS`] 派生，保证唯一且全覆盖）。
#[must_use]
pub fn score_group_of(muscle: MuscleKey) -> ScoreGroupKey {
    match muscle {
        MuscleKey::ChestUp | MuscleKey::ChestLow => ScoreGroupKey::Chest,
        MuscleKey::Lats
        | MuscleKey::TrapsUp
        | MuscleKey::TrapsMid
        | MuscleKey::TrapsLow
        | MuscleKey::LowerBack
        | MuscleKey::TeresMajor
        | MuscleKey::Rhomboids
        | MuscleKey::SerratusAnt => ScoreGroupKey::Back,
        MuscleKey::DeltAnt
        | MuscleKey::DeltLat
        | MuscleKey::DeltPost
        | MuscleKey::RotatorCuff
        | MuscleKey::LevatorScapulae
        | MuscleKey::Scm => ScoreGroupKey::Shoulder,
        MuscleKey::Biceps | MuscleKey::Forearm => ScoreGroupKey::Biceps,
        MuscleKey::Triceps => ScoreGroupKey::Triceps,
        MuscleKey::GluteMax
        | MuscleKey::GluteMed
        | MuscleKey::GluteMin
        | MuscleKey::QuadratusFemoris => ScoreGroupKey::Glutes,
        MuscleKey::QuadsRec
        | MuscleKey::QuadsLat
        | MuscleKey::QuadsMed
        | MuscleKey::VastusIntermedius
        | MuscleKey::Adductors => ScoreGroupKey::Quads,
        MuscleKey::Hamstrings | MuscleKey::Popliteus => ScoreGroupKey::Hamstrings,
        MuscleKey::Calves
        | MuscleKey::Soleus
        | MuscleKey::Tibialis
        | MuscleKey::TibialisPost
        | MuscleKey::Fibularis
        | MuscleKey::Plantaris => ScoreGroupKey::Calves,
        MuscleKey::Abs | MuscleKey::Obliques | MuscleKey::Iliopsoas => ScoreGroupKey::Core,
    }
}

/// 肌群展示名。
#[must_use]
pub fn muscle_label(muscle: MuscleKey) -> &'static str {
    match muscle {
        MuscleKey::Scm => "胸锁乳突肌",
        MuscleKey::DeltAnt => "三角肌前束",
        MuscleKey::DeltLat => "三角肌中束",
        MuscleKey::DeltPost => "三角肌后束",
        MuscleKey::TrapsUp => "斜方肌上束",
        MuscleKey::TrapsMid => "斜方肌中束",
        MuscleKey::TrapsLow => "斜方肌下束",
        MuscleKey::Lats => "背阔肌",
        MuscleKey::LowerBack => "竖脊肌",
        MuscleKey::ChestUp => "胸大肌上束",
        MuscleKey::ChestLow => "胸大肌下束",
        MuscleKey::Abs => "腹直肌",
        MuscleKey::Obliques => "腹斜肌",
        MuscleKey::Biceps => "肱二头肌",
        MuscleKey::Triceps => "肱三头肌",
        MuscleKey::Forearm => "前臂肌群",
        MuscleKey::GluteMax => "臀大肌",
        MuscleKey::GluteMed => "臀中肌",
        MuscleKey::QuadsLat => "股外侧肌",
        MuscleKey::QuadsRec => "股直肌",
        MuscleKey::QuadsMed => "股内侧肌",
        MuscleKey::Adductors => "内收肌群",
        MuscleKey::Hamstrings => "腘绳肌",
        MuscleKey::Calves => "腓肠肌",
        MuscleKey::Soleus => "比目鱼肌",
        MuscleKey::Tibialis => "胫骨前肌",
        MuscleKey::TeresMajor => "大圆肌",
        MuscleKey::Rhomboids => "菱形肌",
        MuscleKey::RotatorCuff => "肩袖肌群",
        MuscleKey::SerratusAnt => "前锯肌",
        MuscleKey::Iliopsoas => "髂腰肌",
        MuscleKey::GluteMin => "臀小肌",
        MuscleKey::VastusIntermedius => "股中间肌",
        MuscleKey::LevatorScapulae => "肩胛提肌",
        MuscleKey::TibialisPost => "胫骨后肌",
        MuscleKey::Fibularis => "腓骨肌群",
        MuscleKey::Plantaris => "跖肌",
        MuscleKey::Popliteus => "腘肌",
        MuscleKey::QuadratusFemoris => "股方肌",
    }
}

/// 全部肌群键（遍历用；顺序与 v2 `MUSCLE_KEYS` 一致）。
pub const MUSCLE_KEYS: [MuscleKey; 39] = [
    MuscleKey::Scm,
    MuscleKey::DeltAnt,
    MuscleKey::DeltLat,
    MuscleKey::DeltPost,
    MuscleKey::TrapsUp,
    MuscleKey::TrapsMid,
    MuscleKey::TrapsLow,
    MuscleKey::Lats,
    MuscleKey::LowerBack,
    MuscleKey::ChestUp,
    MuscleKey::ChestLow,
    MuscleKey::Abs,
    MuscleKey::Obliques,
    MuscleKey::Biceps,
    MuscleKey::Triceps,
    MuscleKey::Forearm,
    MuscleKey::GluteMax,
    MuscleKey::GluteMed,
    MuscleKey::QuadsLat,
    MuscleKey::QuadsRec,
    MuscleKey::QuadsMed,
    MuscleKey::Adductors,
    MuscleKey::Hamstrings,
    MuscleKey::Calves,
    MuscleKey::Soleus,
    MuscleKey::Tibialis,
    MuscleKey::TeresMajor,
    MuscleKey::Rhomboids,
    MuscleKey::RotatorCuff,
    MuscleKey::SerratusAnt,
    MuscleKey::Iliopsoas,
    MuscleKey::GluteMin,
    MuscleKey::VastusIntermedius,
    MuscleKey::LevatorScapulae,
    MuscleKey::TibialisPost,
    MuscleKey::Fibularis,
    MuscleKey::Plantaris,
    MuscleKey::Popliteus,
    MuscleKey::QuadratusFemoris,
];
