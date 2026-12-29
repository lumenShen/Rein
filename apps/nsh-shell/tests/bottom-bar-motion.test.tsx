// 底栏显隐 / 移除 / 添加动画的无头行为验收。
//
// 为什么用手动时钟（`clock: {}` + `clock.pause()` + `clock.runFor`）：
// 未暂停时钟下 `app.press` / `app.wait` 会把虚拟时间推进到动画「安静」为止，等测试拿回控制权
// 时退场早已播完并卸载，无法观察「退场中途仍在树上」与「中途反向打断」。暂停时钟后，
// `press` 只提交当次状态变更、不推进动画时间，每一毫秒都由 `clock.runFor` 精确驱动。

import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function openFixture(): Promise<App> {
  const app = await open("./bottom-bar-fixture.tsx", {
    platform: "windows",
    width: 430,
    height: 932,
    clock: {},
  });
  app.clock!.pause();
  return app;
}

async function advance(app: App, ms: number): Promise<void> {
  await app.clock!.runFor(ms);
}

function probeText(app: App): string {
  const t = app.texts().find((line) => line.startsWith("open="));
  return t ?? "";
}

test("首次启动 / 首轮挂载直接落终值：初始可见不播入场，初始隐藏不播退场也不闪现", async () => {
  const app = await openFixture();

  // t = 0（一帧未推进）：首轮已显示的探针已挂载，closing 为 false，未触发任何退场回调
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=0");
  expect(app.shows("id:probe-box")).toBe(true);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);

  // 初始隐藏的探针首轮不挂载；推进 400ms 后依然没有伪出现 / 伪退场
  expect(app.shows("id:probe-late-box")).toBe(false);
  await advance(app, 400);
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=0");
  expect(app.texts().join(" ")).toContain("lateOpen=0 lateMounted=0 lateClosing=0 lateExited=0");
  expect(app.shows("id:probe-late-box")).toBe(false);

  // 首轮就显示的 BottomBarItem 也已稳定落位
  expect(app.shows("id:probe-item")).toBe(true);
  expect(app.shows("id:probe-late")).toBe(false);
});

test("隐藏先播退场、收完才卸载；退场中途反向重开从当前进度恢复且不被旧回调卸载", async () => {
  const app = await openFixture();

  await app.press("id:ctl-probe-off");
  await app.clock!.runFor(0);
  // 目标已关，但 mounted 仍为 true、closing 为 true、节点仍在树上
  expect(probeText(app)).toBe("open=0 mounted=1 closing=1 exited=0");
  expect(app.shows("id:probe-box")).toBe(true);

  await advance(app, 60); // item exitMs = 160ms，60ms 仍在退场中段
  expect(probeText(app)).toBe("open=0 mounted=1 closing=1 exited=0");
  expect(app.shows("id:probe-box")).toBe(true);

  // 退场中途打断：重新打开
  await app.press("id:ctl-probe-on");
  await app.clock!.runFor(0);
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=0");
  expect(app.shows("id:probe-box")).toBe(true);

  // 跨过原本退场结束的 160ms 边界与完整时长，节点连续保留、exited 回调一次都没触发
  await advance(app, 400);
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=0");
  expect(app.shows("id:probe-box")).toBe(true);

  // 再次关闭并不打断：收完退场后才卸载
  await app.press("id:ctl-probe-off");
  await advance(app, 60);
  expect(app.shows("id:probe-box")).toBe(true);
  await advance(app, 160);
  expect(probeText(app)).toBe("open=0 mounted=0 closing=0 exited=1");
  expect(app.shows("id:probe-box")).toBe(false);

  // 之后的「添加」：立即挂载并播进场，最终稳定显示，不误触发退场回调
  await app.press("id:ctl-probe-on");
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=1");
  expect(app.shows("id:probe-box")).toBe(true);
  await advance(app, 300);
  expect(probeText(app)).toBe("open=1 mounted=1 closing=0 exited=1");
  expect(app.shows("id:probe-box")).toBe(true);
});

test("初始隐藏后新增的组件播进场；整条悬浮行隐藏也先退场再卸载", async () => {
  const app = await openFixture();

  // BottomBarItem 初始隐藏 → 之后添加
  await app.press("id:ctl-late-on");
  expect(app.shows("id:probe-late")).toBe(true);
  await advance(app, 300);
  expect(app.shows("id:probe-late")).toBe(true);

  // 整条悬浮行隐藏：170ms 退场窗口内层与「今天」仍在树上，收完后才消失
  await app.press("id:ctl-hide");
  await advance(app, 60);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(true);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);

  await advance(app, 180);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("label:上一段")).toBe(false);
  expect(app.shows("label:今天")).toBe(false);

  // 从隐藏态重新添加
  await app.press("id:ctl-period");
  expect(app.shows("id:bottom-bar-layer-period")).toBe(true);
  await advance(app, 300);
  expect(app.shows("label:今天")).toBe(true);

  // 退场中反向打断（60ms 时重开），跨过完整退场窗口也不卸载
  await app.press("id:ctl-hide");
  await advance(app, 60);
  await app.press("id:ctl-period");
  await advance(app, 400);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);
});

test("课表周次步进器与周期翻页 / 今天键：真实交互切换时先播退场再移除，添加时播进场", async () => {
  const app = await openFixture();

  // 切到课表条：周期条退场期间仍在，课表条子件出现
  await app.press("id:ctl-timetable");
  await advance(app, 60);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(true);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(true);
  await advance(app, 300);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("label:上一周")).toBe(true);

  // 用 20ms 定时器触发 tab 切换（避开 press settle 因分段滑块弹簧把时钟推进 160ms 之外）。
  // t=0 按下；runFor(50) 推进到 t=50ms：退场已播 30ms（<160ms），步进器必须仍在树上。
  await app.press("id:ctl-exams");
  await advance(app, 50);
  expect(app.shows("id:timetable-week-stepper")).toBe(true);
  expect(app.shows("label:上一周")).toBe(true);
  expect(app.texts().some((t) => t.includes("第 3/18 周"))).toBe(true);

  // 推进到 t=150ms：退场已播 130ms，仍未收完
  await advance(app, 100);
  expect(app.shows("id:timetable-week-stepper")).toBe(true);

  // 推进到 t=230ms：越过 20+160=180ms 退场终点后才卸载
  await advance(app, 80);
  expect(app.shows("id:timetable-week-stepper")).toBe(false);
  expect(app.shows("label:上一周")).toBe(false);
  expect(app.texts().some((t) => t.includes("第 3/18 周"))).toBe(false);
  // 周次卸载后视图分段仍在
  expect(app.shows("label:周课表")).toBe(true);

  // 切回周课表：进场在 t=20ms 挂载，最终稳定显示
  await app.press("id:ctl-week");
  await advance(app, 50);
  expect(app.shows("id:timetable-week-stepper")).toBe(true);
  await advance(app, 300);
  expect(app.shows("label:上一周")).toBe(true);

  // 退场中途打断子件移除：周次退场中（t≈70ms）再排切回 week，步进器连续保留不被旧回调卸载
  await app.press("id:ctl-exams");
  await advance(app, 50);
  await app.press("id:ctl-week");
  await advance(app, 450);
  expect(app.shows("id:timetable-week-stepper")).toBe(true);
  expect(app.shows("label:上一周")).toBe(true);

  // 再验证一次真实分段键点击「考试 2」的最终落位：周次步进器最终退出
  await app.press("label:考试 2");
  await advance(app, 350);
  expect(app.shows("id:timetable-week-stepper")).toBe(false);
  expect(app.shows("label:上一周")).toBe(false);

  // 周期条的 steppable / showToday 子键增删（同样用 20ms 定时器精确观察退场窗口）
  await app.press("id:ctl-period");
  await advance(app, 320);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);

  await app.press("id:ctl-browse-soon");
  await advance(app, 50);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);
  await advance(app, 200);
  expect(app.shows("label:上一段")).toBe(false);
  expect(app.shows("label:下一段")).toBe(false);
  expect(app.shows("label:今天")).toBe(false);

  // 切回日视角：分段是真实周期胶囊，点击后最终加回翻页键与「今天」
  await app.press("label:日");
  await advance(app, 320);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);
});

test("退场期间指针被拦截：退场中的「今天」不响应点击，重开后恢复可点", async () => {
  const app = await openFixture();

  // 展开态先确认「今天」本身可点
  await app.press("label:今天");
  expect(app.texts().join(" ")).toContain("todayTaps=1");

  await app.press("id:ctl-hide");
  await app.clock!.runFor(0);
  expect(app.shows("label:今天")).toBe(true);
  try {
    await app.press("label:今天");
  } catch {
    // 测试器也可能直接抛 disabled 错误，两种情况都代表没触发 onPress
  }
  expect(app.texts().join(" ")).toContain("todayTaps=1");

  // 退场中反向重开后，按钮恢复可点
  await app.press("id:ctl-period");
  await advance(app, 300);
  await app.press("label:今天");
  expect(app.texts().join(" ")).toContain("todayTaps=2");
});
