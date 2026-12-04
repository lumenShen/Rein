# AI 会话 UI 模块（`ui/`）

状态：**骨架、未验证**。目录中只有本说明，没有 `App.tsx`，也不存在可加载的签名包。不要在 M0 验证前把它当作可构建的 TSX 工程。

## 入口约定

- 清单声明 `entry: "ui/App.tsx"`，这是目标路径，不是当前已存在的实现。
- 路由声明 `/ai`，由宿主在四态（installed / enabled / entitled / supported）全部满足后挂载。
- 页面只负责会话列表、消息流、Run 状态和输入区；Run 执行、流定序、快照与终态由服务端和 client-core 负责。

## 加载方式（待 M0 验证）

- 目标形态是 NSH 签名 TSX 包（`.nshpkg`）；签名算法、包结构、清单校验和沙箱边界均未锁定。
- Web 端计划进入 AI 会话时动态加载 chunk，并拉取历史消息页与 active run 快照后再订阅。
- Native 端可预置官方包，具体预置方式未验证。
- 加载失败、签名失败、版本不兼容或权限拒绝进入可重试错误视图，主壳保持可用。
- 插件禁用后销毁页面与 VM、取消订阅和后台任务、撤销 Host API 句柄；不删除会话业务数据。

## 边界

- 不 import 其他插件内部实现，不直接访问 SQLite/IndexedDB/网络，不直连模型供应商。
- 只通过宿主提供的 Host API（`call` / `post` / `on`）发送命令和订阅事件，每次调用由宿主检查 capability。
- conversation 与 run 分别携带 cursor 订阅；增量淘汰时使用更新快照，不拼凑不完整文本。
- 去重按 `message_id + run_id + seq`；中断不得显示为正常完成。
- 记忆读取必须遵守账号、作用域、插件 ACL 和敏感级别，UI 不缓存越权上下文。

## 待验证

- [ ] NSH 精确版本、TSX 运行时、签名包格式与加载 API。
- [ ] 流式渲染的合帧、背压和长会话虚拟化策略。
- [ ] bootstrap 字段、双 cursor 订阅与快照恢复。
- [ ] Host API 的 `ai.chat` / `ai.memory.read` schema、超时与取消。
- [ ] 三端输入法、语音入口、可访问性和后台恢复。
