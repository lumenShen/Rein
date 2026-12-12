import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  addDays,
  buildMonthCellSummary,
  buildMonthModel,
  buildWeekModel,
  dayStepKey,
  daysInMonth,
  formatDateKey,
  initialAgendaState,
  layoutOverlaps,
  monthGridDates,
  monthStepKey,
  occurrenceId,
  occursOn,
  offsetOfDate,
  pagerTarget,
  parseDateKey,
  periodRange,
  projectDayItems,
  reduceAgenda,
  scopeTitle,
  startOfWeek,
  stepScope,
  weekStepKey,
} = await import("../src/agenda/model.ts");

const BASE = "2026-12-09";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function item(overrides = {}) {
  return {
    id: "item",
    title: "事项",
    source: "rein.agenda",
    start: 540,
    end: 600,
    ...overrides,
  };
}

/* ───────── 日期键 ───────── */

test("2026-12-09 是周三，parse/format 使用本地日期且零时", () => {
  const date = parseDateKey(BASE);
  assert.equal(date.getDay(), 3);
  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 11);
  assert.equal(date.getDate(), 9);
  assert.equal(date.getHours(), 0);
  assert.equal(date.getMinutes(), 0);
  assert.equal(formatDateKey(date), BASE);
  assert.equal(parseDateKey("2024-02-29").getDate(), 29);
  assert.throws(() => parseDateKey("2026-02-30"), RangeError);
  assert.throws(() => parseDateKey("2026-2-09"), RangeError);
  assert.throws(() => parseDateKey("2026-12-09T00:00:00"), RangeError);
});

test("addDays 跨月、跨年和闰年", () => {
  assert.equal(addDays(BASE, 1), "2026-12-10");
  assert.equal(addDays(BASE, -9), "2026-11-30");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addDays("2024-02-29", 1), "2024-03-01");
});

test("offsetOfDate 以任意基准计算，跨年与夏令时都按日历天", () => {
  assert.equal(offsetOfDate(BASE, BASE), 0);
  assert.equal(offsetOfDate("2026-12-10", BASE), 1);
  assert.equal(offsetOfDate("2026-12-08", BASE), -1);
  assert.equal(offsetOfDate("2027-01-01", BASE), 23);
  assert.equal(offsetOfDate("2026-12-31", "2027-01-01"), -1);
  // 2026-03-08 美国夏令时开始，仍是相邻的一天
  assert.equal(offsetOfDate("2026-03-08", "2026-03-07"), 1);
});

test("startOfWeek 以周一为起点，支持跨年与周日起点", () => {
  assert.equal(startOfWeek(BASE), "2026-12-07");
  assert.equal(startOfWeek("2026-12-07"), "2026-12-07");
  assert.equal(startOfWeek("2026-12-13"), "2026-12-07");
  assert.equal(startOfWeek("2027-01-01"), "2026-12-28");
  assert.equal(startOfWeek(BASE, false), "2026-12-06");
  assert.equal(startOfWeek("2026-12-13", false), "2026-12-13");
});

test("daysInMonth 覆盖闰年与月份边界", () => {
  assert.equal(daysInMonth(2026, 1), 31);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2000, 2), 29);
  assert.equal(daysInMonth(1900, 2), 28);
  assert.equal(daysInMonth(2026, 4), 30);
  assert.equal(daysInMonth(2026, 12), 31);
  assert.throws(() => daysInMonth(2026, 0), RangeError);
  assert.throws(() => daysInMonth(2026, 13), RangeError);
});

test("monthGridDates 固定 42 天，含跨月 out / today / selected", () => {
  const grid = monthGridDates("2026-12-01", BASE, "2026-12-15");
  assert.equal(grid.length, 42);
  assert.equal(grid[0].dateKey, "2026-11-30");
  assert.equal(grid[0].out, true);
  assert.equal(grid[0].inMonth, false);
  assert.equal(grid[1].dateKey, "2026-12-01");
  assert.equal(grid[1].out, false);
  assert.equal(grid[1].inMonth, true);
  assert.equal(grid[41].dateKey, "2027-01-10");
  assert.equal(grid[41].out, true);
  assert.equal(grid.filter((cell) => cell.inMonth).length, 31);
  assert.equal(grid.filter((cell) => cell.out).length, 11);

  const todayCell = grid.find((cell) => cell.dateKey === BASE);
  assert.equal(todayCell.today, true);
  assert.equal(todayCell.selected, false);
  const selectedCell = grid.find((cell) => cell.dateKey === "2026-12-15");
  assert.equal(selectedCell.selected, true);
  assert.equal(selectedCell.today, false);
  assert.equal(grid.filter((cell) => cell.today).length, 1);
  assert.equal(grid.filter((cell) => cell.selected).length, 1);
});

test("闰年 2 月网格从 1/29 起，共 29 个本月格", () => {
  const grid = monthGridDates("2024-02-01", "2024-02-15", "2024-02-20");
  assert.equal(grid.length, 42);
  assert.equal(grid[0].dateKey, "2024-01-29");
  assert.equal(grid[41].dateKey, "2024-03-10");
  assert.equal(grid.filter((cell) => cell.inMonth).length, 29);
  assert.equal(grid.find((cell) => cell.dateKey === "2024-02-15").today, true);
  assert.equal(grid.find((cell) => cell.dateKey === "2024-02-20").selected, true);
});

/* ───────── 范围与翻页 ───────── */

test("periodRange 返回日 / 周 / 月范围的起止日期键", () => {
  assert.deepEqual(periodRange("day", BASE), { startKey: BASE, endKey: BASE });
  assert.deepEqual(periodRange("week", BASE), {
    startKey: "2026-12-07",
    endKey: "2026-12-13",
  });
  assert.deepEqual(periodRange("week", "2027-01-01"), {
    startKey: "2026-12-28",
    endKey: "2027-01-03",
  });
  assert.deepEqual(periodRange("month", "2026-02-15"), {
    startKey: "2026-02-01",
    endKey: "2026-02-28",
  });
  assert.deepEqual(periodRange("month", "2024-02-15"), {
    startKey: "2024-02-01",
    endKey: "2024-02-29",
  });
});

test("stepScope 日 ±1、周 ±7、月保留日并夹取月末", () => {
  assert.equal(stepScope("day", BASE, 1), "2026-12-10");
  assert.equal(stepScope("day", BASE, -1), "2026-12-08");
  assert.equal(stepScope("week", BASE, 1), "2026-12-16");
  assert.equal(stepScope("week", BASE, -1), "2026-12-02");
  assert.equal(stepScope("month", "2026-01-31", 1), "2026-02-28");
  assert.equal(stepScope("month", "2024-01-31", 1), "2024-02-29");
  assert.equal(stepScope("month", "2024-03-31", -1), "2024-02-29");
  assert.equal(stepScope("month", "2026-12-31", 1), "2027-01-31");
  assert.equal(stepScope("month", "2027-01-31", -1), "2026-12-31");
  assert.equal(monthStepKey("2026-12-31", 1), "2027-01-31");
  assert.equal(weekStepKey(BASE, 1), "2026-12-16");
  assert.equal(dayStepKey(BASE, -1), "2026-12-08");
  assert.equal(stepScope("month", "2026-12-09", 0), BASE);
});

test("scopeTitle 输出中文日 / 周 / 月标题，跨年周写出结束年份", () => {
  assert.equal(scopeTitle("day", BASE), "2026年12月9日 周三");
  assert.equal(scopeTitle("week", BASE), "2026年12月7日 – 12月13日");
  assert.equal(scopeTitle("week", "2027-01-01"), "2026年12月28日 – 2027年1月3日");
  assert.equal(scopeTitle("month", BASE), "2026年12月");
  assert.equal(scopeTitle("month", "2024-02-15"), "2024年2月");
});

/* ───────── occurrence 投影 ───────── */

test("dows / daily / workday / day 偏移决定是否发生", () => {
  const dows = item({ dows: [1, 3, 5] });
  assert.equal(occursOn(dows, BASE, BASE), true);
  assert.equal(occursOn(dows, "2026-12-11", BASE), true);
  assert.equal(occursOn(dows, "2026-12-10", BASE), false);
  assert.equal(occursOn(dows, "2026-12-13", BASE), false);
  assert.equal(occursOn(item({ dows: [] }), BASE, BASE), false);

  const daily = item({ daily: true });
  for (const key of ["2026-12-08", BASE, "2026-12-12", "2027-01-01"]) {
    assert.equal(occursOn(daily, key, BASE), true, key);
  }

  const workday = item({ workday: true });
  assert.equal(occursOn(workday, BASE, BASE), true);
  assert.equal(occursOn(workday, "2026-12-11", BASE), true);
  assert.equal(occursOn(workday, "2026-12-12", BASE), false);
  assert.equal(occursOn(workday, "2026-12-13", BASE), false);

  const offset = item({ day: 1 });
  assert.equal(occursOn(offset, "2026-12-10", BASE), true);
  assert.equal(occursOn(offset, BASE, BASE), false);
  assert.equal(occursOn(item({ day: -1 }), "2026-12-08", BASE), true);
  assert.equal(occursOn(item({}), BASE, BASE), false);
  // dows 优先于 day
  assert.equal(occursOn(item({ dows: [3], day: 1 }), BASE, BASE), true);
});

test("occurrenceId 与 projectDayItems：排序、重复展开、过去 done 投影成 need", () => {
  assert.equal(occurrenceId("class", BASE), `class@${BASE}`);
  const items = [
    item({ id: "habit", title: "背单词", daily: true, allDay: true, start: 0, end: 0, need: 3, done: 1 }),
    item({ id: "partial", day: 0, start: 540, end: 600, need: 2, done: 1 }),
    item({ id: "class", dows: [1, 3, 5], start: 510, end: 570 }),
    item({ id: "tomorrow", day: 1, start: 600, end: 660 }),
  ];

  const today = projectDayItems(items, BASE, BASE);
  assert.deepEqual(today.map((entry) => entry.id), ["habit", "class", "partial"]);
  assert.equal(today[0].allDay, true);
  assert.equal(today[0].occurrenceId, `habit@${BASE}`);
  assert.equal(today[0].done, 1);
  assert.equal(today[0].need, 3);
  assert.equal(today[1].occurrenceId, `class@${BASE}`);
  assert.equal(today[2].done, 1);

  // 2026-12-08 是周二：只有 daily 命中
  const past = projectDayItems(items, "2026-12-08", BASE);
  assert.deepEqual(past.map((entry) => entry.id), ["habit"]);
  assert.equal(past[0].done, 3);
  assert.equal(past[0].past, true);

  assert.deepEqual(projectDayItems([], BASE, BASE), []);
});

/* ───────── 重叠分列 ───────── */

test("layoutOverlaps 完全重叠、链式重叠、相邻不重叠和 allDay 排除", () => {
  const complete = layoutOverlaps([
    item({ id: "a", start: 540, end: 600 }),
    item({ id: "b", start: 540, end: 600 }),
    item({ id: "c", start: 540, end: 600 }),
  ]);
  assert.deepEqual(complete.map((entry) => entry.id), ["a", "b", "c"]);
  assert.deepEqual(complete.map((entry) => entry.col), [0, 1, 2]);
  assert.deepEqual(complete.map((entry) => entry.cols), [3, 3, 3]);

  // a 与 c 首尾相接，但 b 把 a/c 连成同一组；组内只需 2 列
  const chain = layoutOverlaps([
    item({ id: "a", start: 540, end: 600 }),
    item({ id: "b", start: 570, end: 630 }),
    item({ id: "c", start: 600, end: 660 }),
  ]);
  assert.deepEqual(chain.map((entry) => entry.id), ["a", "b", "c"]);
  assert.deepEqual(chain.map((entry) => entry.col), [0, 1, 0]);
  assert.deepEqual(chain.map((entry) => entry.cols), [2, 2, 2]);

  const adjacent = layoutOverlaps([
    item({ id: "a", start: 540, end: 600 }),
    item({ id: "b", start: 600, end: 660 }),
  ]);
  assert.deepEqual(adjacent.map((entry) => entry.col), [0, 0]);
  assert.deepEqual(adjacent.map((entry) => entry.cols), [1, 1]);

  const withAllDay = layoutOverlaps([
    item({ id: "all", start: 0, end: 0, allDay: true }),
    item({ id: "timed", start: 540, end: 600 }),
  ]);
  assert.deepEqual(withAllDay.map((entry) => entry.id), ["timed"]);
});

test("layoutOverlaps 不修改入参", () => {
  const input = [item({ id: "a", start: 600, end: 660 }), item({ id: "b", start: 540, end: 600 })];
  const snapshot = structuredClone(input);
  const laidOut = layoutOverlaps(input);
  assert.deepEqual(input, snapshot);
  assert.equal("col" in input[0], false);
  assert.equal("cols" in input[1], false);
  assert.deepEqual(laidOut.map((entry) => entry.id), ["b", "a"]);
});

/* ───────── 周模型 ───────── */

test("buildWeekModel 输出 7 天、today/selected、全天与定时分组", () => {
  const items = [
    item({ id: "class", title: "数据结构", dows: [3], start: 510, end: 600 }),
    item({ id: "habit", title: "背单词", daily: true, allDay: true, start: 0, end: 0 }),
  ];
  const model = buildWeekModel(items, BASE, BASE, "2026-12-10");
  assert.equal(model.startKey, "2026-12-07");
  assert.equal(model.endKey, "2026-12-13");
  assert.equal(model.mondayFirst, true);
  assert.equal(model.days.length, 7);
  assert.deepEqual(
    model.days.map((day) => day.dateKey),
    [
      "2026-12-07",
      "2026-12-08",
      BASE,
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ],
  );

  const wednesday = model.days[2];
  assert.equal(wednesday.dow, 3);
  assert.equal(wednesday.dowLabel, "周三");
  assert.equal(wednesday.dateLabel, "12月9日");
  assert.equal(wednesday.today, true);
  assert.equal(wednesday.selected, false);
  assert.equal(wednesday.hasItems, true);
  assert.equal(wednesday.count, 2);
  assert.equal(wednesday.allDay.length, 1);
  assert.equal(wednesday.allDay[0].occurrenceId, `habit@${BASE}`);
  assert.equal(wednesday.timed.length, 1);
  assert.equal(wednesday.timed[0].occurrenceId, `class@${BASE}`);
  assert.equal(wednesday.timed[0].col, 0);
  assert.equal(wednesday.timed[0].cols, 1);

  const thursday = model.days[3];
  assert.equal(thursday.selected, true);
  assert.equal(thursday.today, false);
  assert.equal(thursday.count, 1);
  assert.equal(thursday.timed.length, 0);

  // daily 全天事项每天出现，所以周一也有 1 条，但没有定时事项
  const monday = model.days[0];
  assert.equal(monday.hasItems, true);
  assert.equal(monday.count, 1);
  assert.equal(monday.timed.length, 0);
  assert.deepEqual(monday.allDay.map((entry) => entry.id), ["habit"]);
});

test("buildWeekModel 空周与周日起点", () => {
  const model = buildWeekModel([], BASE, BASE, BASE, false);
  assert.equal(model.startKey, "2026-12-06");
  assert.equal(model.endKey, "2026-12-12");
  assert.equal(model.days[0].dateKey, "2026-12-06");
  assert.equal(model.days[3].dateKey, BASE);
  for (const day of model.days) {
    assert.equal(day.hasItems, false);
    assert.equal(day.count, 0);
    assert.deepEqual(day.allDay, []);
    assert.deepEqual(day.timed, []);
  }
});

/* ───────── 月模型 ───────── */

test("buildMonthModel 输出 42 格，跨月 out、today/selected 与计数", () => {
  const items = [
    item({ id: "done", day: 0, done: 1, need: 1 }),
    item({ id: "todo", day: 0, done: 0, need: 1 }),
  ];
  const model = buildMonthModel(items, "2026-12-01", BASE, BASE);
  assert.equal(model.monthKey, "2026-12-01");
  assert.equal(model.year, 2026);
  assert.equal(model.month, 12);
  assert.equal(model.label, "2026年12月");
  assert.equal(model.cells.length, 42);
  assert.equal(model.weeks.length, 6);
  for (const week of model.weeks) assert.equal(week.length, 7);

  assert.equal(model.cells[0].dateKey, "2026-11-30");
  assert.equal(model.cells[0].out, true);
  assert.equal(model.cells[1].dateKey, "2026-12-01");
  assert.equal(model.cells[1].out, false);

  const dec9 = model.cells.find((cell) => cell.dateKey === BASE);
  assert.equal(dec9.today, true);
  assert.equal(dec9.selected, true);
  assert.equal(dec9.count, 2);
  assert.equal(dec9.done, 1);
  assert.equal(dec9.percent, 50);
  assert.deepEqual(dec9.items.map((entry) => entry.id), ["done", "todo"]);
  assert.equal(dec9.weekIndex, 1);

  const empty = model.cells.find((cell) => cell.dateKey === "2026-12-10");
  assert.equal(empty.count, 0);
  assert.equal(empty.done, 0);
  assert.equal(empty.percent, 0);
});

test("buildMonthCellSummary 提供 list / timeline / progress / trend 数据", () => {
  const items = [
    item({ id: "done", day: 0, done: 1, need: 1 }),
    item({ id: "todo", day: 0, done: 0, need: 1 }),
  ];
  const model = buildMonthModel(items, "2026-12-01", BASE, BASE);
  const cell = model.cells.find((entry) => entry.dateKey === BASE);

  const progress = buildMonthCellSummary(cell, "progress");
  assert.equal(progress.mode, "progress");
  assert.equal(progress.count, 2);
  assert.equal(progress.done, 1);
  assert.equal(progress.percent, 50);
  assert.equal(progress.dots.length, 2);
  assert.equal(progress.segments.length, 2);
  assert.equal(progress.more, 0);
  assert.equal(progress.segmentOverflow, 0);

  const list = buildMonthCellSummary(cell, "list");
  assert.deepEqual(list.dots.map((dot) => dot.id), ["done", "todo"]);
  assert.deepEqual(list.dots.map((dot) => dot.completed), [true, false]);

  const timeline = buildMonthCellSummary(cell, "timeline");
  assert.deepEqual(timeline.segments.map((segment) => segment.id), ["done", "todo"]);
  assert.equal(timeline.segments[0].start, 540);
  assert.equal(timeline.segments[0].end, 600);

  const weekRow = model.weeks[cell.weekIndex];
  const trend = buildMonthCellSummary(cell, "trend");
  assert.equal(trend.weeklyCounts.length, 7);
  assert.deepEqual(
    trend.weeklyCounts,
    weekRow.map((entry) => entry.count),
  );
  assert.deepEqual(trend.weeklyCounts, [0, 0, 2, 0, 0, 0, 0]);
  assert.deepEqual(trend.weeklyDoneCounts, [0, 0, 1, 0, 0, 0, 0]);
});

test("buildMonthCellSummary 限制 dots 和 segments 数量并给出溢出", () => {
  const items = Array.from({ length: 7 }, (_, index) =>
    item({ id: `i${index}`, day: 0, start: 480 + index * 60, end: 540 + index * 60 }),
  );
  const model = buildMonthModel(items, "2026-12-01", BASE, BASE);
  const cell = model.cells.find((entry) => entry.dateKey === BASE);
  const summary = buildMonthCellSummary(cell, "list");
  assert.equal(cell.count, 7);
  assert.equal(summary.dots.length, 3);
  assert.equal(summary.more, 4);
  assert.equal(summary.segments.length, 4);
  assert.equal(summary.segmentOverflow, 3);
});

/* ───────── 横向翻页 ───────── */

test("pagerTarget 距离阈值正负方向与严格边界", () => {
  assert.equal(pagerTarget({ dx: 57, velocity: 0, width: 320 }), -1);
  assert.equal(pagerTarget({ dx: -57, velocity: 0, width: 320 }), 1);
  assert.equal(pagerTarget({ dx: 56, velocity: 0, width: 320 }), 0);
  assert.equal(pagerTarget({ dx: -56, velocity: 0, width: 320 }), 0);
  assert.equal(pagerTarget({ dx: 0, velocity: 0, width: 320 }), 0);
  assert.equal(pagerTarget({ dx: 40, velocity: 0, width: 320, threshold: 30 }), -1);
  assert.equal(pagerTarget({ dx: 30, velocity: 0, width: 320, threshold: 30 }), 0);
});

test("pagerTarget 速度阈值与极窄容器", () => {
  assert.equal(pagerTarget({ dx: 10, velocity: 0.36, width: 320 }), -1);
  assert.equal(pagerTarget({ dx: -10, velocity: -0.36, width: 320 }), 1);
  assert.equal(pagerTarget({ dx: 10, velocity: 0.35, width: 320 }), 0);
  assert.equal(pagerTarget({ dx: -10, velocity: -0.35, width: 320 }), 0);
  assert.equal(pagerTarget({ dx: 10, velocity: 0.4, width: 320, velocityThreshold: 0.5 }), 0);
  assert.equal(pagerTarget({ dx: 51, velocity: 0, width: 100 }), -1);
  assert.equal(pagerTarget({ dx: 50, velocity: 0, width: 100 }), 0);
  assert.equal(pagerTarget({ dx: -57, velocity: 0, width: 0 }), 1);
  assert.equal(pagerTarget({ dx: 57, velocity: Number.NaN, width: 320 }), 0);
});

/* ───────── reducer ───────── */

test("reduceAgenda 不修改入参，返回新状态", () => {
  const state = deepFreeze({
    ...initialAgendaState(BASE),
    selectedId: `item@${BASE}`,
  });
  const snapshot = structuredClone(state);

  const next = reduceAgenda(state, { type: "setView", view: "week" });
  assert.notStrictEqual(next, state);
  assert.equal(next.view, "week");
  assert.deepEqual(state, snapshot);

  const stepped = reduceAgenda(state, { type: "step", dir: 1 });
  assert.notStrictEqual(stepped, state);
  assert.equal(stepped.dateKey, "2026-12-10");
  assert.deepEqual(state, snapshot);

  assert.strictEqual(reduceAgenda(state, { type: "noop" }), state);
  assert.deepEqual(state, snapshot);
});

test("reduceAgenda setView / setDate / step / goToday", () => {
  const state = initialAgendaState(BASE);
  assert.equal(reduceAgenda(state, { type: "setView", view: "month" }).view, "month");
  assert.equal(reduceAgenda(state, { type: "setDate", dateKey: "2026-12-20" }).dateKey, "2026-12-20");
  assert.equal(reduceAgenda(state, { type: "step", dir: 1, view: "day" }).dateKey, "2026-12-10");
  assert.equal(reduceAgenda(state, { type: "step", dir: 1, view: "week" }).dateKey, "2026-12-16");
  assert.equal(reduceAgenda(state, { type: "step", dir: -1, view: "week" }).dateKey, "2026-12-02");

  const monthEnd = { ...state, view: "month", dateKey: "2026-12-31" };
  assert.equal(reduceAgenda(monthEnd, { type: "step", dir: 1 }).dateKey, "2027-01-31");

  const away = { ...state, dateKey: "2026-11-01" };
  assert.equal(reduceAgenda(away, { type: "goToday" }, BASE).dateKey, BASE);
  assert.equal(
    reduceAgenda(away, { type: "goToday", baseDateKey: "2026-12-10" }).dateKey,
    "2026-12-10",
  );
  assert.equal(reduceAgenda(away, { type: "goToday" }, BASE).view, away.view);
});

test("reduceAgenda cycleMonthMode 按 list -> timeline -> progress -> trend 循环", () => {
  let state = initialAgendaState(BASE);
  const modes = [];
  for (let index = 0; index < 4; index++) {
    state = reduceAgenda(state, { type: "cycleMonthMode" });
    modes.push(state.monthMode);
  }
  assert.deepEqual(modes, ["timeline", "progress", "trend", "list"]);
  assert.equal(initialAgendaState(BASE).monthMode, "list");
});

test("reduceAgenda selectDay 清空选中，openEditor / updateDraft / closeEditor", () => {
  const state = { ...initialAgendaState(BASE), selectedId: `item@${BASE}` };

  const selected = reduceAgenda(state, { type: "selectDay", dateKey: "2026-12-11" });
  assert.equal(selected.dateKey, "2026-12-11");
  assert.equal(selected.selectedId, null);
  assert.equal(state.selectedId, `item@${BASE}`);

  const opened = reduceAgenda(state, {
    type: "openEditor",
    selectedId: "new-item",
    draft: { title: "新日程", start: 600 },
  });
  assert.equal(opened.editorOpen, true);
  assert.equal(opened.selectedId, "new-item");
  assert.equal(opened.draft.title, "新日程");
  assert.equal(opened.draft.start, 600);
  assert.equal(state.editorOpen, false);
  assert.deepEqual(state.draft, { title: "" });

  const updated = reduceAgenda(opened, {
    type: "updateDraft",
    patch: { end: 660, allDay: false },
  });
  assert.equal(updated.draft.title, "新日程");
  assert.equal(updated.draft.start, 600);
  assert.equal(updated.draft.end, 660);
  assert.equal(updated.draft.allDay, false);
  assert.equal(opened.draft.end, undefined);

  const closed = reduceAgenda(updated, { type: "closeEditor" });
  assert.equal(closed.editorOpen, false);
  assert.equal(closed.selectedId, null);
  assert.deepEqual(closed.draft, { title: "" });
  assert.equal(updated.editorOpen, true);
});

test("reduceAgenda 对相同值保持引用，纯函数可反复调用", () => {
  const state = deepFreeze({ ...initialAgendaState(BASE), view: "day" });
  assert.strictEqual(reduceAgenda(state, { type: "setView", view: "day" }), state);
  assert.strictEqual(reduceAgenda(state, { type: "setDate", dateKey: BASE }), state);
  assert.strictEqual(reduceAgenda(state, { type: "step", dir: 0 }), state);
  assert.strictEqual(reduceAgenda(state, { type: "goToday" }, BASE), state);
});
