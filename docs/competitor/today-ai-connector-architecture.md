# Today AI 连接器架构拆解（2026-12-13）

一句话：**它把"外部世界"抽象成了一层 `connector`，用 6 种接入方式喂同一张目录；再叠一张"设备图"决定能力在哪台机器上执行，最后用"技能（skill）"把工具按意图路由。** 对 AI 只暴露工具，对人只暴露卡片，两者靠 `gref` 深引用打通。

证据：`evidence/connectors.*`、`skills.sample.json`、`devices.sample.json`、`mcp-servers.sample.json`；界面见 `screens/09-12`。拆包方法见 [`today-ai-chat-teardown.md`](./today-ai-chat-teardown.md) 第 0 节。

---

## 1. 设置里的四段（Connections）

`screens/09` 左侧导航：

```
连接器
├ 连接应用       ← 外部应用（云 OAuth / 凭据 / MCP），"Connect apps to get data and take action"
├ 连接设备       ← 电脑 / 手机 / 云电脑 / 硬件伙伴 / 浏览器插件 / CLI
├ 技能           ← "Manage the skills Today can use"
└ 连接聊天工具   ← WeChat / Discord / Telegram 等外部入口
```

四个词分工干净：**应用给数据与动作，设备给执行位置，技能给路由，聊天工具给入口。**

---

## 2. 连接器目录：112 个，一条 `connector` DTO

实测 `GET /v1/connectors` 返回 112 个（`evidence/connectors.stats.json`）。字段如下（`evidence/connectors.sample.json`）：

```jsonc
{
  "object": "connector",
  "id": "wecom",
  "name": "企业微信",
  "description": "梳理工作消息，安排日程",
  "connectIntro": "我想连接 企业微信，应该怎么做？",     // 一句话教 AI 怎么帮用户连
  "authorizationDescription": "连接企业微信后，Today 可以查看授权的日程、邮件和文档…",  // 授权范围的"人话"
  "icon": "https://…/connector-icons/wecom/…jpg",
  "platforms": ["cloud"],                 // cloud | windows | macos | linux | android | ios | ios+macos
  "authMethod": "native_oauth",           // 6 种之一，见下
  "connectable": true,
  "connected": false,
  "oauthConnected": false, "managedConnected": false, "deviceConnected": false,   // 四种连接来源分开记账
  "isOnline": false,                      // 依赖设备的连接器需要"在线"
  "labels": ["office"],                   // office | life | finance | health | hardware | learning | 空=系统能力
  "connectionState": "not_connected",
  "multiAccountEnabled": false,
  "guide": { "showTryItOut": true, "label": "试试看",
             "message": "我已经连接了 企业微信，教教我如何发挥它的价值？",
             "ref": "gref.v1.eyJpIjoi…" }     // 深引用，见第 7 节
}
```

### 纵向：6 种 `authMethod`（真实分布）

| authMethod | 数量 | 含义 |
| --- | --- | --- |
| `native_oauth` | 63 | 平台原生 OAuth 跳转（Google/飞书/企微…；**系统能力连接器也归此类**） |
| `vault` | 25 | 凭据式：用户填 API Key / Token，进"授权配置"表单（金山文档、部分第三方） |
| `composio_managed` | 20 | 托管式 OAuth（Composio 代做授权，Slack 等海外应用） |
| `none` | 2 | 无需授权 |
| `terra_managed` | 1 | 健康数据平台托管（Terra） |
| `partner_delegated` | 1 | 合作伙伴代理授权 |

**要点**：接入方式是一等公民。UI 只按 `authMethod` 分派三种表单（OAuth 跳转 / 凭据表单 / 无需授权），不需要为每个应用写连接页。`vault` 那套有自己的完整状态机：`savedPlaceholder`（"%s 已保存 — 空栏保持不变"）、`conflict`（保存中凭据变了→表单刷新）、`entitlement`（"已连接但第三方账号缺少所需权限"）、删除提示（"仅删除 Today 保存的凭据，要去第三方服务撤销"）。

### 横向：7 种 `platforms`

| platform | 数量 | 说明 |
| --- | --- | --- |
| cloud | 77 | 云端应用，多设备共用 |
| macos | 8 / ios 5 / ios+macos 3 | Apple 侧系统能力 |
| android | 8 | 安卓侧系统能力 |
| linux | 6 / windows 5 | 桌面系统能力 |

**系统能力连接器是"平台 × 能力"的矩阵**，每个平台各一套（`evidence/connectors.stats.json` 里的 41 个无标签 id）：

```
windows: windows_desktop / windows_documents / windows_downloads / windows_other_files / windows_shell
macos  : macos_desktop / macos_documents / macos_downloads / macos_other_files / macos_shell / macos_ghost(操作电脑)
linux  : linux_* 同构（含 linux_ghost）
apple  : apple_calendar / contacts / mail / notes / reminders / music / photos / alarm
android: android_alarm / apps / calendar / contacts / fs / location / notification / sms
ios    : iphone_location
```

界面上就是 `screens/10` 那张"Windows and Linux"分组的卡片墙：**每张卡 = 某个平台上的一项本地能力**，只有在该平台装了 Today 才能连。

---

## 3. 四层架构（我的归纳）

```
                    ┌──────────────── 对话 / 任务 ────────────────┐
                    │  tool_started.v2 / tool_completed.v2 事件     │
                    │  chat.toolApproval（仅此一次/始终/拒绝）      │
                    └───────────────┬─────────────────────────────┘
                                    │ 技能（skill）= 意图路由 + provider 依赖
        ┌──────────────┬────────────┴───────────┬──────────────────┐
   ① 云应用         ② 凭据式                ③ MCP                ④ 设备系统能力
   native_oauth     vault                   custom_mcp           per-platform
   composio/terra   (API Key/Token)         URL|JSON+headers     windows/macos/…
        │               │                       │                     │
        └───────────────┴───────────┬───────────┴─────────────────────┘
                                    │
                          设备图（devices）：在哪台机器上跑
                          online / offline / lastSeen / 云电脑(24h)
```

四层的判定规则很实用：

- **要不要"在线"**：依赖设备的连接器 `isOnline=false` 时 UI 显示"设备离线"，云端应用不需要；
- **去哪里连**：`platforms` 不含当前设备时，文案是 `此连接应用适用于 Windows %s，请在 Windows 电脑上安装 Today 后使用`；
- **谁在跑**：同一个能力在两个平台上都装了，就由设备选择决定执行位置（会话里有"当前设备/其他设备"概念）。

---

## 4. 设备图（`GET /v1/devices`）

```jsonc
{ "id": "d_cloud", "name": "云电脑", "clientPlatform": "cloud",
  "clientType": "cloud-sandbox", "platform": null, "status": "active",
  "online": true, "iconName": "cloud", "object": "device",
  "guide": { "label": "试试看", "message": "请你使用对应的设备访问下载链接吧 https://todayai.cn/", "ref": "gref.v1…" } }

{ "id": "d_wJ2v…", "name": "Xiaomi 24069RA21C", "clientPlatform": "android",
  "clientType": "android-app", "platform": "android-16-arm64-v8a", "version": "1.28.0",
  "notificationEnabled": false, "status": "active",
  "lastSeenAt": "2026-12-13T05:15:40.120Z", "online": false, "iconName": "smartphone",
  "meta": { "name": "Android Phone",
            "description": "Android mobile surface for local apps, notifications, clipboard, contacts, location, photos, and device state." } }
```

界面上（`screens/11`）：

```
已连接的设备
  WIN-6B3V0MAB1BJ   在线
  云电脑            24 小时可用
  Xiaomi 24069RA21C 不可用
连接更多设备
  Looki / Plaud / Plaud（海外版）/ 心力球      ← 硬件伙伴
  连接你的 Mac / Windows 电脑 / Linux 电脑 / iPhone / 安卓手机 / 浏览器插件
  安装 Today 命令与技能                        ← 给其他 Agent 用
```

三个值得注意的点：

1. **云电脑是一等设备**（`clientType: "cloud-sandbox"`，`online: true`，24h 可用）——有一个"不依赖用户手机关机"的执行位。
2. **硬件伙伴也在设备图里**（Plaud 录音笔、Looki、心力球），它们不是"连接器"而是"设备"。
3. **CLI + 技能导出**给第三方 Agent：`today skill-doc export --stdout` 输出 SKILL.md，提示词直接写进 Claude Code 之类的 agent（`devices.cli.managePage.*`）。**Today 同时是"被别的 Agent 调用的一方"。**

另外编译产物里还有一层 `local_agent` 运行时模型（`/v1/devices/local-agents`，本账号 403）：`{lane, binding, phase, runtimeSessionId, lastHealthCheckAt, readyExpiresAt, reclaimableAt}` —— 设备上的执行槽位带**租约与回收**语义，不是"发个命令就完事"。

---

## 5. 技能（Skills）：路由是数据，不是代码

`GET /v1/skills` 返回 20 条（`evidence/skills.sample.json`）：

```jsonc
{ "object": "skill", "name": "taxi-booking",
  "description": "Use when the user wants to hail, book or price a taxi or ride (打车、叫车、约车、网约车) via Didi (滴滴出行) or CaoCao (曹操出行)… Excludes general navigation and the historical figure Cao Cao.",
  "iconName": "", "source": "builtin", "version": "1.0.0", "displaySourceName": "官方",
  "showHowItWorks": false, "canDelete": false, "canDisable": false,
  "providers": [ { "id": "didichuxing", "name": "…", "status": "requires_auth" } ],
  "enabled": true,
  "guide": { "label": "试试看", "message": "…", "ref": "gref.v1…" } }
```

- **description 就是路由器**：写清楚"什么时候该用我、什么时候不该用我"（连"曹操"这个人名歧义都写了 exclusions）。
- **providers 是依赖声明**：连接器没授权，技能显示 `未授权`，但仍可见可读。
- **source 分 builtin / community / user**，配合 `canDelete` / `canDisable`，用户可以关掉某个技能。
- 所以 **技能不是 TSX 包，是一段文本 + 一份依赖清单**——这是它能在 20 条技能里覆盖火车票、打车、表格、PPT、提醒的原因。

---

## 6. 自定义 MCP：把"接入方式"开放给用户

i18n 里这套文案写得很完整（`connectors.customMcp*`），可以当规格书读：

| 环节 | 证据 |
| --- | --- |
| 添加方式 | `Add via URL`（`https://example.com/mcp`）或 `Paste Config`（JSON），二选一 |
| 认证 | `No authentication` / `API key header` / `Bearer token` / `Custom headers`（键值对，要求 header 名唯一且非保留） |
| 校验 | `probe` 失败文案：`Couldn't reach this MCP server`；`This server has no usable tools, so it can't be added.` |
| 状态 | `Verifying` / `Setup incomplete` / `Expired` / `Reauthorize` |
| 风险知情 | 四段 + 勾选（"勾选只表示你了解风险，不授权任何操作"）：① 数据可能外泄 ② 恶意内容可误导 AI（prompt injection）③ 动作可能有真实后果（删除不可逆）④ 服务与信任（自定义 MCP 未经 Today 验证） |
| 删除 | "断开只停止未来的调用，不会撤销已发出的动作，也不删除对方已收到的数据" |

这是目前见过写得最诚实的 MCP 接入确认。**它把"风险"做成了产品环节，而不是免责声明。**

---

## 7. 两个把架构缝起来的细节

**① 连接态矩阵**（决定 UI 说什么）：

| 状态 | 文案 |
| --- | --- |
| `not_connected` | `Need Connect` / "+" |
| 已连但第三方缺权限 | `已连接，但第三方账号缺少所需权限，请前往第三方服务检查` |
| token 过期 | `Connection expired` / `Reauthorization required` |
| 设备离线 | `Connected · Device offline` / `Keep your device online to stay connected` |
| 需要另一台设备 | `%s requires another device` / `Open Today on %s, sign in, and connect this app on that device` |
| 本机不支持 | `Not supported on this device` |
| 目录加载失败 | `Some custom connections couldn't be loaded.`（部分失败不影响整页） |

**② `gref` 深引用**：每个连接器/技能/设备都带

```json
{ "guide": { "label": "试试看", "ref": "gref.v1.eyJpIjoi…IiwidiI6MSwiYyI6eyJzY29wZSI6ImNvbm5lY3RvciIsImNvbm5lY3RvcklkIjoid2Vjb20ifX0" } }
```

解出来是 `{ "i": "<uuid>", "v": 1, "c": { "scope": "connector", "connectorId": "wecom" } }`（scope 还有 `skill` / `device`，device 用 `devicePlatform`）。**设置页的每个实体都能一键变成对话里的一句话**，聊天里的卡片也能反过来定位到设置项。这是"设置"与"对话"之间的双向指针。

---

## 8. 对 Rein 的意义：把插件体系泛化成"连接器 + 设备 + 技能"

我们现在的 `crates/plugin-host` 是"插件注册表 + Host API 目录 + 能力授权表"，`plugins/*` 只有清单没有可加载包。Today 这套给了三条明确的路：

| Today | Rein 现状 | 建议 |
| --- | --- | --- |
| `connector` DTO（platforms / authMethod / connectionState / labels / guide） | 插件清单（能力、日程投影约定） | **给插件清单加四个字段**：`platforms`、`authMethod`、`connectionState`、`guide.gref`。这样插件既能声明"我能做什么"，也能声明"我怎么被连上、在哪台设备生效" |
| 6 种 authMethod，UI 按类型分派 | 只有"能力授权表" | 先实现两种：`none`（本地插件）+ `vault`（用户填 token，配 `savedPlaceholder`/`conflict`/`entitlement` 三态）；OAuth 留接口不实现 |
| 设备图 + 在线态 + 云执行位 | `crates/identity` 有设备注册表，但没有"能力在设备上执行"的语义 | 把设备注册表升格为**执行目标**：`capability → 可选设备列表 → 在线/离线/lastSeen`，工具调用先解析设备再执行 |
| 技能 = 文本路由 + provider 依赖 | 插件必须 TSX 包（还没落地） | **先做技能**：`plugins/ai-chat` 里加 `skills/*.md`（触发条件 + 依赖），AI 侧按 description 路由。零构建成本，能立刻验证"意图路由"这条路 |
| `gref` 深引用 | 无 | 协议里加一个不透明引用类型，让"日程/任务/插件/设备"都能在对话里被定位 |
| MCP 风险知情四段 + probe | 无 | 我们的本地工具接入照抄这四段文案结构与 probe 语义（无工具不可加、过期可重认证） |
| 工具审批三态（仅此一次/始终/拒绝）+ 过期 | `agent-core` 有 ApprovalToken | 交互层补三态与"状态拿不到"的兜底 |

**最小可验证一步**（和聊天那篇的建议可以并行）：

1. 把 `plugins/timetable` 的清单补上 `platforms:["windows","android"]`、`authMethod:"none"`、`connectionState`、`guide`；
2. 写一个 `skills/timetable.md`（"什么时候该查课表"），让 AI 侧按它路由；
3. 让工具调用返回 `{device, capability, result}`，UI 显示"在哪个设备上执行的"。

这三步不需要 OAuth、不需要 MCP、不需要 TSX 包，就能把"泛化"落地。

---

## 9. 没验证到的

- 自定义 MCP 添加弹窗没截到图（点"+"后设置面板卡住，我随后关掉了进程）；那一节全部依据 i18n 文案与 `/v1/mcp-servers` 的 DTO，属**文案级证据**，不是实测交互。
- `/v1/devices/local-agents` 返回 403（本账号无权），`lane/runtimeSession/readyExpiresAt` 这套运行时租约来自编译产物里的 zod 契约，没有实测。
- 51 个工具的具体清单没拿到（在 38 MB 的 `TodayWindowsPlatformHost.exe` 里，.NET 单文件，未逆向）。
- 单个连接器的详情页（"Skills using %s" 那段关系展示）没展开截图。
- 连接器目录里 `composio_managed` / `terra_managed` / `partner_delegated` 三种的运行时行为没验证，只有 `authMethod` 取值与数量。

## 10. 证据索引

- `screens/09-connectors-catalog.png` — 连接应用目录（精选，112 个里的中文市场部分）
- `screens/10-connectors-system.png` — 系统能力矩阵（Windows/Linux × 桌面/文稿/下载/本地文件/命令行/操作电脑）
- `screens/11-devices.png` — 设备图（PC 在线 / 云电脑 24h / 手机不可用 / 硬件伙伴 / 连接更多设备）
- `screens/12-skills.png` — 技能列表（自然语言路由 + 未授权标记）
- `evidence/connectors.stats.json` — 112 个连接器的 platforms / authMethod / labels 分布与系统连接器 id 全表
- `evidence/connectors.sample.json` — wecom / windows_shell / windows_desktop / kdocs(vault) / slack(composio) 五条原文
- `evidence/skills.sample.json` — 技能 DTO（含 providers 与 gref）
- `evidence/devices.sample.json` — 设备 DTO（云电脑 + 安卓手机）
- `evidence/mcp-servers.sample.json` — MCP 服务器列表（本账号为空）
