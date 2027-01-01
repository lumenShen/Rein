// Host API 的**调用面**：壳真正用到的那一组操作。
//
// 为什么需要这个文件：壳以前把类型直接写成 `HttpHostApi`，于是「必须连上服务器才能有
// 数据」成了类型层面的硬约束——本机模式（`local/host.ts`）根本插不进来。这里把
// 「壳依赖哪些能力」抽成一份结构接口，两个实现都可以满足它：
//
// - `HttpHostApi`（`http.ts`）：连上服务器之后走 HTTP / WebSocket；
// - `LocalHostApi`（`local/host.ts`）：没有任何服务器时的本机权威副本。
//
// 签名从 `HttpHostApi` 派生（`Method<>`），不另抄一遍：抄一遍就会有第三份定义，
// 而壳只能看见其中一份。
//
// 边界：只声明形状，不含实现、不含权限判断。

import type { HttpHostApi } from "./http";

/** 取一个 HttpHostApi 方法的函数类型（`keyof` 含数据属性，逐个筛掉非函数）。 */
type Method<K extends keyof HttpHostApi> = HttpHostApi[K] extends (...args: infer A) => infer R
  ? (...args: A) => R
  : never;

/** 方法的首个入参类型（复杂请求体时少抄一份形状）。 */
export type ApiInput<K extends keyof HttpHostApi> = HttpHostApi[K] extends (
  ...args: infer A
) => unknown
  ? A[0]
  : never;
/** 方法的解析值类型。 */
export type ApiResult<K extends keyof HttpHostApi> = HttpHostApi[K] extends (
  ...args: never[]
) => infer R
  ? Awaited<R>
  : never;

/**
 * 壳使用的 Host API。
 *
 * 只列壳真的调用过的成员：多列一个就要求本机模式实现一个它根本没有语义的操作，
 * 少列一个则会让调用方退回到具体类上。
 */
export interface HostApi {
  /** 当前后端地址：服务器是 `http://…`，本机模式是空串（没有可探测的地址）。 */
  readonly baseUrlValue: string;
  readonly boundAccountId: string | null;
  readonly boundDeviceId: string | null;

  /* 日程 */
  listAgenda: Method<"listAgenda">;
  saveAgendaItem: Method<"saveAgendaItem">;
  deleteAgendaItem: Method<"deleteAgendaItem">;

  /* 番茄钟 */
  getTimer: Method<"getTimer">;
  getTimerPlan: Method<"getTimerPlan">;
  sendTimerCommand: Method<"sendTimerCommand">;
  startTimerPlan: Method<"startTimerPlan">;
  startTimerCountUp: Method<"startTimerCountUp">;

  /* 对话与 AI */
  listConversations: Method<"listConversations">;
  createConversation: Method<"createConversation">;
  listMessages: Method<"listMessages">;
  searchMessages: Method<"searchMessages">;
  createRun: Method<"createRun">;
  getRun: Method<"getRun">;
  cancelRun: Method<"cancelRun">;
  steerRun: Method<"steerRun">;
  listApprovals: Method<"listApprovals">;
  decideApproval: Method<"decideApproval">;
  requestAdvice: Method<"requestAdvice">;

  /* 记忆与服务商 */
  listMemories: Method<"listMemories">;
  createMemory: Method<"createMemory">;
  deleteMemory: Method<"deleteMemory">;
  searchMemories: Method<"searchMemories">;
  getMemoryEmbeddingStatus: Method<"getMemoryEmbeddingStatus">;
  saveMemoryEmbeddingConfig: Method<"saveMemoryEmbeddingConfig">;
  loadLocalMemoryEmbedding: Method<"loadLocalMemoryEmbedding">;
  importLocalMemoryEmbedding: Method<"importLocalMemoryEmbedding">;
  testMemoryEmbedding: Method<"testMemoryEmbedding">;
  rebuildMemoryEmbeddings: Method<"rebuildMemoryEmbeddings">;
  getProfile: Method<"getProfile">;
  saveProfile: Method<"saveProfile">;
  runReflect: Method<"runReflect">;
  listStandingApprovals: Method<"listStandingApprovals">;
  revokeStandingApproval: Method<"revokeStandingApproval">;
  getProviders: Method<"getProviders">;
  upsertProvider: Method<"upsertProvider">;
  deleteProvider: Method<"deleteProvider">;
  setActiveModel: Method<"setActiveModel">;
  testProvider: Method<"testProvider">;
  fetchProviderModels: Method<"fetchProviderModels">;
  revealProviderKey: Method<"revealProviderKey">;
  getProcessSettings: Method<"getProcessSettings">;
  saveProcessSettings: Method<"saveProcessSettings">;
  listConnectors: Method<"listConnectors">;
  patchConnector: Method<"patchConnector">;

  /* 设备、账号与数据 */
  listDevices: Method<"listDevices">;
  revokeDevice: Method<"revokeDevice">;
  exportAccount: Method<"exportAccount">;
  deleteAccount: Method<"deleteAccount">;

  /* 跑步轨迹 */
  uploadRunTrack: Method<"uploadRunTrack">;
  downloadRunTrack: Method<"downloadRunTrack">;

  /* 跨设备活动会话（空闲/占用的代管握手） */
  listActiveSessions: Method<"listActiveSessions">;
  heartbeatActiveSession: Method<"heartbeatActiveSession">;
  stopActiveSession: Method<"stopActiveSession">;

  /* 插件 */
  listPlugins: Method<"listPlugins">;
  patchPlugin: Method<"patchPlugin">;
  installPlugin: Method<"installPlugin">;
  uninstallPlugin: Method<"uninstallPlugin">;
  testPluginHostApi: Method<"testPluginHostApi">;
}
