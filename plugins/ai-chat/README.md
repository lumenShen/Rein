# AI 会话插件（rein.ai-chat）

状态：**骨架、未验证**。当前只有清单与目录说明，没有可加载的 UI 包、领域实现、数据模块或原生适配器；清单尚未被真实的 `rein-plugin-host` 解析，字段可能在 M0/M3 调整。

## 职责边界

**本插件拥有**

- 会话列表、消息历史和会话标题等用户可见的会话数据。
- 用户消息的发送入口、Run 状态展示、取消/继续生成等交互（具体命令由宿主执行）。
- 会话级 UI 状态与本地草稿；草稿恢复不是权威数据恢复。

**本插件不拥有**

- 模型调用、Run Worker、服务端定序、重试与终态判定；这些由服务端 Run 与 `client-core` / `client-sync` 负责。
- 长期记忆的写入、去重、冲突检测和检索权限；本插件只通过 `ai.memory.read` 读取宿主授权后的上下文。
- 其他插件的业务数据、账号/设备身份和同步表。

**双流模型**

| 流 | 内容 | 生命周期 |
|---|---|---|
| `conv:{conversation_id}` | 历史消息、Run 开始/结束、标题、会话状态 | 长期保存 |
| `run:{run_id}` | delta、工具进度、运行快照、终止状态 | 较短保留期，靠快照恢复 |

拆流目的：避免大量 token 事件淹没会话历史，并允许 Run 使用独立背压策略。UI 同时订阅两条流时分别携带各自 cursor；`run` 增量被淘汰时使用更新快照。

**Run 状态机**

```text
queued → running → completed
                 → failed
                 → interrupted
                 → cancelled
```

- 终态不可回到 running；继续生成创建新 Run 或新 attempt。
- 中断不得伪装成正常完成；保留已生成文本并允许用户继续。
- 终态与最终 assistant message 由服务端持久化后才广播完成。
- 去重按 `message_id + run_id + seq`，不能只按文本前缀判断。

## 四层模型现状

| 层 | 当前状态 | 说明 |
|---|---|---|
| Manifest | 已有 | `manifest.json`，尚未被真实宿主解析 |
| UI Module | 未实现 | `ui/` 只有说明，`ui/App.tsx` 待 NSH 签名包格式锁定 |
| Domain Module | 未实现 | Run 状态机与会话规则属于 Rust/服务端，不在 UI 复制 |
| Data Module | 未实现 | 会话与 Run 流、快照保留期、迁移待设计 |
| Native Adapter | 未实现 | 语音等平台能力待 M0 验证，未承诺可用 |

## 清单摘要

- `id`: `rein.ai-chat`
- `host_api`: 1
- `entry`: `ui/App.tsx`
- `platforms`: web / windows / android
- `capabilities`: `ai.chat`、`ai.memory.read`
- `routes`: `/ai`
- `sync_streams`: `ai_chat`（清单要求字母数字下划线，故不使用连字符）
- `migration_version`: 1

## 交互约束

- 只通过 `HostApiClient` 发送命令和订阅事件；不直接连接模型供应商、不直接写数据库。
- 不把记忆内容包装成系统指令；返回给模型的上下文必须带作用域与来源。
- 敏感记忆默认不用于跨插件检索；不得绕过账号、设备、插件 ACL。
- 服务端 Run 是权威执行者；客户端退出、断网或锁屏不得导致服务端生成中断。
- 插件异常、超时进入可重试错误视图，不得拖垮主壳。

## 待验证

- [ ] `ai.chat` / `ai.memory.read` 的 Host API schema、超时与权限模型。
- [ ] conversation/run 双流的 cursor、快照与增量淘汰边界。
- [ ] B 中途打开会话的 bootstrap 字段与去重规则。
- [ ] 记忆读取的作用域、敏感级别和跨插件 ACL。
- [ ] 签名 UI 包格式与 Web 动态拆包策略。
