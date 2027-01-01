// 沉浸模式的界面验收：动作库选动作 → 状态板 / 编辑页 → 完成一组 → 收起。
//
// 用 `nsh test` 的无头引擎做**真实按压与拖拽**（不是渲染结构断言），只断言屏幕上
// 的文字与控件，不依赖截图。
//
// 没覆盖的：从课程卡片「放大到全屏」的过渡——演示数据里没有带动作明细的课程，
// 播放键点不出训练，这条路径只能靠 `docs/design/workout-immersive.md` 的说明与代码核对。

import { open, expect, test } from "nsh/test";

const FIRST = "杠铃卧推";
const SECOND = "哑铃卧推";
const THIRD = "杠铃高杠深蹲";

/**
 * 动作库的卡片区是原生虚拟化的 `List`：屏幕外的行根本不存在，所以测试要像人一样
 * 先滚到它再点。每次先回到顶部，再一格一格往下找。
 */
async function pressInLibrary(
  app: Awaited<ReturnType<typeof open>>,
  label: string,
): Promise<void> {
  try {
    await app.scroll("id:library-list", -20000);
  } catch {
    // 已经在顶部：`scroll` 拒绝滚出内容范围，这不是失败。
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await app.press(`label:${label}`);
      return;
    } catch {
      await app.scroll("id:library-list", 400);
    }
  }
  throw new Error(`动作库里滚到底也没找到「${label}」`);
}

async function startPickedSession(app: Awaited<ReturnType<typeof open>>) {
  await app.press("运动");
  await app.waitFor("text:本周运动");
  // 自选动作：浮层直接是动作库（壳里没有带动作明细的课程可照着练）。
  await app.press("label:开始训练");
  await app.waitFor("text:自选动作");
  // 搜索跨部位：搜「卧推」出来的既有胸部的，也有上臂的。
  await app.type("label:搜索动作", "卧推");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("搜索「卧推」")));
  await pressInLibrary(app, `添加 ${FIRST}`);
  await pressInLibrary(app, `添加 ${SECOND}`);
  await app.waitFor("text:已选 2 个动作");
  await app.press("id:library-primary");
  await app.waitFor("text:准备开做");
}

test("沉浸模式：动作库选动作 → 状态板 / 编辑页 → 完成一组 → 收起", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await startPickedSession(app);

  // 更多操作菜单：贴近触发键、固定定位，不挤占底部浮窗高度。
  const dockPrimaryBefore = app.layout("id:dock-primary");
  await app.press("id:dock-more");
  await app.waitFor("id:session-more-menu");
  await app.wait(280);
  const moreTrigger = app.layout("id:dock-more");
  const moreMenu = app.layout("id:session-more-menu");
  const dockPrimaryAfter = app.layout("id:dock-primary");
  expect(moreTrigger === null).toBe(false);
  expect(moreMenu === null).toBe(false);
  expect(app.texts()).toContain("跳过当前组");
  expect(app.texts()).toContain("结束训练");
  // 菜单固定在触发键上方 6pt（规范 gap），且不把底部操作行挤动。
  expect(moreTrigger!.y - (moreMenu!.y + moreMenu!.height)).toBeGreaterThanOrEqual(4);
  expect(moreTrigger!.y - (moreMenu!.y + moreMenu!.height)).toBeLessThanOrEqual(10);
  expect(dockPrimaryAfter!.y).toBe(dockPrimaryBefore!.y);
  expect(dockPrimaryAfter!.height).toBe(dockPrimaryBefore!.height);
  // 点遮罩收起，不改训练状态。
  await app.press("id:session-more-menu-backdrop", { position: { x: 4, y: 4 } });
  await app.waitUntil(() => app.layout("id:session-more-menu") === null);

  // 顶栏三块 + 底部三层浮窗。
  const opened = app.texts();
  expect(opened).toContain("收起");
  expect(opened).toContain("结束");
  expect(opened).toContain("状态板");
  expect(opened).toContain("编辑页");
  expect(opened).toContain("立即开始");
  expect(opened).toContain("跳过本组");
  expect(opened).toContain(FIRST);

  // 准备 → 做组：悬浮计时从「准备开做」变成「第 n 个 · 第 n 秒」。
  await app.press("id:dock-primary");
  await app.waitFor("text:完成本组");
  expect(app.texts().some((text) => text.startsWith("第 1 个"))).toBe(true);

  // 完成本组 → 组间休息；休息时没有「跳过本组」，主按钮变成「跳过休息」。
  await app.press("id:dock-primary");
  await app.waitFor("text:跳过休息");
  expect(app.texts()).not.toContain("跳过本组");
  await app.press("id:dock-primary");
  await app.waitFor("text:准备开做");

  // 状态板的两张卡都能开抽屉。
  // 心率抽屉：无头环境没有连接心率设备、没有样本，所以不画「本次曲线」；
  // 用抽屉自己的关闭按钮确认已打开（有样本才画曲线是产品约定，不能反过来要求它出现）。
  await app.press("id:status-heart");
  await app.waitFor("id:sheet-heart-close");
  await app.press("id:sheet-heart-close");
  await app.press("id:status-detail");
  await app.waitFor("text:动作说明");
  await app.press("id:sheet-detail-close");

  // 编辑页：统计、可改的标题、可展开的动作卡片。
  await app.press("id:dock-page-edit");
  await app.waitFor("id:edit-card-0");
  // 前面完成了一组热身组：1/8 组、1/2 动作。
  expect(app.shows("label:组 1/8")).toBe(true);
  expect(app.shows("label:动作 1/2")).toBe(true);
  await app.press("id:edit-card-0");
  await app.waitFor("text:新增一组");

  // 三点菜单：标记热身组。菜单固定在触发键旁、不撑高卡片；先验证几何与关闭，再选动作。
  const cardBefore = app.layout("id:edit-card-0");
  await app.press("id:edit-set-more-0-0");
  await app.waitFor("text:标记为热身组");
  await app.waitFor("id:edit-set-menu");
  await app.wait(280);
  const setTrigger = app.layout("id:edit-set-more-0-0");
  const setMenu = app.layout("id:edit-set-menu");
  const cardAfter = app.layout("id:edit-card-0");
  expect(setTrigger === null).toBe(false);
  expect(setMenu === null).toBe(false);
  expect(cardAfter!.height).toBe(cardBefore!.height);
  const setGap =
    setMenu!.y >= setTrigger!.y + setTrigger!.height
      ? setMenu!.y - (setTrigger!.y + setTrigger!.height)
      : setTrigger!.y - (setMenu!.y + setMenu!.height);
  expect(setGap).toBeGreaterThanOrEqual(4);
  expect(setGap).toBeLessThanOrEqual(10);
  await app.press("id:edit-kind-warmup-0-0");
  await app.waitFor("text:热身组");
  await app.waitUntil(() => app.layout("id:edit-set-menu") === null);

  // 新增一组：这张卡片从 4 组变 5 组。
  await app.press("id:edit-add-set-0");
  await app.waitFor("id:edit-card-0");
  expect(app.texts().some((text) => text.startsWith("5 组"))).toBe(true);

  // 回到状态板：下一组还在准备阶段。
  await app.press("id:dock-page-status");
  await app.waitFor("text:准备开做");

  // 收起：浮层消失，运动页出现恢复胶囊。
  await app.press("id:dock-minimize");
  await app.waitFor("text:继续训练 · 自选训练");
});

test("动作库：底栏抽屉跨筛选保留全部已选动作，可取消选择", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:开始训练");
  await app.waitFor("id:library-preview");
  await app.press("label:添加 深度俯卧撑");
  await app.type("label:搜索动作", "高杠深蹲");
  await app.waitFor("id:library-points-1436");
  await app.press(`label:添加 ${THIRD}`);
  await app.press("id:library-preview");
  await app.waitFor("text:已选动作（2）");
  expect(app.texts()).toContain("深度俯卧撑");
  expect(app.texts()).toContain(THIRD);
  await app.press("label:取消选择 深度俯卧撑");
  await app.waitFor("text:已选动作（1）");
  await app.press("id:library-preview-close");
  await app.waitFor("text:已选 1 个动作");
  expect(app.shows("id:library-points-1436")).toBe(true);
});

test("编辑页右下角的加号：从动作库往这一场里补动作", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await startPickedSession(app);

  await app.press("id:dock-page-edit");
  await app.waitFor("id:edit-card-0");
  await app.press("id:edit-open-library");
  await app.waitFor("text:添加动作");

  // 动作库卡片（整张都是按钮）打开的是同一个详情抽屉。
  await app.type("label:搜索动作", "高杠深蹲");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("搜索「高杠深蹲」")));
  // 动作库 id 是数据集里的固定值（1436 = 杠铃高杠深蹲）。
  await app.press("id:library-points-1436");
  await app.waitFor("text:动作说明");
  await app.press("id:sheet-detail-close");

  await pressInLibrary(app, `添加 ${THIRD}`);
  await app.waitFor("text:这一场已有 3 个动作");
  // 训练中的动作库：已经在这一场里的不能再加。
  expect(app.texts()).toContain("这一场已有 3 个动作");
  await app.press("id:library-primary");

  // 回到编辑页：第三个动作出现了，统计里的动作数也变了。
  await app.waitFor("id:edit-card-2");
  expect(app.texts()).toContain(THIRD);
  expect(app.shows("label:组 0/12")).toBe(true);
  expect(app.shows("label:动作 0/3")).toBe(true);
});

test("编辑页：长按拎起动作卡片后上下拖动可以改顺序", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await startPickedSession(app);

  await app.press("id:dock-page-edit");
  await app.waitFor("id:edit-card-0");

  // 状态板也在屏幕上（它先出现当前动作名），所以看每个名字**最后一次**出现的位置：
  // 那才是编辑页列表里的顺序。
  const order = () => {
    const texts = app.texts();
    return { first: texts.lastIndexOf(FIRST), second: texts.lastIndexOf(SECOND) };
  };
  const before = order();
  expect(before.first).toBeGreaterThanOrEqual(0);
  expect(before.first).toBeLessThan(before.second);

  // 按住 1600ms 触发长按（拎起），再往下拖一张卡片的高度。
  // 无头 runner 里长按计时不稳定：hold 600/800ms 时经常根本不投递 onLongPress
  // （给 EditPane 临时打日志确认过：lift 从未触发；1600ms 起稳定触发）。
  // 真实交互仍是 500ms 长按，这里加长按住只是为了测试确定性。
  await app.drag("id:edit-card-0", { y: 90 }, { hold: 1600 });
  await app.wait(500);

  const after = order();
  expect(after.second).toBeLessThan(after.first);
});

test("沉浸模式：计时条情绪底色随状态切换，休息结束弹出全屏提示且不挡操作", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await startPickedSession(app);

  // 准备开做：计时条底色是「准备」蓝。
  const prepareTint = app.viewStyle("id:stage-timer-tint")?.backgroundColor ?? null;
  expect(prepareTint).not.toBeNull();

  // 立即开始 → 做组：底色换成「做组」橙。
  await app.press("id:dock-primary");
  await app.waitFor("text:完成本组");
  const workTint = app.viewStyle("id:stage-timer-tint")?.backgroundColor ?? null;
  expect(workTint).not.toBeNull();
  expect(workTint).not.toBe(prepareTint);

  // 完成本组 → 组间休息：底色换成「休息」青绿。
  await app.press("id:dock-primary");
  await app.waitFor("text:跳过休息");
  const restTint = app.viewStyle("id:stage-timer-tint")?.backgroundColor ?? null;
  expect(restTint).not.toBeNull();
  expect(restTint).not.toBe(workTint);

  // 跳过休息 → 进入下一组准备：全屏提示「下一组」+ 动作名 + 第几组 + 处方。
  await app.press("id:dock-primary");
  await app.waitFor("id:session-cue");
  expect(app.texts()).toContain("下一组");
  expect(app.texts()).toContain("第 2 / 4 组 · 10 秒后开始");
  expect(app.texts()).toContain("8 次");

  // 提示层 pointerEvents: none：下面的「立即开始」仍可按，按下后提示立刻收起。
  await app.press("id:dock-primary");
  await app.waitFor("text:完成本组");
  await app.waitUntil(() => app.layout("id:session-cue") === null, { timeout: 3000 });

  // 再触发一次（自然/手动都是同一入口），这次不操作，等它自动退场。
  await app.press("id:dock-primary");
  await app.waitFor("text:跳过休息");
  await app.press("id:dock-primary");
  await app.waitFor("id:session-cue");
  expect(app.texts()).toContain("第 3 / 4 组 · 10 秒后开始");
  await app.waitUntil(() => app.layout("id:session-cue") === null, { timeout: 4000 });
});
