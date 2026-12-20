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
import {
  demoTimerProps,
  liveTimerTick,
  timerCaption,
  timerHint,
  timerRecords,
  timerToday,
} from "../src/demo/timer";
import { phaseNotice } from "../src/notify";
import { indexOfValue, optionRange, settleIndex, wheelSteps } from "../src/lib/wheelModel";
import { untilFromMs, untilToMs } from "../src/demo/plan";

const MIN = 60_000;

function dto(overrides: Partial<TimerPlanDto> = {}): TimerPlanDto {
  return {
    now_ms: new Date(2026, 11, 10, 9, 0).getTime(),
    mode: "smart",
    kind: "ongoing",
    available_ms: 42 * MIN,
    buffer_ms: 20 * MIN,
    deadline_ms: new Date(2026, 11, 10, 9, 42).getTime(),
    cutoff_ms: new Date(2026, 11, 10, 22, 0).getTime(),
    blocked: null,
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
  expect(view.roundCount).toBe(2);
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
  // 抬头直说「在为哪件事计时」——用户最想知道的就是这个（旧版 planHeadline 原话）。
  expect(view.headline).toBe("正在做《写架构文档》");
  // 两端时间轴：左「现在」，右「收手」（本次有 deadline）。
  expect(view.nowLabel).toBe("09:00");
  expect(view.axisEndLabel).toBe("09:42 收手");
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

test("没有截止时刻时，轴右端说「结束」而不是「收手」", () => {
  const view = toFocusPlanView(
    dto({
      kind: "fallback",
      deadline_ms: null,
      chosen: null,
      plan: {
        source: "smart",
        focus_ms: 25 * MIN,
        break_ms: 5 * MIN,
        total_focus_ms: 25 * MIN,
        total_ms: 25 * MIN,
        start_at_ms: new Date(2026, 11, 10, 9, 0).getTime(),
        ends_at_ms: new Date(2026, 11, 10, 9, 25).getTime(),
        deadline_ms: null,
        linked_item_id: null,
        last_focus_ms: null,
        fallback: true,
        rounds: [{ focus_ms: 25 * MIN, break_after_ms: null, long_break: false }],
      },
    }),
  );
  expect(view.headline).toBe("今天没有后续安排");
  expect(view.axisEndLabel).toBe("09:25 结束");
  expect(view.lastFocusMin).toBeNull();
});

test("被夜间终点挡住：说清「不排到 22:00 之后」，与「时间太短」分开", () => {
  const blocked = toFocusPlanView(
    dto({
      plan: null,
      blocked: "past_night_cutoff",
      kind: "ongoing",
      cutoff_ms: new Date(2026, 11, 10, 22, 0).getTime(),
    }),
  );
  expect(blocked.blocked).toBe("past_night_cutoff");
  expect(blocked.nightCutoffLabel).toBe("22:00");
  expect(blocked.roundCount).toBe(0);

  // 不是被规则挡住的空计划：`blocked` 为 null，界面该说「时间不足」而不是「作息保护」。
  const tooShort = toFocusPlanView(dto({ plan: null, blocked: null }));
  expect(tooShort.blocked).toBeNull();
});

test("逐颗明细最多列 10 颗，多出来的折成「共 N 颗」", () => {
  const many = Array.from({ length: 14 }, (_, index) => ({
    focus_ms: 15 * MIN,
    break_after_ms: index === 13 ? null : 5 * MIN,
    long_break: false,
  }));
  const view = toFocusPlanView(
    dto({
      plan: {
        source: "smart",
        focus_ms: 15 * MIN,
        break_ms: 5 * MIN,
        total_focus_ms: 14 * 15 * MIN,
        total_ms: 14 * 20 * MIN - 5 * MIN,
        start_at_ms: new Date(2026, 11, 10, 14, 52).getTime(),
        ends_at_ms: new Date(2026, 11, 10, 19, 0).getTime(),
        deadline_ms: new Date(2026, 11, 10, 22, 0).getTime(),
        linked_item_id: null,
        last_focus_ms: null,
        fallback: false,
        rounds: many,
      },
    }),
  );
  // 前 10 颗 + 「…（共 14 颗）」，而不是把 14 颗全铺开。
  expect(view.breakdown.endsWith("…（共 14 颗）")).toBe(true);
  expect(view.breakdown.split("·").length).toBeLessThan(13);
  expect(view.roundCount).toBe(14);
});

test("排不出来：不显示「共 0 颗」，只说时间不足", () => {
  const view = toFocusPlanView(dto({ plan: null, kind: "gap", available_ms: 5 * MIN }));
  expect(view.roundCount).toBe(0);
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
  expect(view.roundCount).toBe(2);
});

const TIMER = {
  status: "idle" as const,
  mode: "focus" as const,
  cycle: 0,
  remainingMs: 25 * MIN,
  endsAt: null,
  cfg: { focus: 25, short: 5, long: 15, cycles: 4 },
};

test("环内说明跟着计时状态走，而不是只报模式名", () => {
  const plan = toFocusPlanView(dto());
  // 空闲 + 有计划：说「智能安排 · 共 N 颗」。
  expect(timerCaption(TIMER, plan)).toBe("智能安排 · 共 2 颗");
  // 空闲 + 没读到计划：不给一个假数字，交给页面退回中性文案。
  expect(timerCaption(TIMER, null)).toBeUndefined();
  // 进行中：说第几颗 / 共几颗。
  expect(timerCaption({ ...TIMER, status: "running" }, plan)).toBe("第 1 颗 / 共 2 颗");
  // 休息中与暂停态各有自己的话。
  expect(timerCaption({ ...TIMER, status: "running", mode: "short_break" }, plan)).toBe("休息一下");
  expect(timerCaption({ ...TIMER, status: "paused" }, plan)).toBe("专注已暂停");
  expect(timerHint({ ...TIMER, status: "running", mode: "short_break" })).toBe(
    "离开一下屏幕：站起来，看看远处，接杯水。",
  );
  expect(timerHint({ ...TIMER, status: "paused" })).toContain("已暂停");
  expect(timerHint({ ...TIMER, status: "running" })).toBeNull();
});

test("执行中的计划优先于「如果现在开始」的预览", () => {
  // 预览说 4 颗，真正在跑的计划是 3 颗：环内必须说 3 颗。
  // 这是真实踩过的坑——拿预览去凑，用户按计划跑了 3 颗，屏幕上写「共 4 颗」。
  const preview = toFocusPlanView(dto());
  expect(preview.roundCount).toBe(2);

  const executing = {
    index: 1,
    rounds: [
      { focusMs: 25 * MIN, breakAfterMs: 5 * MIN, longBreak: false },
      { focusMs: 12 * MIN, breakAfterMs: null, longBreak: false },
      { focusMs: 25 * MIN, breakAfterMs: null, longBreak: false },
    ],
  };
  const running = { ...TIMER, status: "running" as const, plan: executing };
  expect(timerCaption(running, preview)).toBe("第 2 颗 / 共 3 颗");
  // 没有计划时才退回预览的颗数。
  expect(timerCaption({ ...TIMER, status: "running" }, preview)).toBe("第 1 颗 / 共 2 颗");
});

test("执行中说明「这一颗多长、之后休多久」", () => {
  const executing = {
    index: 0,
    rounds: [
      { focusMs: 25 * MIN, breakAfterMs: 15 * MIN, longBreak: true },
      { focusMs: 12 * MIN, breakAfterMs: null, longBreak: false },
    ],
  };
  const running = { ...TIMER, status: "running" as const, plan: executing };
  expect(timerHint(running, null)).toBe("这一颗 25 分钟 · 之后长休 15 分钟");

  // 最后一颗：说清「结束就完成了」，不要留一个空白的休息承诺。
  const last = { ...running, plan: { ...executing, index: 1 } };
  expect(timerHint(last, null)).toBe("最后一颗 · 12 分钟（结束后这份计划就完成了）");

  // 没有计划（普通单阶段）时不编时长。
  expect(timerHint({ ...TIMER, status: "running" }, null)).toBeNull();
});

test("暂停会自己结束：把累计时间与上限说出来", () => {
  const paused = { ...TIMER, status: "paused" as const };
  expect(timerHint(paused, 0)).toBe("已暂停 0:00 · 累计超过 9 分钟会自动结束本段");
  expect(timerHint(paused, 83_000)).toBe("已暂停 1:23 · 累计超过 9 分钟会自动结束本段");
  // 超过上限后夹住，不显示「已暂停 12:00」这种越界的数。
  expect(timerHint(paused, 12 * MIN)).toBe("已暂停 9:00 · 累计超过 9 分钟会自动结束本段");
  // 长时间休息要说清是长休（它决定了还剩几分钟回来）。
  expect(timerCaption({ ...TIMER, status: "running", mode: "long_break" }, null)).toBe("长休息");
});

test("读数按锚点自己走：暂停冻结、正计时累加、倒计时递减", () => {
  const syncedAtMs = 1_000_000;

  // 倒计时用绝对锚点：不管快照里的 remaining 是多少，以 endsAt 为准。
  const down = {
    ...TIMER,
    status: "running" as const,
    endsAt: syncedAtMs + 60_000,
    remainingMs: 60_000,
    syncedAtMs,
  };
  expect(liveTimerTick(down, syncedAtMs).remainingMs).toBe(60_000);
  expect(liveTimerTick(down, syncedAtMs + 15_000).remainingMs).toBe(45_000);
  // 越过终点夹到 0，绝不出现负数读数。
  expect(liveTimerTick(down, syncedAtMs + 90_000).remainingMs).toBe(0);

  // 没有锚点时按「同步时刻」回推，同样不受本机时钟偏差影响。
  const noAnchor = { ...down, endsAt: null };
  expect(liveTimerTick(noAnchor, syncedAtMs + 10_000).remainingMs).toBe(50_000);

  // 正计时往上加。
  const up = { ...TIMER, status: "running" as const, mode: "count_up" as const, remainingMs: 30_000, syncedAtMs };
  expect(liveTimerTick(up, syncedAtMs + 10_000).remainingMs).toBe(40_000);

  // 暂停与空闲不推：读数必须原地不动（暂停期间的时间不算专注）。
  const paused = { ...down, status: "paused" as const };
  expect(liveTimerTick(paused, syncedAtMs + 30_000)).toBe(paused);
  const idle = { ...down, status: "idle" as const };
  expect(liveTimerTick(idle, syncedAtMs + 30_000)).toBe(idle);
});

/** 造一份够 `demoTimerProps` 用的状态（它只读 `state.timer`）。 */
function propsFor(timer: Record<string, unknown>) {
  return demoTimerProps({ timer } as unknown as Parameters<typeof demoTimerProps>[0], []);
}

test("执行中的计划决定环的分母与轮次点", () => {
  const cfg = { focus: 25, short: 5, long: 15, cycles: 4 };
  const plan = {
    index: 1,
    rounds: [
      { focusMs: 25 * MIN, breakAfterMs: 5 * MIN, longBreak: false },
      { focusMs: 12 * MIN, breakAfterMs: null, longBreak: false },
    ],
  };

  // 末颗只有 12 分钟：环的分母必须是 12 分钟，否则环一开局就缺一大半。
  const last = propsFor({
    status: "running",
    mode: "focus",
    cycle: 1,
    remainingMs: 12 * MIN,
    endsAt: null,
    plan,
    cfg,
  });
  expect(last.phaseTotalMs).toBe(12 * MIN);
  // 计划只有 2 颗：轮次点不能是配置的 4 个，否则第 2 颗走完还显示「还剩一轮」。
  expect(last.cycles).toBe(2);

  // 休息期间 `index` 仍指向**刚结束**的那一颗（领域层 `skip_plan` 只在离开休息时才推进
  // index），所以分母取第 1 颗声明的休息长度。末颗不排收尾休息，因此这个状态只可能落在
  // 有 `breakAfterMs` 的颗上。
  const rest = propsFor({
    status: "running",
    mode: "short_break",
    cycle: 1,
    remainingMs: 5 * MIN,
    endsAt: null,
    plan: { ...plan, index: 0 },
    cfg,
  });
  expect(rest.phaseTotalMs).toBe(5 * MIN);

  // 没有计划时回到配置值（单阶段循环的老路径）。
  const plain = propsFor({
    status: "running",
    mode: "focus",
    cycle: 1,
    remainingMs: 25 * MIN,
    endsAt: null,
    plan: null,
    cfg,
  });
  expect(plain.phaseTotalMs).toBe(25 * MIN);
  expect(plain.cycles).toBe(4);
});

test("今日记录：最近的在前，最多五条", () => {
  const records = [
    { id: "a", at: "09:00", title: "专注 25 分钟", minutes: 25, aborted: false },
    { id: "b", at: "10:00", title: "专注 3 分钟（中止）", minutes: 3, aborted: true },
    { id: "c", at: "11:00", title: "专注 25 分钟", minutes: 25, aborted: false },
  ];
  const view = timerRecords(records);
  // 服务端按开始时刻升序给，列表要最近的在上：否则用户要翻到底才能确认「刚才那段记上了吗」。
  expect(view.map((record) => record.at)).toEqual(["11:00", "10:00", "09:00"]);
  expect(view[1].aborted).toBe(true);
  expect(timerRecords(records, 2).length).toBe(2);
});

test("到点：今天/明天 + 时:分 与绝对毫秒互转", () => {
  // 以 2026-12-13 14:30 为「现在」。
  const now = new Date(2026, 11, 13, 14, 30).getTime();

  const today = untilToMs({ day: 0, hour: 17, minute: 5 }, now);
  expect(new Date(today).getDate()).toBe(13);
  expect(new Date(today).getHours()).toBe(17);
  expect(new Date(today).getMinutes()).toBe(5);

  // 明天是「日历上的明天」，不是「24 小时后」——跨过夏令时那天两者差一小时。
  const tomorrow = untilToMs({ day: 1, hour: 9, minute: 0 }, now);
  expect(new Date(tomorrow).getDate()).toBe(14);

  // 反向：毫秒 → 今天/明天 + 时:分（快捷键就是靠它算的）。
  expect(untilFromMs(today, now)).toEqual({ day: 0, hour: 17, minute: 5 });
  expect(untilFromMs(tomorrow, now)).toEqual({ day: 1, hour: 9, minute: 0 });
  // 同样落入「今天」，跨过午夜就是「明天」。
  const lateTonight = untilToMs({ day: 0, hour: 23, minute: 55 }, now) + 10 * MIN;
  expect(untilFromMs(lateTonight, now).day).toBe(1);
});

test("滚轮：换几格只看位移，循环列回绕、有序列停住", () => {
  const base = { index: 9, count: 24, wrap: true, rowPx: 40, vy: 0 };

  // 向上拖一行 = 下一个值；向下两行 = 回两格。
  expect(wheelSteps({ ...base, dy: -40 })).toBe(1);
  expect(wheelSteps({ ...base, dy: 80 })).toBe(-2);
  // 不到半行不动（手指抖一下不该换值）。
  expect(wheelSteps({ ...base, dy: -18 })).toBe(0);
  // 45 分的位置上甩一下：位移优先，速度不再额外加格。
  expect(wheelSteps({ ...base, dy: -40, vy: -2400 })).toBe(1);

  // 23 点再往后一格回到 0：循环列回绕。
  expect(wheelSteps({ ...base, index: 23, dy: -40 })).toBe(1);
  expect(settleIndex(24, 24, true)).toBe(0);

  // 有序列到头就停：挖出 0 步，滚轮只回弹。
  expect(wheelSteps({ ...base, index: 23, dy: -40, wrap: false })).toBe(0);
  expect(settleIndex(24, 24, false)).toBe(23);

  // 原地一甩（位移不足半行但很快）算一格，这是触屏「翻一格」的惯用手势。
  expect(wheelSteps({ ...base, dy: 0, vy: -1500 })).toBe(1);
  expect(wheelSteps({ ...base, dy: 0, vy: 1500 })).toBe(-1);
  // 慢慢松手不算甩。
  expect(wheelSteps({ ...base, dy: 0, vy: -200 })).toBe(0);
});

test("滚轮：值域与「当前值找位置」都按格子来", () => {
  // 时 0..23、分 0..55（步进 5）：写出来就是自然区间，不用在调用处想 `+1`。
  expect(optionRange(0, 23).length).toBe(24);
  expect(optionRange(0, 55, 5)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  expect(optionRange(3, 1)).toEqual([]);

  const minutes = optionRange(0, 55, 5);
  expect(indexOfValue(minutes, 25)).toBe(5);
  // 不在格子上的值取最近的：脏数据不会让滚轮空转。
  expect(indexOfValue(minutes, 24)).toBe(5);
  expect(indexOfValue(minutes, -3)).toBe(0);
});

test("阶段通知文案说清「现在该做什么」", () => {
  expect(phaseNotice("short_break", 5, false)).toEqual({
    title: "专注结束",
    body: "休息 5 分钟，起来动一下。",
  });
  expect(phaseNotice("long_break", 15, false).body).toContain("长休 15 分钟");
  // 休息结束 → 提示下一颗多长，而不是又一句「时间到」。
  expect(phaseNotice("focus", 25, false)).toEqual({
    title: "休息结束",
    body: "下一颗 25 分钟。",
  });
  // 计划跑完（回 idle 且文档里没有计划）要说「收工」，不要留一个空的休息承诺。
  expect(phaseNotice("focus", 75, true)).toEqual({
    title: "这份计划完成了",
    body: "共专注 75 分钟，收工。",
  });
});

test("今日账：完整与中途停下分开算，不合成一个虚高总数", () => {
  const today = timerToday([
    { id: "a", at: "09:00", title: "专注 25 分钟", minutes: 25, aborted: false },
    { id: "b", at: "10:00", title: "专注 3 分钟（中止）", minutes: 3, aborted: true },
    { id: "c", at: "11:00", title: "专注 25 分钟", minutes: 25, aborted: false },
  ]);
  expect(today.completed).toBe(2);
  expect(today.completedMin).toBe(50);
  expect(today.interrupted).toBe(1);
  expect(today.interruptedMin).toBe(3);
});

test("本机模式没有日程时，番茄钟页给 4 颗兜底而不编截止时刻", async () => {
  // 手机尺寸：桌面端把计划面板常驻在左二栏，"安排专注" 必然出现，这条要验的是**主内容**
  // 不画计划条也不编数字，所以放在手机形态下跑（那里抽屉是关着的）。
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(300);
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.wait(350);

  const texts = app.texts();
  // 抽屉没开：不显示「安排专注」，也不显示「预计结束」底栏。
  expect(texts.some((text) => text.includes("安排专注"))).toBe(false);
  expect(texts.some((text) => text.includes("预计") && text.includes("结束"))).toBe(false);
  // 本机模式永远读得到计划（本机库就是权威）：没有可排的安排时给 4 颗兜底，
  // 明说着「今天没有后续安排 · 4 颗兜底」，不编「收手」截止时刻，也不报「时间不足」。
  expect(texts.some((text) => text.includes("智能安排"))).toBe(true);
  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);
  expect(texts.some((text) => text.includes("今天没有后续安排 · 4 颗兜底"))).toBe(true);
  expect(texts.some((text) => text.includes("收手"))).toBe(false);
  expect(texts.some((text) => text.includes("时间不足"))).toBe(false);
});
