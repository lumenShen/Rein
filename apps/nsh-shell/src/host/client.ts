// NSH 绑定待 M0 验证后接入。
// 本文件只声明 Host API 的调用形状，不实现 HTTP、WebSocket、NSH IPC 或任何权限判断。
// TODO(M0): 锁定 NSH 的桥接与事件 API 后，由宿主侧实现传输层；页面不得自行发起网络或数据库访问。
// TODO(M0): 每次调用必须由宿主按当前 capability 检查权限，禁止在客户端缓存授权结果。
// TODO(M0): 补齐超时、取消、错误码映射和插件异常隔离；插件失败不得拖垮主壳。

/**
 * 插件与宿主之间唯一的交互边界。
 *
 * - `call`：请求/响应式查询或命令，返回宿主投影后的结果。
 * - `post`：单向投递，宿主负责幂等、重试和事务边界。
 * - `on`：订阅语义事件，返回取消订阅函数；事件载荷不暴露数据库行或内部实体实现。
 *
 * 插件传入的 account、device 和资源归属字段不可信，由宿主绑定并验证。
 */
export interface HostApiClient {
  call<T>(api: string, params: unknown): Promise<T>;
  post(api: string, payload: unknown): Promise<void>;
  on(event: string, handler: (payload: unknown) => void): () => void;
}
