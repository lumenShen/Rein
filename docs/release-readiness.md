# 发布就绪度评估

> **历史快照（2026-12-12 评估）**：结论只反映当时状态（NSH 尚未接入、Android 仅初步验证等），其后 v0.13–v0.23 已多次迭代。当前实现与验证状态以 [`README.md`](../README.md)、[`CHANGELOG.md`](../CHANGELOG.md) 与 [`docs/verification/`](./verification/) 的后续记录为准；本文件保留作为发布门槛清单与当时证据存档。

> 本文件回答一个问题：**这个仓库现在能不能发布？**
> 答案按层级给出，每一项都附可复现的证据与阻塞原因。没有证据的项一律记为「未验证」，不写成「完成」。

## 0. 结论摘要

| 层级 | 结论 | 一句话依据 |
|---|---|---|
| **L1 框架 / SDK** | **可以发布**（预发布标签） | 1041 个 Rust 测试、136 个 node 单测、45 个 TSX 用例全绿，clippy/fmt/分层门禁全绿（2026-12-12 复测） |
| **L2 服务端 MVP** | **不可发布** | 无 TLS、无 PostgreSQL、服务端重启即丢、无指标；`REIN_ENV=production` 的门禁刚刚落地但从未在真实部署中跑过 |
| **L3 产品（三端）** | **不可发布** | NSH 未接入且工具链不在 PATH、无 Android 工程、无安装包、无真机验收 |

「可发布」不等于「能用」。L1 发布的是**库与骨架**，不是产品。

## 1. 验证环境（本文件所有结论的边界）

| 项目 | 内容 |
|---|---|
| 设备 | 开发机（Windows），非目标真机 |
| 工具链 | `rustc 1.96.0`、`cargo 1.96.0`、Node（用于分层检查与 TSX 纯模型测试） |
| 缺失工具 | `nsh`（不在 PATH）、Android SDK/Gradle、真实 PostgreSQL、证书与域名 |
| 网络验证 | 无；全部测试使用进程内路由与内存后端 |
| 日期 | 2026-12-09 |

## 2. 发布门槛逐项

### 2.1 L1 门槛

| # | 门槛 | 状态 | 证据 / 阻塞 |
|---|---|---|---|
| 1 | 全量测试通过 | ✅ | `cargo test --workspace` → 1041 passed / 0 failed；`node --test tests/*.mjs` → 136 passed；`nsh check` 通过；`nsh test` → 45 passed / 1 skipped（2026-12-12 复测） |
| 2 | 无警告编译 | ✅ | `cargo clippy --workspace --all-targets -- -D warnings`（2026-12-12 复测） |
| 3 | 格式一致 | ✅ | `cargo fmt --all --check` |
| 4 | 分层不被破坏 | ✅ | `node scripts/check-layering.mjs` → 16 crates passed（2026-12-12 复测） |
| 5 | 协议形状有 fixtures | ✅ | `crates/protocol/tests/frames.rs` 42 条 |
| 6 | 文档与代码一致 | ⚠️ 持续维护 | 本轮已修正 3 处过期表述；`docs/roadmap.md` 的「未验证 = 未完成」规则仍适用 |
| 7 | 公开 API 有文档注释 | ✅ | 各 crate 模块级中文文档；`cargo doc` 无新增警告 |
| 8 | 无 `unsafe` / 无生产 `unwrap` | ✅ | clippy restriction lints 已开 |

**L1 可发布的前提**：版本号仍是 `0.1.0`，应打 `0.1.0-alpha.N` 而不是 `0.1.0`，因为 L2/L3 未达成。

### 2.2 L2 门槛（服务端 MVP）

| # | 门槛 | 状态 | 证据 / 阻塞 |
|---|---|---|---|
| 1 | 默认不可裸奔 | ✅ 代码 + 子进程实测 | `REIN_ENV=production` 强制 `ticket` + 64 位十六进制密钥 + 禁自助注册 + 覆盖开关失效；`AuthState`/握手/`AccountAuth` 三条路径均 fail closed。已用 `rein-server.exe` 实测 5 组配置（拒绝 3 组、放行 2 组）。**未在真实部署验证** |
| 2 | 真实认证 | ⚠️ | `ticket` 模式已接入且可强制；签名是 **SHA-256 对称绑定，不是 Ed25519**；无密钥轮换、无票据撤销列表 |
| 3 | 设备身份持久化 | ✅ 代码 + 子进程实测 | `REIN_DEVICES_FILE`：启动加载（文件不存在→空表；损坏/版本不符→dev 告警、production 拒绝启动）、原子写（`.tmp`→`sync_all`→rename）、每次注册/撤销落盘；`DeviceSnapshot` 15 条 + `apps/server` 17 条测试 |
| 4 | TLS | ⚠️ 声明纪律 | 服务端**不实现** TLS；`REIN_TLS_MODE=terminated-by-proxy` 是 production 必填的部署契约（不声明即拒绝启动），但进程**无法验证**代理是否真的终止了 TLS；`/v1/protocol` 与启动摘要如实自述 `tls_mode` |
| 5 | PostgreSQL + UnitOfWork | ⚠️ SQLite 已持久化 | `REIN_SERVER_STORE=sqlite:<path>` 已接入网关；**PostgreSQL 未实现**；`CommandPorts` 不表达事务边界（`next_seq` 与 `append` 是两次独立提交） |
| 6 | 崩溃恢复 | ✅ 重启保留 / ⚠️ 原子性 | `REIN_SERVER_STORE=sqlite:<path>`：真进程 `kill -9` 后重启，订阅 `cursor=0` 能补齐重启前事件；序号/幂等/revision/会话归属均跨重启保持。**但 `submit` 分步写入的中间态仍会产生序号空洞**（`gaps()` 可诊断、`UnitOfWork` 未实现）；无保留窗口裁剪与快照表 |
| 7 | 可观测性 | ⚠️ | `/metrics`（Prometheus 文本）+ `/readyz`（探测存储可用性，失败 503 且不泄漏路径）+ `/healthz`（仅存活）+ 结构化审计日志（`audit = true`）+ `REIN_LOG_SINK=file:` 落盘；**无追踪导出、无告警规则、无日志聚合** |
| 8 | 速率限制 / 配额 | ✅ 代码 + 实测 | 按账号令牌桶（默认 20/s、突发 40；`REIN_WRITE_RATE_LIMIT` 可调；非法值拒绝启动），判定在定序之前，超限不占 seq；实测 `=1` 时前 2 条放行、第 3 条 `RATE_LIMITED`。**无按设备/按插件的独立配额** |
| 9 | 备份与恢复 | ⚠️ | `scripts/rein-backup.mjs` / `rein-restore.mjs` 已实测：`.backup` 一致性快照、sha256、`integrity_check`（前后各一次）、覆盖保护、篡改检测；**无定时任务、无异地副本、无恢复演练记录（RTO 未测）** |
| 10 | 权限撤销立即生效 | ✅ 新连接 | `POST /v1/devices/{id}/revoke`：撤销落盘、新票据握手 401、幂等、别人的设备 404 不泄漏存在性；**已有 WS 连接不强制断开**（响应如实返回 `already_connected: true, disconnected: false`） |

### 2.3 L3 门槛（产品）

| # | 门槛 | 状态 | 阻塞 |
|---|---|---|---|
| 1 | NSH 三端渲染 | ⚠️ Windows 已验收 / 三端未验收 | NSH **0.8.1**；`nsh build` / `package --target windows` 成功；**应用已接 HTTP**（日程、AI、番茄钟、会话切换），Windows 上有 UI 级证据（FW-AUTO-005 §16/§17/§24）。macOS / Linux / Android 真机未验收 |
| 2 | 日程页生产数据 | ✅ | 已从 mock adapter 换成 `GET /v1/agenda`，且 CRUD 全部打通：读、建、改标题、改时间、删。四者都有 UI 级证据（FW-AUTO-005 §18-§24）。左栏、时间轴、详情面板三个消费点都接的是同一份服务端数据 |
| 3 | 插件包加载与沙箱 | ⚠️ 有签名验证 / 无撤销 / 无 OS 沙箱 | 完整性校验（SHA-256、路径穿越、Windows 保留名、体积上限，30 条测试）+ **Ed25519 签名验证**（`crates/plugin-host/src/signature.rs`，5 条测试：合法签名通过、篡改失败、短签名报格式错误、`Require` 拒绝未签名、`AllowUnsigned` 接受未签名）。**无撤销列表**（需要带时间戳的运维分发）、**无 OS 级沙箱**。签名默认策略是 `AllowUnsigned`——切到 `Require` 是部署决定，不是代码缺口 |
| 4 | Android 宿主 | ⚠️ 模拟器通过 / 真机未验证 | **可安装 APK 已产出并跑通**：`nsh component add android` 成功（换 SDK 根目录后下载正常）→ `node scripts/build-android-apk.mjs --abi x86_64` 出包，包名 `com.gozaoo.rein.v3`，新私钥 PKCS12（4096 位 RSA）签名，`apksigner verify` 三个签名方案全过。Android 15(API 35) x86_64 模拟器安装、冷启动（861 ms）、旋转、深色、软键盘、手势导航均无崩溃；状态栏/手势条/键盘让位逐项修完（`src/lib/systemBars.ts`）。证据见 `docs/verification/2026-12-12-android-apk-and-system-bars.md`。仍缺：**真机**（挖孔/折叠/三键导航）、Gradle/Kotlin 原生宿主工程、`nsh package` 的「自有库未构建」告警未消除 |
| 5 | Windows 原生 | ⚠️ | 纯 Rust 放置模型 + 无障碍语义层（27 条测试）；未调用 Win32、未暴露 UIA COM |
| 6 | 安装包与自动更新 | ✅ 安装包可构建 / 无签名与自动更新 | `choco install innosetup` 之后，`nsh package --target windows` 产出 **`Rein-setup.exe`（12.3 MB）**、`Rein.zip`（16.0 MB）与解包目录。仍缺：代码签名证书（安装时会有 SmartScreen 警告）、自动更新 |
| 7 | 隐私与合规 | ✅ 主体齐（导出的生产路径待定） | **导出**：`GET /v1/export`（NDJSON，11 条测试）。**删除**：`DELETE /v1/account?confirm=<账号 id>`（13 条 HTTP + 4 条存储测试）：confirm 必须逐字等于账号、缺/错 → 400 且数据不动、单事务删十张表、幂等键重放回放首次计数、审计 warn 不含业务内容、触发器注入验证回滚、设备行刻意保留。壳侧：**导出已端到端打通**——`nsh.json` 声明 `application`/`windows`/`network.http[{host,port}]`/`fs.write["."]` 后，点「导出数据」写出 `rein-export.ndjson`（739 字节，3 行 NDJSON，python 逐行校验通过）。局限：`fs.write: ["."]` 在打包后指向只读安装目录，生产路径待定。**删除已端到端打通**：设置页「删除账号数据」两段式确认（第一次点变文案、第二次才发请求），点击后 `DELETE /v1/account?confirm=<账号 id>`，壳清空本地投影并关闭详情，UI 回到「0 项」。**隐私声明已落地**：`docs/privacy.md` + 设置页「隐私说明」段（存储位置、传输、第三方、AI 回复、取回、删除六项，UI 级验证）。局限：两段式只防手滑；无撤销窗口；导出/删除的生产路径待定（`fs.write: ["."]` 打包后可能只读）。端点限制：导出响应体在内存里组装、会话枚举上限 500 |

## 3. 本环境无法完成的验证

以下项**不是代码问题**，缺少环境就无法判定为通过。任何声称“已完成”的说法都是伪造。

| 项 | 需要什么 |
|---|---|
| 三端渲染 | NSH 0.8.0 工具链入库 + macOS/Linux/Windows 目标机 |
| 真实指针手势 | Windows/Android 真机（合成鼠标事件到不了 NSH 窗口） |
| 真实模型 | 模型 provider 的密钥与出网权限 |
| PostgreSQL 事务与崩溃恢复 | 一个可重启的 PG 实例 |
| TLS | 证书与前置代理（或自签 + 客户端固定） |
| 双设备端到端 | 两个真实进程 + 网络栈 |
| 安装包 | 签名证书与打包流水线 |

## 4. 发布前必须完成的动作（按依赖顺序）

1. **L2-1 安全默认**：`REIN_ENV=production` 门禁 ✅（已落地并实测）+ 设备注册持久化 ❌ + 撤销售票入口 ❌；
2. **L2-2 传输安全**：TLS 终止方案（前置代理或内置），以及“未启用 TLS 时 production 拒绝启动”；
3. **L2-3 持久化**：PostgreSQL 实现 + `UnitOfWork` + 崩溃恢复测试；
4. **L2-4 可观测**：`/metrics`、审计流、慢查询与队列深度指标；
5. **L2-5 速率与配额**：按账号限流 ✅；设备/插件维度配额 ❌；
6. **L3-1 工具链入库**：`nsh 0.8.1` 已安装并复核 ✅；仍需把版本钉进 CI 与文档（当前靠人工安装）；
7. **L3-2 日程生产数据**：`agenda.query` dispatch + 前端 adapter（需先定传输，D8）；
8. **L3-3 插件沙箱**：至少进程级隔离 + 资源上限；
9. **L3-4 打包与签名**：安装器、证书、自动更新；
10. **L3-5 真机验收**：三端 + 双设备 + 断电恢复。

## 5. 现在可以发布的形态

如果目标是「给内部或早期用户一个可安装/可评估的版本」，最诚实的产品化路径是：

- 发布 **`0.1.0-alpha.N`**，明确定位为 **开发预览**；
- 只提供：CLI/服务端二进制 + 内存后端 + `insecure-dev`（回环绑定）+ 完整文档；
- 在 README 与 release notes 顶部写明「**无认证、无 TLS、数据重启即丢，仅限本机评估**」；
- 不发布安装包，只发布源码与 `cargo build` 说明。

这不是「完整可用的可发布版本」，但它是当前仓库**唯一能诚实宣称**的发布形态。

## 6. 与 `docs/roadmap.md` 的关系

`docs/roadmap.md` 规定「未验证 = 未完成」。本文件不改变这条规则，只是把「哪些验证缺环境」显式列出，避免把环境缺失误读成实现缺失。

## 本轮产物验证（2026-12-11）

```
cargo build --release -p rein-server   → target/release/rein-server.exe 5.7 MB
nsh package --target windows           → apps/nsh-shell/.nsh/out/Rein.exe（15.3 MB zip 内）
                                         apps/nsh-shell/.nsh/out/Rein.zip 15,012,524 字节
```

两个**已知且未解决**的警告（不是本次引入）：

1. `warn the app's own runner did not build, so it has the prebuilt one` —— 用的是 NSH 预构建 runner，体积因此偏大；
2. `warn wrote .nsh/out/Rein.iss but not the installer: install Inno Setup 6` —— 安装包需要 Inno Setup，本机没有。

这两项意味着「能构建出可运行的 exe」成立，但「可发布安装包」还不成立。

## 最终状态（2026-12-12）

### 可交付产物

| 产物 | 路径 | 大小 | 验证 |
|---|---|---|---|
| 服务端 | `target/release/rein-server.exe` | 5.7 MB | `cargo build --release` + curl 端到端 |
| 客户端解包 | `apps/nsh-shell/.nsh/out/Rein/` | — | `nsh run --target windows` 实跑 |
| 客户端压缩包 | `apps/nsh-shell/.nsh/out/Rein.zip` | 16.0 MB | 生成 |
| **Windows 安装包** | `apps/nsh-shell/.nsh/out/Rein-setup.exe` | **12.3 MB** | Inno Setup 6 编译成功 |
| 安装脚本 | `apps/nsh-shell/.nsh/out/Rein.iss` | 3.1 KB | 可复现 |

### 测试基线

```
cargo test --workspace                 → 1041 passed / 0 failed（83 个 bin）
cargo clippy --workspace --all-targets -- -D warnings → 通过
cargo fmt --all --check                → 通过
node scripts/check-layering.mjs        → passed (16 crates)
node --test apps/nsh-shell/tests/*.mjs  → 136 passed / 0 failed
nsh check                              → 通过
nsh test                               → 45 passed / 0 failed / 1 skipped
```

上面几段（L1 门槛表、2026-12-11 以前的小结）保留为当时的快照，数字以本节为准。

`apps/nsh-shell/tests/host-http-e2e.test.tsx` **仍然不能跑**：`nsh test` 的宿主没有网络栈。这一条从项目开始就存在，不是回归。

### 功能完成度（每项都有 UI 级证据，见 `docs/verification/2026-12-10-http-and-nsh-network.md`）

日程 CRUD（读/建/改标题/改时间/删）、日程详情面板、AI 对话、会话列表与切换、番茄钟、插件包签名验证、账号数据导出、账号数据删除、隐私声明。

### 性能

`revision` 从「每次写重放整条流」改成「投影表 + 水位表」（迁移 v3 / v4），删除与坏载荷两种边界都修好并验证。读写路径都从 O(事件数) 降到 O(条目数) / O(1)。

### 仍然没有的（明确列出，不含糊）

| 项 | 原因 |
|---|---|
| Android 宿主 | APK 可在模拟器安装运行（见 `docs/verification/2026-12-12-android-apk-and-system-bars.md`）；**真机未验证**，也没有 Gradle/Kotlin 原生宿主工程 |
| 安装包实机安装验证 | 静默安装需要 UAC 提权，在当前会话里拿不到退出码 |
| 代码签名证书 | 需外部证书；安装时会有 SmartScreen 警告 |
| 自动更新通道 | 未实现 |
| 导出的生产路径 | `fs.write: ["."]` 在打包后指向只读安装目录，需 NSH 提供 app-data 占位符（`$APP_DATA` 不被展开） |
| 插件撤销列表 | 需带时间戳的密钥分发流程 |
| OS 级插件沙箱 | 签名证明来源，不限制行为；插件仍在宿主进程内 |
