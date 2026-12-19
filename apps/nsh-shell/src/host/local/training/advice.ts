// 重量建议与单次训练三重得分。
//
// 从 `local/training.ts` 拆出。仍然是纯函数：`computeLocalAdvice` 吃历史 + 今日输入，
// `computeLocalWorkoutScore` 吃完成组，二者都不读全局状态。

export function computeLocalAdvice(
  input: ApiInput<"requestAdvice">,
  nowMs: number = Date.now(),
): ApiResult<"requestAdvice"> {
  const targets = input.targets ?? {};
  const today = todayYmd(nowMs);

  // 过滤有效历史组，同时按动作名统计历史中位次数（对齐 routes_advice.rs）。
  const sets: NormalizedSet[] = [];
  const repsByName = new Map<string, number[]>();
  for (const row of input.history) {
    if (row.reps !== null && Number.isFinite(row.reps) && row.reps > 0) {
      const list = repsByName.get(row.name) ?? [];
      list.push(row.reps);
      repsByName.set(row.name, list);
    }
    if (
      row.weight_kg === null ||
      row.reps === null ||
      !Number.isFinite(row.weight_kg) ||
      !Number.isFinite(row.reps) ||
      row.weight_kg <= 0 ||
      row.reps <= 0
    ) {
      continue;
    }
    sets.push({
      date: row.date,
      name: row.name,
      weightKg: row.weight_kg,
      reps: row.reps,
      workoutId: row.workout_id,
    });
  }

  const medianReps = new Map<string, number>();
  for (const [name, list] of repsByName) {
    const med = medianOf(list);
    if (med !== null) medianReps.set(name, med);
  }

  // 1) 按动作聚合会话历史
  const stats = new Map<string, SessionPerf[]>();
  for (const set of sets) {
    const sessions = stats.get(set.name) ?? [];
    let perf = sessions.find((s) => s.workoutId === set.workoutId);
    if (!perf) {
      perf = {
        workoutId: set.workoutId,
        date: set.date,
        topWeight: set.weightKg,
        topReps: set.reps,
        e1rm: 0,
        working: [],
      };
      sessions.push(perf);
      stats.set(set.name, sessions);
    }
    perf.working.push({ weight: set.weightKg, reps: set.reps });
    const oneRm = estimateOneRepMax(set.weightKg, set.reps);
    if (oneRm > perf.e1rm) {
      perf.e1rm = oneRm;
      perf.topWeight = set.weightKg;
      perf.topReps = set.reps;
    }
  }
  for (const sessions of stats.values()) {
    sessions.sort((a, b) => a.date.localeCompare(b.date) || a.workoutId - b.workoutId);
  }

  // 2) 每肌群本周 / 上周加权组数 + 最近训练日
  const windowStart = addDaysYmd(today, -6);
  const prevWindowStart = addDaysYmd(today, -13);
  const weekly = new Map<MuscleKey, number>();
  const weeklyPrev = new Map<MuscleKey, number>();
  const lastTrained = new Map<MuscleKey, string>();
  const primaryLast = new Map<MuscleKey, string>();

  for (const set of sets) {
    const muscles = musclesFor(set.name, targets[set.name]);
    for (const [muscle, level] of muscles) {
      const w = activationWeight(level);
      if (set.date >= windowStart) {
        weekly.set(muscle, (weekly.get(muscle) ?? 0) + w);
      } else if (set.date >= prevWindowStart) {
        weeklyPrev.set(muscle, (weeklyPrev.get(muscle) ?? 0) + w);
      }
      const prevDate = lastTrained.get(muscle);
      if (prevDate === undefined || set.date > prevDate) lastTrained.set(muscle, set.date);
      if (level === 3) {
        const prevPrimary = primaryLast.get(muscle);
        if (prevPrimary === undefined || set.date > prevPrimary) primaryLast.set(muscle, set.date);
      }
    }
  }

  // 3) 肌群容量表 + 合并到 10 个评估组（取最大值，不求和）
  const muscleLoad = MUSCLE_VOLUME_TARGETS.map(([muscle, target]) => {
    const setsDone = round1(weekly.get(muscle) ?? 0);
    const status =
      setsDone > target.mrv
        ? "over"
        : setsDone > target.mav
          ? "high"
          : setsDone < target.mev
            ? "low"
            : "ok";
    return {
      muscle,
      label: MUSCLE_LABELS[muscle],
      sets: setsDone,
      mev: target.mev,
      mav: target.mav,
      mrv: target.mrv,
      status,
      lastDate: lastTrained.get(muscle) ?? null,
    };
  });
  const groupLoadTargets = new Map<ScoreGroupKey, VolumeTarget>();
  for (const row of muscleLoad) {
    const group = scoreGroupOf(row.muscle);
    const prev = groupLoadTargets.get(group) ?? { mev: 0, mav: 0, mrv: 0 };
    groupLoadTargets.set(group, {
      mev: Math.max(prev.mev, row.mev),
      mav: Math.max(prev.mav, row.mav),
      mrv: Math.max(prev.mrv, row.mrv),
    });
  }

  // 4) 用户自定义器械换算比 + 同肌群外推索引
  const e1rmsByGroup = new Map<ScoreGroupKey, { free: number[]; guided: number[] }>();
  const transfer = new Map<
    ScoreGroupKey,
    { name: string; weight: number; equipment: string | null; date: string }
  >();
  for (const [name, sessions] of stats) {
    const fam = equipmentFamily(equipmentOf(name));
    const activation = musclesFor(name, targets[name]);
    if (fam !== "other" && activation.size > 0) {
      for (const [muscle, level] of activation) {
        if (level !== 3) continue;
        const group = scoreGroupOf(muscle);
        const entry = e1rmsByGroup.get(group) ?? { free: [], guided: [] };
        for (const s of sessions) {
          if (!(s.e1rm > 0)) continue;
          if (fam === "free") entry.free.push(s.e1rm);
          else entry.guided.push(s.e1rm);
        }
        e1rmsByGroup.set(group, entry);
      }
    }

    const last = sessions[sessions.length - 1];
    if (!last || sessions.length < 2 || !(last.topWeight > 0) || activation.size === 0) continue;
    for (const [muscle, level] of activation) {
      if (level !== 3) continue;
      const group = scoreGroupOf(muscle);
      const prev = transfer.get(group);
      if (!prev || last.date > prev.date) {
        transfer.set(group, {
          name,
          weight: last.topWeight,
          equipment: equipmentOf(name),
          date: last.date,
        });
      }
    }
  }

  // 5) 逐动作建议
  const readinessList: number[] = [];
  const perExercise: NonNullable<ApiResult<"requestAdvice">["per_exercise"]>[number][] = [];

  for (const name of input.exercises) {
    const sessions = stats.get(name) ?? [];
    const last = sessions.length > 0 ? sessions[sessions.length - 1] : null;
    const weightStep = weightStepFor(name);
    const targetReps = medianReps.get(name) ?? 8;
    const targetSets = 3;
    const rationale: string[] = [];

    const map = musclesFor(name, targets[name]);
    const primaries = [...map.entries()].filter(([, lvl]) => lvl === 3).map(([m]) => m);
    const relevant = primaries.length > 0 ? primaries : [...map.keys()];

    let hoursSince: number | null = null;
    let recoveryMuscle: MuscleKey | null = null;
    for (const muscle of relevant) {
      const date = primaryLast.get(muscle) ?? lastTrained.get(muscle);
      if (!date) continue;
      const hours = Math.max(0, daysBetweenYmd(date, today)) * 24;
      if (hoursSince === null || hours < hoursSince) {
        hoursSince = hours;
        recoveryMuscle = muscle;
      }
    }
    const recovery = recoveryFactor(hoursSince);
    const recoveryNote =
      hoursSince === null
        ? "该肌群近期无训练记录"
        : (() => {
            const label = recoveryMuscle ? MUSCLE_LABELS[recoveryMuscle] : "肌群";
            const state =
              hoursSince < 48
                ? "尚未恢复"
                : hoursSince > 336
                  ? "久未训练，按保守值起步"
                  : recovery >= 1.02
                    ? "超量恢复窗口"
                    : "已恢复";
            return `${label}距上次训练 ${fmtNum(Math.round(hoursSince))}h（${state}）`;
          })();

    let volumeFactor = 1.0;
    let volumeNote = "本周容量适中";
    let worst: (typeof muscleLoad)[number] | null = null;
    for (const muscle of relevant) {
      const row = muscleLoad.find((r) => r.muscle === muscle);
      if (!row || row.mav <= 0) continue;
      if (!worst || row.sets / row.mav > worst.sets / worst.mav) worst = row;
    }
    if (worst) {
      volumeFactor = worst.sets > worst.mrv ? 0.92 : worst.sets > worst.mav ? 0.97 : 1.0;
      volumeNote = `本周${worst.label} ${fmtNum(worst.sets)} 组${
        volumeFactor < 1 ? "，容量偏高，今日建议重量已相应下调" : ""
      }`;
    }

    const baselineE1rm = weightedBaseline(sessions.map((s) => s.e1rm));
    const trendFactor =
      last && baselineE1rm !== null && last.e1rm < baselineE1rm * 0.95 ? 0.97 : 1.0;
    const trendNote = last
      ? `上次 ${fmtAdvice(last.topWeight)}kg × ${fmtAdvice(last.topReps)}（估算 1RM ${fmtNum(Math.round(last.e1rm))}kg）`
      : "暂无历史记录";

    const readiness = clamp(recovery * volumeFactor * trendFactor, 0.85, 1.06);
    const todayCeiling = baselineE1rm !== null ? baselineE1rm * readiness : null;
    readinessList.push(readiness);

    rationale.push(trendNote, recoveryNote);
    if (worst) rationale.push(volumeNote);
    rationale.push(
      `今日状态 ×${readiness.toFixed(2)} = 恢复 ×${recovery.toFixed(2)} · 容量 ×${volumeFactor.toFixed(2)} · 趋势 ×${trendFactor.toFixed(2)}`,
    );

    let suggestedWeight: number | null = null;
    let confidence = last ? "measured" : "first";
    let transferFrom: string | null = null;

    if (last && todayCeiling !== null) {
      const allSetsDone =
        last.working.length >= targetSets && last.working.every((w) => w.reps >= targetReps);
      let base = last.topWeight;
      let intent: "up" | "down" | "hold" = "hold";
      let upSteps = 0;
      if (allSetsDone && weightStep > 0) {
        upSteps = readiness >= 1.03 ? 2 : 1;
        base += weightStep * upSteps;
        intent = "up";
      }
      if (readiness < 0.95) {
        base = last.topWeight * readiness;
        intent = "down";
      } else if (readiness < 0.98 && !allSetsDone) {
        base = last.topWeight;
        intent = "hold";
      }
      let cap = Math.max(last.topWeight, weightForReps(todayCeiling, targetReps));
      if (intent === "up") cap = Math.max(cap, base);
      const lo = Math.max(0, last.topWeight * 0.85);
      const clamped = clamp(base, lo, cap);
      suggestedWeight = weightStep > 0 ? roundToStep(clamped, weightStep) : round1(clamped);
      const delta = round1(suggestedWeight - last.topWeight);
      rationale.push(
        `建议 ${fmtAdvice(suggestedWeight)}kg × ${fmtAdvice(targetReps)} × ${fmtAdvice(targetSets)} 组 · 约留 1–2 次余力（按上次表现估计）`,
      );
      if (intent === "up") {
        rationale.push(
          delta > 0
            ? `上次全部做满 ${fmtAdvice(targetReps)} 次 → 递增${upSteps === 2 ? "两档（今日状态很好）" : "一个步进"}（+${fmtAdvice(delta)}kg）`
            : `上次全部做满 ${fmtAdvice(targetReps)} 次，但今日极限封顶在 ${fmtAdvice(suggestedWeight)}kg —— 这次维持，不加档`,
        );
      } else if (intent === "down") {
        rationale.push(
          `今日状态 ×${readiness.toFixed(2)} 明显偏低 → 主动降载到 ${fmtAdvice(suggestedWeight)}kg（下限为上次的 85%）`,
        );
      } else {
        rationale.push("今日状态略低 → 维持上次重量，不做递增");
      }
    } else {
      for (const muscle of relevant) {
        const group = scoreGroupOf(muscle);
        const cand = transfer.get(group);
        if (!cand) continue;
        const factor = learnedOrDefaultFactor(group, cand.equipment, equipmentOf(name), e1rmsByGroup);
        const raw = cand.weight * factor;
        suggestedWeight = weightStep > 0 ? roundToStep(raw, weightStep) : round1(raw);
        transferFrom = cand.name;
        confidence = "transferred";
        rationale.push(
          `同类外推：${cand.name} 上次 ${fmtAdvice(cand.weight)}kg，按器械换算 ×${factor.toFixed(2)} → ${fmtAdvice(suggestedWeight)}kg`,
        );
        break;
      }
      if (suggestedWeight === null) {
        rationale.push("没有历史记录：先按能完成目标次数的重量试一组");
      }
    }

    perExercise.push({
      name,
      has_history: last !== null,
      suggested_weight: suggestedWeight,
      suggested_reps: targetReps,
      suggested_sets: targetSets,
      last_weight: last ? last.topWeight : null,
      last_reps: last ? last.topReps : null,
      last_date: last ? last.date : null,
      baseline_e1rm: baselineE1rm !== null ? round1(baselineE1rm) : null,
      rationale,
      confidence,
      transfer_from: transferFrom,
    });
  }

  const globalReadiness =
    readinessList.length === 0
      ? 1.0
      : readinessList.reduce((sum, v) => sum + v, 0) / readinessList.length;
  const lowCount = muscleLoad.filter((r) => r.status === "low" && r.lastDate !== null).length;
  const overCount = muscleLoad.filter((r) => r.status === "over").length;
  const overTwoWeeks = muscleLoad.filter(
    (r) => r.sets > r.mrv && (weeklyPrev.get(r.muscle) ?? 0) > r.mrv,
  );
  let summary = "本周各肌群容量都在合理区间";
  if (overTwoWeeks.length > 0) {
    const first = overTwoWeeks[0];
    summary = `「${overTwoWeeks.map((r) => r.label).join("、")}」连续两周超过可恢复上限（本周 ${fmtNum(first.sets)} 组 / 上限 ${fmtNum(first.mrv)} 组），建议下周减载：组数降到约 60%，重量不动`;
  } else if (overCount > 0) {
    summary = `${overCount} 个肌群本周容量偏高，建议减量或增加休息`;
  } else if (input.exercises.length > 0) {
    const base = `今日状态 ×${globalReadiness.toFixed(2)}，按建议重量训练即可`;
    summary = lowCount > 0 ? `${base}；${lowCount} 个肌群容量偏低` : base;
  } else if (lowCount > 0) {
    summary = `${lowCount} 个肌群本周容量偏低`;
  }

  return {
    summary,
    per_exercise: perExercise,
    heatmap: computeHeatmap(sets, targets, today, groupLoadTargets),
  };
}

/* ───────────────────── 单次训练三重得分 ───────────────────── */
import type { AgendaItemDto } from "../../http.ts";
import type { ApiInput, ApiResult } from "../../api.ts";
import type { MuscleKey, ScoreGroupKey, VolumeTarget } from "./data.ts";
import type { NormalizedSet, SessionPerf } from "./engine.ts";
import { GROUP_LABEL, MUSCLE_LABELS, MUSCLE_VOLUME_TARGETS, SCORE_GROUPS } from "./data.ts";
import { activationWeight, addDaysYmd, clamp, computeHeatmap, daysBetweenYmd, equipmentFamily, equipmentOf, estimateOneRepMax, fmtAdvice, fmtNum, learnedOrDefaultFactor, medianOf, musclesFor, recoveryFactor, resolveActivation, round1, roundToStep, scoreGroupOf, setsScoreBulk, todayYmd, weightForReps, weightStepFor, weightedBaseline } from "./engine.ts";

/** 与服务端 `routes_agenda.rs::score_view` 等价的读时派生得分。 */
export function computeLocalWorkoutScore(
  workout: AgendaItemDto["workout"],
): AgendaItemDto["score"] {
  const exercises = workout?.exercises;
  if (!exercises || exercises.length === 0) return null;

  const groupTotals = new Map<ScoreGroupKey, number>();
  for (const def of SCORE_GROUPS) groupTotals.set(def.key, 0);

  const distinctEquipment: string[] = [];
  let unknownEquipment = 0;
  let knownCount = 0;
  let exWeightedSum = 0;
  let exTotalSets = 0;

  for (const exercise of exercises) {
    const name = exercise.name ?? "";
    const workSets = (exercise.sets ?? []).filter((s) => s.warmup !== true).length;
    const activation = resolveActivation(name);
    const matched = activation !== null;
    if (matched) {
      knownCount += 1;
      for (const [muscle, level] of activation) {
        const group = scoreGroupOf(muscle);
        groupTotals.set(group, (groupTotals.get(group) ?? 0) + workSets * activationWeight(level));
      }
    }
    const equip = equipmentOf(name);
    if (!equip) {
      unknownEquipment += 1;
    } else if (!distinctEquipment.includes(equip)) {
      distinctEquipment.push(equip);
    }
    if (workSets > 0) {
      // 与 `from_workout.rs::match_quality` 一致：命中词表为 Fuzzy (60)，否则 Miss (0)。
      const rowScore = round1(0.7 * setsScoreBulk(workSets) + 0.3 * (matched ? 60 : 0));
      exTotalSets += workSets;
      exWeightedSum += rowScore * workSets;
    }
  }

  const groups: { key: ScoreGroupKey; label: string; sets: number }[] = [];
  let muscleTotalSets = 0;
  let muscleWeighted = 0;
  for (const def of SCORE_GROUPS) {
    const rawSets = groupTotals.get(def.key) ?? 0;
    if (rawSets <= 0) continue;
    muscleTotalSets += rawSets;
    muscleWeighted += setsScoreBulk(rawSets) * rawSets;
    groups.push({ key: def.key, label: GROUP_LABEL[def.key], sets: round1(rawSets) });
  }

  const muscle = muscleTotalSets > 0 ? round1(muscleWeighted / muscleTotalSets) : 0;
  const exercise = exTotalSets > 0 ? round1(exWeightedSum / exTotalSets) : 0;
  const equipment = round1(Math.min(1, distinctEquipment.length / 3) * 100);
  const total = round1(0.5 * muscle + 0.3 * exercise + 0.2 * equipment);

  const dims: readonly (readonly [string, number])[] = [
    ["肌肉", muscle],
    ["动作", exercise],
    ["器械", equipment],
  ];
  const minVal = Math.min(muscle, exercise, equipment);
  const maxVal = Math.max(muscle, exercise, equipment);
  const weakest =
    maxVal - minVal < Number.EPSILON
      ? null
      : (dims.find(([, val]) => Math.abs(val - minVal) < Number.EPSILON)?.[0] ?? null);

  const notes: string[] = [];
  if (weakest !== null) notes.push(`短板：${weakest}`);
  if (distinctEquipment.length <= 1 && equipment < 100) {
    notes.push(`只用到 ${distinctEquipment.length} 种器械，动作选择面偏窄。`);
  }
  const missed = exercises.length - knownCount;
  if (missed > 0) notes.push(`${missed} 个动作在动作库里对不上，没有可参考说明。`);
  if (unknownEquipment > 0) notes.push(`${unknownEquipment} 个动作没有记录器械。`);

  return { total, muscle, exercise, equipment, weakest, notes, groups };
}
