// 浮层动效纯函数（`src/lib/motion.ts`）的回归测试。
//
// 这个文件守三类东西：
//
// 1. **节奏关系**：收回必须比展开快（拖沓的收回会挡住下一次操作）、菜单的起始缩放
//    必须明显小于视口缩放（否则看不出「从触发键长出来」）、整屏覆盖层不做几何变化。
// 2. **端点**：`progress = 0` 一定不可见、`progress = 1` 一定是终值。任何一端破了，
//    层在收起时会「留一条边」或「闪一下」。
// 3. **锚点**：`transformOrigin` 必须是合法的百分比串，触发键在面板外时夹到 0..100。
//
// 这些都是「肉眼很难复检」的数值：改 `0.36` 为 `0.8` 界面照样能跑，只是不再像
// 视频里那样从按钮长出来。测试直接 import `src/lib/motion.ts`：它不依赖 NSH 运行时。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const motion = await import("../src/lib/motion.ts");
const { LAYER_MOTION, isSettledClosed, layerFrame, layerMotion, originFor, originForRects } = motion;

const KINDS = ["menu", "popover", "sheet", "dialog", "overlay"];

/* ───────── 节奏关系 ───────── */

test("五类层都有参数，且收回比展开快", () => {
  for (const kind of KINDS) {
    const config = LAYER_MOTION[kind];
    assert.ok(config !== undefined, `缺少 ${kind} 的动效参数`);
    assert.ok(config.enterMs >= 120 && config.enterMs <= 500, `${kind} 的展开时长不合理：${config.enterMs}`);
    assert.ok(config.exitMs >= 80 && config.exitMs <= config.enterMs, `${kind} 的收回不该慢于展开`);
  }
});

test("曲线是合法的 cubic-bezier 控制点", () => {
  for (const kind of KINDS) {
    const config = LAYER_MOTION[kind];
    for (const [name, curve] of [
      ["enterCurve", config.enterCurve],
      ["exitCurve", config.exitCurve],
    ]) {
      assert.equal(curve.length, 4, `${kind}.${name} 不是四个控制点`);
      for (const value of curve) {
        assert.ok(Number.isFinite(value), `${kind}.${name} 含非数字`);
      }
      // x 必须在 0..1（CSS 要求），y 可以越界（越界就是回弹）。
      assert.ok(curve[0] >= 0 && curve[0] <= 1, `${kind}.${name} 的 x1 越界`);
      assert.ok(curve[2] >= 0 && curve[2] <= 1, `${kind}.${name} 的 x2 越界`);
    }
  }
});

test("展开曲线是 ease-out（前快后慢），收回曲线是 ease-in（先慢后快）", () => {
  for (const kind of KINDS) {
    const config = LAYER_MOTION[kind];
    // cubic-bezier(x1, y1, x2, y2)：y1 > x1 时起步快，正是 ease-out 的形态。
    assert.ok(
      config.enterCurve[1] >= config.enterCurve[0],
      `${kind} 的展开曲线不像 ease-out`,
    );
    assert.ok(config.exitCurve[1] <= config.exitCurve[0], `${kind} 的收回曲线不像 ease-in`);
  }
});

test("菜单从触发点「长」出来：起始缩放明显小于 1，其他层收敛", () => {
  assert.ok(LAYER_MOTION.menu.scaleFrom <= 0.4, `菜单起始缩放太小看不出增长：${LAYER_MOTION.menu.scaleFrom}`);
  assert.ok(LAYER_MOTION.menu.scaleFrom >= 0.2, `菜单起始缩放过小，会长成一个点：${LAYER_MOTION.menu.scaleFrom}`);
  for (const kind of ["popover", "sheet", "dialog"]) {
    assert.ok(LAYER_MOTION[kind].scaleFrom >= 0.8, `${kind} 的缩放太夸张`);
  }
  // 整屏覆盖层只淡入：任何几何变化都会让底下的内容「跑一下」。
  assert.equal(LAYER_MOTION.overlay.scaleFrom, 1);
  assert.equal(LAYER_MOTION.overlay.shiftFrom, 0);
});

test("抽屉从下方升起：sheet 有位移，对话框与整屏层没有", () => {
  assert.ok(LAYER_MOTION.sheet.shiftFrom >= 16, "sheet 需要有向上滑入的位移");
  assert.equal(LAYER_MOTION.dialog.shiftFrom, 0);
  assert.equal(LAYER_MOTION.overlay.shiftFrom, 0);
});

test("只有 sheet / dialog 带遮罩，菜单与气泡不带", () => {
  for (const kind of ["menu", "popover", "overlay"]) {
    assert.equal(LAYER_MOTION[kind].scrimAlpha, 0, `${kind} 不该压暗背景`);
  }
  for (const kind of ["sheet", "dialog"]) {
    assert.ok(LAYER_MOTION[kind].scrimAlpha > 0 && LAYER_MOTION[kind].scrimAlpha <= 1);
    assert.ok(LAYER_MOTION[kind].scrimMs > 0);
  }
});

test("认不出的层类型退到 popover，不留 undefined", () => {
  assert.deepEqual(layerMotion(undefined), LAYER_MOTION.popover);
  assert.deepEqual(layerMotion("nope"), LAYER_MOTION.popover);
  assert.deepEqual(layerMotion("menu"), LAYER_MOTION.menu);
});

/* ───────── 端点 ───────── */

test("progress = 0 完全收起：不可见、回到起始缩放与位移", () => {
  for (const kind of KINDS) {
    const config = LAYER_MOTION[kind];
    const frame = layerFrame(config, 0);
    assert.equal(frame.opacity, 0, `${kind} 在收起态还有不透明度`);
    assert.equal(frame.scale, config.scaleFrom);
    assert.equal(frame.translateY, config.shiftFrom);
  }
});

test("progress = 1 是终值：不透明、无缩放、无位移", () => {
  for (const kind of KINDS) {
    const frame = layerFrame(LAYER_MOTION[kind], 1);
    assert.equal(frame.opacity, 1, `${kind} 展开完还没到全不透明`);
    assert.equal(frame.scale, 1);
    assert.equal(frame.translateY, 0);
  }
});

test("越界与非法进度被夹住，不产出 NaN", () => {
  for (const progress of [-1, 2, Number.NaN, Number.POSITIVE_INFINITY]) {
    const frame = layerFrame(LAYER_MOTION.menu, progress);
    assert.ok(Number.isFinite(frame.opacity));
    assert.ok(Number.isFinite(frame.scale));
    assert.ok(Number.isFinite(frame.translateY));
    assert.ok(frame.opacity >= 0 && frame.opacity <= 1);
  }
  // -1 / NaN 视为收起，2 / Infinity 视为展开。
  assert.equal(layerFrame(LAYER_MOTION.menu, -1).opacity, 0);
  assert.equal(layerFrame(LAYER_MOTION.menu, 2).opacity, 1);
});

test("菜单前 30% 就把不透明度走满：内容是先到位、外框后长大", () => {
  const config = LAYER_MOTION.menu;
  const frame = layerFrame(config, config.opacityAt);
  assert.equal(frame.opacity, 1);
  // 同一时刻几何还没走完，正是「长出来」的观感。
  assert.ok(frame.scale < 1, "到 opacityAt 时缩放应该还没到 1");
  // 更早一点（半程）已经能看清内容。
  assert.ok(layerFrame(config, config.opacityAt / 2).opacity >= 0.5);
});

test("不透明度与缩放随进度单调变化", () => {
  for (const kind of KINDS) {
    const config = LAYER_MOTION[kind];
    let previousOpacity = -1;
    let previousScale = -1;
    for (let step = 0; step <= 20; step += 1) {
      const frame = layerFrame(config, step / 20);
      assert.ok(frame.opacity >= previousOpacity, `${kind} 的不透明度回退了`);
      assert.ok(frame.scale >= previousScale, `${kind} 的缩放在回退`);
      previousOpacity = frame.opacity;
      previousScale = frame.scale;
    }
  }
});

test("收回同一条映射：反向播放即可，不需要第二张表", () => {
  // 「展开到 40% 时反向」应当比「从 0 开始」更接近终值——这正是可打断的前提。
  const config = LAYER_MOTION.menu;
  const mid = layerFrame(config, 0.4);
  const early = layerFrame(config, 0.05);
  assert.ok(mid.scale > early.scale);
  assert.ok(mid.opacity >= early.opacity);
});

test("isSettledClosed 只认 0 附近", () => {
  assert.equal(isSettledClosed(0), true);
  assert.equal(isSettledClosed(0.0005), true);
  assert.equal(isSettledClosed(0.01), false);
  assert.equal(isSettledClosed(Number.NaN), true);
});

/* ───────── 锚点 ───────── */

test("语义锚点映射到百分比串", () => {
  assert.equal(originFor("center"), "50% 50%");
  assert.equal(originFor(undefined), "50% 50%");
  assert.equal(originFor("bottom-right"), "100% 100%");
  assert.equal(originFor("bottom-left"), "0% 100%");
  assert.equal(originFor("top"), "50% 0%");
  assert.equal(originFor("left"), "0% 50%");
});

const PANEL = { x: 600, y: 400, width: 240, height: 300 };

test("触发键中心落在面板右下角时，锚点是 100% 100%", () => {
  const corner = { x: PANEL.x + PANEL.width, y: PANEL.y + PANEL.height, width: 0, height: 0 };
  assert.equal(originForRects(corner, PANEL), "100% 100%");
  // 真实的 40×40 触发键贴在角上：中心比角内缩 20pt，因此落在角内侧一点，
  // 而不是正正好 100%（这正是「从按钮长出来」而不是「从角落长出来」）。
  const trigger = { x: 800, y: 660, width: 40, height: 40 };
  const [x, y] = originForRects(trigger, PANEL).split(" ").map((part) => Number.parseFloat(part));
  assert.ok(x > 85 && x < 100, `x 应该接近右边缘：${x}`);
  assert.ok(y > 85 && y < 100, `y 应该接近下边缘：${y}`);
});

test("触发键在面板正中时，锚点是 50% 50%", () => {
  const trigger = { x: 700, y: 530, width: 40, height: 40 };
  assert.equal(originForRects(trigger, PANEL), "50% 50%");
});

test("触发键在面板外时夹到 0..100，产生合法 transformOrigin", () => {
  for (const trigger of [
    { x: -400, y: -400, width: 40, height: 40 },
    { x: 5000, y: 5000, width: 40, height: 40 },
    { x: 0, y: 0, width: 0, height: 0 },
  ]) {
    const origin = originForRects(trigger, PANEL);
    const match = /^(-?\d+(?:\.\d+)?)% (-?\d+(?:\.\d+)?)%$/u.exec(origin);
    assert.ok(match !== null, `锚点格式不对：${origin}`);
    for (const value of [Number(match[1]), Number(match[2])]) {
      assert.ok(value >= 0 && value <= 100, `锚点越界：${origin}`);
    }
  }
});

test("面板尺寸为 0 时不除零，退回居中", () => {
  const origin = originForRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 0 });
  assert.equal(origin, "50% 50%");
});
