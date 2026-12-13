// 负重口径（Load Basis）：**这个重量数字该怎么读**。
//
// 同一个「40」在挂片器械上是每侧、在插片器械上是插销读数、在杠铃上是含杠总重、
// 在哑铃上是每只、在助力器械上是减重（越大越轻）。数字一样，物理量不一样——
// 用户站在器械前按错口径就挂错片。
//
// 口径不描述动作，只描述「这个数字怎么读」，所以它是**可被用户覆盖**的：
// 同一个动作在不同健身房可以是两种器械（插片 / 挂片），动作库推断只给暂定值。
//
// 纪律（移植自 v2 `src/utils/loadBasis.ts`，见其 `docs/design/weight-load-basis.md`）：
//  - 推断只处理能看见器械的情况：`assist` / `band` 永远不由推断产出；
//  - 操作数优先：挂片显示每侧、哑铃显示每只、杠铃显示含杠总重；
//    合计 / 含杠 / 档位只当灰字副标，永远不做第二个大字号 kg；
//  - 统计口径统一：`workload` 是等效负荷，容量 / e1RM / PR 一律按它算；
//  - **换口径不换负荷**：`convertLoad` 保证「每侧 20」切成「含杠」仍是同一副片子。

/** 七种读法。`null` 表示这类动作根本不涉及负重（计时 / 有氧 / 拉伸）。 */
export const LOAD_BASES = ["stack", "side", "total", "hand", "assist", "band", "bw"] as const;

export type LoadBasis = (typeof LOAD_BASES)[number];

/** 一个动作的负重口径配置。推断值 `inferred: true`，用户改过为 `false`。 */
export interface LoadSetup {
  /** null = 不涉及负重：不要显示任何重量 */
  readonly basis: LoadBasis | null;
  /** 杆重 kg（`total` 用）：标准杆 20 / EZ 杆 10；哑铃与无杆器械为 0 */
  readonly barKg: number;
  /** 左右可独立记录（单臂 / 单腿）；开启后单组只覆盖一侧 */
  readonly unilateral: boolean;
  /** 单侧可用片库存（kg，`side` / `total` 用），降序 */
  readonly plateStock: readonly number[];
  /** 取整步进 kg；0 = 不取整（挂片由片组合决定，不用常数） */
  readonly step: number;
  /** 推断值尚未被用户确认（插片 / 挂片都常见的机器） */
  readonly pendingConfirm: boolean;
  /** 是否由推断得来 */
  readonly inferred: boolean;
}

/** 一次「读法」渲染结果：主数字 + 单位 + 副标 + 统计口径的等效负荷。 */
export interface LoadReadout {
  /** 主数字（操作数优先：挂片=每侧、哑铃=每只、杠铃=总重） */
  readonly main: string;
  /** 单位；自重动作为空 */
  readonly unit: string;
  /** 灰字副标：给合计 / 含杠 / 档位等换算 */
  readonly sub: string;
  /** 读法徽标（每侧 / 含杠 / 每只 / 读数 / 减重 / 带 / 自重 / 无负重） */
  readonly chip: string;
  /** 等效负荷：容量、e1RM、PR 一律按它算 */
  readonly workload: number;
}

/** 单侧默认片库存（kg，一片的量），降序。 */
export const DEFAULT_PLATE_STOCK: readonly number[] = [20, 15, 10, 5, 2.5, 1.25];

/** 标准奥杆；挂片机的挂片臂按 0 算（器械自重不入账）。 */
export const DEFAULT_BAR_KG = 20;

/** EZ 曲杆比直杆轻：默认按 10kg 算。 */
export const EZ_BAR_KG = 10;

/** 读法徽标文案（口径 → 这个词）。 */
export const LOAD_CHIP_LABELS: Readonly<Record<LoadBasis, string>> = {
  stack: "读数",
  side: "每侧",
  total: "含杠",
  hand: "每只",
  assist: "减重",
  band: "带",
  bw: "自重",
};

/** 不涉及负重的器械（有氧 / 拉伸 / 平衡垫）：显示层据此不画重量输入。 */
const UNLOADED_EQUIPMENT: readonly string[] = [
  "stationary bike",
  "elliptical machine",
  "stepmill machine",
  "skierg machine",
  "upper body ergometer",
  "roller",
  "bosu ball",
  "stability ball",
  "rope",
];

/** 挂片式器械：读法在「每侧」与「含杠总重」之间二选一。 */
const PLATE_LOADED_EQUIPMENT: readonly string[] = [
  "barbell",
  "olympic barbell",
  "ez barbell",
  "trap bar",
  "smith machine",
  "sled machine",
];

/** 双手各持一件的器械：读法在「每只」与「一对总重」之间二选一。 */
const HANDHELD_EQUIPMENT: readonly string[] = ["dumbbell", "kettlebell", "medicine ball"];

/**
 * 插片式与挂片式都常见的机器（真实健身房里两种形态都存在）。
 *
 * 只收这类：问一次值得，问错代价大。蝴蝶机夹胸、腿屈伸、腿弯举在真实健身房
 * 几乎清一色插片，把它们也标成「待确认」只会多问几次没用的问题。
 */
function isDualFormMachine(name: string): boolean {
  return (
    name.includes("推胸") ||
    name.includes("站姿提踵") ||
    name.includes("腿举") ||
    name.includes("哈克") ||
    name.includes("臀推")
  );
}

/**
 * 推断一个动作的负重口径。
 *
 * `equipment` 用的是动作库的原始英文值（`barbell` / `dumbbell` / `leverage machine` …），
 * `name` 用中文名：双形态机器与单臂动作只能从名字里认。
 */
/**
 * 从中文动作名推断负重读法。
 *
 * 只在器材字段为空/认不出时使用（见 `inferLoadSetup` 的 `default` 分支）。
 * v2 的历史动作名不在 1324 条动作库里，没有 `equipment`，只能靠名字。
 *
 * 顺序很重要：先判断「挂片」（杠铃类），再判断「手持」，最后「插片」。
 * 「史密斯卧推」同时含「推」与「史密斯」，先命中挂片才对。
 */
function inferFromChineseName(name: string): Partial<LoadSetup> | null {
  if (name.length === 0) {
    return null;
  }
  if (/史密斯|杠铃|EZ|曲杆/.test(name)) {
    return { basis: "side", barKg: DEFAULT_BAR_KG, step: 2.5 };
  }
  if (/哑铃|壶铃/.test(name)) {
    return { basis: "hand", barKg: 0, step: 2.5 };
  }
  if (/绳索|龙门|滑轮|钢索/.test(name)) {
    return { basis: "stack", barKg: 0, step: 5 };
  }
  if (/器械|蝴蝶机|哈克|倒蹬|推胸机|腿屈伸|腿弯举|髋/.test(name)) {
    return { basis: "stack", barKg: 0, step: 5 };
  }
  if (/自重|徒手|俯卧撑|引体|悬垂/.test(name)) {
    return { basis: "bw", barKg: 0, step: 0 };
  }
  return null;
}

export function inferLoadSetup(equipment: string, name: string): LoadSetup {
  const base: LoadSetup = {
    basis: null,
    barKg: DEFAULT_BAR_KG,
    unilateral: false,
    plateStock: DEFAULT_PLATE_STOCK,
    step: 0,
    pendingConfirm: false,
    inferred: true,
  };

  if (UNLOADED_EQUIPMENT.includes(equipment)) {
    return base;
  }
  if (PLATE_LOADED_EQUIPMENT.includes(equipment)) {
    // 史密斯机多数是挂片，但也有插片式：按挂片暂定并等用户确认。
    return {
      ...base,
      basis: "side",
      barKg: equipment === "ez barbell" ? EZ_BAR_KG : DEFAULT_BAR_KG,
      pendingConfirm: equipment === "smith machine",
    };
  }
  if (HANDHELD_EQUIPMENT.includes(equipment)) {
    return { ...base, basis: "hand", barKg: 0, step: 2 };
  }
  switch (equipment) {
    case "leverage machine":
      return isDualFormMachine(name)
        ? { ...base, basis: "side", pendingConfirm: true }
        : { ...base, basis: "stack" };
    case "cable":
      if (name.includes("单臂") || name.includes("单侧")) {
        return { ...base, basis: "side", unilateral: true };
      }
      return { ...base, basis: "stack" };
    case "band":
    case "resistance band":
      return { ...base, basis: "band" };
    case "assisted":
      return { ...base, basis: "assist" };
    case "body weight":
    case "weighted":
      return { ...base, basis: "bw" };
    default: {
      // 器械字段为空（v2 迁移来的动作名在 1324 条库里查不到）时，从中文名推。
      // 不回退的话「反向蝴蝶机飞鸟」会被标成「自重」，用户就没法填配重了。
      const byName = inferFromChineseName(name);
      if (byName !== null) {
        return { ...base, ...byName };
      }
      // 真认不出才按自重：少显示一个重量输入，比猜错口径安全。
      return { ...base, basis: "bw" };
    }
  }
}

/**
 * 用户覆盖口径：同一副片子换一种读法。
 *
 * `pendingConfirm` 一并清掉——用户已经明确表态了，再问一次就是骚扰。
 */
export function withBasis(setup: LoadSetup, basis: LoadBasis): LoadSetup {
  return { ...setup, basis, pendingConfirm: false, inferred: false };
}

/**
 * 这个口径下用户还能切到哪些读法（语义偏好）。
 *
 * 只有「单边 / 总重」确实二义的器械才给两个选项：挂片类 `total ⇄ side`，
 * 手持类 `hand ⇄ total`。插片读数、减重、带号没有二义，不给切换。
 */
export function basisAlternatives(setup: LoadSetup): readonly LoadBasis[] {
  switch (setup.basis) {
    case "side":
      return ["side", "total"];
    case "total":
      return setup.barKg > 0 ? ["total", "side"] : ["total", "hand"];
    case "hand":
      return ["hand", "total"];
    default:
      return setup.basis === null ? [] : [setup.basis];
  }
}

/**
 * 同一物理负荷在两种口径之间换算。
 *
 * 换算只对「单边 ⇄ 总重」这一对成立，其它口径组合原样返回——把插销读数
 * 折算成每侧片重是瞎猜，宁可不换。
 *
 * @param barKg `total` 里的杆重；手持器械（哑铃一对）传 0。
 */
export function convertLoad(
  kg: number,
  from: LoadBasis,
  to: LoadBasis,
  barKg: number = DEFAULT_BAR_KG,
): number {
  if (from === to || kg <= 0) {
    return kg;
  }
  const perSide = (): number => {
    if (from === "side") return kg;
    if (from === "hand") return kg;
    return Math.max(0, (kg - barKg) / 2);
  };
  const total = (): number => {
    if (from === "total") return kg;
    return perSide() * 2 + barKg;
  };
  if (to === "side" || to === "hand") {
    return perSide();
  }
  if (to === "total") {
    return total();
  }
  return kg;
}

/** 杠铃总重 → 每侧片重（负数按 0：空杆也不算负片）。 */
export function perSideOf(totalKg: number, barKg: number): number {
  return Math.max(0, (totalKg - barKg) / 2);
}

/**
 * 等效负荷：容量 / e1RM / PR 的统一口径。
 *
 * `assist` / `band` 恒为 0（助力与弹力带不能与杠铃负荷相加）；
 * `bw` 只算附加负重（纯自重为 0，次数另行统计）。
 */
export function workloadOf(kg: number | null, setup: LoadSetup): number {
  if (kg === null || kg <= 0) {
    return 0;
  }
  switch (setup.basis) {
    case "side":
    case "hand":
      return setup.unilateral ? kg : kg * 2;
    case "assist":
    case "band":
      return 0;
    default:
      return kg;
  }
}

/** 重量数字的写法：整数不带小数，1.25 这种细粒度不被一位小数截成 1.3。 */
export function fmtKg(value: number): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** 片组合 → 「10 + 10 + 2.5」。 */
export function fmtPlates(plates: readonly number[]): string {
  if (plates.length === 0) {
    return "未挂片";
  }
  const counts = new Map<number, number>();
  for (const plate of plates) {
    counts.set(plate, (counts.get(plate) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[0] - left[0])
    .map(([plate, count]) => (count > 1 ? `${fmtKg(plate)}×${count}` : fmtKg(plate)))
    .join(" + ");
}

/**
 * 把一个重量数字按口径读出来。
 *
 * 主数字永远是**操作数**（用户在器械前要做的那个数），合计 / 含杠 / 档位只进副标。
 *
 * @param perSidePlates `total` 口径下每侧的片组合（由调用方用 `solvePlates` 解出）；
 *   传 `null` 表示没有可解的方案（目标比空杆还轻），副标只写每侧片重。
 */
export function readLoad(
  kg: number | null,
  setup: LoadSetup,
  perSidePlates: readonly number[] | null = null,
): LoadReadout {
  const chip = setup.basis === null ? "无负重" : LOAD_CHIP_LABELS[setup.basis];

  if (setup.basis === null) {
    return { main: "—", unit: "", sub: "这类动作不记重量", chip, workload: 0 };
  }
  if (kg === null || (kg <= 0 && setup.basis !== "bw")) {
    return { main: "—", unit: "", sub: hintOf(setup), chip, workload: 0 };
  }

  const number = fmtKg(kg);
  switch (setup.basis) {
    case "stack":
      return { main: number, unit: "kg", sub: "插片档位", chip, workload: workloadOf(kg, setup) };
    case "side": {
      const total = setup.unilateral ? kg : kg * 2;
      return {
        main: number,
        unit: "kg/侧",
        sub: setup.unilateral ? "仅这一侧" : `合计 ${fmtKg(total)} kg`,
        chip,
        workload: workloadOf(kg, setup),
      };
    }
    case "total": {
      const per = perSideOf(kg, setup.barKg);
      // 杆重为 0 的是「一对总重」（哑铃 / 壶铃）：副标给每只，不说「含杠 0」。
      const head = setup.barKg > 0 ? `含杠 ${fmtKg(setup.barKg)} · 每侧 ${fmtKg(per)}` : `每只 ${fmtKg(per)}`;
      const plates = perSidePlates === null || perSidePlates.length <= 1 ? "" : `（${fmtPlates(perSidePlates)}）`;
      return { main: number, unit: "kg", sub: `${head}${plates}`, chip, workload: workloadOf(kg, setup) };
    }
    case "hand":
      return {
        main: number,
        unit: "kg/只",
        sub: setup.unilateral ? "仅这一侧" : `一对 ${fmtKg(kg * 2)} kg`,
        chip,
        workload: workloadOf(kg, setup),
      };
    case "assist":
      return { main: `减 ${number}`, unit: "kg", sub: "越大越轻 · 不计容量", chip, workload: 0 };
    case "band":
      return { main: number, unit: "号带", sub: "阻力随拉伸变化 · 不计容量", chip, workload: 0 };
    case "bw":
      return kg > 0
        ? { main: number, unit: "kg", sub: "自重 + 附加负重", chip, workload: kg }
        : { main: "自重", unit: "", sub: "无附加负重", chip, workload: 0 };
    default:
      return { main: number, unit: "kg", sub: "", chip, workload: kg };
  }
}

/** 没有数字时的口径提示（首次记录 / 未填）。 */
function hintOf(setup: LoadSetup): string {
  switch (setup.basis) {
    case "side":
      return "按每侧挂片记录";
    case "total":
      return setup.barKg > 0 ? "按含杠总重记录" : "按一对总重记录";
    case "hand":
      return "按每只记录";
    case "stack":
      return "按插销读数记录";
    case "assist":
      return "按减重记录（越大越轻）";
    case "band":
      return "按带号记录";
    default:
      return "自重";
  }
}
