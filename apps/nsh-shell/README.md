# @rein/nsh-shell（NSH 主壳骨架）

状态：**已接入 NSH，Windows 桌面可运行**。壳用 NSH 0.9.0（24aaed6）的 TSX 重写，`nsh build` / `nsh check` 通过，`nsh run` 在 Windows 上开出原生窗口并逐屏验收过。仓库仍然不提交 NSH 工具链与版本锁定，`package.json` 的 `scripts` 为空是刻意为之：构建、类型检查与运行都走 `nsh` CLI。

## 职责

- **日程主轴**：日 / 周 / 月 / 四象限 / 浏览五种视角，按统一时间投影渲染日程条目；具体布局、时区和重复规则由领域层与 Host API 提供，壳只做展示与交互。
- **路由**：维护壳级路由出口（`src/routes.tsx`），把 NSH 路由结果映射到日程、AI、插件错误视图；路由表格式、参数解析和深链协议待 M0 验证。
- **主题**：`src/theme.ts` 提供调色板与度量（NSH 没有 CSS 文件，样式只能走 `class` / `style`），按 `colorScheme()` 在浅色与深色之间切换；窗口透明与桌面挂件样式待三端验证。
- **插件容器**：为签名 TSX 插件提供挂载点、错误视图和生命周期外壳；插件的安装、启用、授权、卸载由 `rein-plugin-host` 与原生宿主负责，壳不自行判定四态（installed/enabled/entitled/supported）。
- **Host API 类型边界**：`src/host/client.ts` 只声明调用、投递和订阅的类型形状，传输实现与权限校验由宿主承担。

## 非职责

- 不拥有日程、课表、营养、健身等权威业务数据。
- 不实现同步、outbox、cursor、重试和冲突处理；这些属于 `client-core` / `client-sync`。
- 不直接访问 SQLite、IndexedDB 或网络 socket。
- 不复制 Rust 领域层已有的时间投影、重复规则和统计公式。
- 不负责 Windows 窗口原生行为与 Android 悬浮窗原生行为；它们分别属于 `crates/windows-integration` 与 `apps/android-host`。

## 当前状态

| 项目 | 状态 |
|---|---|
| NSH 精确版本／工具链哈希 | 未锁定（本轮在本地用 0.9.0 / 24aaed6 验证，未写入仓库） |
| 依赖安装 | 无 npm 依赖；NSH 工具链为本地安装，未入库 |
| 构建 | `nsh build App.tsx` 通过 |
| 类型检查 | `nsh check` 通过 |
| Windows 渲染 | 已验证（原生窗口 + 逐屏截图，见下） |
| macOS / Linux / Android / Web 渲染 | 未验证 |
| 签名插件加载 | 未验证 |

## M0 验证清单

- [ ] 锁定 NSH 精确版本、工具链哈希和三端构建依赖，并记录到构建清单；升级必须单独提交。
- [ ] 三端（Web / Windows / Android）渲染同一份日程主页静态数据，确认时区、字体、滚动和安全区一致。
- [ ] 确认 NSH 的 JSX 运行时、组件生命周期、状态管理和样式隔离方式，替换 `src/app.tsx` 中的临时槽位类型。
- [ ] 验证壳级路由与插件路由的注册、深链、返回栈和多窗口路由隔离。
- [ ] 验证签名 `.nshpkg` 插件加载、卸载、权限拒绝、版本不兼容和异常隔离；失败进入可重试的 `PluginErrorView`，不拖垮主壳。
- [ ] 验证 Host API 的调用、事件订阅、超时、取消和错误映射；确认每次调用都由宿主检查当前 capability。
- [ ] 验证 Web 动态 `import()` 拆包与首屏体积。
- [ ] 验证 Windows 双窗口、自定义标题栏、多显示器与 DPI 下的壳布局。
- [ ] 验证 Android `NshView` 在 Activity 与悬浮窗 Service Context 下的生命周期、输入法、焦点、旋转和进程回收。
- [ ] 记录每项验证的操作系统、设备、NSH 版本、结果和失败日志；未通过项写明回退方案。
- [ ] 通过条件：不存在必须修改 NSH 内核才能继续、且团队无法维护的阻断项；否则启动 UI 替换 ADR。

## 禁止事项

- 页面不得承载权威业务规则；只能做展示、交互和 ViewModel。
- UI 不得直接拼 SQL、直接修改同步表或绕过 Host API 访问本地库。
- 不得复制领域算法（重复规则展开、营养估算、训练统计、权限判定等）。
- 不得把 NSH 私有类型散落到 `crates/**` 或跨端协议；框架适配只允许集中在本壳的薄层。
- 不得在插件异常时退出主壳；不得伪造插件加载成功。
- 不得提交未验证的版本锁定、构建脚本或签名配置。

## 目录

```text
apps/nsh-shell/
├── README.md
├── package.json          # 私有包，scripts 为空（构建走 nsh CLI）
├── nsh.json              # NSH 应用清单（名称 / id / 版本）
├── tsconfig.json         # extends ./.nsh/tsconfig.json（由 nsh 生成）
├── App.tsx               # 入口：声明窗口、持有演示状态、接快捷键
├── prototype/
│   └── shell.html        # 独立原型（演示数据，未接 Host API）
└── src/
    ├── app.tsx           # 壳布局：桌面三栏 + 窄窗口悬浮式
    ├── routes.tsx        # 路由出口：5 个视图 + 插件错误兜底
    ├── view.ts           # 壳的视图模型类型（不含业务规则）
    ├── toolbar.ts        # 每视图工具栏的纯布局规则
    ├── leftPanes.ts      # 左二栏注册表：每一页用哪一种左二栏（列表 / 浏览 / 安排 / 课表 / 无）
    ├── nav.ts            # Tab Bar 容量与收纳规则（主胶囊固定 5 槽）
    ├── timeline.ts       # 时间轴像素换算
    ├── highlight.ts      # 历史搜索关键词分段
    ├── icons.ts          # 图标路径数据（Canvas + Path2D 绘制）
    ├── theme.ts          # 调色板与度量（浅 / 深按 colorScheme() 切换）
    ├── demo.tsx          # 演示数据与投影（真实实现里由宿主提供）
    ├── components/
    │   ├── Rail.tsx
    │   ├── Toolbar.tsx
    │   ├── ListPane.tsx
    │   ├── TabBar.tsx    # TabBar + MorePanel
    │   ├── AiDock.tsx
    │   ├── Panels.tsx    # HistPanel + Inspector
    │   └── Icon.tsx
    ├── host/
    │   └── client.ts     # HostApiClient 类型声明，无传输实现
    ├── agenda/
    │   └── model.ts      # 日期键、周 / 月模型、分列、翻页判定、纯 reducer
    └── pages/
        ├── AgendaPage.tsx
        ├── agenda/       # 日程子视图：周 / 月 / 浏览 / 四象限 / 翻页 / 周期切换
        ├── AiPage.tsx
        ├── TimerPage.tsx
        ├── PluginsPage.tsx
        ├── SettingsPage.tsx
        ├── PluginErrorView.tsx
        └── DemoPlaceholder.tsx  # 演示标签占位页（验证 Tab Bar 收纳）
```

`src` 里的纯逻辑模块（`nav` / `toolbar` / `timeline` / `highlight` / `view` / `icons` / `leftPanes` / `agenda/model` / `data/exerciseLibrary`）不 import 任何 NSH 模块，可以直接用 Node 断言；`theme.ts` 只依赖 `colorScheme()`。

## 动作库演示媒体（不进 git）

动作数据来自 `assets/exercises/exercises.json`（MIT），演示动画与缩略图属于 © Gym visual，**不在 MIT 之内**，因此仓库只保存相对路径。要让界面真正显示动画，先同步一次：

```bash
node scripts/sync-exercise-media.mjs --all     # 约 131 MB → assets/exercises/{videos,images}/
node scripts/sync-exercise-media.mjs --check   # 检查缺多少
```

文件落在 `assets/exercises/` 下（已被 `.gitignore` 排除），壳按 `asset:/assets/exercises/…` 读取：启动时探针读得到就**默认走本地**（离线、零网络、`nsh run` 起来就是动画）；没同步时退回远程按需（jsDelivr 固定 commit，`immutable` 缓存，单张失败回退同 commit 的 raw）+ NSH 的图片磁盘缓存，再不行才显示占位并署名（`docs/design/workout-immersive.md` §5.2）。

## 设计基线

- 原型：`prototype/shell.html`（壳）与 `prototype/agenda.html`（日程页，单文件，演示数据）。
- 日程交接（已归档的 2026-12-09 快照）：[docs/archive/2026-12-09-agenda-page-handoff.md](../../docs/archive/2026-12-09-agenda-page-handoff.md)——当时的已落地项、待接入项与未决决策。
- UI 规范：[docs/design/shell-ui-spec.md](../../docs/design/shell-ui-spec.md)——桌面三栏与手机悬浮式的度量、色值、Tab Bar 容量与收纳、AI 单一会话流与常驻输入框。
- 落地时以该规范为准；NSH 版本、工具链哈希与三端构建依赖在 M0 锁定后再写入构建清单。

## 运行方式

需要本地安装 NSH 0.9.0 工具链（未入库）。在本目录执行：

```bash
nsh build App.tsx          # 打包 + 字节码
nsh check                  # TypeScript 类型检查
nsh test tests/agenda-ui.test.tsx   # 窄屏日程翻页 / 视角切换
nsh run App.tsx            # 默认 1280×820；窗口缩到 ≤820 进入窄屏
```

快捷键：Ctrl/⌘+B 折叠侧栏，Ctrl/⌘+1..7 切视图，Esc 依次收起收纳面板 / 历史搜索 / 详情浮层，Ctrl/⌘+Shift+T 追加或撤掉演示标签（5 / 6 / 7 个标签，用来验证 Tab Bar 容量与收纳）。

### 独立可执行目录

`nsh package --target windows` 会先联网安装 `windows-linker` 组件（用来把图标嵌进 runner）。该组件装不上时，可以直接用工具链自带的预编译 runner 手工组装，产物同样能脱离工具链独立运行：

```
<输出目录>/Rein.exe          # 复制 nsh/nsh/runtime/windows/nsh-windows-app.exe
<输出目录>/nsh/app.json      # 以下三个来自 .nsh/out（nsh build 的产物）
<输出目录>/nsh/bundle.js
<输出目录>/nsh/bundle.nshc
```

runner 按** exe 所在目录**下的 `nsh/` 找 bundle，与当前工作目录无关。手工组装缺少 linker 一步，exe 用默认图标、也没有 `.zip` 与 MSIX 产物。

## 本轮已验证（Windows 桌面）

验收手段：`nsh run` 开原生窗口，用 PrintWindow 逐屏抓图（截图与脚本是本机临时产物，未入库）。窗口在 150% DPI 下运行，抓图脚本已按物理像素对齐。

| 项 | 结果 |
|---|---|
| 桌面三栏 | 侧栏 216 / 列表 300 / 内容自适应；折叠侧栏、徽标、账号行到位 |
| 每视图工具栏 | 日程 / AI / 番茄钟 / 插件 / 设置五套控件均按规范渲染；工具栏为平台原生窗口控件让出 `titleBar().right` |
| 五个页面 | 日程日 / 周 / 月 / 四象限 / 浏览五种视角（含冲突、建议、当前时间线、月历四模式、窄屏横向翻页）、AI 单一会话流、番茄钟环形、插件四态与 Host API 演示、设置四类分区 |
| Tab Bar 容量 | 5 个标签全直出；6 / 7 个标签时前 4 个直出 + 「更多」键；收纳面板右对齐「更多」键、底边落在 Tab Bar 之上 8pt（从那个角长出来） |
| 窄窗口（≤820） | 列表屏 ↔ 详情屏、悬浮导航键、状态栏、Tab Bar、Home 指示条、常驻输入框 |
| 深色主题 | `setColorScheme` 后全部颜色跟随切换 |
| 快捷键 | Ctrl+1..5、Ctrl+B、Ctrl+Shift+T 均生效 |
| 独立可执行目录 | `Rein.exe` + `nsh/` bundle 脱离工具链运行，窗口标题与默认尺寸正确，换工作目录启动正常 |

## 仍未验证 / 已知缺口

- **指针交互**：本轮环境里合成的鼠标事件与 UI Automation 都到不了应用（键盘可以），因此点击、悬停、拖拽、滚动只做了代码层核对，没有真实指针验收。
- **输入与焦点**：常驻输入框的聚焦跳转、历史搜索的即时过滤与跳回高亮、输入法顶起都未在真实输入下验证。
- **动效**：唤出菜单 / 面板已统一走 `src/lib/motion.ts` + `createPresence()`（从触发键长出来、可打断、遵守减弱动态效果，见 `docs/design/motion.md`）；控件按压、开关滑块、折叠箭头、Toast 与页面内卡片渐进入场统一走 `src/ui/motionTokens.ts` + `src/lib/componentMotionRuntime.ts`；组件/页面间切换的托举容器（容器遮罩）与共享元素过渡走 `src/ui/containerMotionTokens.ts` + `src/lib/containerMotionRuntime.ts` + `ContainerTransitionLayer`（`motion.md` §10）。
- **三端**：macOS / Linux / Android / Web 未渲染；Windows 也只验证了单窗口，未验证多显示器与 DPI 切换。
- **宿主边界**：全部为 `src/demo.tsx` 的演示数据，未接 Host API、插件宿主与 Rust 领域层。
- **打包**：`nsh package --target windows` 未执行（`windows-linker` 组件下载超时），只按上面的方式手工组装出可独立运行的目录并验证过；图标嵌入、`.zip` 与 MSIX 产物都没有。
