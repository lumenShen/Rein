// 窄屏日程页的可触及性验收：五个视角、日期导航、新建与搜索；宽屏的左二栏浏览。
//
// 背景：窄屏日程的根屏曾经是「列表屏」（`applyRoute` 把它落到 `pane: "list"`），
// 于是只要切一次标签再回来，日 / 周 / 月 / 四象限 / 浏览与前后翻页、今天、新建
// 全部消失，只剩一张「今天的清单」。这里把「切走再回来」固定成回归用例。
//
// 宽屏反过来：浏览不是主内容区的视角，而是常驻左二栏的一条虚拟列表——今天在顶部，
// 往上是历史、往下是未来，右下角有按周跳的时间跳转器。

import { open, expect, test } from "nsh/test";

import { seedStorage, todayAt } from "./local-seed";

const DOW = "日一二三四五六";

function dateLabel(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 周${DOW[date.getDay()]}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function monthLabel(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

/** 时间跳转器的周范围文案：同一月只写一次月份，跨月才把第二个月写全。 */
function weekRangeLabel(date: Date): string {
  const start = addDays(date, -((date.getDay() + 6) % 7));
  const end = addDays(start, 6);
  const left = `${start.getMonth() + 1}月${start.getDate()}日`;
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
    return `${left}~${end.getDate()}日`;
  }
  const right = `${end.getMonth() + 1}月${end.getDate()}日`;
  return start.getFullYear() === end.getFullYear()
    ? `${left}~${right}`
    : `${left}~${end.getFullYear()}年${right}`;
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function monthDay(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

test("窄屏：切走再回日程，五个视角与日期导航仍可达", async () => {
  // 壳不再用演示数据兜底：没有条目时四象限显示的是空态，
  // 所以「有数据时视角长什么样」必须自己种一条日程。
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    storage: seedStorage([
      { title: "写方案", start_at_utc: todayAt(9), end_at_utc: todayAt(10), priority: "urgent" },
    ]),
  });

  await app.press("运动");
  await app.wait(200);
  await app.press("日程");
  await app.wait(200);

  // 翻页器只在窄屏的日 / 周 / 月上出现：它在场就说明落回的是视角页而不是清单屏。
  expect(app.shows("id:agenda-pager")).toBe(true);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:下一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);
  expect(app.shows("label:新建日程")).toBe(true);

  await app.press("周");
  await app.wait(200);
  expect(app.texts().some((text) => text.includes("–"))).toBe(true);

  await app.press("月");
  await app.waitFor(`text:${monthLabel(new Date())}`);
  expect(app.texts()).toContain(monthLabel(new Date()));

  await app.press("四象限");
  await app.waitFor("text:重要且紧急");
  expect(app.texts()).toContain("重要且紧急");

  await app.press("浏览");
  await app.wait(200);
  expect(app.texts()).toContain("打开");
  // 窄屏的浏览也是这条虚拟列表，右下角有按周跳的时间跳转器。
  expect(app.shows("id:agenda-browse-list")).toBe(true);
  expect(app.shows("label:上一周")).toBe(true);
  expect(app.shows("label:回到今天")).toBe(true);

  // 再点一次「日程」标签也不能把用户踢回清单屏。
  await app.press("日程");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(false); // 浏览视角本身没有翻页器
  await app.press("日");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏日程：搜索键进清单屏，关掉搜索回到视角页", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    storage: seedStorage([
      { title: "英语听力", start_at_utc: todayAt(8), end_at_utc: todayAt(9) },
    ]),
  });

  // 搜索键已经搬到日程页顶栏**左侧**（底栏那颗键换成「主页」），不再藏在底栏。
  await app.press("label:搜索日程");
  await app.wait(200);
  // 清单屏：没有翻页器，但有搜索框。
  expect(app.shows("id:agenda-pager")).toBe(false);
  expect(app.shows("text:搜索日程")).toBe(true);

  await app.type("text:搜索日程", "英语");
  await app.wait(200);
  expect(app.texts().some((text) => text.includes("英语听力"))).toBe(true);

  await app.press("label:关闭搜索");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏：底部悬浮行的前后翻页与今天可用", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  const today = new Date();

  expect(app.texts()).toContain(dateLabel(today));

  await app.press("label:下一段");
  await app.wait(300);
  expect(app.texts()).toContain(dateLabel(addDays(today, 1)));

  await app.press("label:今天");
  await app.wait(300);
  expect(app.texts()).toContain(dateLabel(today));
});

test("窄屏：浏览占满内容区，时间跳转器浮在底部浮层之上", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  const today = new Date();

  await app.press("浏览");
  await app.wait(300);

  // 今天在顶部：今天的卡片贴着列表视口顶端。
  const list = app.layout("id:agenda-browse-list");
  const todayCard = app.layout(`id:agenda-browse-day-${dateKey(today)}`);
  expect(list === null).toBe(false);
  expect(todayCard === null).toBe(false);
  expect(todayCard!.y - list!.y < 32).toBe(true);

  // 跳转器在窗口里、没有被底部浮层盖住。
  const jumper = app.layout("id:agenda-browse-jumper");
  expect(jumper === null).toBe(false);
  expect(jumper!.clipped).toBe(false);
  expect(jumper!.y + jumper!.height <= 844).toBe(true);
  // 手机上 26pt 的键按不准：跳转器整体给到 40pt 的点击高度。
  expect(jumper!.height >= 40).toBe(true);
  // 底部悬浮行不再重复一组翻页键与「今天」：浏览的前后跳只有跳转器这一处。
  expect(app.shows("label:上一段")).toBe(false);
  expect(app.shows("label:今天")).toBe(false);

  // 按周跳：标签跟着走。
  await app.press("label:上一周");
  await app.wait(300);
  expect(app.texts()).toContain(weekRangeLabel(addDays(today, -7)));
  await app.press("label:回到今天");
  await app.wait(300);
  expect(app.texts()).toContain(weekRangeLabel(today));
});

// 宽屏的日程没有「浏览」视角：浏览常驻左二栏（今天在顶部，往上是历史，往下是未来），
// 主内容区仍是日 / 周 / 月 / 四象限。时间跳转器在左二栏右下角，按周前后跳。
test("宽屏：左二栏是浏览，今天在顶部，时间跳转器按周跳", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 1280, height: 820 });
  const today = new Date();
  const tomorrow = addDays(today, 1);

  // 左二栏就是浏览列：虚拟列表在、标题与说明在。
  expect(app.shows("id:agenda-browse-list")).toBe(true);
  expect(app.shows("text:浏览")).toBe(true);
  // 时间跳转器在标题那一行的右边（不压列表）。
  expect(app.shows("label:上一周")).toBe(true);
  expect(app.shows("label:回到今天")).toBe(true);

  // 打开之后列表顶部第一个就是今天：今天的卡片贴着列表视口顶端。
  const list = app.layout("id:agenda-browse-list");
  const jumper = app.layout("id:agenda-browse-jumper");
  expect(jumper === null).toBe(false);
  expect(list === null).toBe(false);
  // 跳转器在标题那一行里（列表之上），且没有溢出左二栏。
  expect(jumper!.y + jumper!.height <= list!.y).toBe(true);
  expect(jumper!.x + jumper!.width <= list!.x + list!.width + 12).toBe(true);
  const todayCard = app.layout(`id:agenda-browse-day-${dateKey(today)}`);
  expect(list === null).toBe(false);
  expect(todayCard === null).toBe(false);
  expect(todayCard!.y - list!.y < 32).toBe(true);
  expect(app.texts()).toContain(weekRangeLabel(today));

  // 上一周 / 下一周：标签与列表一起走。
  await app.press("label:上一周");
  await app.wait(300);
  expect(app.texts()).toContain(weekRangeLabel(addDays(today, -7)));
  await app.press("label:下一周");
  await app.wait(300);
  expect(app.texts()).toContain(weekRangeLabel(today));

  // 切主视图不能让左二栏的滚动位置回到今天。
  const pastWeek = weekRangeLabel(addDays(today, -7));
  await app.press("label:上一周");
  await app.wait(300);
  expect(app.texts()).toContain(pastWeek);
  await app.press("周");
  await app.wait(300);
  expect(app.texts()).toContain(pastWeek);
  await app.press("日");
  await app.wait(300);
  expect(app.texts()).toContain(pastWeek);

  // 回到今天，明天那张卡就落在视口里；点它的「打开」在右侧打开那一天。
  await app.press("label:回到今天");
  await app.wait(300);
  expect(app.texts()).toContain(weekRangeLabel(today));

  await app.press(`label:打开 ${monthDay(tomorrow)}`);
  await app.wait(300);
  expect(app.texts()).toContain(`${monthDay(tomorrow)} 日程`);
});
