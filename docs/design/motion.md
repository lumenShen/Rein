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

## 9. 共享组件动画系统（控件自身与非浮层内容）

浮层进出场仍走上面的 `LAYER_MOTION` + `createPresence()`；**控件自身的反馈与页面内
非浮层元素**收敛在另外两层，避免每张表各写一套弹簧和时长：

- **纯令牌 / 纯函数**：`src/ui/motionTokens.ts`（不 import `nsh`，由
  `node --test tests/component-motion.test.mjs` 直接断言）：
  `EASE` / `DURATION`（常规 UI 过渡 ≤ 300ms，入场与退场用快起缓收曲线、禁止 ease-in；
  托举容器整页展开例外给到 400ms，用更平缓的 `EASE.glide`）、
  `SPRING`（`snappy` / `gentle` / `drawer` / `elastic`）、`PRESS_PRESETS`（button / icon / row / segment）、
  `TOGGLE_LENS`、`STAGGER`（步长 36ms、封顶 8 项）、`REVEAL_PRESETS`。
- **NSH 运行时**：`src/lib/componentMotionRuntime.ts`，统一把 `reduceMotion()` 实时接进每个原语：
  - `pressStyle(kind)`：原生 `activeStyle` + `transitionProperty`（按下 110ms、松开 180ms），
    不用 JS 逐帧跑按压。`activeStyle` 要与组件自身底色合并（如
    `{ ...rowPress().activeStyle, backgroundColor: c().fill3 }`），不能只写底色把缩放覆盖掉。
    减弱动态效果时去掉缩放、只保留透明度反馈。
  - `createToggleMotion(checked, travel)` / `createLensScale(active, sx, sy)`：开关滑块位移 +
    液态透镜 `scaleX/scaleY` 解耦插值；滑块中途反向从当前进度接着走，减弱动态效果下透镜关闭。
  - `createDisclosureMotion(expanded)`：折叠箭头 0°→90° 弹簧旋转，首次挂载直接落角度。
  - `createRevealMotion({ preset, index, enabled })`：页面内卡片 / 列表首批级联入场，
    **只播一次**，必须挂在挂载一次的子组件体内（配合 `<If>` 重新挂载触发新一轮入场）。
  - `createShakeMotion(amplitude)`：校验失败注意反馈，240ms 衰减往复关键帧、末尾回零；减弱动态效果跳过。
  - `createToastPresence(read)`：Toast 专用在场状态机（与浮层 `createPresence` 不同，要支持
    消息连续替换）：创建时已有值直接落位；`toast` 变 null 先播 180ms 向下淡出、收完才置 `mounted=false`；
    退场中途来新消息直接换文案并递增代次 token，旧退场回调不会误卸载新 Toast；退场期间
    `pointerEvents: "none"`。减弱动态效果保留 140ms 原地淡入淡出。全局 `App.tsx` 因此把
    `appToast()` 原样传给常驻的 `ToastOverlay`，不再提前 `if (current === null) return null`。

### 验收

```bash
cd apps/nsh-shell
node --test tests/component-motion.test.mjs     # 令牌与纯函数守门
nsh check                                       # 类型
nsh test tests/component-motion-ui.test.tsx     # 运行时：手动时钟验证打断退场、减弱动态效果、卸载时机
nsh test tests/ios27-components-ui.test.tsx     # iOS 27 组件交互与 Toast / 折叠回归
```

## 10. 托举容器 / 容器遮罩（Shared Container Transform）

当切换的两端是**组件或页面**而不是普通浮层菜单时，用「托举容器」把切换连成一件事，
分两套预设行为（对应产品里最常见的两种诉求）：

### 两种模式

- **`crossfade`（A、B 完全没有共享元素）**：A → B 内容走错峰交叉淡化，同时一枚**托举容器外框**
  从 A 的外框连续滑向并形变为 B 的外框，垫在视觉底部「托举」画面，让人眼以为底框本来就是同一个：
  - `t=0` 时外框精确落在 A 的矩形和圆角上，底色为 A 的表面色；A 的内容在 `outWindow`（前 30% 进度）内
    用与几何相同的平缓曲线 `EASE.glide` 淡出（到 commit 点时已低于 8% 不透明度，切走 A 毫无跳变）。
  - `onCommit`（组件预设第 104ms、页面预设第 112ms）触发调用方切换路由 / 挂载 B；**B 的内容保持
    不透明，被容器当前圆角矩形裁切露出**：壳内容包装层 / 浮层根节点应用原生
    `clipPath: inset(top right bottom left round radius)`（`containerClipPath(f.rect, box, f.radius)`），
    裁切窗口随 `f.rect` 逐帧扩张；托举壳自身的底色在 `inWindow`（组件 22%→86%、页面 24%→88%）内
    同步溶解（`surfaceAlpha` 由 1→0），像揭幕一样把底下不透明的 B 露出来——**不再整屏淡入透明度**，
    避免「透明全屏闪现」的割裂感。commit 时还会重新量新页内容盒并 `retarget` 托举壳，让裁切与落点
    对齐新页真实内容区（不同页壳大标题/内边距顶部不同）。
  - 为什么用 `clipPath` 而不是给内容套 `overflow:hidden` 的动态尺寸盒子：逐帧改内容盒子的宽高/位置
    会触发整页重排（文字重测、输入焦点与滚动位置抖动）；`clipPath` 是纯绘制与命中裁切，不参与布局，
    且 NSH 文档明确支持 `inset()` 逐帧变形、只有形状内部才显示并接收点击。
  - 结束时（400ms）外框精确等于目标内容区矩形、半径归 0、阴影抛物线归零，裁切自然回到铺满，
    整层直接卸载，交接零跳变。
  - **曲线与时长**：展开用 `EASE.glide = [0.42, 0.12, 0.28, 1]`，时长 **400ms**（大面跨页/全屏展开的
    例外，收回 220ms），几何与透明度窗口共用：半程约走 75%、80% 时刻仍保留约 2.7% 位移、
    90% 时刻约 0.6%，把运动平缓分摊到全程。旧版 `EASE.drawer = [0.32, 0.72, 0, 1]` + `EASE.out`
    透明度在前 1/3 就冲到 90% 以上，观感是「已经到终点了还在等卸载」，因此只保留 `EASE.drawer`
    令牌给别处，容器预设改用 `EASE.glide`。
- **`shared`（有共享元素，如头像 / 图标 / 封面）**：同样由托举容器从源外框展开到目标外框
  （可以是组件卡，也可以是整页 `targetRadius: 0`），同时一枚共享元素**幽灵框**从 `sourceSharedRect`
  飞到 `targetSharedRect` 并插值圆角，盖在托举壳之上、共享内容只画一份不分裂。幽灵框终点与目标真实
  共享元素重合后整层卸载。传入起止共享矩形即自动选 `shared` 模式。

### 技术取舍（与 NSH 原生能力对齐）

- **为什么外框用 rAF 数值插值 `left/top/width/height/borderRadius` 而不是 CSS `transitionProperty`**：
  实测 NSH 的 `transitionProperty` 只接受 `transform / opacity / border-radius / clip-path /
  background-color / colors` 等绘制属性，`width / height / top / left` 会被判 `invalid value`；
  而 `left/top` 绑 `AnimatedNode` 仅对 `position: sticky` 生效。rAF 信号插值（与 `MessageFlightLayer`
  同一套做法）放在 `position: "fixed"` 的独立浮层里只重算这一枚外框，**不挤压兄弟节点布局**，且可以
  用 `clock` + `runFor` 在无头测试里精确断言中间帧几何。
- **文件分工**：
  - `src/ui/containerMotionTokens.ts`（纯函数，无 `nsh`）：`CONTAINER_PRESETS`（component 400ms /
    page 400ms / exit 220ms，收回快于展开）、`CONTAINER_LIFT`（阴影抬升）、`computeContainerFrame`、
    `cubicBezierAt`、`mixSurfaceColor`、`lerpRect`。
  - `src/ui/containerClip.ts`（纯函数，无 `nsh`）：`containerClipInsets` / `containerClipPath`——
    把容器当前矩形换算成相对内容盒子的 `inset(... round ...)`；四边夹紧、圆角夹到可见短边一半，
    完全露出时返回 `undefined`（写 `"none"`），非法输入安全回退。
  - `src/lib/containerMotionRuntime.ts`：`createContainerTransition()`（`run` / `retarget` / `cancel` /
    `active` / `committed` / `frame` / `outOpacity` / `inOpacity`）与 `measureMotionRect(ref)`。
  - `src/components/ContainerTransitionLayer.tsx`：可直接放进根 JSX 的叠加层，`position: "fixed"`、
    `pointerEvents: "none"`（永不遮挡底层点击）、`accessibilityElementsHidden`。
- **可打断与防竞态**：
  - 新一轮 `run()` 顶掉旧轮时，旧 Promise 立即以 `{ finished: false }` 结算；若旧轮尚未到 commit 点，
    旧 `onCommit` **绝不触发**（不会出现切走又跳回的迟到路由提交）。
  - `retarget({ targetRect, targetSharedRect })` 给「commit 后 B 才布局完成」的场景用：在 B 的 `onLayout`
    或 `measure()` 里把真实目标矩形喂回来，外框从**当前插值位置**用剩余时长平滑改道，当前位置不跳、
    `inOpacity` 进度不重播。
- **减弱动态效果**：不显示移动托举外框（`containerOpacity = 0`）、不做裁切、不显示共享元素幽灵框，
  只播 140ms 原地透明度交叉淡化（`outOpacity` / `inOpacity` 退回主导），且 `onCommit` 立即执行。

### 最小用法

```tsx
const morph = createContainerTransition();
// 根 JSX（任何位置，fixed 浮到根视图之上）：
<ContainerTransitionLayer controller={morph} sharedContent={() => <AvatarBubble />} />
// B 根容器：style={{ opacity: morph.inOpacity() }}

// 触发时（组件 / 页面矩形用 measureMotionRect(ref) 量得）：
await morph.run({
  sourceRect: cardRect,
  targetRect: estimatedPageRect,   // B 挂载后再 morph.retarget({ targetRect: realRect }) 精修
  preset: "page",
  surfaceFrom: c().panelBg,
  surfaceTo: c().sheetBg,
  sourceSharedRect: avatarInCard,  // 不传共享矩形即 crossfade 托举模式
  targetSharedRect: avatarInPage,
  onCommit: () => setPage("detail"),
});
```

### 验收

```bash
cd apps/nsh-shell
node --test tests/container-motion.test.mjs   # 曲线/窗口/互补溶解/retarget 连续/减弱动态效果纯函数
nsh test tests/container-motion-ui.test.tsx   # 无头手动时钟：中间帧外框、幽灵轨迹、穿透、打断与取消
```

### 已接入的入口（运动模块）

`App.tsx` 持有唯一一个壳级 `createContainerTransition()`（`containerMorph`）并把
`<ContainerTransitionLayer controller={containerMorph} />` 挂在根浮层里；壳主内容区
（`testID="shell-page-content"`）透明度绑 `pageContentOpacity()`：

- **路由页过渡（crossfade + 容器裁切）**：commit 前旧页按 `outOpacity` 淡出；commit 后路由切换，
  新页保持不透明，由 `pageContentClip()` 裁进托举容器当前圆角矩形露出（壳底色同步溶解），
  同时重量新页内容盒并 `retarget` 对齐落点（目标矩形夹到视口底部，不按滚动内容整列拉出去）。
  - 运动主页「本周运动」卡片右上「统计」/ 窄屏工具栏 `fitness:stats` / 宽屏左二栏「历史统计」行
    → `/fitness-stats`。
  - 运动主页快捷格「全部记录」/ 宽屏左二栏「全部记录」行 → `/fitness-all`。
- **全屏浮层过渡（crossfade + 容器裁切）**：commit 时挂载浮层，浮层根节点绑 `clipPath={overlayMorphClip}`
  （相对整窗盒子的 `inset` 裁切）并保持不透明，随容器展开从圆角形状里露出；`clipPath` 归 none 后
  露出的就是完整浮层。减弱动态效果下才退回 `opacity={overlayMorphOpacity}` 原地淡入。
  - 快捷格「开始训练」/ 左二栏「力量训练」/ 工具栏 `fitness:start` → `SessionPage` 自选动作
    （`SessionPage` 的 `origin` 缩放仍保留给课程卡 / 记录卡播放键，两条路互不重叠）。
  - 快捷格「去跑步」/ 左二栏「户外跑步」/ 工具栏 `fitness:run` → `RunPage`。
  - 训练课程「全部课程」「新建」「编辑」/ 左二栏课程模板入口 → `CourseListPage` / `CourseEditorPage`。
  - 历史统计「跑步统计」里的配速点 / 跑步记录行 → `RunDetail`（`FitnessStats` 把被点条目矩形回传）。
- **来源矩形**：`FitnessHome` / `FitnessSidebarSummary` / `FitnessStats` 用 `measureMotionRect(ref)`
  量被点元素；工具栏由 `Toolbar`（桌面 `DesktopToolbarButton`）与 `MobileNavBar`
  （`GlassSurface` 新增 `nodeRef`）按下时量；左二栏由 `ListPane` 行按下时量；量不到就退回即时操作。
- **回归守门**：`tests/fitness-morph-ui.test.tsx`（真实 `App.tsx` + 手动时钟逐帧断言容器从卡片 /
  快捷格展开、commit 切页、裁切期间内容保持不透明、减弱动态效果与工具栏入口）、
  `tests/container-motion-ui.test.tsx`（运行时原语级 + `container-clip-fixture.tsx` 验证 NSH
  `clipPath` 真实命中裁切）与 `tests/container-motion.test.mjs`（纯裁切几何 / 接线守门）。
- **性能**：`tests/fitness-morph-perf.test.tsx` 用 `app.workCounts()` 守住确定性预算——飞行期间每帧
  约 8 ops / 7–12 layouts / 24 mountItems、**0 次文字重测**；页面挂载帧的成本与减弱动态效果即时切页
  一致（约 1250 ops / 594 layouts / 50 textMeasures），说明动画本身没有触发整页重排。实测明细见
  [`performance.md`](../performance.md) §19。
