// 服务端日程 → 壳行 的映射验收。
//
// 这里全部是纯函数断言：映射错了会让用户看到错误的日期或时长，而这不需要
// 真实网络就能测出来。

import { expect, test } from "nsh/test";

import type { AgendaItemDto } from "../src/host/http";
import { toAgendaRows } from "../src/host/agendaSource";

function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function item(overrides: Partial<AgendaItemDto>): AgendaItemDto {
  return {
    item_id: "ent_1",
    title: "事项",
    start_at_utc: at(2026, 12, 10, 9),
    end_at_utc: at(2026, 12, 10, 10),
    status: "confirmed",
    all_day: false,
    revision: 1,
    source_plugin: "rein.timetable",
    action_route: null,
    ...overrides,
  };
}

const NOW = new Date(2026, 11, 10, 12, 0, 0);

test("同一天的事项：day=0，起止换算成本地小时", () => {
  const rows = toAgendaRows([item({ start_at_utc: at(2026, 12, 10, 9, 30), end_at_utc: at(2026, 12, 10, 11) })], NOW);
  expect(rows.length).toBe(1);
  expect(rows[0].day).toBe(0);
  expect(rows[0].start).toBe(570); // 9:30 -> 当天第 570 分钟
  expect(rows[0].end).toBe(660);
});

test("明天与昨天：day 分别为 1 与 -1", () => {
  const rows = toAgendaRows(
    [
      item({ item_id: "ent_tomorrow", start_at_utc: at(2026, 12, 11, 9), end_at_utc: at(2026, 12, 11, 10) }),
      item({ item_id: "ent_yesterday", start_at_utc: at(2026, 12, 9, 9), end_at_utc: at(2026, 12, 9, 10) }),
    ],
    NOW,
  );
  expect(rows[0].day).toBe(-1, "先按天排序");
  expect(rows[1].day).toBe(1);
});

test("cancelled 不显示", () => {
  const rows = toAgendaRows([item({ status: "cancelled" })], NOW);
  expect(rows.length).toBe(0);
});

test("proposed 保留为 proposed", () => {
  const rows = toAgendaRows([item({ status: "proposed" })], NOW);
  expect(rows[0].status).toBe("proposed");
});

test("跨天事项截到当天末尾，不产生负长度", () => {
  // 23:00 开始、次日 01:00 结束。
  const rows = toAgendaRows(
    [item({ start_at_utc: at(2026, 12, 10, 23), end_at_utc: at(2026, 12, 11, 1) })],
    NOW,
  );
  expect(rows[0].start).toBe(1380);
  expect(rows[0].end).toBe(1440);
  expect(rows[0].end).toBeGreaterThan(rows[0].start);
});

test("结束等于开始时给最小可见时长", () => {
  const rows = toAgendaRows(
    [item({ start_at_utc: at(2026, 12, 10, 9), end_at_utc: at(2026, 12, 10, 9) })],
    NOW,
  );
  expect(rows[0].end).toBeGreaterThan(rows[0].start);
});

test("all_day 与 action_route 透传；缺省 source 回退 rein", () => {
  const rows = toAgendaRows(
    [item({ all_day: true, action_route: "/agenda/ent_1", source_plugin: null })],
    NOW,
  );
  expect(rows[0].allDay).toBe(true);
  expect(rows[0].route).toBe("/agenda/ent_1");
  expect(rows[0].source).toBe("rein");
});

test("非法时间戳被跳过而不是让整页失败", () => {
  const rows = toAgendaRows(
    [item({ item_id: "ent_bad", start_at_utc: Number.NaN }), item({ item_id: "ent_ok" })],
    NOW,
  );
  expect(rows.length).toBe(1);
  expect(rows[0].id).toBe("ent_ok");
});
