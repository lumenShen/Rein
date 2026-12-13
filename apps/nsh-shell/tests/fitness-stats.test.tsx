// 运动历史统计的纯函数验收：日 / 周 / 月 / 年 / 总五个视角的口径与边界。
//
// 这里只碰投影层（`demo/fitnessStats.ts`），不打开窗口：统计错了是数字问题，
// 不是渲染问题——把它固定在纯函数里，比截图上数格子可靠得多。
//
// 为什么是 `.test.tsx` 而不是 `.mjs`：投影层要复用 `demo/collections` 与 `agenda/model`
// 的日期换算（`nsh` 的打包器解析无扩展名导入），Node 的 `--test` 不认这种导入。
// 用 `nsh test` 跑，和界面用例走同一套解析。

import { expect, test } from "nsh/test";

import { addDays, startOfWeek } from "../src/agenda/model";
import type { DemoItem } from "../src/demo";
import {
  courseName,
  durationLabel,
  fitnessStatsProps,
  kgLabel,
  stepFitnessStatsDate,
  trainingEntries,
} from "../src/demo/fitnessStats";
import { dateKeyForOffset, todayKey } from "../src/demo/time";

const today = todayKey();

/** `dateKey` 相对今天的天数（`DemoItem.day` 的语义）。 */
function dayOffset(dateKey: string): number {
  const [ty, tm, td] = today.split("-").map(Number);
  const [dy, dm, dd] = dateKey.split("-").map(Number);
  return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
}

/** 一条训练：`sets` 里 `[重量, 次数, 是否热身]`。 */
function itemOn(
  dateKey: string,
  id: string,
  start: number,
  end: number,
  sets: readonly (readonly [number, number, boolean?])[],
  title = "推日 · 3 个动作",
): DemoItem {
  return {
    id,
    day: dayOffset(dateKey),
    start,
    end,
    title,
    source: "rein.fitness",
    kind: "event",
    status: "confirmed",
    workoutExercises: [
      {
        name: "杠铃卧推",
        sets: sets.map(([weight, reps, warmup = false]) => ({
          weight_kg: weight,
          reps,
          warmup,
          load_basis: "total",
        })),
      },
    ],
  };
}

test("训练记录：时长、正式组与容量只算一遍", () => {
  const entries = trainingEntries([
    itemOn(today, "a", 960, 1080, [
      [10, 10, true],
      [20, 10],
      [30, 5],
    ]),
    itemOn(today, "b", 1140, 1170, [
      [40, 8],
      [40, 8],
    ]),
  ]);
  expect(entries.length).toBe(2);
  // 最近的在前（`collectionEntries` 的约定）。
  expect(entries[0].entry.item.id).toBe("b");
  expect(entries[0].minutes).toBe(30);
  expect(entries[0].sets).toBe(2);
  expect(entries[0].volume).toBe(640);
  // 热身组不计入组数与容量：2 组、20×10 + 30×5 = 350。
  expect(entries[1].sets).toBe(2);
  expect(entries[1].volume).toBe(350);
});

test("日视图：KPI、上期对比、时段分布与记录列表", () => {
  const day = fitnessStatsProps(
    [
      itemOn(today, "a", 960, 1080, [
        [10, 10, true],
        [20, 10],
        [30, 5],
      ]),
      itemOn(today, "b", 1140, 1170, [
        [40, 8],
        [40, 8],
      ]),
      // 昨天一条：日视图的「上期」应指它。
      itemOn(dateKeyForOffset(-1), "c", 1020, 1080, [[20, 10]]),
    ],
    "day",
    today,
    false,
  ).periods.current;

  expect(day.metrics[0].label).toBe("训练场次");
  expect(day.metrics[0].value).toBe("2");
  expect(day.metrics[1].value).toBe("2.5 小时");
  expect(day.metrics[2].value).toBe("4");
  expect(day.metrics[3].value).toBe("990kg");
  // 昨天 1 场 → 今天 2 场 = +100%。
  expect(day.metrics[0].delta?.label).toBe("较上期 +100%");
  expect(day.metrics[0].delta?.tone).toBe("up");

  // 时段分布：8 个 3 小时桶，总量等于当天时长。
  expect(day.bars.length).toBe(8);
  expect(day.bars.reduce((sum, bar) => sum + bar.value, 0)).toBe(150);
  expect(day.bars[5].label).toBe("15");
  expect(day.bars[5].value).toBe(120);
  expect(day.bars[6].label).toBe("18");
  expect(day.bars[6].value).toBe(30);

  // 两条记录，最近的在最前。
  expect(day.sessions.length).toBe(2);
  expect(day.sessions[0].id).toBe("b");
  expect(day.sessions[0].title).toBe("推日");
  expect(day.sessionsNote).toBe("共 2 场");
});

test("周视图：七天日列、课程分组与上一周对比", () => {
  const monday = startOfWeek(today, true);
  const items = [
    itemOn(monday, "mon", 1020, 1140, [[20, 10]], "推日 · 9 个动作 29 组"),
    itemOn(addDays(monday, 2), "wed", 1080, 1140, [[30, 8]], "拉日"),
    itemOn(addDays(monday, 4), "fri", 1080, 1140, [[40, 5]], "腿日"),
    // 上周一条：「本周 3 场」与上一段对比的边界。
    itemOn(addDays(monday, -1), "last", 1020, 1080, [[20, 10]], "推日"),
  ];
  const week = fitnessStatsProps(items, "week", today, true).periods.current;

  expect(week.week === null).toBe(false);
  expect(week.week?.length).toBe(7);
  expect(week.week?.reduce((sum, day) => sum + day.sessions, 0)).toBe(3);
  expect(week.week?.[0].dowLabel).toBe("周一");
  expect(week.week?.[0].minutes).toBe(120);
  expect(week.metrics[0].value).toBe("3");
  expect(week.metrics[1].value).toBe("4 小时");
  // 上周 1 场 → 3 场 = +200%。
  expect(week.metrics[0].delta?.label).toBe("较上期 +200%");

  // 三门课按分钟排序：推日 120 分，其余各 60 分。
  expect(week.breakdown.length).toBe(3);
  // 「等 N 个动作」是保存时拼的后缀，不是课程名的一部分。
  expect(week.breakdown[0].label).toBe("推日");
  expect(week.sessions.length).toBe(3);
  expect(week.sessionsNote).toBe("共 3 场");
});

test("月视图：6×7 月历格与每周明细", () => {
  const [year, month] = today.slice(0, 7).split("-").map(Number);
  const inMonth = (day: number) =>
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const items = [
    itemOn(inMonth(2), "d2", 1020, 1080, [[20, 10]]),
    itemOn(inMonth(2), "d2b", 1140, 1200, [[20, 10]]),
    itemOn(inMonth(20), "d20", 1080, 1140, [[30, 8]]),
    // 上个月一条：不应进入本月任何一格。
    itemOn(addDays(inMonth(1), -5), "prev", 1080, 1140, [[30, 8]]),
  ];
  const monthPeriod = fitnessStatsProps(items, "month", today, false).periods.current;

  expect(monthPeriod.month === null).toBe(false);
  expect(monthPeriod.month?.length).toBe(6);
  expect(monthPeriod.month?.flat().length).toBe(42);

  const cells = monthPeriod.month?.flat() ?? [];
  const day2 = cells.find((cell) => cell.dateKey === inMonth(2));
  expect(day2?.sessions).toBe(2);
  expect(day2?.minutes).toBe(120);
  // 本月总时长 = 60 + 60 + 60；上个月那条不算。
  expect(monthPeriod.metrics[1].value).toBe("3 小时");
  const inMonthCells = cells.filter((cell) => cell.inMonth);
  expect(inMonthCells.reduce((sum, cell) => sum + cell.minutes, 0)).toBe(180);

  // 有训练的那几周才出现在明细里。
  expect(monthPeriod.rows.length >= 1).toBe(true);
  expect(monthPeriod.rows.every((row) => row.value !== "0 分")).toBe(true);
});

test("年视图：12 个月分布、最活跃月份与逐年对比", () => {
  const year = Number(today.slice(0, 4));
  const key = (y: number, m: number, d: number) =>
    `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const items = [
    itemOn(key(year, 1, 5), "jan", 1020, 1080, [[20, 10]]),
    itemOn(key(year, 1, 6), "jan2", 1020, 1080, [[20, 10]]),
    itemOn(key(year, 3, 8), "mar", 1020, 1140, [[20, 10]]),
    // 去年：年视图的「上一段」。
    itemOn(key(year - 1, 6, 6), "last-year", 1020, 1080, [[20, 10]]),
  ];
  const period = fitnessStatsProps(items, "year", today, false).periods.current;

  expect(period.title).toBe(`${year}年`);
  expect(period.bars.length).toBe(12);
  expect(period.bars[0].label).toBe("1月");
  expect(period.bars[0].value).toBe(120);
  expect(period.bars[2].value).toBe(120);
  // 3 场 = 60 + 60 + 120 分钟。
  expect(period.metrics[1].value).toBe("4 小时");
  expect(period.metrics[0].delta?.label).toBe("较上期 +200%");
  expect(period.records.some((record) => record.label === "最活跃月份")).toBe(true);
  expect(period.rows.some((row) => row.label === "1月" && row.value === "120 分")).toBe(true);
  expect(period.rows.some((row) => row.label === "3月" && row.value === "120 分")).toBe(true);
});

test("总视图：没有「上一段」、按年汇总、首练与连续天数", () => {
  const year = Number(today.slice(0, 4));
  const key = (y: number, m: number, d: number) =>
    `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const items = [
    itemOn(key(year - 1, 12, 30), "a", 1020, 1080, [[20, 10]]),
    itemOn(key(year - 1, 12, 31), "a2", 1020, 1080, [[20, 10]]),
    itemOn(key(year, 1, 1), "b", 1020, 1080, [[20, 10]]),
    itemOn(key(year, 1, 2), "c", 1020, 1080, [[20, 10]]),
  ];
  const props = fitnessStatsProps(items, "total", today, false);
  const period = props.periods.current;

  expect(period.title).toBe("全部训练历史");
  expect(period.metrics[0].value).toBe("4");
  // 总视图没有可比段：不画「较上期」。
  expect(period.metrics[0].delta === null).toBe(true);
  expect(period.rows.length).toBe(2);
  expect(period.rows[0].label).toBe(`${year}年`);
  // 12/30 → 1/2 跨年连续 4 天（12/30、12/31、1/1、1/2）。
  const streak = period.records.find((record) => record.label === "最长连续");
  expect(streak?.value).toBe("4 天");
  expect(period.records.some((record) => record.label === "首练")).toBe(true);
  // 总视图的前后段就是自己（页面不套翻页器）。
  expect(props.periods.prev === period).toBe(true);
  expect(props.periods.next === period).toBe(true);
});

test("空数据：五个视角都不编数字", () => {
  for (const scale of ["day", "week", "month", "year", "total"] as const) {
    const period = fitnessStatsProps([], scale, today, false).periods.current;
    expect(period.sessions.length).toBe(0);
    expect(period.sessionsNote).toBe("暂无记录");
    expect(period.metrics[0].value).toBe("0");
    expect(period.breakdown.length).toBe(0);
    expect(period.records.length).toBe(0);
    expect(period.emptyHint.length > 0).toBe(true);
  }
});

test("前后翻段：日 / 周 / 月 / 年各走各的步长，总视图不动", () => {
  expect(stepFitnessStatsDate("day", today, 1)).toBe(addDays(today, 1));
  expect(stepFitnessStatsDate("week", today, -1)).toBe(addDays(today, -7));
  expect(stepFitnessStatsDate("month", "2025-01-31", 1)).toBe("2025-02-28");
  expect(stepFitnessStatsDate("year", "2024-02-29", 1)).toBe("2025-02-28");
  expect(stepFitnessStatsDate("total", today, 1)).toBe(today);
});

test("口径文案：时长 / 容量 / 课程名", () => {
  expect(durationLabel(45)).toBe("45 分");
  expect(durationLabel(60)).toBe("1 小时");
  expect(durationLabel(90)).toBe("1.5 小时");
  expect(durationLabel(600)).toBe("10 小时");
  expect(kgLabel(990)).toBe("990kg");
  expect(kgLabel(12340)).toBe("12.3t");
  expect(courseName("推日 · 9 个动作 29 组")).toBe("推日");
  expect(courseName("推日 等 8 个动作")).toBe("推日");
});
