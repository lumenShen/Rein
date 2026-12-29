<div align="center">

<img src="assets/icon/rein-icon.svg" width="88" alt="Rein 应用图标">

# 🐎 Rein

**把生活的缰绳，交还给你自己**

*Your Agenda-Centric Personal Life OS · 以日程为时间主轴的跨平台个人生活管家*

![Self-Hosted & Local-First](https://img.shields.io/badge/Self--Hosted%20%26%20Local--First-22C55E?style=flat-square)
![Guarded AI](https://img.shields.io/badge/Guarded%20AI-3B82F6?style=flat-square)
![Rust Workspace](https://img.shields.io/badge/Rust-18%20Crates-F97316?style=flat-square)
![NSH Shell](https://img.shields.io/badge/NSH-0.9%20TSX-8B5CF6?style=flat-square)

<!-- ══════════ 🎬 TODO：录制 30 秒演示 GIF 后替换下图 ══════════ -->
<img src="https://placehold.co/800x450/0d1117/8b949e?text=Rein+v3+30s+Demo+GIF+%28Coming+Soon%29" width="800" alt="Rein 30 秒演示 GIF（占位）">

**📅 日程一轴串联全天　·　🤖 有审批边界的 AI 协同　·　💾 零遥测 · 数据 100% 自主**

**[🚀 快速开始](#-快速开始)** ｜ **[📚 文档索引](docs/README.md)** ｜ **[🔄 从 v2 迁移](docs/v2-to-v3-migration-guide.md)** ｜ **[🏗️ 架构文档](docs/architecture.md)** ｜ **[📋 发布就绪度（2026-12-12 快照）](docs/release-readiness.md)**

</div>

---

## 🤔 为什么是 Rein？

你的时间与生活数据，正被撕碎在十几个各自为政的 App 里：

- 💸 待办一个 App，🍅 番茄钟一个，🏋️ 力量训练一个，🏃 跑步又一个 —— **数据孤岛，永远拼不出完整的一天**
- 📶 装一个 App：注册 → 授权 → 上云 —— **你的生活，在给别人的服务器打工**
- 🤖 标榜智能的 AI 助手：要么读不到你的真实安排瞎编时间，要么黑盒乱改你的日历 —— **不敢放权，也不敢全信**

**Rein（v3 全新架构）的答案：日程时间主轴 + 模块化领域投影 + 有边界的 AI 协同 + 自托管数据主权。**

| | 😩 传统效率 / 生活 App | 🐎 Rein (v3) |
| --- | --- | --- |
| 💾 数据归属 | 厂商云端黑盒 | **本机 SQLite / 自托管服务，零遥测** |
| 📅 时间视角 | 各模块各自建表，互不相通 | **日程为主轴，课表/专注/训练/跑步统一投影** |
| 🤖 AI 行动边界 | 要么纯聊天，要么越权乱改 | **只读免打扰，写数据必弹审批卡，支持长记忆** |
| ✈️ 弱网与多端 | 断网残废，重连丢状态 | **本地乐观写入 + Outbox 队列，权威序号幂等对齐** |
| 📤 数据去留 | 进来容易，导出难 | **全量原始事件 `NDJSON` 一键导出，两段式彻底销户** |

> [!TIP]
> 🧩 **业务归模块，时间归日程。** 课表、专注、营养、健身、跑步各自维护专业数据，只向日程主轴输出干净的「时间投影」与详情插槽——在日程里就能一键打卡、记位置与个人批注，同时绝不污染模块的原始业务数据。

---

## ✨ 核心亮点

- 📅 **一条日程主轴，五种观察视角** —— 日 / 周 / 月 / 四象限 / 无限虚拟列表「浏览」自由切换；内置冲突检测与确定性自动排程建议，详情面板集成位置、重复规则、打卡进度条、附件与来源深链。
- 🤖 **能干活、懂分寸的 AI 管家** —— 接入任意 OpenAI 兼容模型（DeepSeek / OpenAI / 本地 vLLM），支持**无步数上限**的多步工具链、按「AI 连接器」导入/开关工具、每日夜间自动提炼（Reflect）与自定义 `skills/*.md`；**每次聊天都会完整注入用户画像、全部长期记忆与会话历史**；**凡涉及修改数据必弹审批卡**（同意这一次 / 以后都不用问 / 拒绝）。
- 🏋️ **硬核力量训练与肌群负荷** —— 沉浸训练页支持桌面/横屏左右分栏与手机单栏自适应，组间自动切换休息倒计时与下一组重量预判；内置 **1324 条动作库**（附 130+ 条口语别名，「部位 → 肌群」折叠树 + 视口智能播 GIF），提供日/周/月/年/总五维统计与肌群负荷评分。
- 🏃 **户外跑步与五档心率区间** —— 搭载经实测向量验证的 GPS 闸门、断档处理、自动暂停、配速分段与 ACSM 结算引擎；OpenFreeMap 矢量地图断网自动回退 Canvas 轨迹，支持五档心率区间记录与跨设备轨迹按需拉取。
- 🍅 **不漂移的时间锚点番茄钟** —— 同步的是「服务器时间锚点 + 语义命令」而非脆弱的每秒倒计时；长短休轮次自动推进，专注片段实时记账并投影回日程。
- ⚡ **Rust 全栈内核 + NSH 原生壳** —— 18 个职责严明的 Rust Crate（`unsafe_code = "forbid"`，CI 强校验分层依赖）搭配 NSH 0.9 TSX 跨端原生界面：Windows 安装包仅约 12 MB，Android 120Hz 列表滚动单帧约 8 ms。

---

## 🖼️ 眼见为实

<table>
  <tr>
    <td width="50%" align="center">
      <!-- 🎬 TODO：替换为「日程主轴 · 五维视角」实拍截图 -->
      <img src="https://placehold.co/640x400/0d1117/8b949e?text=Agenda+5+Views+%26+Detail+Slots" width="100%" alt="日程主轴与详情插槽截图（占位）">
      <br/><b>📅 日程主轴 · 五维视角</b><br/>
      <sub>日 / 周 / 月 / 四象限 / 无限浏览，课表、训练、待办一屏尽收</sub>
    </td>
    <td width="50%" align="center">
      <!-- 🎬 TODO：替换为「AI 助手 · 审批卡与长记忆」实拍截图 -->
      <img src="https://placehold.co/640x400/0d1117/8b949e?text=Guarded+AI+%26+Memory+Panel" width="100%" alt="AI 助手审批卡与记忆面板截图（占位）">
      <br/><b>🤖 AI 助手 · 审批卡与长记忆</b><br/>
      <sub>多步工具调用 + 写前确认卡片 + 每日夜间自动提炼记忆</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <!-- 🎬 TODO：替换为「沉浸训练 · 动作库与跑步」实拍截图 -->
      <img src="https://placehold.co/640x400/0d1117/8b949e?text=Workout+Immersive+%26+GPS+Running" width="100%" alt="沉浸训练与户外跑步截图（占位）">
      <br/><b>🏋️ 沉浸训练 · 户外跑步与心率</b><br/>
      <sub>1324 条动作库、横竖屏自适应状态板、GPS 配速分段与心率曲线</sub>
    </td>
    <td width="50%" align="center">
      <!-- 🎬 TODO：替换为「桌面三栏 / 移动悬浮自适应」实拍截图 -->
      <img src="https://placehold.co/640x400/0d1117/8b949e?text=Desktop+3-Pane+%26+Mobile+Adaptive" width="100%" alt="桌面三栏与移动端自适应截图（占位）">
      <br/><b>🍅 专注计时 · 跨端自适应壳层</b><br/>
      <sub>桌面三栏工作台与手机单列悬浮胶囊同一套 TSX 逻辑</sub>
    </td>
  </tr>
</table>

---

## 🚀 快速开始

> [!IMPORTANT]
> **当前阶段说明（不伪造完成度）**：本仓库处于 **v3 开发预览阶段（当前版本 `0.23.0`，演进见 [`CHANGELOG.md`](CHANGELOG.md)）**。
> - **L1 核心框架（18 Crates）**：1200+ 条 Rust 测试、136 条 Node 单测与分层门禁全绿，达到预发布标准。
> - **L2 服务端 / L3 客户端**：本机 SQLite 持久化、Windows 原生桌面壳（含 `Rein-setup.exe` 打包）、Android 15 模拟器签名 APK 及 AI 真模型全链路已跑通；但**尚未实现内置 TLS 与 PostgreSQL**，Android / 多平台**真机尚未全量验收**。2026-12-12 的发布就绪度评估存档见 [`docs/release-readiness.md`](docs/release-readiness.md)（历史快照），后续实测证据见 [`docs/verification/`](docs/verification/) 与 [`CHANGELOG.md`](CHANGELOG.md)。

### 方式一 · 本地源码运行（服务端 + 原生桌面壳 ✅）

环境要求：`Rust ≥ 1.85`（CI 固定 `1.96.0`）、`Node.js ≥ 22`、本地 `nsh ≥ 0.9` 工具链。

**1. 启动本机服务端（默认仅绑定回环 `127.0.0.1:8080`）**

```bash
# 快速体验（内存模式，重启清零）
cargo run -p rein-server

# 推荐：开启本地 SQLite 持久化（重启保留全部事件、日程与会话）
REIN_SERVER_STORE=sqlite:./app-data/rein.db cargo run -p rein-server
```

*(可选)* 接入你自己的大模型（未配置时自动退回确定性 `EchoModel`，离线也能跑通全链路）：

```bash
REIN_AI_BASE_URL=https://api.deepseek.com/v1 \
REIN_AI_API_KEY=sk-your-key \
REIN_AI_MODEL=deepseek-chat \
REIN_SERVER_STORE=sqlite:./app-data/rein.db \
cargo run -p rein-server
```

**2. 启动 NSH 原生客户端**

```bash
# （可选）首次同步动作库演示动画（约 131 MB，落在 gitignore 目录）
node scripts/sync-exercise-media.mjs --all

cd apps/nsh-shell
nsh check          # TypeScript 类型检查
nsh run App.tsx    # 启动原生窗口（默认 1280×820，缩窄至 ≤820 自动切换移动布局）
```

> ⌨️ **桌面快捷键**：`Ctrl/⌘ + 1..5` 切换主视图　｜　`Ctrl/⌘ + B` 折叠侧栏　｜　`Esc` 依次收起浮层与搜索面板。

<details>
<summary><b>📦 方式二 · 构建独立安装包（Windows / Android APK）</b></summary>

- **Windows 桌面安装包**（需安装 Inno Setup 6）：
  ```bash
  cd apps/nsh-shell
  nsh package --target windows
  # 产物位于 apps/nsh-shell/.nsh/out/Rein-setup.exe（约 12.3 MB）与 Rein.zip
  ```
- **Android 签名安装包**（包名 `com.gozaoo.rein.v3`，已在 Android 15 x86_64 模拟器验证系统栏与软键盘让位）：
  ```bash
  node scripts/build-android-apk.mjs
  ```
  前置条件、签名材料与安装验证步骤见 [`docs/android-build.md`](docs/android-build.md)；验证详情与已知边界见 [`docs/verification/2026-12-12-android-apk-and-system-bars.md`](docs/verification/2026-12-12-android-apk-and-system-bars.md)。

</details>

<details>
<summary><b>🔄 方式三 · 从旧版 Rein (v2 Tauri) 无损迁移数据</b></summary>

旧版 `rein.db` 里的待办（含备注与三态进度）、教务课表（自动按学期周次展开并写入教室 `location`）、饮食记录、训练容量汇总与 AI 聊天记录（含 Base64 图片解码导出）均可一键迁入 v3，且**幂等防重**：

```bash
# 1) 先试跑（只读分析，不写任何数据，核对条数与时区）
cargo run -p rein-v2-import --bin v2-migrate -- \
  --v2 "/path/to/v2/rein.db" \
  --v3 "./app-data/rein.db" \
  --account "acc_0190f0e0-0000-7000-8000-000000000001" \
  --dry-run

# 2) 核对无误后正式导入（默认按 UTC+8 / 480 分钟换算）
cargo run -p rein-v2-import --bin v2-migrate -- \
  --v2 "/path/to/v2/rein.db" \
  --v3 "./app-data/rein.db" \
  --account "acc_0190f0e0-0000-7000-8000-000000000001" \
  --offset-minutes 480 \
  --attachments-dir "./app-data/v2-attachments"
```

完整迁移手册见 [`docs/v2-to-v3-migration-guide.md`](docs/v2-to-v3-migration-guide.md)。

</details>

<details>
<summary><b>🔌 方式四 · 60 秒协议握手联调（HTTP / WebSocket）</b></summary>

`rein-server` 启动后，可直接探测健康状态、协议自述与 WebSocket 帧握手：

```bash
# 存活与存储就绪探测
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/readyz

# 查看协议版本、支持帧、23 个标准错误码与当前认证/模型状态
curl http://127.0.0.1:8080/v1/protocol

# 用 Node 22+ 内置 WebSocket 测试 hello -> welcome 握手
node -e "const ws=new WebSocket('ws://127.0.0.1:8080/v1/ws');ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'hello',device_id:'dev_0190f0e0-0000-7000-8000-000000000002',client_version:'0.1.0',protocol_version:1,requested_account_id:'acc_0190f0e0-0000-7000-8000-000000000001',known_capability_version:0}));ws.onmessage=e=>{console.log(e.data);ws.close()}"
```

> **安全提示**：默认 `REIN_AUTH_MODE=insecure-dev` 仅供本机回环联调（尝试绑定非回环地址会被服务端直接拒绝启动）。生产模式（`REIN_ENV=production`）强制要求 `REIN_AUTH_MODE=ticket`、64 位十六进制密钥、`REIN_TLS_MODE=terminated-by-proxy` 与 `sqlite:` 持久化存储，缺一即拒绝启动。详见 [`docs/deployment.md`](docs/deployment.md)。

</details>

---

## 🧩 模块化扩展：把你的工作流「插」进 Rein

Rein 拒绝做成臃肿的单体巨石，而是通过清晰的契约把**模型、技能、业务插件与原生硬件扩展**彻底解耦：

```text
Rein_v3/
├── skills/*.md                    # 📝 ① AI 技能文件：纯 Markdown 定制领域工作流（如周报规范、复盘模板）
├── crates/model-openai/           # 🧠 ② 模型接入层：标准 OpenAI Chat/Tools 协议，任意供应商即插即用
├── plugins/                       # 🧩 ③ 领域插件清单与边界（installed / enabled / entitled / supported 四态）
│   ├── focus/                     #      专注排程与番茄记账
│   ├── timetable/                 #      课程表与日程时间投影
│   ├── nutrition/                 #      饮食记录与营养边界
│   ├── fitness/                   #      力量训练、动作库与负荷统计
│   └── ai-chat/                   #      AI 会话与消息/运行双流消费
└── apps/nsh-shell/ext/            # 📡 ④ 原生硬件扩展（nshm）
    ├── rein-run/                  #      Windows Geolocator / Android LocationManager 定位与轨迹落盘
    └── rein-ble/                  #      BLE GATT 0x2A37 心率带扫描、解析与样本 CSV 落盘
```

**🚪 三条零门槛扩展路线：**

- **不写代码，调教专属 AI 技能** —— 在配置目录的 `skills/` 下放一份 `.md`（例如规定周报三段式、禁止客套反问），每次对话自动注入系统上下文，AI 严格照章办事。
- **接入你偏好的本地或云端模型** —— 只要兼容 OpenAI `/chat/completions`（含 `tools` 调用），改两行环境变量即可切换至本地 Ollama / vLLM 或任意云端 API。
- **按插槽契约接入新领域模块** —— 遵循 [`docs/design/agenda-item-slots.md`](docs/design/agenda-item-slots.md) 的三种同步归属模式（`local_only` / `shared` / `plugin_projected`）与 `rein-plugin-host` 的 Ed25519 签名校验，向日程主轴投射卡片而不耦合主壳。

---

## 🏗️ 技术架构

<details>
<summary><b>给极客的展开阅读：分层架构与 18 Crate 全景 ▸</b></summary>

```text
┌──────────────────────────────────────────────────────────────┐
│  客户端壳层 · apps/nsh-shell (NSH 0.9 TSX) + ext/* 原生扩展   │  桌面三栏 · 移动自适应 · 120Hz 虚拟列表
├──────────────────────────────────────────────────────────────┤
│  客户端内核 · client-core / client-sync / plugin-host        │  乐观写入 · Outbox · 七态重连 · Ed25519 验签
├──────────────────────────────────────────────────────────────┤
│  共享契约层 · domain ← protocol (零 I/O · 零平台依赖)         │  UUIDv7 · 日程投影 · 6+9 帧 · 23 错误码
├──────────────────────────────────────────────────────────────┤
│  服务端内核 · server-core / server-sync / agent-core / ...   │  幂等定序 · 有界邮箱扇出 · AI 工具轮与审批台
├──────────────────────────────────────────────────────────────┤
│  持久化与模型 · storage-sqlite / server-store / model-openai │  单事务投影 · SQLite 迁移 · OpenAI 兼容网关
└──────────────────────────────────────────────────────────────┘
```

### 核心工程铁律（由 CI `scripts/check-layering.mjs` 强制守护）

1. **纯净领域内核**：`rein-domain` 与 `rein-protocol` 严禁依赖任何 UI、网络、数据库或平台包（`tokio` / `axum` / `rusqlite` / `windows` / `android` / `nsh` 一律禁止），且工作区全局 `unsafe_code = "forbid"`。
2. **四类数据分治**：状态文档（`doc_id + revision`，如番茄钟）、追加事件（`stream_id + seq`，如日程与消息）、流式运行（`run_id + delta/snapshot`，如 AI 回复）、临时状态绝不混用同一套同步语义。
3. **写路径不可逆序**：领域校验 → 本地乐观写入 + `Outbox` 入队（同一 SQLite 事务）→ 服务端 `CommandPolicy` 校验、幂等判定与按流分配 `seq` → `ACK` 内嵌权威事件回写（`Rejected` 先回滚乐观投影）并按账号+频道扇出。
4. **隐私与数据主权内建**：`GET /v1/export` 逐页导出原始事件流 `NDJSON`；`DELETE /v1/account?confirm=<account_id>` 单事务清空十张业务与投影表（保留设备身份以便重新配对），详见 [`docs/privacy.md`](docs/privacy.md)。

### 仓库目录地图

```text
Rein_v3/
├── apps/
│   ├── nsh-shell/              # NSH 0.9 TSX 跨平台主壳（日程/AI/专注/健身/跑步/插件/设置）
│   ├── android-host/           # Android 原生宿主与悬浮窗设计文档（APK 打包走 scripts/build-android-apk.mjs）
│   └── server/                 # rein-server：HTTP + WebSocket 网关、票据鉴权、限流、AI Run 与审计
├── crates/
│   ├── domain/                 # 纯领域模型：带前缀 UUIDv7、日程插槽与重复投影、任务排程、番茄钟、心率与跑步摘要
│   ├── protocol/               # 共享协议：客户端 6 帧、服务端 9 帧、EventEnvelope、版本与错误码契约
│   ├── storage/                # 存储抽象：10 个同步 Repository trait 与只向前迁移校验（不绑引擎）
│   ├── storage-sqlite/         # 客户端 SQLite 实现：乐观写入 + Outbox 原子事务、事件级幂等投影
│   ├── client-core/            # 客户端应用服务：Agenda / Timer / Conversation / RunTracker 续接与回滚
│   ├── client-sync/            # 连接状态机、指数退避抖动与多流 cursor 恢复帧
│   ├── plugin-host/            # 插件四态注册表、Host API 配额、账号级授权表、SHA-256 与 Ed25519 签名验证
│   ├── agent-core/             # AI Run 状态机、工具注册表、一次性/常驻审批令牌、长记忆索引
│   ├── model-openai/           # OpenAI 兼容模型客户端（支持推理模型 reasoning_content 与标准 tool_calls）
│   ├── server-core/            # 服务端命令提交：幂等哈希、revision 校验、CommandPolicy、按流定序
│   ├── server-sync/            # 内存后端、分页补发与保留窗口、BoundedMailbox 背压、Hub 同账号扇出
│   ├── server-store/           # 服务端 SQLite 持久化引擎、流折叠投影表、全量导出与单事务账号删除
│   ├── identity/               # 设备注册表、SessionTicket 签发验签、能力协商与 DeviceSnapshot 持久化
│   ├── training-score/         # 纯函数训练负荷与肌群激活评估、重量推荐、跑步有氧等效折算
│   ├── run-engine/             # 纯函数跑步引擎：GPS 闸门、自动暂停、配速分段、爬升与 ACSM 结算
│   ├── v2-import/              # 离线迁移工具（v2-migrate）：只读解析旧版 Rein v2 数据库并幂等导入 v3
│   └── windows-integration/    # Windows 窗口放置模型、离屏显示器回收与设备能力目录骨架
├── plugins/                    # 5 个内置领域插件的 manifest.json 与数据边界规范
├── protocol/                   # 跨语言 JSON fixtures 黄金样本与 JSON Schema
├── web/storage-indexeddb/      # Web 端 IndexedDB 对象仓库草案
├── scripts/                    # 分层门禁、APK 构建、图标管线、备份恢复、动作库媒体同步与 GIF 帧率修正
└── docs/                       # 文档总索引 docs/README.md：架构、ADR、协议规范、UI 设计稿、构建/运维、迁移与验证记录（含 archive 归档）
```

</details>

<details>
<summary><b>📊 工程透明度：各模块已实现 / 未实现诚实清单 ▸</b></summary>

> 仓库准则：**未运行的测试、未做的真机验证、未实现的功能一律标明「未验证 / 未实现」**。

| 模块 | 已实现（有代码与测试证据） | 未实现 / 已知边界 |
| --- | --- | --- |
| `rein-domain` / `rein-run-engine` / `rein-training-score` | 带前缀 UUIDv7、日程插槽/打卡/附件/重复规则、冲突检测与自动排程建议、任务投影、番茄钟六种语义命令、心率五档区间统计、GPS 跑步分段/ACSM 结算、肌群负荷评分 | 完整 IANA 夏令时与单次重复实例例外；跨账号共享日历冲突语义 |
| `rein-protocol` | 客户端 6 帧 + 服务端 9 帧、12 种已知 `EventKind`、23 个错误码、42 条协议 fixtures 与 JSON Schema | 按 `kind` 细分的外部 JSON Schema 与跨语言代码生成 |
| `rein-storage` / `rein-storage-sqlite` / `rein-server-store` | 客户端与服务端 SQLite 迁移、本地乐观写 + Outbox 原子事务、服务端流投影水位表（读写 O(1)/O(N)）、`NDJSON` 导出、单事务销户、`rein-backup` / `rein-restore` 一致性备份脚本 | SQLCipher 本地加密；PostgreSQL 后端与跨步骤 `UnitOfWork` 原子提交 |
| `rein-client-core` / `rein-client-sync` | 日程 / 番茄钟 / 会话乐观写入与 `Rejected` 安全回滚、`RunTracker` 中途续接、七态重连状态机与退避计算 | 客户端真实 WebSocket 长连接收发循环与 Outbox 自动后台重发调度 |
| `rein-agent-core` / `rein-model-openai` | `OpenAiModel` 真模型调用、最多 3 轮标准 `tool_calls`（`time.now` / `notes.save` / `agenda.list_day` / `agenda.add_item`）、审批台（单次令牌 + 跨重启常驻放行）、中文二元组记忆检索、夜间每日 Reflect、`skills/*.md` 注入 | 模型 HTTP 流式 SSE 首字输出（当前为整段返回后切块扇出）；记忆自动语义去重；日程修改/删除工具 |
| `rein-plugin-host` / `plugins/*` | 插件四态注册表、Host API 限额、账号隔离授权表、插件包路径安全校验与 **Ed25519 公钥签名验证** | 签名撤销列表（CRL）；OS 级进程沙箱；可动态加载的独立 `.nshpkg` 插件 UI 包 |
| `apps/server` / `rein-identity` | HTTP + WS 网关、`production` 启动强门禁、`ticket` 握手鉴权、设备快照原子落盘与撤销 API、按账号令牌桶限流、`/metrics` Prometheus 指标、`/readyz` 探针、跑步轨迹同步端点 | 内置 TLS（生产需前置反向代理终止 TLS）；Ed25519 非对称会话票据与密钥轮换；跨实例横向扇出 |
| `apps/nsh-shell` / `ext/*` | 日程五视角与 CRUD、AI 页（模型徽章/记忆面板/审批卡）、番茄钟、健身沉浸页与五维统计、1324 条动作库（含口语别名）、户外跑步页（原生定位 + 地图/Canvas 双模）、数据导出与销户；Windows 安装包与 Android 模拟器 APK | Android / macOS / Linux **真机**全量手势与挖孔屏验收；`ext/rein-ble` 蓝牙导出面待工具链升级至 rustc 1.97 启用；Windows 代码签名证书与自动更新 |

### 本地门禁命令（提 PR 前必跑）

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
node scripts/check-layering.mjs
node scripts/check-modularity.mjs
node --test apps/nsh-shell/tests/*.mjs
```

</details>

<details>
<summary><b>📚 文档导航索引 ▸</b></summary>

| 类别 | 文档路径 | 说明 |
| --- | --- | --- |
| **总览与索引** | [`docs/README.md`](docs/README.md) | **文档总索引**：目录约定、全量文档一览、阅读路径与维护规则 |
| | [`docs/architecture.md`](docs/architecture.md) | 六层边界、四类数据、写路径时序、每流 `seq/cursor`、事务规则与同步状态机 |
| | [`docs/modularization.md`](docs/modularization.md) | 核心大文件拆解原则与模块职责地图 |
| | [`docs/adr/README.md`](docs/adr/README.md) | 架构决策记录索引（规范决策 ADR-001..011 + 工程 ADR 0001–0004） |
| | [`docs/protocol/README.md`](docs/protocol/README.md) | WebSocket/HTTP 帧结构、`EventEnvelope`、错误码与版本兼容约定 |
| **状态与路线** | [`docs/release-readiness.md`](docs/release-readiness.md) | 发布就绪度评估（**2026-12-12 历史快照**；当前状态见 README / CHANGELOG / verification） |
| | [`docs/roadmap.md`](docs/roadmap.md) | M0–M5 里程碑目标与通过条件（**2026-12-09 历史快照**） |
| | [`CHANGELOG.md`](CHANGELOG.md) | 版本演进与问题修复记录（当前进度以本文件为准） |
| **设计与体验** | [`docs/design/shell-ui-spec.md`](docs/design/shell-ui-spec.md) | 桌面三栏与移动悬浮壳层 UI 规范、Tab Bar 收纳与度量 |
| | [`docs/design/agenda-item-slots.md`](docs/design/agenda-item-slots.md) | 日程详情插槽、三种同步归属模式与插件接入清单 |
| | [`docs/design/workout-immersive.md`](docs/design/workout-immersive.md) | 力量训练沉浸页横竖屏版式与交互设计 |
| | [`docs/design/run.md`](docs/design/run.md) / [`heart-rate.md`](docs/design/heart-rate.md) | 户外跑步引擎、地图兜底与蓝牙心率区间方案 |
| **运维与迁移** | [`docs/v2-to-v3-migration-guide.md`](docs/v2-to-v3-migration-guide.md) | 从旧版 Rein v2 迁移到 v3 的完整操作手册 |
| | [`docs/android-build.md`](docs/android-build.md) | Android APK 前置条件、签名材料、构建与安装验证 |
| | [`docs/deployment.md`](docs/deployment.md) / [`backup-restore.md`](docs/backup-restore.md) | 生产环境变量门槛、TLS 前置代理、Prometheus 指标与一致性备份恢复 |
| | [`docs/privacy.md`](docs/privacy.md) / [`performance.md`](docs/performance.md) | 数据存放位置、零遥测边界、导出/销户说明与 120Hz 性能优化实测 |
| **实证记录** | [`docs/verification/2026-12-13-ai-system-final.md`](docs/verification/2026-12-13-ai-system-final.md) | AI 真模型、工具调用、审批卡、长记忆与每日 Reflect 端到端验收记录 |
| | [`docs/verification/2026-12-12-android-apk-and-system-bars.md`](docs/verification/2026-12-12-android-apk-and-system-bars.md) | Android 15 签名 APK 构建、安装与系统栏/软键盘让位实测记录 |
| | [`docs/archive/README.md`](docs/archive/README.md) | 归档的历史交接与快照（不再更新正文） |

</details>

---

## 🤝 贡献与支持

- 🐛 **反馈问题与建议**：提交 Issue 时请附上复现步骤、平台环境与相关日志摘要
- 🔀 **提交 Pull Request**：新功能、文档完善、AI 技能模板与插件设计均欢迎；提交前请确保上方 **5 条本地门禁命令**全绿
- ⭐ **点亮 Star**：让更多人的时间与生活数据回到自己手里

> 本仓库深度践行 **AI 结对工程（Vibe Coding with Guardrails）**——别怕 Rust 门槛高，18 个模块化 Crate、严密的类型系统、1200+ 条自动化测试与 `check-layering` 分层门禁会替你稳稳兜底。带上你的 AI，一起来！

### ☕ 请开发者喝杯咖啡

如果 Rein 帮到了你，欢迎扫码请开发者喝杯咖啡 —— 你的支持，是这个项目继续奔跑的缰绳。

<div align="center">

<img src="assets/reward-qr.webp" width="240" alt="gozaoo 的赞赏码">

---

**Rein · 缰绳在手，生活自主** 🐎

Made with 🧠 & ❤️ · Built with Rust & NSH

</div>
