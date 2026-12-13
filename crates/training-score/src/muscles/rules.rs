//! 肌群表的子模块：rules

#[allow(unused_imports)]
use super::keys::*;
#[allow(unused_imports)]
use super::*;

/// 一条动作名关键词规则。`patterns` 是原正则的**字面量分支**（原表全是
/// `a|b|c` 形式，没有通配）；匹配不区分 ASCII 大小写（对应 `/i`）。
pub(crate) struct ActivationRule {
    patterns: &'static [&'static str],
    act: Option<&'static [(MuscleKey, Level)]>,
}

/// 顺序即优先级：越靠前越专用（「反向飞鸟」须先于泛匹配「飞鸟」）。
pub(crate) const RULES: &[ActivationRule] = &[
    ActivationRule {
        patterns: &["反向飞鸟", "俯身飞鸟", "后束"],
        act: Some(&[
            (MuscleKey::DeltPost, Level::Primary),
            (MuscleKey::TrapsMid, Level::Assist),
            (MuscleKey::Rhomboids, Level::Assist),
            (MuscleKey::RotatorCuff, Level::Stable),
            (MuscleKey::TrapsLow, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["面拉"],
        act: Some(&[
            (MuscleKey::DeltPost, Level::Primary),
            (MuscleKey::RotatorCuff, Level::Primary),
            (MuscleKey::TrapsMid, Level::Assist),
            (MuscleKey::TrapsLow, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["外旋", "肩袖"],
        act: Some(&[
            (MuscleKey::RotatorCuff, Level::Primary),
            (MuscleKey::DeltPost, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["耸肩"],
        act: Some(&[
            (MuscleKey::TrapsUp, Level::Primary),
            (MuscleKey::LevatorScapulae, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["腕弯举", "腕屈伸"],
        act: Some(&[(MuscleKey::Forearm, Level::Primary)]),
    },
    ActivationRule {
        patterns: &["腿弯举"],
        act: Some(&[
            (MuscleKey::Hamstrings, Level::Primary),
            (MuscleKey::Popliteus, Level::Stable),
            (MuscleKey::Calves, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["腿屈伸", "腿伸展"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsMed, Level::Assist),
            (MuscleKey::QuadsLat, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["髋外展", "蚌式", "臀中"],
        act: Some(&[
            (MuscleKey::GluteMed, Level::Primary),
            (MuscleKey::GluteMin, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["臀推", "臀冲", "臀桥"],
        act: Some(&[
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::GluteMin, Level::Stable),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["后踢", "踢腿"],
        act: Some(&[
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Hamstrings, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["内收", "夹腿"],
        act: Some(&[
            (MuscleKey::Adductors, Level::Primary),
            (MuscleKey::Hamstrings, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["举腿", "提膝"],
        act: Some(&[
            (MuscleKey::Abs, Level::Primary),
            (MuscleKey::Iliopsoas, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
            (MuscleKey::Lats, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["坐姿提踵", "屈膝提踵"],
        act: Some(&[
            (MuscleKey::Soleus, Level::Primary),
            (MuscleKey::Calves, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["提踵", "踮"],
        act: Some(&[
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::TibialisPost, Level::Stable),
            (MuscleKey::Fibularis, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["侧平板", "侧桥"],
        act: Some(&[
            (MuscleKey::Obliques, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["上斜俯卧撑", "手垫高俯卧撑"],
        act: Some(&[
            (MuscleKey::ChestLow, Level::Primary),
            (MuscleKey::ChestUp, Level::Stable),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::DeltAnt, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["脚垫高", "下斜俯卧撑"],
        act: Some(&[
            (MuscleKey::ChestUp, Level::Primary),
            (MuscleKey::ChestLow, Level::Stable),
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["上斜", "斜板"],
        act: Some(&[
            (MuscleKey::ChestUp, Level::Primary),
            (MuscleKey::ChestLow, Level::Stable),
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["前平举"],
        act: Some(&[
            (MuscleKey::DeltAnt, Level::Primary),
            (MuscleKey::ChestUp, Level::Stable),
            (MuscleKey::TrapsUp, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["侧平举", "中束提拉"],
        act: Some(&[
            (MuscleKey::DeltLat, Level::Primary),
            (MuscleKey::TrapsUp, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["颈桥", "卷颈", "颈部"],
        act: Some(&[
            (MuscleKey::Scm, Level::Primary),
            (MuscleKey::TrapsUp, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["双杠", "凳上臂屈伸", "椅式臂屈伸"],
        act: Some(&[
            (MuscleKey::Triceps, Level::Primary),
            (MuscleKey::ChestLow, Level::Assist),
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["臂屈伸", "下压", "三头", "碎颅"],
        act: Some(&[
            (MuscleKey::Triceps, Level::Primary),
            (MuscleKey::Forearm, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["卧推", "俯卧撑", "飞鸟", "夹胸", "推胸"],
        act: Some(&[
            (MuscleKey::ChestLow, Level::Primary),
            (MuscleKey::ChestUp, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["直立划船"],
        act: Some(&[
            (MuscleKey::DeltLat, Level::Primary),
            (MuscleKey::TrapsUp, Level::Assist),
            (MuscleKey::DeltAnt, Level::Stable),
            (MuscleKey::Forearm, Level::Stable),
        ]),
    },
    ActivationRule {
        // 「推肩」是 v2 最常见的写法（器械推肩 / 哑铃推肩），必须能命中。
        patterns: &["肩推", "推肩", "推举", "平举", "阿诺德"],
        act: Some(&[
            (MuscleKey::DeltAnt, Level::Primary),
            (MuscleKey::DeltLat, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::SerratusAnt, Level::Assist),
            (MuscleKey::TrapsUp, Level::Stable),
            (MuscleKey::TrapsLow, Level::Stable),
            (MuscleKey::DeltPost, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["划船机", "测功仪"],
        act: Some(&[
            (MuscleKey::Lats, Level::Primary),
            (MuscleKey::TeresMajor, Level::Assist),
            (MuscleKey::Rhomboids, Level::Assist),
            (MuscleKey::TrapsMid, Level::Assist),
            (MuscleKey::DeltPost, Level::Assist),
            (MuscleKey::TrapsLow, Level::Assist),
            (MuscleKey::Biceps, Level::Assist),
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::Hamstrings, Level::Stable),
            (MuscleKey::LowerBack, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["引体", "下拉", "划船"],
        act: Some(&[
            (MuscleKey::Lats, Level::Primary),
            (MuscleKey::TeresMajor, Level::Assist),
            (MuscleKey::Rhomboids, Level::Assist),
            (MuscleKey::TrapsMid, Level::Assist),
            (MuscleKey::DeltPost, Level::Assist),
            (MuscleKey::TrapsLow, Level::Assist),
            (MuscleKey::Biceps, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
            (MuscleKey::LowerBack, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["弯举", "锤式"],
        act: Some(&[
            (MuscleKey::Biceps, Level::Primary),
            (MuscleKey::Forearm, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["挺身", "山羊", "超伸"],
        act: Some(&[
            (MuscleKey::LowerBack, Level::Primary),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["壶铃", "摇摆"],
        act: Some(&[
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::LowerBack, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::QuadsLat, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
            (MuscleKey::Forearm, Level::Assist),
            (MuscleKey::TrapsUp, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["农夫", "搬运", "提握"],
        act: Some(&[
            (MuscleKey::Forearm, Level::Primary),
            (MuscleKey::TrapsUp, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::LowerBack, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["罗马尼亚", "直腿硬拉", "rdl"],
        act: Some(&[
            (MuscleKey::Hamstrings, Level::Primary),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::LowerBack, Level::Primary),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
            (MuscleKey::Lats, Level::Assist),
            (MuscleKey::TrapsUp, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["硬拉", "早安"],
        act: Some(&[
            (MuscleKey::Hamstrings, Level::Primary),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::LowerBack, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::Adductors, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
            (MuscleKey::Lats, Level::Assist),
            (MuscleKey::TrapsUp, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["跳箱", "深蹲跳", "跳蹲"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::QuadsMed, Level::Assist),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Stable),
            (MuscleKey::Plantaris, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["开合跳"],
        act: Some(&[
            (MuscleKey::DeltLat, Level::Primary),
            (MuscleKey::GluteMed, Level::Primary),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::TrapsUp, Level::Stable),
            (MuscleKey::Tibialis, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["波比"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::ChestLow, Level::Assist),
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
            (MuscleKey::Calves, Level::Assist),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["高抬腿"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::Iliopsoas, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
            (MuscleKey::Calves, Level::Assist),
            (MuscleKey::Soleus, Level::Stable),
            (MuscleKey::Tibialis, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["登阶", "台阶", "上凳"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Hamstrings, Level::Stable),
            (MuscleKey::Calves, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["深蹲", "蹲", "弓步", "保加利亚", "腿举", "哈克", "倒蹬"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::QuadsMed, Level::Assist),
            (MuscleKey::VastusIntermedius, Level::Assist),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::Adductors, Level::Assist),
            (MuscleKey::QuadratusFemoris, Level::Stable),
            (MuscleKey::LowerBack, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
            (MuscleKey::Calves, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["登山", "爬楼", "爬坡"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::Iliopsoas, Level::Assist),
            (MuscleKey::SerratusAnt, Level::Assist),
            (MuscleKey::DeltAnt, Level::Stable),
            (MuscleKey::Triceps, Level::Stable),
            (MuscleKey::Calves, Level::Assist),
            (MuscleKey::Tibialis, Level::Stable),
            (MuscleKey::Abs, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["快走", "健走", "步行", "散步"],
        act: Some(&[
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["hiit", "间歇"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::GluteMax, Level::Primary),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["空中自行车", "蹬车", "踏车"],
        act: Some(&[
            (MuscleKey::Abs, Level::Primary),
            (MuscleKey::Obliques, Level::Assist),
            (MuscleKey::Iliopsoas, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["转体", "旋转", "俄罗斯"],
        act: Some(&[
            (MuscleKey::Obliques, Level::Primary),
            (MuscleKey::Abs, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["死虫"],
        act: Some(&[
            (MuscleKey::Abs, Level::Primary),
            (MuscleKey::Obliques, Level::Assist),
            (MuscleKey::Iliopsoas, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["平板", "plank"],
        act: Some(&[
            (MuscleKey::Abs, Level::Primary),
            (MuscleKey::Obliques, Level::Stable),
            (MuscleKey::SerratusAnt, Level::Assist),
            (MuscleKey::GluteMax, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["卷腹", "仰卧", "核心", "腹", "crunch"],
        act: Some(&[
            (MuscleKey::Abs, Level::Primary),
            (MuscleKey::Obliques, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["跑"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Iliopsoas, Level::Assist),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Assist),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["爬绳", "战绳"],
        act: Some(&[
            (MuscleKey::Forearm, Level::Primary),
            (MuscleKey::DeltLat, Level::Assist),
            (MuscleKey::TrapsUp, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
            (MuscleKey::Lats, Level::Stable),
            (MuscleKey::DeltAnt, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["跳绳"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::Calves, Level::Primary),
            (MuscleKey::Soleus, Level::Assist),
            (MuscleKey::Tibialis, Level::Assist),
            (MuscleKey::Forearm, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["单车", "骑行", "自行车"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::QuadsLat, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::Hamstrings, Level::Stable),
            (MuscleKey::Calves, Level::Assist),
            (MuscleKey::Soleus, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["游泳"],
        act: Some(&[
            (MuscleKey::Lats, Level::Primary),
            (MuscleKey::DeltLat, Level::Assist),
            (MuscleKey::DeltPost, Level::Assist),
            (MuscleKey::TrapsLow, Level::Stable),
            (MuscleKey::TeresMajor, Level::Stable),
            (MuscleKey::Abs, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["篮球", "足球", "羽毛球", "网球", "乒乓", "排球", "球类"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Calves, Level::Assist),
            (MuscleKey::Tibialis, Level::Stable),
            (MuscleKey::DeltAnt, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["拳击", "搏击", "沙袋", "打拳"],
        act: Some(&[
            (MuscleKey::DeltAnt, Level::Assist),
            (MuscleKey::DeltLat, Level::Assist),
            (MuscleKey::Triceps, Level::Assist),
            (MuscleKey::Obliques, Level::Assist),
            (MuscleKey::Abs, Level::Assist),
            (MuscleKey::QuadsRec, Level::Assist),
            (MuscleKey::GluteMed, Level::Assist),
            (MuscleKey::Calves, Level::Assist),
        ]),
    },
    ActivationRule {
        patterns: &["椭圆"],
        act: Some(&[
            (MuscleKey::QuadsRec, Level::Primary),
            (MuscleKey::GluteMax, Level::Assist),
            (MuscleKey::Hamstrings, Level::Assist),
            (MuscleKey::GluteMed, Level::Stable),
            (MuscleKey::Calves, Level::Stable),
            (MuscleKey::Abs, Level::Stable),
        ]),
    },
    ActivationRule {
        patterns: &["伸展", "拉伸", "放松", "瑜伽", "热身", "泡沫轴"],
        act: None,
    },
];

/// 按动作名解析肌群激活表；无法识别时返回 `None`（不猜）。
///
/// 匹配按规则顺序短路（先专后泛），并忽略 ASCII 大小写。
#[must_use]
pub fn resolve_activation(name: &str) -> Option<BTreeMap<MuscleKey, Level>> {
    if name.is_empty() {
        return None;
    }
    let lowered = name.to_lowercase();
    for rule in RULES {
        if rule.patterns.iter().any(|p| lowered.contains(p)) {
            return rule
                .act
                .map(|pairs| pairs.iter().copied().collect::<BTreeMap<_, _>>());
        }
    }
    None
}
