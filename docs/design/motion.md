# 浮层动效（唤出菜单 / 面板的统一动画）

状态：**已落地**。`src/lib/motion.ts`（纯数值）+ `src/lib/motionRuntime.ts`（NSH 运行时），
守门测试 `tests/motion.test.mjs`。

## 1. 为什么要有这一层

壳里凡是「点一下按钮，冒出来一层东西」的地方，原来是 `<If when={open}>` 直接挂载：
**瞬间出现、瞬间消失**，既没有「从这个按钮长出来」的方向感，也没有收回的过程。
`apps/nsh-shell/README.md` 的「仍未验证 / 已知缺口」里那条「动效」记的就是这件事。

逐个组件各写一套 `createAnimatedValue` 的问题不是代码量，而是**会走散**：菜单 200 ms、
抽屉 260 ms、对话框 180 ms，配三种曲线，同一台机器上点五个按钮会看到五种节奏。

现在只有一处定义节奏（`LAYER_MOTION`），组件只声明自己属于哪一类层。
纯函数部分不 import `nsh`，所以「收回比展开快」「菜单前 30% 就把不透明度走满」
这类肉眼看不出对错的数值由 `node --test` 守住。

## 2. 五类层

| 层 | 用于 | 展开 | 收回 | 起始缩放 | 起始位移 | 遮罩 |
|---|---|---|---|---|---|---|
| `menu` | 贴着触发键弹出、由触发点**长出来**：Tab Bar「更多」、AI 附件菜单、会话「更多操作」 | 300 ms | 170 ms | **0.36** | 0 | 无 |
| `popover` | 悬浮气泡 / 小卡片：桌面右下角详情卡片 | 240 ms | 150 ms | 0.86 | 4 pt | 无 |
| `sheet` | 底部抽屉 / 侧板：详情、专注计划、跑步工具、动作 / 心率详情 | 320 ms | 200 ms | 0.98 | 32 pt | 有 |
| `dialog` | 居中确认框 / 提示框：版本更新 | 220 ms | 150 ms | 0.90 | 0 | 有 |
| `overlay` | 整屏覆盖层：历史搜索、专注沉浸 | 200 ms | 150 ms | 1 | 0 | 无 |

曲线：展开是强 ease-out（`cubic-bezier(0.17, 1.06, 0.26, 1)`，末段有一点过冲），
收回是 ease-in（`cubic-bezier(0.4, 0, 1, 1)`）。收回必须短于展开——拖沓的收回会挡住
下一次操作。

**不透明度爬升点**（`opacityAt`）：菜单 0.3、气泡 0.4、抽屉 0.55、对话框 0.45。
含义是「内容先到位、几何继续走」：菜单展开的前 30% 就已经看得清字，剩下 70% 只是
外框在长大——这正是参考视频里数字键盘从 130×150 的小卡片长成整块的手感。

## 3. 用法

```tsx
// 组件体里创建一次（信号与动画值活在组件体里，放进每秒重跑的 getter 会打断动画）
const presence = createPresence({
  open: () => props.open,          // 反应式 getter，不是快照
  kind: "menu",
  anchor: "bottom-right",          // 从哪个角长出来
});

return (
  <If when={presence.mounted()}>   {/* 不是 props.open：收完才卸载 */}
    <GlassSurface style={{ ...base, ...presence.panelStyle() }}>…</GlassSurface>
  </If>
);
```

要点：

1. **`mounted()` 而不是目标态**。`<If when={props.open}>` 在状态翻转的同一帧就卸载，
   动画没有载体。收回中的面板 `pointerEvents` 自动变 `none`（最后 150–200 ms 里
   还能点到菜单是最难受的 bug）。
2. **一个进度，两个方向**。每层只有一个 `AnimatedValue`：展开 `timing(1)`、收回
   `timing(0)`。展开到一半点关闭时从当前值接着走，不跳回起点——这是可打断的前提。
3. **数据比动画先消失时用 `dismiss()`**：

   ```tsx
   onPress={() => presence.dismiss(() => props.onClose())}
   ```

   详情浮层、版本弹窗这类面板一关就把数据清空，`holdLast()` 只留得住空壳：
   `dismiss()` 先播收回，收完再 `commit()` 改状态。数据一直都在的面板
   （收纳面板、历史搜索）直接用 `onClose()` 即可。
4. **`holdLast(read, keep)`**：给「父层可能把整个值丢掉」的面板留住最后一帧的标题
   （`Inspector` 用它）。

## 4. 缩放锚点

`menu` 必须从触发键长出来，否则看着像「凭空出现在屏幕中间再缩回去」。**位置和锚点要
一起改**：锚点对了但面板离触发键 70pt，动画只会把「它不属于这颗按钮」这件事放大——
收纳面板原来跟着常驻输入框走（`dockHeight + 8`），点「更多」后菜单浮在输入框上方，
就是这种情况。现在它贴着 Tab Bar（底边在「更多」键上沿 8pt），缩放的角就是键的角。

- 只知道触发键贴着哪条边：`anchor` 传语义值（`"bottom-right"` / `"bottom-left"` /
  `"bottom"` …），`originFor()` 给出百分比串。
- 量到了触发键与面板的矩形：用 `originForRects(trigger, panel)` 算触发键中心在面板里
  的位置，再通过 `origin` 访问器交给 `createPresence`。比「右下角」更贴：Tab Bar 的
  「更多」键与收纳面板底边并不精确对齐，用角会差十几 pt。

触发键在面板外（被滚出视口、面板比屏幕还高）时夹到 `0..100`，`transformOrigin`
永远是合法值。

## 5. 减弱动态效果

`createPresence` 在每次展开 / 收回开始时读一次 `reduceMotion()`：开启时进度直接落到
终值（`set(1)` / `set(0)`），不做位移与缩放，但**仍然**有 0/1 两个状态——所以收起
逻辑（`mounted` 翻转、`dismiss` 提交）与有无动画无关。

## 6. 已接入的层

| 位置 | 层 | 说明 |
|---|---|---|
| `components/TabBar.tsx` `MorePanel` | `menu` | 底边贴着 Tab Bar，从「更多」键那个角长出来；打开期间该键保持高亮 |
| `components/AiDock.tsx` 附件菜单 | `menu` | 左对齐「+」键，锚点左下角 |
| `pages/SessionPage.tsx` 「更多操作」 | `menu` | 窄屏贴浮窗、宽屏挂操控区 |
| `components/Panels.tsx` `HistPanel` | `overlay` | 整屏覆盖，只淡入 |
| `components/Panels.tsx` `Inspector` | `popover` / `sheet` | 桌面右下角卡片 / 窄屏底部抽屉 |
| `components/FocusPlanSheet.tsx` | `sheet` | 常驻列（`variant="column"`）不参与，一直在那儿 |
| `components/run/RunToolsSheet.tsx` | `sheet` | 遮罩跟着淡 |
| `pages/session/ExerciseDetailView.tsx` `ExerciseDetailSheet` | `sheet` | 与 `createDrawerDrag` 共存 |
| `pages/session/HeartRateView.tsx` `HeartRateSheet` | `sheet` | 同上 |
| `components/FocusImmersive.tsx` | `overlay` | 整屏沉浸层 |
| `components/UpdateDialog.tsx` | `dialog` | 遮罩 + 90% → 1 |

### 不走这一层的

- **NSH 原生 `<Sheet>`**（模型选择、日程条目、课表 Sheet、教务登录）：组件自带
  「从边滑入 + 遮罩淡入」，并按 `reduceMotion()` 直接落位，与这里不重复实现。
- **页面内的展开卡片**（插件安装面板、AI 设置的分组表单等）：它们参与布局，是页面
  内容的一部分，不是「唤出的一层」，缩放会让周围文字一起动。要渐进出现时用
  `kind: "overlay"` 只淡入。
- **关闭守卫弹窗**（`CloseGuardDialog`）：由调用方按需挂载、没有 `open` 标志（它必须
  盖过一切，包括抽屉）。要有进出场，先给它一个 `open` 协议。

## 7. 验收

```bash
cd apps/nsh-shell
node --test tests/motion.test.mjs      # 纯数值：节奏关系、端点、锚点
nsh check                              # 类型
nsh test tests/glass-visual.test.tsx --target windows   # 真窗口：按「更多」后仍能开、三档材质不同
```

`glass-visual` 里那句 `await app.press("更多")` 同时是动效的回归：面板如果因为
`mounted()` 写错而没挂上，后面 `app.shows("label:课表")` 会立刻红。

> 抓不到中间帧：`app.press` / `app.screenshot` 会等界面静止，90 ms 与 600 ms 的快照
> 完全一致（本轮实测），所以无头宿主只能验证「开 / 关的终态正确」，动画本身按下面的
> 真机清单验收。

真机肉眼验收项（本机没有指针事件，见 README）：

- 点「更多」：面板从右下角长出来，收起时缩回那个角；
- 展开到一半再点一次：从当前位置反向，不闪回；
- 系统开启「减弱动态效果」：面板直接出现 / 消失，位置正确；
- 收回的 150 ms 内点原位置：不应该点到菜单项（`pointerEvents` 已关）。

## 8. 与玻璃材质的关系

动效与材质互不依赖：`createPresence` 只写 `opacity` / `transform` / `transformOrigin`，
材质仍由 `lib/glass.ts` 给出。但高档（`<Shader>` 折射）下，**变换挂在玻璃面外层**：
圆角与着色器的 SDF 取同一个值，缩放会连同折射一起缩放，所以锚点必须落在触发键上，
否则折射的位移方向会看起来是错的。
