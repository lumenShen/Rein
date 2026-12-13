# 真机手感测试（2026-12-13）

用户要求"你自己测测手感"。做法：起真服务端 + `nsh run` 打开真窗口 + 截图观察，
再用 `nsh test`（无头 UI 测试）断言渲染结果。

## 先说一个把整轮测试带偏的坑

`nsh` 的 dev 客户端默认连 `http://127.0.0.1:8080`。我起了新服务端，但**8080 被一个
13:00 启动的旧 `rein-server` 占着**，新进程绑定失败直接退出（日志里只有一行 bind 失败，
不显眼）。

结果是：

- 界面显示"已连接"，会话 chips、日程都有数据 → 看起来一切正常；
- 但 `/v1/providers`、`/v1/memories` 在这个旧进程里**根本不存在**，返回 404；
- 前端 `.catch(() => {})` 把它们吞了 → **模型徽章、记忆徽章就是不出现**，且没有任何提示。

我改了两处：

1. **不再静默**：`GET /v1/providers` 失败时，AI 页顶部显示
   `模型信息读取失败：<原因>`。静默失败让用户以为"这个版本没有模型信息"。
2. 起服务端前先确认端口没被占（这是运维习惯，不是代码问题）。

## 真机看到的三件事

### ① 徽章渲染正确（修好后）

```
● deepseek-v4.1-flash   可用工具   详情
🧠 记忆 0   查看
```

两个徽章都在、信息对得上、未配置/未记住时给的是状态而不是错误。

这里 `deepseek-v4.1-flash` 是**模型 ID**，不是显示名——因为该服务端只配了
`REIN_AI_MODEL`，没有 `REIN_AI_MODEL_LIST` 里的 `=显示名`。行为正确，但值得记一笔：
**默认显示名等于 ID**，想让用户看到"DeepSeek V4 Flash（快）"必须显式写显示名。

### ② 服务商面板显示的是 slug 而不是名字（已修）

`ModelPanel` 里渲染的是 `view.active.provider`，那是标识 `opencode`，不是 `OpenCode`。
用户看到一串小写 slug 会以为是程序内部的东西。

修法：新增 `activeProvider()`（按 id 找 provider 对象），面板里的名字、base URL、
密钥、模型清单全部改用它——顺带修掉了"永远取 `providers[0]`"的隐患（多服务商时会串台）。

这条是被 UI 测试抓出来的，不是截图——截图分辨率下人眼很容易放过。

### ③ 新账号打开 AI 页，看到的是别人的对话（已修）

服务端 0 个会话时，AI 页显示的是 `demo.tsx` 里的一整套假对话：

```
训练完有点累，明天别排太满。      17.48
组会 14:00–15:00，训练 15:30–16:30…
```

用户第一次打开会以为这些是自己说过的话。

根因：加载逻辑写的是

```ts
if (page.messages.length > 0) { aiMessages.set(...) }   // 空就不设置
```

不设置 → 保持 `null` → `demoAiProps` 的演示消息顶上来。
改成：**无论有没有消息都写入结果**（空就写 `[]`），空态交给 `AiPage` 已有的
"还没有消息。直接在下面说一句。"

注意：连接失败时保留演示数据是**既有设计**（`App.tsx` 的 catch 分支写着注释），
这次没动它——那是原型阶段的取舍，要单独决策。

## 关于交互操作的说明

`computer` 工具在这台机器上驱动这个窗口失败（已记 ISSUE-0001 / ISSUE-0002）：

- `get_app_state` 返回了完整 UI 树（196 个元素，含 `Button "AI"`），
  但紧接着对元素索引调用 `perform_action` 报 `no app bound`；
- `screenshot` 刚返回的 `frame_id`，下一次坐标点击就报 `STALE_FRAME`
  （这个应用每秒重绘一次，帧可能因此立即失效）。

所以**点击类操作没做成**，改用 `nsh test` 无头测试驱动 UI。说实话这比截图更强：
断言的是可访问性树里的文本，而且是可重复的。新增的
`tests/ai-model-badge.test.tsx` 4 条用例覆盖：徽章内容、详情面板、记忆面板、未配置态。

## 验证

```
cargo test --workspace                 1221 passed / 0 failed
nsh test tests/ai-model-badge.test.tsx    4 passed
nsh test tests/run-app-ui.test.tsx        1 passed（整个 App 挂载）
nsh test tests/settings-real-data...     15 passed
nsh test tests/agenda-host-data...        2 passed
nsh check                                 0 error TS
```

## 没做完的

- **全量 `nsh test` 有 5 个失败没能定位**：首次跑 18 分钟报 119 passed / 5 failed，
  之后 `target/debug/nsh-app-rein-run-test.exe` 被一个杀不掉的僵尸句柄锁住
  （`拒绝访问 (os error 5)`），换 `CARGO_TARGET_DIR` 能跑但全量仍会中断。
  我改动的四处（AiPage 徽章/面板、App 的加载分支）已用针对性用例与整个 App 挂载覆盖。
  这 5 个失败需要后续会话单独 triage。
- 日程页的时间轴上没有任何条目（左侧列表有 8 项），看起来像 `layoutOverlaps` 过滤掉了
  跨天/未设 `allDay` 的事项——`agenda-host-data` 的用例名里正好提到这个场景。
  这是本轮的**观察**，没有验证到根因。
