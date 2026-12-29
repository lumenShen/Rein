// 动作库右下角「器械分组」玻璃跳页签：
// - 点页签 → List 滚到该分组标题（窄屏停在悬浮搜索栏下方，不被顶栏遮住）；
// - 反向：手动滚动列表到对应内容时，激活胶囊自动切到对应页签（scroll-spy）。
//
// 走 `library-grid-entry.tsx`（两个分组：7 张哑铃 + 5 张器械），不经过整棵壳。

import { open, expect, test } from "nsh/test";

test("右下角器械分组页签：点击跳转 + 滚动自动同步激活胶囊", async () => {
  const app = await open("./library-grid-entry.tsx", { platform: "windows", width: 390, height: 620 });
  await app.waitFor("id:library-list");
  await app.waitFor("id:library-jump-dumbbell");

  // 初始在哑铃分组：哑铃页签选中，器械未选中。
  expect(app.accessibility("id:library-jump-dumbbell")?.selected).toBe(true);
  expect(app.accessibility("id:library-jump-machine")?.selected).toBe(false);

  // 点「器械」：跳到器械分组，标题停在悬浮顶栏（58pt）下方而不是被挡住。
  await app.press("id:library-jump-machine");
  await app.wait(1100);
  expect(app.accessibility("id:library-jump-machine")?.selected).toBe(true);
  expect(app.accessibility("id:library-jump-dumbbell")?.selected).toBe(false);
  const header = app.layout("id:library-section-machine");
  expect(header).not.toBeNull();
  expect(header!.y).toBeGreaterThanOrEqual(56);

  // 手动滚回顶部：胶囊自动回到哑铃。
  await app.scroll("id:library-list", -3000);
  await app.wait(700);
  expect(app.accessibility("id:library-jump-dumbbell")?.selected).toBe(true);

  // 再滚到底部：胶囊自动切到器械。
  await app.scroll("id:library-list", 3000);
  await app.wait(700);
  expect(app.accessibility("id:library-jump-machine")?.selected).toBe(true);
});
