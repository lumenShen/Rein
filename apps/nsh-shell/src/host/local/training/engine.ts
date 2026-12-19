import type { ActivationLevel, ActivationMap, MuscleKey, ScoreGroupKey, VolumeTarget } from "./data.ts";
import { SCORE_GROUPS, GROUP_BY_MUSCLE, EQUIPMENT_RULES } from "./data.ts";
import { ACTIVATION_RULES } from "./activationRules.ts";


export function activationWeight(level: ActivationLevel): number {
  if (level === 3) return 1.0;
  if (level === 2) return 0.5;
  return 0.25;
}

export function scoreGroupOf(muscle: MuscleKey): ScoreGroupKey {
  return GROUP_BY_MUSCLE[muscle];
}

export function resolveActivation(name: string): ActivationMap | null {
  if (!name) return null;
  const lowered = name.toLowerCase();
  for (const rule of ACTIVATION_RULES) {
    if (rule.patterns.some((pattern) => lowered.includes(pattern))) {
      if (rule.act === null) return null;
      return new Map(rule.act);
    }
  }
  return null;
}

export function musclesFromTarget(target: string): ActivationMap {
  const map: ActivationMap = new Map();
  switch (target.trim().toLowerCase()) {
    case "abs":
      map.set("abs", 3);
      map.set("obliques", 2);
      break;
    case "pectorals":
      map.set("chest-low", 3);
      map.set("chest-up", 2);
      break;
    case "biceps":
      map.set("biceps", 3);
      map.set("forearm", 2);
      break;
    case "triceps":
      map.set("triceps", 3);
      break;
    case "delts":
      map.set("delt-ant", 3);
      map.set("delt-lat", 2);
      map.set("delt-post", 2);
      break;
    case "lats":
      map.set("lats", 3);
      map.set("teres-major", 2);
      break;
    case "upper back":
      map.set("rhomboids", 3);
      map.set("traps-mid", 2);
      map.set("teres-major", 2);
      break;
    case "traps":
      map.set("traps-up", 3);
      map.set("traps-mid", 2);
      break;
    case "spine":
      map.set("lower-back", 3);
      break;
    case "glutes":
      map.set("glute-max", 3);
      map.set("glute-med", 2);
      break;
    case "abductors":
      map.set("glute-med", 3);
      break;
    case "adductors":
      map.set("adductors", 3);
      break;
    case "quads":
      map.set("quads-rec", 3);
      map.set("quads-lat", 2);
      map.set("quads-med", 2);
      break;
    case "hamstrings":
      map.set("hamstrings", 3);
      break;
    case "calves":
      map.set("calves", 3);
      map.set("soleus", 2);
      break;
    case "forearms":
      map.set("forearm", 3);
      break;
    case "serratus anterior":
      map.set("serratus-ant", 3);
      break;
    case "levator scapulae":
      map.set("traps-up", 3);
      break;
    default:
      break;
  }
  return map;
}

export function equipmentOf(name: string): string | null {
  for (const [needle, equipment] of EQUIPMENT_RULES) {
    if (name.includes(needle)) return equipment;
  }
  return null;
}

export function weightStepFor(name: string): number {
  if (
    name.includes("器械") ||
    name.includes("蝴蝶机") ||
    name.includes("哈克") ||
    name.includes("倒蹬") ||
    name.includes("绳索") ||
    name.includes("龙门") ||
    name.includes("滑轮")
  ) {
    return 5;
  }
  if (name.includes("自重") || name.includes("空手")) {
    return 0;
  }
  return 2.5;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

// modularity-allow: 这里的 clamp 必须让 NaN 原样传播——容量校验器靠 NaN
// 判定「输入非法」，而 ui/format.ts 的 clamp 会把非有限值收敛到 lo，语义不同。
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function fmtNum(value: number): string {
  return Number.isInteger(value) ? String(value) : String(round1(value));
}

export function fmtAdvice(value: number): string {
  const rounded = round1(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function parseYmdDays(ymd: string): number {
  const parts = ymd.split("-").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000);
}

export function formatYmdFromDays(days: number): string {
  const d = new Date(days * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDaysYmd(ymd: string, delta: number): string {
  return formatYmdFromDays(parseYmdDays(ymd) + delta);
}

export function daysBetweenYmd(from: string, to: string): number {
  return parseYmdDays(to) - parseYmdDays(from);
}

export function todayYmd(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function musclesFor(name: string, target: string | undefined): ActivationMap {
  if (target) {
    const byTarget = musclesFromTarget(target);
    if (byTarget.size > 0) return byTarget;
  }
  return resolveActivation(name) ?? new Map();
}

/* ───────────────────── e1RM 与建议公式 ───────────────────── */

export const MAX_E1RM_REPS = 20;

export function estimateOneRepMax(weightKg: number, reps: number): number {
  if (!Number.isFinite(weightKg) || !Number.isFinite(reps) || weightKg <= 0 || reps <= 0) {
    return 0;
  }
  if (reps > MAX_E1RM_REPS) return 0;
  return reps > 12 ? (weightKg * 36) / (37 - reps) : weightKg * (1 + reps / 30);
}

export function weightForReps(e1rm: number, reps: number): number {
  if (!Number.isFinite(e1rm) || !Number.isFinite(reps) || e1rm <= 0 || reps <= 0) {
    return 0;
  }
  if (reps > MAX_E1RM_REPS) return 0;
  return reps > 12 ? (e1rm * (37 - reps)) / 36 : e1rm / (1 + reps / 30);
}

export function roundToStep(kg: number, step: number): number {
  if (!Number.isFinite(kg)) return kg;
  if (!(step > 0)) return round1(kg);
  return Math.round(Math.floor(kg / step + 1e-6) * step * 10) / 10;
}

export function weightedBaseline(e1rms: readonly number[]): number | null {
  const recent = e1rms.length > 3 ? e1rms.slice(e1rms.length - 3) : e1rms;
  if (recent.length === 0) return null;
  const weights = recent.length === 3 ? [0.2, 0.3, 0.5] : recent.length === 2 ? [0.35, 0.65] : [1.0];
  let sum = 0;
  let totalWeight = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const w = weights[i] ?? 0.5;
    sum += recent[i] * w;
    totalWeight += w;
  }
  return totalWeight > 0 ? sum / totalWeight : null;
}

export function recoveryFactor(hoursSince: number | null): number {
  if (hoursSince === null || !Number.isFinite(hoursSince)) return 1.0;
  if (hoursSince < 24) return 0.9;
  if (hoursSince < 48) return 0.95;
  if (hoursSince < 72) return 1.0;
  if (hoursSince < 120) return 1.02;
  return 0.98;
}

export function equipmentFamily(equipment: string | null): "free" | "guided" | "other" {
  if (
    equipment === "barbell" ||
    equipment === "dumbbell" ||
    equipment === "ez barbell" ||
    equipment === "kettlebell"
  ) {
    return "free";
  }
  if (
    equipment === "cable" ||
    equipment === "leverage machine" ||
    equipment === "machine" ||
    equipment === "smith" ||
    equipment === "smith machine"
  ) {
    return "guided";
  }
  return "other";
}

export function equipmentFactor(from: string | null, to: string | null): number {
  if (!from || !to || from === to) return 1.0;
  const isFree = (e: string) => e === "barbell" || e === "dumbbell" || e === "ez barbell" || e === "smith";
  const isGuided = (e: string) => e === "cable" || e === "leverage machine" || e === "machine";
  if (isFree(from) && isFree(to)) return 0.85;
  if (isFree(from) && isGuided(to)) return 0.9;
  if (isGuided(from) && isFree(to)) return 1.1;
  return 1.0;
}

export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function learnedOrDefaultFactor(
  group: ScoreGroupKey,
  from: string | null,
  to: string | null,
  e1rms: ReadonlyMap<ScoreGroupKey, { readonly free: number[]; readonly guided: number[] }>,
): number {
  const fromFam = equipmentFamily(from);
  const toFam = equipmentFamily(to);
  if (fromFam === toFam) return equipmentFactor(from, to);
  const entry = e1rms.get(group);
  if (entry && entry.free.length >= 2 && entry.guided.length >= 2) {
    const freeMed = medianOf(entry.free);
    const guidedMed = medianOf(entry.guided);
    if (freeMed !== null && guidedMed !== null && freeMed > 0) {
      const ratio = Math.max(0.01, clamp(guidedMed / freeMed, 0.5, 1.8));
      if (toFam === "guided") return ratio;
      if (toFam === "free") return 1 / ratio;
    }
  }
  return equipmentFactor(from, to);
}

/* ───────────────────── 练够分（热力图） ───────────────────── */

export const SCORE_BANDS: readonly { readonly min: number; readonly label: string }[] = [
  { min: 100, label: "运动充分" },
  { min: 90, label: "高度充分" },
  { min: 75, label: "足够" },
  { min: 60, label: "基本够" },
  { min: 40, label: "不够" },
  { min: 0, label: "明显不足" },
];

export function scoreBandLabel(score: number): string {
  return (SCORE_BANDS.find((band) => score >= band.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).label;
}

export function heatLevelOf(score: number, sets: number): number {
  if (!(sets > 0)) return 0;
  if (score >= 90) return 4;
  if (score >= 75) return 3;
  if (score >= 60) return 2;
  return 1;
}

export function freqScoreBulk(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 55;
  if (count === 2 || count === 3) return 100;
  if (count === 4) return 85;
  return 70;
}

export function setsScoreBulk(sets: number): number {
  if (sets <= 0) return 0;
  if (sets <= 4) return 30;
  if (sets <= 9) return 60;
  if (sets <= 14) return 85;
  if (sets <= 20) return 100;
  if (sets <= 24) return 85;
  return 60;
}

export function repsScoreBulk(avgReps: number): number {
  if (avgReps <= 5) return 50;
  if (avgReps <= 12) return 100;
  if (avgReps <= 20) return 85;
  if (avgReps <= 30) return 60;
  return 40;
}

export function weightScoreOf(avgWeight: number | null, baseWeight: number | null): number {
  if (avgWeight === null || avgWeight <= 0) return 50;
  if (baseWeight === null || baseWeight <= 0) return 70;
  const ratio = avgWeight / baseWeight;
  if (ratio >= 1.05) return 100;
  if (ratio >= 0.95) return 80;
  if (ratio >= 0.85) return 60;
  return 40;
}

export interface NormalizedSet {
  readonly date: string;
  readonly name: string;
  readonly weightKg: number;
  readonly reps: number;
  readonly workoutId: number;
}

interface HeatmapResult {
  readonly average: number;
  readonly summary: string;
  readonly trained: number;
  readonly total: number;
  readonly groups: {
    readonly key: ScoreGroupKey;
    readonly label: string;
    readonly score: number;
    readonly level: number;
    readonly band: string;
    readonly sets: number;
    readonly mev: number | null;
    readonly mav: number | null;
    readonly mrv: number | null;
  }[];
}

export function computeHeatmap(
  sets: readonly NormalizedSet[],
  targets: Readonly<Record<string, string>>,
  today: string,
  groupTargets: ReadonlyMap<ScoreGroupKey, VolumeTarget>,
): HeatmapResult {
  const weekStart = addDaysYmd(today, -6);
  const baseStart = addDaysYmd(weekStart, -28);

  const week = new Map<
    ScoreGroupKey,
    { sets: number; repsSum: number; repsW: number; weightSum: number; weightW: number; days: Set<string> }
  >();
  const base = new Map<ScoreGroupKey, { sum: number; n: number }>();
  for (const group of SCORE_GROUPS) {
    week.set(group.key, { sets: 0, repsSum: 0, repsW: 0, weightSum: 0, weightW: 0, days: new Set() });
    base.set(group.key, { sum: 0, n: 0 });
  }

  for (const set of sets) {
    const muscles = musclesFor(set.name, targets[set.name]);
    if (muscles.size === 0) continue;
    // 同一组里，一个评估组只按最高激活档计一次。
    const byGroup = new Map<ScoreGroupKey, ActivationLevel>();
    for (const [muscle, level] of muscles) {
      const group = scoreGroupOf(muscle);
      const prev = byGroup.get(group);
      if (prev === undefined || level > prev) byGroup.set(group, level);
    }

    const inWeek = set.date >= weekStart;
    const inBase = set.date >= baseStart && set.date < weekStart;
    if (!inWeek && !inBase) continue;

    for (const [group, level] of byGroup) {
      const w = activationWeight(level);
      if (inWeek) {
        const acc = week.get(group)!;
        acc.sets += w;
        if (set.weightKg > 0) {
          acc.weightSum += w * set.weightKg;
          acc.weightW += w;
        }
        if (set.reps > 0) {
          acc.repsSum += w * set.reps;
          acc.repsW += w;
        }
        if (level >= 2) acc.days.add(set.date);
      } else if (inBase && set.weightKg > 0) {
        const acc = base.get(group)!;
        acc.sum += w * set.weightKg;
        acc.n += w;
      }
    }
  }

  const groups = SCORE_GROUPS.map((def) => {
    const acc = week.get(def.key)!;
    const baseAcc = base.get(def.key)!;
    const target = groupTargets.get(def.key);
    const mev = target ? round1(target.mev) : null;
    const mav = target ? round1(target.mav) : null;
    const mrv = target ? round1(target.mrv) : null;
    if (acc.sets <= 0) {
      return {
        key: def.key,
        label: def.label,
        score: 0,
        level: 0,
        band: "明显不足",
        sets: 0,
        mev,
        mav,
        mrv,
      };
    }
    const freqScore = freqScoreBulk(acc.days.size);
    const setsScore = setsScoreBulk(acc.sets);
    const avgReps = acc.repsW > 0 ? round1(acc.repsSum / acc.repsW) : null;
    const avgWeight = acc.weightW > 0 ? round1(acc.weightSum / acc.weightW) : null;
    const baseWeight = baseAcc.n > 0 ? round1(baseAcc.sum / baseAcc.n) : null;
    const repsScore = avgReps === null ? 60 : repsScoreBulk(avgReps);
    const weightScore = weightScoreOf(avgWeight, baseWeight);
    const intensityRaw = setsScore * 0.4 + repsScore * 0.3 + weightScore * 0.3;
    const feelingRaw = 60;
    const total = Math.min(100, Math.round(freqScore * 0.3 + intensityRaw * 0.5 + feelingRaw * 0.2));
    return {
      key: def.key,
      label: def.label,
      score: total,
      level: heatLevelOf(total, acc.sets),
      band: scoreBandLabel(total),
      sets: round1(acc.sets),
      mev,
      mav,
      mrv,
    };
  });

  const trained = groups.filter((g) => g.sets > 0);
  const average =
    trained.length === 0
      ? 0
      : Math.round(trained.reduce((sum, g) => sum + g.score, 0) / trained.length);
  const low = trained.filter((g) => g.score < 60).length;
  const idle = groups.length - trained.length;
  let summary = "各肌群基本练够，个别有短板";
  if (trained.length === 0) summary = "本周还没有力量训练记录";
  else if (low > 0) summary = `${low} 个肌群练得不够，建议补量`;
  else if (idle > 0 && average >= 75) summary = `已练的肌群都够了 · ${idle} 个本周未练`;
  else if (average >= 90) summary = "各肌群都练得很充分";
  else if (idle > 0) summary = `${idle} 个肌群本周未练`;

  return { average, summary, trained: trained.length, total: groups.length, groups };
}

/* ───────────────────── 重量建议主入口 ───────────────────── */

export interface SessionPerf {
  readonly workoutId: number;
  readonly date: string;
  topWeight: number;
  topReps: number;
  e1rm: number;
  readonly working: { readonly weight: number; readonly reps: number }[];
}
