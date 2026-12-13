// 重复规则的换算与文案：见 `src/lib/agendaRecurrence.ts`。
//
// 这些用例锁的是「显示」与「保存」共用同一套换算：
// - 界面上「每天 / 工作日 / 每周」三种表达，落到线上都是同一份
//   `{ interval_weeks, weekdays, until }`；
// - JS 的 0=周日 与领域的 ISO 1=周一 不能混；
// - 选了「每周」但一天都没选时必须退化成当前日期的星期几，而不是悄悄丢掉重复。

import assert from "node:assert/strict";
import test from "node:test";

import {
  NO_RECURRENCE,
  dateKeyOfMs,
  describeRecurrence,
  draftToRule,
  isoToJs,
  jsToIso,
  ruleToDraft,
  toggleWeekday,
  withMode,
} from "../src/lib/agendaRecurrence.ts";

test("JS 与 ISO 星期互换：周日是 0 / 7", () => {
  assert.equal(jsToIso(0), 7);
  assert.equal(jsToIso(1), 1);
  assert.equal(jsToIso(6), 6);
  assert.equal(isoToJs(7), 0);
  assert.equal(isoToJs(3), 3);
  // 双向必须闭合，否则「显示周日、存成周一」这类错误只在提交后暴露。
  for (let day = 0; day <= 6; day += 1) assert.equal(isoToJs(jsToIso(day)), day);
});

test("draftToRule：每天 / 工作日 / 每周", () => {
  assert.equal(draftToRule(NO_RECURRENCE, null, 3), null);

  const daily = draftToRule(withMode(NO_RECURRENCE, "daily"), null, 3);
  assert.deepEqual(daily, { interval_weeks: 1, weekdays: [1, 2, 3, 4, 5, 6, 7], until: null });

  const workdays = draftToRule(withMode(NO_RECURRENCE, "workdays"), null, 3);
  assert.deepEqual(workdays, { interval_weeks: 1, weekdays: [1, 2, 3, 4, 5], until: null });

  const weekly = draftToRule(
    { mode: "weekly", weekdays: [3, 1], intervalWeeks: 2, untilKey: "2026-03-01" },
    1_772_000_000_000,
    3,
  );
  assert.deepEqual(weekly, { interval_weeks: 2, weekdays: [1, 3], until: 1_772_000_000_000 });
});

test("每周但一天都没选：退化成给定时的那一天", () => {
  const rule = draftToRule(
    { mode: "weekly", weekdays: [], intervalWeeks: 1, untilKey: null },
    null,
    new Date(2026, 11, 16).getDay(), // 2026-12-16 是周三
  );
  assert.deepEqual(rule, { interval_weeks: 1, weekdays: [3], until: null });
});

test("ruleToDraft：识别每天与工作日，其余是每周", () => {
  assert.deepEqual(ruleToDraft(null), NO_RECURRENCE);
  assert.deepEqual(ruleToDraft({ interval_weeks: 1, weekdays: [], until: null }), NO_RECURRENCE);
  assert.equal(ruleToDraft({ interval_weeks: 1, weekdays: [1, 2, 3, 4, 5, 6, 7], until: null }).mode, "daily");
  assert.equal(ruleToDraft({ interval_weeks: 1, weekdays: [1, 2, 3, 4, 5], until: null }).mode, "workdays");
  const weekly = ruleToDraft({ interval_weeks: 3, weekdays: [2, 4], until: null });
  assert.equal(weekly.mode, "weekly");
  assert.equal(weekly.intervalWeeks, 3);
  assert.deepEqual(weekly.weekdays, [2, 4]);
});

test("规则说明：人话，不出现裸数字", () => {
  assert.equal(describeRecurrence(null), "不重复");
  assert.equal(describeRecurrence({ interval_weeks: 1, weekdays: [1, 2, 3, 4, 5, 6, 7], until: null }), "每天");
  assert.equal(describeRecurrence({ interval_weeks: 1, weekdays: [1, 2, 3, 4, 5], until: null }), "工作日");
  assert.equal(describeRecurrence({ interval_weeks: 1, weekdays: [1], until: null }), "每周一");
  assert.equal(describeRecurrence({ interval_weeks: 1, weekdays: [3, 7], until: null }), "每周 周三、周日");
  assert.equal(describeRecurrence({ interval_weeks: 2, weekdays: [2], until: null }), "每 2 周 周二");
  assert.equal(describeRecurrence({ interval_weeks: 1, weekdays: [0], until: null }), "不重复");
});

test("切换星期：全不选时保留一个，间隔不变", () => {
  const base = { mode: "weekly", weekdays: [1], intervalWeeks: 2, untilKey: null };
  const added = toggleWeekday(base, 3, 3);
  assert.deepEqual(added.weekdays, [1, 3]);
  const removed = toggleWeekday(added, 1, 3);
  assert.deepEqual(removed.weekdays, [3]);
  // 删掉最后一个：退回 fallback，而不是变成「永不发生」。
  const last = toggleWeekday(removed, 3, 5);
  assert.deepEqual(last.weekdays, [5]);
  assert.equal(last.intervalWeeks, 2);
});

test("dateKeyOfMs 用本地日期，不按 UTC 截断", () => {
  const local = new Date(2026, 11, 13, 23, 30);
  assert.equal(dateKeyOfMs(local.getTime()), "2026-12-13");
  const early = new Date(2026, 0, 1, 0, 10);
  assert.equal(dateKeyOfMs(early.getTime()), "2026-01-01");
});
