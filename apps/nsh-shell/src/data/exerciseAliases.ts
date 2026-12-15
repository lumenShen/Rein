// 动作库的**口语别名**层。
//
// ## 为什么需要它
//
// 动作库的中文名是上游英文名的逐条直译，而健身房里说的是另一套词。最典型的是
// 「面拉」：数据集中它的英文名是 `cable standing rear delt row (with rope)`，直译成
// 「绳索站姿后束划船（绳柄）」——搜索「面拉」一条都搜不到，用户会以为动作库缺这个动作。
// 同类还有「蝴蝶机夹胸」「反向蝴蝶机」「中束提拉」「窄距卧推」「罗马尼亚硬拉」……
//
// ## 为什么是显式的表，不是自动扩展
//
// 自动扩展（拆词、同义词替换、拼音、向量检索）会产生**看起来对、其实错**的结果：
// 把「中束提拉」匹配到 `cable standing lift`（那是练腹的动作）比搜不到更糟。这里的每一条
// 都是对着 `name_en` 与 `target` 逐条核对后写下的，宁可少而准。
//
// ## 数据形状
//
// `ALIAS_ID_BY_TERM`：口语词 → 动作库 id（一个词对一条动作，命中即排在搜索结果最前）；
// `ALIAS_TERMS_BY_ID`：动作库 id → 这个词也适用的口语名（一个动作可以有多个说法）。
//
// 两者从同一份 `ALIASES` 派生，所以不存在「只在一边登记」的半条别名。
// 新增别名时在 `ALIASES` 里加一行，`tests/exercise-aliases.test.mjs` 会校验 id 存在。

/** 一条别名：口语说法 → 动作库 id。 */
interface ExerciseAlias {
  /** 用户在搜索框里会打的词（不含空白与英文大小写差异，匹配时会归一化）。 */
  readonly term: string;
  /** 动作库 id；必须存在，由测试与启动校验保证。 */
  readonly id: string;
  /** 为什么是这条——给后来的人看的依据，不参与匹配。 */
  readonly note?: string;
}

/**
 * 口语别名表。
 *
 * 只收「用户真的会这样搜、而且库里确实有同一条动作」的词。每条都核对过 `name_en` 与
 * `target`：比如「中束提拉」对 `cable upright row`（target=delts），不是对
 * `cable standing lift`（那是腰腹）。
 */
const ALIASES: readonly ExerciseAlias[] = [
  // ── 肩 / 后束 ──────────────────────────────────────────────────────────
  { term: "面拉", id: "0233", note: "cable standing rear delt row (with rope)，直译成了后束划船" },
  { term: "绳索面拉", id: "0233" },
  { term: "站姿面拉", id: "0233" },
  { term: "高位面拉", id: "0233" },
  { term: "跪姿面拉", id: "3697", note: "cable kneeling rear delt row (with rope)" },
  { term: "面拉绳", id: "0233" },
  { term: "绳柄面拉", id: "0233" },
  { term: "后束划船", id: "0233" },
  { term: "中束提拉", id: "0246", note: "cable upright row（target=delts）；不是 0230 standing lift（那是腰腹）" },
  { term: "绳索提拉", id: "0246" },
  { term: "绳索直立划船", id: "0246" },
  { term: "直立划船", id: "0120", note: "杠铃版；绳索版见 0246" },
  { term: "反向蝴蝶机", id: "0602", note: "lever seated reverse fly" },
  { term: "蝴蝶机反向飞鸟", id: "0602" },
  { term: "蝴蝶机后束", id: "0602" },
  { term: "反向飞鸟", id: "0383", note: "哑铃版；器械版见 0602" },
  { term: "俯身飞鸟", id: "0383" },
  { term: "俯身反向飞鸟", id: "0378" },
  { term: "侧平举", id: "0334" },
  { term: "哑铃侧平举", id: "0334" },
  { term: "前平举", id: "0310" },
  { term: "肩推", id: "0405", note: "哑铃坐姿肩推；杠铃过头推举见 0091" },
  { term: "坐姿肩推", id: "0405" },
  { term: "杠铃肩推", id: "0091" },
  { term: "过头推举", id: "0091" },
  { term: "军事推举", id: "0091" },
  { term: "耸肩", id: "0095" },
  { term: "阿诺德推举", id: "2137" },
  { term: "阿诺德", id: "2137" },
  { term: "肩外旋", id: "0235" },
  { term: "外旋", id: "0235" },
  { term: "Y字举", id: "3541" },
  { term: "y举", id: "3541" },

  // ── 胸 ────────────────────────────────────────────────────────────────
  { term: "蝴蝶机夹胸", id: "0596", note: "lever seated fly：器械夹胸机（pec deck）" },
  { term: "蝴蝶机", id: "0596" },
  { term: "器械夹胸", id: "0596" },
  { term: "夹胸机", id: "0596" },
  { term: "坐姿夹胸", id: "0596" },
  { term: "龙门架夹胸", id: "0227", note: "cable standing fly（绳索站姿飞鸟）" },
  { term: "绳索夹胸", id: "0227" },
  { term: "绳索交叉夹胸", id: "1269" },
  { term: "交叉夹胸", id: "1269" },
  { term: "飞鸟", id: "0308", note: "哑铃平躺；上斜见 0319" },
  { term: "哑铃飞鸟", id: "0308" },
  { term: "上斜飞鸟", id: "0319" },
  { term: "卧推", id: "0025" },
  { term: "平板卧推", id: "0025" },
  { term: "上斜卧推", id: "0047" },
  { term: "下斜卧推", id: "0033" },
  { term: "哑铃卧推", id: "0289" },
  { term: "窄距卧推", id: "0030" },
  { term: "器械推胸", id: "0577" },
  { term: "坐姿推胸", id: "0577" },
  { term: "上斜推胸", id: "1299" },
  { term: "双杠臂屈伸", id: "0251", note: "胸肌版；三头版见 0814" },
  { term: "臂屈伸", id: "0251" },

  // ── 背 ────────────────────────────────────────────────────────────────
  { term: "引体", id: "0652" },
  { term: "引体向上", id: "0652" },
  { term: "高位下拉", id: "2330" },
  { term: "下拉", id: "2330" },
  { term: "直臂下拉", id: "0238" },
  { term: "直臂下压", id: "0199" },
  { term: "划船", id: "0861", note: "坐姿绳索划船；俯身杠铃见 0027" },
  { term: "坐姿划船", id: "0861" },
  { term: "绳索划船", id: "0861" },
  { term: "俯身划船", id: "0027" },
  { term: "杠铃划船", id: "0027" },
  { term: "单臂划船", id: "0064" },
  { term: "T杠划船", id: "1349" },
  { term: "t杠划船", id: "1349" },
  { term: "潘德利划船", id: "3017" },
  { term: "硬拉", id: "0032" },
  { term: "传统硬拉", id: "0032" },
  { term: "罗马尼亚硬拉", id: "0085" },
  { term: "RDL", id: "0085" },
  { term: "rdl", id: "0085" },
  { term: "直腿硬拉", id: "0116" },
  { term: "山羊挺身", id: "0489" },
  { term: "背屈伸", id: "0489" },

  // ── 腿 / 臀 ───────────────────────────────────────────────────────────
  { term: "深蹲", id: "0043", note: "杠铃全幅深蹲（back squat）" },
  { term: "杠铃深蹲", id: "0043" },
  { term: "后蹲", id: "0043" },
  { term: "前蹲", id: "0042" },
  { term: "高脚杯深蹲", id: "0534" },
  { term: "史密斯深蹲", id: "0770" },
  { term: "哈克深蹲", id: "0743", note: "雪橇机哈克；杠铃版见 0046" },
  { term: "倒蹬", id: "0739", note: "sled 45° leg press，直译成了雪橇机 45 度腿举" },
  { term: "倒蹬机", id: "0739" },
  { term: "腿举", id: "0739" },
  { term: "腿举机", id: "0739" },
  { term: "腿屈伸", id: "0585" },
  { term: "腿弯举", id: "0599", note: "器械坐姿腿弯举" },
  { term: "坐姿腿弯举", id: "0599" },
  { term: "髋外展", id: "0597" },
  { term: "髋内收", id: "0598" },
  { term: "分腿蹲", id: "0099", note: "杠铃单腿分腿蹲" },
  { term: "弓步蹲", id: "0054", note: "杠铃弓步（lunge）" },
  { term: "箭步蹲", id: "0054" },
  { term: "弓步", id: "0054" },
  { term: "臀桥", id: "1409" },
  { term: "臀推", id: "0058", note: "barbell lying lifting (on hip)" },
  { term: "臀冲", id: "0058" },
  { term: "早安式", id: "0044" },
  { term: "提踵", id: "1372", note: "杠铃站姿提踵；坐姿见 1371" },
  { term: "站姿提踵", id: "1372" },
  { term: "坐姿提踵", id: "1371" },
  { term: "壶铃摆荡", id: "0549" },
  { term: "摆荡", id: "0549" },
  { term: "农夫行走", id: "2133" },

  // ── 手臂 ──────────────────────────────────────────────────────────────
  { term: "弯举", id: "0031", note: "杠铃弯举" },
  { term: "杠铃弯举", id: "0031" },
  { term: "锤式弯举", id: "0313" },
  { term: "三头下压", id: "0201" },
  { term: "绳索下压", id: "0201" },
  { term: "下压", id: "0201" },
  { term: "碎颅者", id: "0060" },
  { term: "碎颅", id: "0060" },
  { term: "仰卧臂屈伸", id: "0060" },

  // ── 腹 / 核心 ─────────────────────────────────────────────────────────
  { term: "悬垂举腿", id: "0472" },
  { term: "举腿", id: "0472" },
  { term: "健腹轮", id: "0857" },
  { term: "腹肌轮", id: "0857" },
  { term: "俄罗斯转体", id: "0687" },
  { term: "转体", id: "0687" },
  { term: "卷腹", id: "0873", note: "绳索反向卷腹" },
  { term: "平板支撑", id: "2135", note: "负重前平板支撑；徒手转体版见 0464" },
  { term: "plank", id: "2135" },

  // ── 有氧 / 功能性 ─────────────────────────────────────────────────────
  { term: "波比", id: "1160" },
  { term: "波比跳", id: "1160" },
  { term: "burpee", id: "1160" },
  { term: "战绳", id: "0128" },
  { term: "熊爬", id: "3360" },
  { term: "跳绳", id: "2612" },
  { term: "土耳其起立", id: "0551" },
];

/**
 * 索引：动作库 id → 这个动作的全部口语别名（按登记顺序，去重）。
 *
 * 搜索时用它给命中别名的那条动作加权：同一个词既命中官方名、又命中别名时，别名命中的
 * 那条排前面（例如搜「面拉」时 0233 之首）。
 */
export const ALIAS_TERMS_BY_ID: ReadonlyMap<string, readonly string[]> = (() => {
  const byId = new Map<string, string[]>();
  for (const alias of ALIASES) {
    const term = normalizeAlias(alias.term);
    if (term.length === 0) continue;
    const list = byId.get(alias.id) ?? [];
    if (!list.includes(term)) list.push(term);
    byId.set(alias.id, list);
  }
  return byId;
})();

/** 归一化：小写 + 去所有空白。英文别名大小写与空格都不该影响命中。 */
export function normalizeAlias(term: string): string {
  return term.toLowerCase().replace(/\s+/g, "");
}

/** 这条动作的口语别名（没有就是空数组）。 */
export function aliasesOf(id: string): readonly string[] {
  return ALIAS_TERMS_BY_ID.get(id) ?? [];
}

/**
 * 这个搜索词命中的动作 id（可能多个：同一个说法可以指向不同器械版本）。
 *
 * 只做**整词**匹配：`面拉` 命中，`面` 不命中。别名表很短，逐个比也很快。
 */
export function aliasTargets(needle: string): readonly string[] {
  const term = normalizeAlias(needle);
  if (term.length === 0) return [];
  const ids: string[] = [];
  for (const [id, terms] of ALIAS_TERMS_BY_ID) {
    if (terms.includes(term)) ids.push(id);
  }
  return ids;
}

/** 全部别名条目的数量（诊断 / 测试用）。 */
export const ALIAS_COUNT = ALIASES.length;
