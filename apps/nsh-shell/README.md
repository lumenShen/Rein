# @rein/nsh-shell（NSH 主壳骨架）

状态：**骨架、未验证**。当前**未接入 NSH，不可构建、未通过类型检查**。仓库没有安装任何 NSH／UI 框架依赖，`package.json` 的 `scripts` 为空是刻意为之，不代表存在可执行的开发、构建或测试命令。

## 职责

- **日程主轴**：承载今日/周视图的展示骨架，按统一时间投影渲染日程条目；具体布局、时区和重复规则由领域层与 Host API 提供，壳不做二次计算。
- **路由**：维护壳级路由出口（`src/routes.tsx`），把 NSH 路由结果映射到日程、AI、插件错误视图；路由表格式、参数解析和深链协议待 M0 验证。
- **主题**：提供 CSS 变量基线（`src/theme.css`），覆盖颜色、间距、日程时间轴网格；暗色主题、窗口透明与桌面挂件样式待三端验证。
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
| NSH 精确版本／工具链哈希 | 未锁定 |
| 依赖安装 | 未进行 |
| 构建 | 不可构建（无构建脚本、无 NSH 依赖） |
| 类型检查 | 未通过（JSX 运行时与节点类型未锁定） |
| 三端渲染 | 未验证 |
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
├── package.json          # 私有包，scripts 为空
├── tsconfig.json         # strict + jsx preserve + noEmit
├── prototype/
│   └── shell.html        # 独立原型（演示数据，未接 Host API）
└── src/
    ├── app.tsx           # 壳布局：桌面三栏 + 手机悬浮式（纯展示）
    ├── routes.tsx        # 路由出口：5 个视图 + 插件错误兜底
    ├── view.ts           # 壳的视图模型类型（不含业务规则）
    ├── toolbar.ts        # 每视图工具栏的纯布局规则
    ├── nav.ts            # Tab Bar 容量与收纳规则（主胶囊固定 5 槽）
    ├── timeline.ts       # 时间轴像素换算
    ├── highlight.ts      # 历史搜索关键词分段
    ├── icons.ts          # 图标路径数据
    ├── slot.ts           # JSX 节点槽位类型（NSH 锁定后替换）
    ├── theme.css         # 原型真实 token + 组件样式（rein- 前缀）
    ├── components/
    │   ├── Rail.tsx
    │   ├── Toolbar.tsx
    │   ├── ListPane.tsx
    │   ├── TabBar.tsx    # TabBar + MorePanel
    │   ├── AiDock.tsx
    │   ├── Panels.tsx    # HistPanel + Inspector
    │   ├── WindowControls.tsx
    │   └── Icon.tsx
    ├── host/
    │   └── client.ts     # HostApiClient 类型声明，无传输实现
    └── pages/
        ├── AgendaPage.tsx
        ├── AiPage.tsx
        ├── TimerPage.tsx
        ├── PluginsPage.tsx
        ├── SettingsPage.tsx
        └── PluginErrorView.tsx
```

所有 TSX 文件顶部均标注“NSH 绑定待 M0 验证后接入”，当前不 import 任何 NSH 模块。

## 设计基线

- 原型：`prototype/shell.html`（单文件，不依赖仓库其它文件，演示数据）。
- UI 规范：[docs/design/shell-ui-spec.md](../../docs/design/shell-ui-spec.md)——桌面三栏与手机悬浮式的度量、色值、Tab Bar 容量与收纳、AI 单一会话流与常驻输入框。
- 落地时以该规范为准；NSH 版本、工具链哈希与三端构建依赖在 M0 锁定后再写入构建清单。

## 本轮落地的校验方式与边界

`src` 仍**不可构建、未通过类型检查**（JSX 运行时与节点类型未锁定），因此本轮只做了可执行的机械校验，不等同于 M0 验证：

| 校验 | 手段 | 覆盖 |
|---|---|---|
| token 与度量 | 脚本逐项比对 `theme.css` 与原型的 `:root` / 深色 token | 浅 50 项、深 39 项、6 项关键度量 |
| 纯逻辑 | Node 直接导入 `nav.ts` / `timeline.ts` / `highlight.ts` / `toolbar.ts` 断言 | Tab Bar 容量、时间轴换算、关键词分段、每视图工具栏规则 |
| 类名覆盖 | 扫描 TSX 的 `className` 与 `theme.css` 选择器 | 用到的类名全部有定义 |
| 组件渲染 | bun 转译 + 极简 `h()` 渲染器输出 HTML 做结构断言 | 壳、五页、Tab Bar 收纳、常驻输入、历史搜索、详情浮层 |

未验证：真实框架下的渲染与交互、三端窗口/安全区、输入法与焦点、原生窗口控件。原型侧的真实指针验收（无头 Edge CDP）见 `prototype/shell.html` 的实现，不覆盖 `src`。
