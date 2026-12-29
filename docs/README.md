# Rein v3 文档索引

> 最近整理：2026-12-28。新增、移动或归档文档时，请同步更新本页与 [`README.md`](../README.md) 的文档导航。

本目录保存 Rein v3 的架构、设计、决策、操作手册与验证记录。**代码与测试是行为真相，本目录是解释与证据**；文档中的状态描述如果与代码冲突，以代码、[`CHANGELOG.md`](../CHANGELOG.md) 与 [`verification/`](./verification/) 为准。

## 1. 先看哪几篇

| 你想做什么 | 推荐阅读顺序 |
| --- | --- |
| 第一次了解仓库 | [`../README.md`](../README.md) → [`architecture.md`](./architecture.md) → [`design/shell-ui-spec.md`](./design/shell-ui-spec.md) → [`verification/`](./verification/) 里最近的记录 |
| 改 Rust 核心 / 同步 / 存储 | [`architecture.md`](./architecture.md) → [`adr/0001-workspace-layering.md`](./adr/0001-workspace-layering.md) → [`protocol/README.md`](./protocol/README.md) → [`modularization.md`](./modularization.md) |
| 改 NSH 壳 / UI / 动效 | [`design/shell-ui-spec.md`](./design/shell-ui-spec.md) → [`design/motion.md`](./design/motion.md) → [`design/apple-hig-liquid-glass-review.md`](./design/apple-hig-liquid-glass-review.md) → [`modularization.md`](./modularization.md) |
| 改日程 | [`design/agenda-item-slots.md`](./design/agenda-item-slots.md) → [`design/agenda-page-architecture.md`](./design/agenda-page-architecture.md)（架构与 D1–D13 决策记录） |
| 改 AI / 连接器 / 记忆 | [`design/ai-loop-and-connectors.md`](./design/ai-loop-and-connectors.md) → [`design/ai-assistant-integration-plan.md`](./design/ai-assistant-integration-plan.md) → [`design/ai-assistant-rollout.md`](./design/ai-assistant-rollout.md) |
| 改训练 / 跑步 / 心率 | [`design/workout-immersive.md`](./design/workout-immersive.md)、[`design/training-advice.md`](./design/training-advice.md)、[`design/run.md`](./design/run.md)、[`design/heart-rate.md`](./design/heart-rate.md)、[ADR 0003](./adr/0003-heart-rate-ble.md)、[ADR 0004](./adr/0004-run-and-close-guard.md) |
| 改番茄钟 / 专注 | [`design/pomodoro-redesign.md`](./design/pomodoro-redesign.md) → [`design/focus-port.md`](./design/focus-port.md) → [ADR 0002](./adr/0002-focus-plan-and-count-up.md) |
| 加模型服务商 | [`design/model-provider-onboarding.md`](./design/model-provider-onboarding.md) |
| 部署 / 备份 / 隐私 | [`deployment.md`](./deployment.md) → [`backup-restore.md`](./backup-restore.md) → [`privacy.md`](./privacy.md) → [`performance.md`](./performance.md) |
| 构建 Android / Windows 包 | [`android-build.md`](./android-build.md) → [`../README.md`](../README.md)「方式二」 |
| 从 v2 迁移 | [`v2-to-v3-migration-guide.md`](./v2-to-v3-migration-guide.md) → [`v2-migration-analysis.md`](./v2-migration-analysis.md) |
| 查历史决策 / 旧交接 | [`adr/README.md`](./adr/README.md) → [`archive/README.md`](./archive/README.md) → [`verification/m0-checklist.md`](./verification/m0-checklist.md) |

## 2. 目录结构

```text
docs/
├── README.md                 # 本索引
├── architecture.md           # 当前架构：分层、数据、写路径、同步
├── modularization.md         # 模块化原则、拆解记录与门禁
├── performance.md            # 性能基线与优化实测
├── privacy.md                # 隐私与数据处理说明
├── deployment.md             # 服务端部署与生产门槛
├── backup-restore.md         # 备份与恢复
├── android-build.md          # Android APK 签名、构建与安装验证
├── roadmap.md                # 历史快照：M0–M5 里程碑定义（2026-12-09）
├── release-readiness.md      # 历史快照：发布就绪度评估（2026-12-12）
├── Rein_v2_重构实施Prompt与技术规范.md  # 重构规范与架构约束（规范基线）
├── v2-migration-analysis.md  # v2 → v3 迁移分析
├── v2-to-v3-migration-guide.md # 迁移操作手册
├── trainnote-analysis.md     # 训记（TrainNote）分析与引入方案
├── trainnote-ux-audit.md     # 训记（TrainNote）UX 拆解
├── adr/                      # 架构决策记录（索引 + 工程 ADR 0001–0004）
├── protocol/                 # 协议 v1 说明
├── design/                   # 设计稿、规格、实施清单与落地记录（持续更新）
├── verification/             # 带日期的验证/审计记录与模板
├── competitor/               # Today AI 竞品拆解（正文 + evidence/ + screens/）
└── archive/                  # 已归档的历史交接与快照（只读）
```

> `design/*.sketch`（Apple iOS / macOS 27 UI Kit）是本地设计源文件，体积约 300 MB 且属第三方资产，已被 `.gitignore` 排除，不入库。

## 3. 状态约定

| 标记 | 含义 |
| --- | --- |
| **现行 / 规范** | 描述当前代码或长期约束，随代码同步维护 |
| **设计 / 计划** | 规格、提案或实施清单；是否落地看正文状态段与进度表 |
| **实证记录** | `verification/` 下带日期的记录，写下时的事实；**已写下的记录不随实现变化而改写** |
| **历史快照** | 只代表标注日期的状态，不再更新；当前状态查 README / CHANGELOG / 后续 verification |
| **归档** | 已被替代的文档，移到 `archive/` 并保留只读 |

## 4. 总览与规范

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [`architecture.md`](./architecture.md) | 六层依赖边界、四类数据、写路径时序、每流 `seq/cursor`、事务与同步状态机 | 现行 |
| [`modularization.md`](./modularization.md) | 「上帝文件」拆解原则、模块职责地图与 `check-modularity` 门禁 | 现行（持续补充） |
| [`performance.md`](./performance.md) | 可复现性能基线、120Hz 与玻璃材质/渲染优化记录 | 现行 |
| [`privacy.md`](./privacy.md) | 数据存放位置、零遥测边界、导出与销户说明 | 现行 |
| [`deployment.md`](./deployment.md) | 服务端环境变量、生产强门禁、TLS 前置代理、指标与探针 | 现行 |
| [`backup-restore.md`](./backup-restore.md) | SQLite `.backup` 一致性备份、校验与恢复流程 | 现行 |
| [`android-build.md`](./android-build.md) | Android 签名材料、`build-android-apk.mjs` 用法、安装验证与已知边界 | 现行 |
| [`protocol/README.md`](./protocol/README.md) | 协议 v1：帧结构、`EventEnvelope`、错误码与版本兼容 | 现行 |
| [`Rein_v2_重构实施Prompt与技术规范.md`](./Rein_v2_重构实施Prompt与技术规范.md) | 重构规范、架构约束与验收口径的源头文档 | 规范基线（2026-12-03） |
| [`roadmap.md`](./roadmap.md) | M0–M5 里程碑目标与通过条件 | **历史快照（2026-12-09）** |
| [`release-readiness.md`](./release-readiness.md) | L1 / L2 / L3 发布门槛与当时证据/阻塞 | **历史快照（2026-12-12）** |

## 5. 架构决策记录（ADR）

索引与两套编号说明见 [`adr/README.md`](./adr/README.md)。

| 文档 | 决策 | 状态 |
| --- | --- | --- |
| [`adr/0001-workspace-layering.md`](./adr/0001-workspace-layering.md) | 单仓库 Cargo workspace、六层依赖边界、同步存储 trait、每流 seq/cursor | 已接受 |
| [`adr/0002-focus-plan-and-count-up.md`](./adr/0002-focus-plan-and-count-up.md) | 番茄钟文档扩展：正计时、计划执行与累计暂停 | 已接受（2026-12-13） |
| [`adr/0003-heart-rate-ble.md`](./adr/0003-heart-rate-ble.md) | 心率指标接入（蓝牙心率带，桌面 + 手机） | 提议（已实现壳侧与原生核心，真机未验证） |
| [`adr/0004-run-and-close-guard.md`](./adr/0004-run-and-close-guard.md) | 跑步系统与关闭守卫 | 已接受（2026-12-13） |

## 6. 设计文档（`design/`）

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [`agenda-item-slots.md`](./design/agenda-item-slots.md) | 日程详情插槽、三种同步归属模式、来源双向绑定与插件接入清单 | 已落地（2026-12-13） |
| [`agenda-page-architecture.md`](./design/agenda-page-architecture.md) | 日程页底层架构、五种视角模型与 D1–D13 决策记录 | 设计提案 + 2026-12-09 首轮显示层落地（顶部有历史状态提示） |
| [`ai-assistant-integration-plan.md`](./design/ai-assistant-integration-plan.md) | AI 助手接入方案（消息 / 连接器 / 记忆）与决议记录 | 提案 v2（2026-12-13 评审后） |
| [`ai-assistant-rollout.md`](./design/ai-assistant-rollout.md) | AI 助手施工顺序、切片文件清单与验收进度表 | 实施清单（进度滚动更新） |
| [`ai-loop-and-connectors.md`](./design/ai-loop-and-connectors.md) | 模型循环、用户上下文、用户画像与 AI 连接器导入/开关 | 落地记录（2026-12-15） |
| [`apple-hig-liquid-glass-review.md`](./design/apple-hig-liquid-glass-review.md) | Apple HIG / Liquid Glass 审查、落地项与 Kimi 材质统一 | 审查 + 落地记录（2026-12-16） |
| [`focus-port.md`](./design/focus-port.md) | v2 专注/番茄钟到 v3 的能力映射与刻意未搬项 | 落地说明 |
| [`heart-rate.md`](./design/heart-rate.md) | 心率领域、存储、桥接契约、启用与验证指南 | 实现与接线指南 |
| [`model-provider-onboarding.md`](./design/model-provider-onboarding.md) | 模型服务商接入的三条 UI 准则与表单/校验契约 | 设计规范 |
| [`motion.md`](./design/motion.md) | 浮层唤出/收回、控件级动画与共享容器托举（Container Transform） | 已落地（持续补充） |
| [`nutrition-system-plan.md`](./design/nutrition-system-plan.md) | 营养插件「记·排·买·做·看」规划与交互原型 | 方案 + 原型已交付，实现未开始 |
| [`pomodoro-redesign.md`](./design/pomodoro-redesign.md) | 番茄钟页面重排、节律轨、确认/撤销边界与提示音 | 已落地生产 UI v1（2026-12-19） |
| [`run-pro-capabilities-plan.md`](./design/run-pro-capabilities-plan.md) | 跑步专业能力计划：后台可靠、高精度传感器与训练工具 | 计划书（2026-12-16） |
| [`run.md`](./design/run.md) | 跑步系统分层、文件与契约索引、地图与轨迹同步 | 设计 / 索引（P0–P2a 已落地） |
| [`shell-ui-spec.md`](./design/shell-ui-spec.md) | NSH 壳桌面三栏 / 移动悬浮规范、Tab Bar 收纳、PageShell 与度量 | 设计规范（原型基线 + 随实现同步） |
| [`training-advice.md`](./design/training-advice.md) | 重量口径（`load_basis`）、容量计算与四层重量推荐 | 实现说明 |
| [`workout-immersive.md`](./design/workout-immersive.md) | 运动沉浸页横竖屏版式、动作库媒体与交互规格 | 壳内已实现 |

## 7. 验证与审计记录（`verification/`）

规则：**未验证 = 未完成**。新记录按 [`verification/TEMPLATE.md`](./verification/TEMPLATE.md) 写，文件名 `YYYY-MM-DD-<主题>.md`，失败与阻塞也要保留。

| 文档 | 内容 |
| --- | --- |
| [`2026-12-09-framework-systems.md`](./verification/2026-12-09-framework-systems.md) | 框架层自动化测试验证（限自动化范围） |
| [`2026-12-09-framework-fixes.md`](./verification/2026-12-09-framework-fixes.md) | 框架层缺陷修复与回归测试 |
| [`2026-12-09-wiring.md`](./verification/2026-12-09-wiring.md) | 接线轮验证（自动化测试范围内） |
| [`2026-12-09-conversation.md`](./verification/2026-12-09-conversation.md) | 业务面接线验证（自动化测试范围内） |
| [`2026-12-10-http-and-nsh-network.md`](./verification/2026-12-10-http-and-nsh-network.md) | HTTP 消息端点与 NSH 网络栈 |
| [`2026-12-11-ui-audit.md`](./verification/2026-12-11-ui-audit.md) | 前端页面审计 |
| [`2026-12-12-android-apk-and-system-bars.md`](./verification/2026-12-12-android-apk-and-system-bars.md) | `M0-ANDROID-001`：APK 构建签名、模拟器通过、真机部分验证与系统栏安全区 |
| [`2026-12-13-ai-real-model.md`](./verification/2026-12-13-ai-real-model.md) | 接真模型（OpenAI 兼容）+ 账号级放行 |
| [`2026-12-13-ai-run-ws-and-cancel.md`](./verification/2026-12-13-ai-run-ws-and-cancel.md) | AI 回复不再 18 秒截断 + 停止按钮接真 |
| [`2026-12-13-ai-system-final.md`](./verification/2026-12-13-ai-system-final.md) | AI 系统端到端验收收尾（工具、审批、记忆、每日 Reflect） |
| [`2026-12-13-hands-on-feel.md`](./verification/2026-12-13-hands-on-feel.md) | 真机手感测试 |
| [`2026-12-15-ai-loop-profile-connectors.md`](./verification/2026-12-15-ai-loop-profile-connectors.md) | AI 模型循环 / 用户画像 / 连接器端到端验证 |
| [`2026-12-19-modularization-baseline.md`](./verification/2026-12-19-modularization-baseline.md) | 模块化门禁与改造前基线读数 |
| [`2026-12-20-base-pickers.md`](./verification/2026-12-20-base-pickers.md) | `UI-PICKER-001`：滚轮 / 日历基础选择器落地记录 |
| [`m0-checklist.md`](./verification/m0-checklist.md) | M0 通过条件清单（**2026-12-09 历史基线**） |
| [`TEMPLATE.md`](./verification/TEMPLATE.md) | 验证记录模板 |

## 8. 研究、迁移与参考

| 文档 | 内容 |
| --- | --- |
| [`competitor/today-ai-chat-teardown.md`](./competitor/today-ai-chat-teardown.md) | Today AI 聊天页拆解（消息模型、组件、流式时序；2026-12-13） |
| [`competitor/today-ai-connector-architecture.md`](./competitor/today-ai-connector-architecture.md) | Today AI 连接器与设备/技能架构拆解 |
| [`competitor/today-ai-memory-teardown.md`](./competitor/today-ai-memory-teardown.md) | Today AI 记忆系统拆解（markdown 虚拟文件系统与每日反思） |
| `competitor/evidence/`、`competitor/screens/` | 上述拆解的抓包样本、接口样本与 12 张界面截图 |
| [`trainnote-analysis.md`](./trainnote-analysis.md) | 训记（TrainNote）APK 拆包、功能与数据模型分析及引入方案 |
| [`trainnote-ux-audit.md`](./trainnote-ux-audit.md) | 训记 UX 逐页拆解与可借鉴模式 |
| [`v2-migration-analysis.md`](./v2-migration-analysis.md) | v2 → v3 数据与交互迁移可行性分析 |
| [`v2-to-v3-migration-guide.md`](./v2-to-v3-migration-guide.md) | 从旧版 Rein v2 迁移到 v3 的操作手册 |

## 9. 归档（`archive/`）

归档文件不再更新，索引见 [`archive/README.md`](./archive/README.md)。

| 文档 | 原位置 | 归档原因 |
| --- | --- | --- |
| [`2026-12-09-agenda-page-handoff.md`](./archive/2026-12-09-agenda-page-handoff.md) | `design/` | 日程页首轮交接快照，生产接线与写路径后续已落地 |
| [`2026-12-13-run-system-handoff.md`](./archive/2026-12-13-run-system-handoff.md) | `handoff/` | 跑步系统转交快照，保留当时 P0–P4 状态与真机待办 |

## 10. 维护规则

1. **放哪里**
   - 架构、模块化、性能、隐私、部署、备份与构建手册放 `docs/` 根；
   - 设计稿、规格、提案与实施清单放 `docs/design/`，标题下写状态与日期；
   - 带日期的验证/审计放 `docs/verification/`（用 `TEMPLATE.md`，不修改已写下的历史记录）；
   - 影响长期边界的决策放 `docs/adr/`（先更新 `adr/README.md` 并取下一个编号）；
   - 过时的交接与快照移到 `docs/archive/` 并在归档索引登记，修正相对链接后再移动。
2. **状态要可核对**：写完就过时的阶段性描述要标注日期，或改成指向 `CHANGELOG` / `verification` 的索引，不把“计划”写成“已落地”。
3. **链接用相对路径**：移动文档后同步修正引用（包括代码注释中写死的 `docs/...` 路径）；提交前检查全仓库 Markdown 相对链接可达。
4. **索引同步**：新增/移动/归档文档时更新本页与根 [`README.md`](../README.md) 的文档导航。
