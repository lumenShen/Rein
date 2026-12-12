// 定位：真实数据进入 `state.items` 后，日程页的 `items`（时间轴用的那份）是否为空。
//
// 这是上一轮遗留问题的直接验尸：截图里 caption 显示「2 项」但时间轴空白，
// 说明 `list` 有值而 `layoutOverlaps(list)` 之后为空。

import { expect, test } from "nsh/test";

import * as demo from "../src/demo";

const item = {
  id: "host:1",
  day: 0,
  start: 9,
  end: 10,
  title: "真实事项",
  source: "rein.timetable",
  kind: "event" as const,
  status: "confirmed" as const,
};

test("传入 state.items 会出现在日视图的 items 里", () => {
  const state = { ...demo.initialDemoState(), items: [item] };
  const props = demo.demoAgendaProps(state, false, false) as unknown as {
    periods: { current: { caption: string; items: readonly unknown[]; allDay: readonly unknown[] } };
  };
  const current = props.periods.current;
  expect(current.caption).toBe("本地时区 · 1 项");
  expect(current.items.length).toBe(1);
});

test("跨天/未设 allDay 的事项不被 layoutOverlaps 过滤", () => {
  const state = {
    ...demo.initialDemoState(),
    items: [
      item,
      { ...item, id: "host:2", start: 14, end: 15, title: "第二条" },
    ],
  };
  const props = demo.demoAgendaProps(state, false, false) as unknown as {
    periods: { current: { items: readonly unknown[] } };
  };
  expect(props.periods.current.items.length).toBe(2);
});
