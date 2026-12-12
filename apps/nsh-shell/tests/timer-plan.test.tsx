// 「安排专注」的投影验收。
//
// 排程规则在服务端（`rein_domain::focus` + `GET /v1/timer/plan`），壳只做「毫秒 → 一句话」。
// 这两组用例锁定的是**壳这一侧**的两件事：
//
// 1. 数字怎么变成用户能读的话（颗数、末颗、预计结束、计划条比例）；
// 2. 排不出来 / 还没读到的时候**不编数字**：没有计划就只显示「时间不足」，
//    没有响应就一条计划条都不画（`nsh test` 的宿主没有网络栈，正好是这种情形）。

import { open, expect, test } from "nsh/test";

import type { TimerPlanDto } from "../src/host/http";
import { toFocusPlanView } from "../src/demo/plan";

const MIN = 60_000;

function dto(overrides: Partial<TimerPlanDto> = {}): TimerPlanDto {
  return {
    now_ms: new Date(2026, 11, 10, 9, 0).getTime(),
    mode: "smart",
    kind: "ongoing",
    available_ms: 42 * MIN,
    buffer_ms: 20 * MIN,
    deadline_ms: new Date(2026, 11, 10, 9, 42).getTime(),
    chosen: {
      item_id: "ent_focus_1",
      title: "写架构文档",
      start_at_ms: new Date(2026, 11, 10, 8, 30).getTime(),
      end_at_ms: new Date(2026, 11, 10, 9, 42).getTime(),
    },
    covered: [],
    next: null,
    cycles_done: 0,
    config: {
      focus_ms: 25 * MIN,
      short_break_ms: 5 * MIN,
      long_break_ms: 15 * MIN,
      cycles_before_long_break: 4,
    },
    plan: {
      source: "smart",
      focus_ms: 25 * MIN,
      break_ms: 5 * MIN,
      total_focus_ms: 37 * MIN,
      total_ms: 42 * MIN,
      start_at_ms: new Date(2026, 11, 10, 9, 0).getTime(),
      ends_at_ms: new Date(2026, 11, 10, 9, 42).getTime(),
      deadline_ms: new Date(2026, 11, 10, 9, 42).getTime(),
      linked_item_id: "ent_focus_1",
      last_focus_ms: 12 * MIN,
      fallback: false,
      rounds: [
        { focus_ms: 25 * MIN, break_after_ms: 5 * MIN, long_break: false },
        { focus_ms: 12 * MIN, break_after_ms: null, long_break: false },
      ],
    },
    source: "fold",
    ...overrides,
  };
}

test("计划投影：颗数、末颗、预计结束与逐颗明细", () => {
  const view = toFocusPlanView(dto());
  expect(view.rounds).toBe(2);
  expect(view.focusMin).toBe(25);
  expect(view.breakMin).toBe(5);
  expect(view.lastFocusMin).toBe(12);
  // 末颗被缩短时摘要里必须说出来，否则用户看到「共 2 颗」会以为是两颗 25 分钟。
  expect(view.summary).toBe("共 2 颗 · 专注 25 · 休息 5 · 末颗 12");
  expect(view.breakdown).toBe("25 + 5 · 12");
  expect(view.endsAtLabel).toBe("09:42");
  expect(view.chosenTitle).toBe("写架构文档");
  expect(view.nextTitle).toBeNull();
  expect(view.kindLabel).toBe("按正在做的事排");
});

test("计划条按分钟等比：专注段与休息段的宽度差就是时间差", () => {
  const view = toFocusPlanView(dto());
  // 42 分钟总长：25 / 42、5 / 42、12 / 42。
  expect(view.segments.length).toBe(3);
  expect(view.segments[0].kind).toBe("focus");
  expect(Math.round(view.segments[0].widthPercent)).toBe(60);
  expect(view.segments[1].kind).toBe("break");
  expect(Math.round(view.segments[1].widthPercent)).toBe(12);
  expect(view.segments[2].kind).toBe("focus");
  expect(Math.round(view.segments[2].widthPercent)).toBe(29);
});

test("排不出来：不显示「共 0 颗」，只说时间不足", () => {
  const view = toFocusPlanView(dto({ plan: null, kind: "gap", available_ms: 5 * MIN }));
  expect(view.rounds).toBe(0);
  expect(view.summary).toBe("时间不足，至少留 10 分钟");
  expect(view.endsAtLabel).toBeNull();
  expect(view.segments.length).toBe(0);
  expect(view.kindLabel).toBe("按下一个安排之前的空档排");
});

test("空档：显示下一个安排与收手时刻", () => {
  const view = toFocusPlanView(
    dto({
      kind: "gap",
      chosen: null,
      next: {
        item_id: "ent_next",
        title: "产品评审",
        start_at_ms: new Date(2026, 11, 10, 10, 40).getTime(),
        end_at_ms: new Date(2026, 11, 10, 11, 40).getTime(),
      },
      deadline_ms: new Date(2026, 11, 10, 10, 20).getTime(),
    }),
  );
  expect(view.chosenTitle).toBeNull();
  expect(view.nextTitle).toBe("产品评审");
  expect(view.deadlineLabel).toBe("10:20");
  expect(view.kindLabel).toBe("按下一个安排之前的空档排");
});

test("到点与按颗数没有「情形」，也不该编一个出来", () => {
  const view = toFocusPlanView(dto({ mode: "count", kind: null, buffer_ms: null, chosen: null, next: null }));
  expect(view.kind).toBeNull();
  expect(view.kindLabel).toBeNull();
  // 计划本身仍然要给：按颗数不读日程，但颗数与结束时间照样算得出来。
  expect(view.rounds).toBe(2);
});

test("没有读到计划时，番茄钟页不画计划条也不编数字", async () => {
  // `network: {}`：所有请求都失败，等价于「壳连不上宿主」——这正是 `nsh test` 的常态。
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.press("番茄钟");
  await app.wait(300);

  const texts = app.texts();
  // 计划条的两个标志性文案都不该出现：既没有「安排专注」，也没有「预计 … 结束」。
  expect(texts.some((text) => text.includes("安排专注"))).toBe(false);
  expect(texts.some((text) => text.includes("预计") && text.includes("结束"))).toBe(false);
  expect(texts.some((text) => text.includes("共 ") && text.includes("颗"))).toBe(false);
});
