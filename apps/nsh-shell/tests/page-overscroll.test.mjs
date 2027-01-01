// 整页边界橡皮筋（Rubber-banding，纯 translateY 位移）守门测试：
// - 纯函数：边界判定、滚轮归一、越界拉伸/回退/限幅、初速度钳制；
// - 源码契约：PageShell 主滚动容器走 RubberBandScrollView，组件只用 translateY、关闭原生 scale stretch。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  PAGE_OVERSCROLL,
  clampGlideVelocity,
  clampSpringVelocity,
  displayForRawPosition,
  inverseRubberband,
  nextWheelOverscroll,
  normalizeWheelDeltaY,
  rawPositionForVisual,
  rubberband,
  scrollEdgeMetrics,
  stepGlide,
  stepWheelScroll,
} from "../src/lib/overscroll.ts";
import { SPRING } from "../src/ui/motionTokens.ts";

const SRC = resolve(import.meta.dirname, "../src");

test("scrollEdgeMetrics：顶部、底部与不足一屏的边界判定", () => {
  assert.deepEqual(scrollEdgeMetrics(0, 2000, 600), { maxScroll: 1400, atTop: true, atEnd: false });
  assert.deepEqual(scrollEdgeMetrics(1400, 2000, 600), { maxScroll: 1400, atTop: false, atEnd: true });
  assert.deepEqual(scrollEdgeMetrics(500, 2000, 600), { maxScroll: 1400, atTop: false, atEnd: false });
  // 内容比视口短：两端都是边界，往上往下都能拉
  const short = scrollEdgeMetrics(0, 300, 600);
  assert.equal(short.maxScroll, 0);
  assert.equal(short.atTop, true);
  assert.equal(short.atEnd, true);
});

test("normalizeWheelDeltaY：lines 模式按 line 点数折算，points 原样", () => {
  assert.equal(normalizeWheelDeltaY(3, "lines"), 3 * PAGE_OVERSCROLL.wheelLinePoints);
  assert.equal(normalizeWheelDeltaY(-24, "points"), -24);
  assert.equal(normalizeWheelDeltaY(Number.NaN, "points"), 0);
});

test("nextWheelOverscroll：普通滚动与刚好到边界不弹，只有越过边界的部分位移", () => {
  // 中段滚轮：完全不影响视觉位移
  assert.equal(nextWheelOverscroll(0, 48, 500, 1400), 0);
  // 刚好滚到顶部/底部边界（target === 0 或 max）：不产生拉伸
  assert.equal(nextWheelOverscroll(0, -48, 48, 1400), 0);
  assert.equal(nextWheelOverscroll(0, 48, 1352, 1400), 0);

  // 顶部越界：translateY 为正，连续滚轮单调增长且低于渐近线
  const first = nextWheelOverscroll(0, -48, 0, 1400);
  assert.ok(first > 30 && first < 60, `单格越界位移合理: ${first}`);
  const second = nextWheelOverscroll(first, -48, 0, 1400);
  assert.ok(second > first);
  assert.ok(second - first < first, "越拉越费力（阻尼递增）");

  // 底部越界：translateY 为负，对称
  const bottom = nextWheelOverscroll(0, 48, 1400, 1400);
  assert.ok(bottom < 0 && Math.abs(bottom - -first) < 1e-6);

  // 反向滚轮：先抵消拉伸，不会一下跳到反向拉伸
  const unwound = nextWheelOverscroll(second, 24, 0, 1400);
  assert.ok(unwound >= 0 && unwound < second);
  assert.equal(nextWheelOverscroll(first, 500, 0, 1400), 0);
});

test("rubberband / inverseRubberband 与弹簧速度钳制", () => {
  for (const raw of [0, 8, 48, 120, 400]) {
    assert.ok(Math.abs(inverseRubberband(rubberband(raw)) - raw) < 1e-6);
  }
  assert.equal(clampSpringVelocity(Number.NaN), 0);
  assert.equal(clampSpringVelocity(Infinity), 0);
  assert.equal(clampSpringVelocity(999999), PAGE_OVERSCROLL.maxReleaseVelocity);
  assert.equal(clampSpringVelocity(-99999), -PAGE_OVERSCROLL.maxReleaseVelocity);
  assert.equal(clampSpringVelocity(320), 320);

  // 回弹弹簧允许轻微过冲（阻尼比约 0.5–0.9），但不做夸张弹跳
  const { stiffness, damping, mass } = SPRING.elastic;
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  assert.ok(zeta > 0.5 && zeta < 0.9, `橡皮筋回弹阻尼比适中: ${zeta}`);
});

test("displayForRawPosition / rawPositionForVisual：界内 1:1，越界纯位移阻尼且可无缝接管", () => {
  const inside = displayForRawPosition(520, 1000);
  assert.deepEqual(inside, { nativeOffset: 520, visualOffset: 0, overscrolled: false });

  const top = displayForRawPosition(-120, 1000);
  assert.equal(top.nativeOffset, 0);
  assert.equal(top.overscrolled, true);
  assert.ok(Math.abs(top.visualOffset - rubberband(120)) < 1e-9 && top.visualOffset > 0);

  const bottom = displayForRawPosition(1120, 1000);
  assert.equal(bottom.nativeOffset, 1000);
  assert.equal(bottom.overscrolled, true);
  assert.ok(Math.abs(bottom.visualOffset + rubberband(120)) < 1e-9 && bottom.visualOffset < 0);

  // 内容不足一屏：往下拉是顶部超伸，往上推是底部超伸。
  assert.ok(displayForRawPosition(-40, 0).visualOffset > 0);
  assert.ok(displayForRawPosition(40, 0).visualOffset < 0);

  // 从回弹半路的视觉位移反推等效 raw，抓回去不跳。
  assert.ok(Math.abs(rawPositionForVisual(rubberband(80), 0, 1000) + 80) < 1e-6);
  assert.ok(Math.abs(rawPositionForVisual(-rubberband(80), 1000, 1000) - 1080) < 1e-6);
  assert.equal(rawPositionForVisual(0, 420, 1000), 420);
  assert.equal(rawPositionForVisual(0, 1200, 1000), 1000);
});

test("stepGlide：指数减速惯性滑行，撞边返回撞边速度而不是硬停", () => {
  // 1000 pt/s = 1 pt/ms：一帧 16ms 只走约 16px（不是 1000 倍），速度略降。
  const one = stepGlide(100, 1000, 16, 10000);
  assert.equal(one.done, false);
  assert.equal(one.edgeVelocity, 0);
  assert.ok(one.raw > 114 && one.raw < 118, `单帧位移合理: ${one.raw - 100}`);
  assert.ok(one.velocity > 950 && one.velocity < 1000);

  // 自然减速到停：低于 minGlideVelocity 即停，总位移接近 (v0 - minV) / -ln(decel) ≈ 474.5pt。
  let raw = 0;
  let v = 1000;
  let guard = 0;
  while (guard < 2000) {
    const step = stepGlide(raw, v, 16, 100000);
    raw = step.raw;
    v = step.velocity;
    guard += 1;
    if (step.done) break;
  }
  assert.ok(guard < 2000);
  const expected = (1000 - PAGE_OVERSCROLL.minGlideVelocity) / 1000 / -Math.log(PAGE_OVERSCROLL.glideDeceleration);
  assert.ok(Math.abs(raw - expected) < 4, `滑行投影: ${raw} vs ${expected}`);
  assert.equal(v, 0);

  // 顶部撞边：剩余速度原样交出（带符号，负 = 撞顶部）
  const topHit = stepGlide(10, -1000, 16, 1000);
  assert.equal(topHit.raw, 0);
  assert.equal(topHit.done, true);
  assert.ok(topHit.edgeVelocity < -900 && topHit.edgeVelocity > -1000);

  // 底部撞边：正 = 撞底部
  const bottomHit = stepGlide(990, 1000, 16, 1000);
  assert.equal(bottomHit.raw, 1000);
  assert.equal(bottomHit.done, true);
  assert.ok(bottomHit.edgeVelocity > 900 && bottomHit.edgeVelocity < 1000);

  // 不足一屏（max = 0）：任何方向的惯性都会撞到对应边界。
  assert.ok(stepGlide(0, 800, 16, 0).edgeVelocity > 700);
  assert.ok(stepGlide(0, -800, 16, 0).edgeVelocity < -700);

  // 低速不启动 / 不产生撞边
  const slow = stepGlide(0, -20, 16, 0);
  assert.equal(slow.done, true);
  assert.equal(slow.edgeVelocity, 0);

  // 速度钳制
  assert.equal(clampGlideVelocity(999999), PAGE_OVERSCROLL.maxGlideVelocity);
  assert.equal(clampGlideVelocity(-999999), -PAGE_OVERSCROLL.maxGlideVelocity);
});

test("stepWheelScroll：本地预测偏移让越过边界的那一格立刻进入超伸", () => {
  // 界内：预测偏移照常推进，不产生视觉位移。
  const inside = stepWheelScroll(500, 0, 80, 1000);
  assert.deepEqual(inside, { scrollOffset: 580, visualOffset: 0 });

  // 距离底部 20px 时来一格 100pt：80pt 给原生、20pt 立刻变成底部超伸（不会因为 onScroll 滞后漏掉）。
  const cross = stepWheelScroll(980, 0, 100, 1000);
  assert.equal(cross.scrollOffset, 1000);
  assert.ok(Math.abs(cross.visualOffset + rubberband(80)) < 1e-9);

  // 贴着边界继续滚：在已有 raw 上继续累加并阻尼
  const more = stepWheelScroll(cross.scrollOffset, cross.visualOffset, 48, 1000);
  assert.equal(more.scrollOffset, 1000);
  assert.ok(Math.abs(more.visualOffset + rubberband(128)) < 1e-9);
  assert.ok(more.visualOffset < cross.visualOffset);

  // 反向滚：先抵消拉伸并让预测偏移往回走
  const back = stepWheelScroll(more.scrollOffset, more.visualOffset, -60, 1000);
  assert.equal(back.scrollOffset, 940);
  assert.ok(back.visualOffset < 0 && Math.abs(back.visualOffset + rubberband(68)) < 1e-9);
});

test("整页滚动容器契约：PageShell 接入 RubberBandScrollView，纯 translateY、关闭 scale 拉伸、尊重 reduceMotion", () => {
  const shellSource = readFileSync(resolve(SRC, "shell/PageShell.tsx"), "utf8");
  assert.ok(shellSource.includes("<RubberBandScrollView"), "PageShell 主内容区应使用 RubberBandScrollView");
  assert.ok(shellSource.includes("chrome().fill === true"), "fill / composer 分支保持不变");
  assert.ok(shellSource.includes("fillPadding"), "自管滚动的主页保留页面壳标准留白");

  const viewSource = readFileSync(resolve(SRC, "components/RubberBandScrollView.tsx"), "utf8");
  const controllerSource = readFileSync(resolve(SRC, "lib/rubberBandController.ts"), "utf8");
  assert.ok(viewSource.includes("bounces={false}"), "关闭原生 stretch/bounces，避免双层越界叠加");
  assert.ok(viewSource.includes("translateY: controller.translateY"), "只用 translateY 位移");
  assert.equal(/scale[XY]?\s*:/u.test(viewSource + controllerSource), false, "样式里不允许出现 scale 拉伸属性");
  assert.ok(viewSource.includes("onWheel={controller.handleWheel}"), "滚轮越界监听");
  assert.ok(controllerSource.includes("reduceMotion()"), "尊重系统减弱动态效果");
  // 任意位置起拖（不再要求起手在顶/底）+ 惯性撞边交给弹簧
  assert.ok(controllerSource.includes("onMoveShouldSetPanResponder"), "纵向起拖响应器");
  assert.ok(controllerSource.includes("stepGlide("), "松手惯性滑行");
  assert.ok(controllerSource.includes("scrollTo({ y: offset, animated: false })"), "JS 驱动界内滚动");
  assert.ok(viewSource.includes("onScrollDragStart"), "外部原生滚动接管时取消 JS 惯性");
  assert.equal(/atTop\s*&&|atEnd\s*&&/u.test(viewSource + controllerSource), false, "起拖判定不应再依赖起手位置在边界");

  const pureSource = readFileSync(resolve(SRC, "lib/overscroll.ts"), "utf8");
  assert.equal(/from\s+["']nsh["']/u.test(pureSource), false, "overscroll.ts 保持纯模块不 import nsh");
});

test("全局可滚动主内容区接入：会话 / 侧栏 / 跨层首页 / 虚拟列表 / 日程浏览 / 运动页 / 课程页", () => {
  // 普通 Scroll 宿主：不再保留原生整页/主内容 <Scroll>
  for (const file of [
    "pages/AiPage.tsx",
    "components/ListPane.tsx",
    "components/Rail.tsx",
    "pages/timetable/TimetableListPane.tsx",
    "pages/course/CourseListPage.tsx",
    "pages/course/CourseEditorPage.tsx",
  ]) {
    const source = readFileSync(resolve(SRC, file), "utf8");
    assert.ok(source.includes("RubberBandScrollView"), `${file} 应接入 RubberBandScrollView`);
    assert.equal(/<Scroll\b/u.test(source), false, `${file} 不应再保留原生整页/侧栏 <Scroll>`);
  }
  const ai = readFileSync(resolve(SRC, "pages/AiPage.tsx"), "utf8");
  assert.ok(ai.includes("RubberBandScrollHandle"), "AiPage 应通过句柄调用 scrollToEnd");

  // SessionPage 只保留横向分页器一个原生 Scroll；纵向主内容页全部换成橡皮筋容器，
  // 「更多」菜单已收口到 IosMenu（自带 Scroll，不再在页面里维护第二份）。
  const session = readFileSync(resolve(SRC, "pages/SessionPage.tsx"), "utf8");
  assert.equal((session.match(/<RubberBandScrollView\b/gu) ?? []).length, 5, "SessionPage 五个纵向主内容滚动区");
  assert.equal((session.match(/<Scroll\b/gu) ?? []).length, 1, "横向分页器仍用原生 Scroll；更多菜单已委托 IosMenu");

  // 跨层 ElasticScrollView 改为 RubberBandScrollView 薄封装，两个首页共用
  const elastic = readFileSync(resolve(SRC, "components/ElasticScrollView.tsx"), "utf8");
  assert.ok(elastic.includes("<RubberBandScrollView"), "ElasticScrollView 应复用统一滚动系统");
  assert.ok(elastic.includes("onPullTopCommit"), "保留跨层下拉提交钩子");
  assert.equal(/<Scroll\b|<PanResponder\b/u.test(elastic), false, "ElasticScrollView 不应再自己实现滚动与手势");

  // 虚拟列表宿主：AI 全部历史与日程浏览都走 RubberBandList，AI 历史保留底部上拉回首页跨层钩子
  for (const file of ["pages/AiHistoryPage.tsx", "pages/agenda/BrowseView.tsx"]) {
    const source = readFileSync(resolve(SRC, file), "utf8");
    assert.ok(source.includes("<RubberBandList"), `${file} 应接入 RubberBandList`);
    assert.equal(/<List\b/u.test(source), false, `${file} 不应再直接挂原生 <List>`);
  }
  const history = readFileSync(resolve(SRC, "pages/AiHistoryPage.tsx"), "utf8");
  assert.ok(history.includes("onPullBottomCommit"), "全部历史保留底部上拉回首页的跨层提交");
  assert.ok(history.includes("onPullBottomStageChange"), "全部历史保留上拉阶段文案");
  assert.equal(/<PanResponder\b/u.test(history), false, "不再在 List 外层自写 pullResponder");
});
