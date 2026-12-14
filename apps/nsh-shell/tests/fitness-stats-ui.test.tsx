// 运动历史统计的界面验收：二级页入口、五个视角、窄屏翻页与「总」视图的死控件。
//
// 这里开真实窗口按压，而不是只测投影：`/fitness/stats` 能不能进、底部切换条是不是
// 同一颗、`总` 里有没有留下点了没反应的「上一段 / 今天」，只有界面能回答。

import { open, expect, test } from "nsh/test";

import { seedStorage, todayAt, workoutItem } from "./local-seed";

test("窄屏：从运动主页进历史统计，日 / 周 / 月 / 年 / 总五个视角都能切", async () => {
  // `network: {}`：不连本机宿主，用演示数据，结果与本机是否开着 rein-server 无关。
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:历史统计");

  // 日视图：KPI + 时段分布 + 窄屏翻页器（与日程共用）。
  await app.waitFor("text:训练场次");
  await app.waitFor("text:时段分布");
  expect(app.shows("id:agenda-pager")).toBe(true);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);

  // 周：7 个日列。
  await app.press("label:周");
  await app.waitFor("text:每日训练");
  expect(app.shows("id:agenda-pager")).toBe(true);

  // 月：6×7 月历热力。
  await app.press("label:月");
  await app.waitFor("text:月历");

  // 年：12 个月分布与「最活跃月份」记录。
  await app.press("label:年");
  await app.waitFor("text:每月时长");
  expect(app.texts().some((text) => text.includes("年"))).toBe(true);

  // 总：没有上一段 / 今天，也没有翻页器——它们在这里是死控件。
  await app.press("label:总");
  await app.waitFor("text:全部训练历史");
  expect(app.shows("id:agenda-pager")).toBe(false);
  expect(app.shows("label:上一段")).toBe(false);
  expect(app.shows("label:今天")).toBe(false);

  // 回到日视图：切换条还在，视角没有丢。
  await app.press("label:日");
  await app.waitFor("text:时段分布");
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏：统计页的搜索键进历史清单，关掉搜索回到统计", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
    storage: seedStorage([
      workoutItem({ title: "长跑 · 6.20 km", startAt: todayAt(7), endAt: todayAt(8) }),
    ]),
  });

  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:历史统计");
  await app.waitFor("text:训练场次");

  // 搜索只对清单屏生效：开搜索先落到清单，否则搜索条是个死控件。
  // 搜索键在顶栏左侧（与日程页同一条对齐线），底栏那颗键已经是「主页」。
  await app.press("label:搜索统计");
  await app.wait(200);
  expect(app.shows("label:搜索统计")).toBe(true);
  expect(app.shows("id:agenda-pager")).toBe(false);

  await app.type("label:搜索统计", "长跑");
  await app.wait(200);
  expect(app.texts().some((text) => text.includes("长跑"))).toBe(true);

  await app.press("label:关闭搜索");
  await app.wait(200);
  await app.waitFor("text:训练场次");
});

test("宽屏：统计页内联周期切换与左栏历史列表", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
    storage: seedStorage([
      workoutItem({ title: "运动：下肢训练", startAt: todayAt(9), endAt: todayAt(10) }),
    ]),
  });

  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:历史统计");
  await app.waitFor("text:训练场次");

  // 内容区的训练记录列表：真实数据只有一条，标题就是日程条目的标题。
  const texts = app.texts();
  expect(texts).toContain("训练记录");
  expect(texts).toContain("运动：下肢训练");

  // 宽屏没有底部悬浮行：切换条在页面顶部。
  await app.press("label:年");
  await app.waitFor("text:每月明细");
  await app.press("label:总");
  await app.waitFor("text:每年明细");
  expect(app.shows("label:今天")).toBe(false);
});
