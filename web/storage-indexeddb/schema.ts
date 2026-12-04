// 未接入运行时：本文件只提供 IndexedDB 对象仓库的描述常量，不打开数据库、
// 不执行迁移、不实现任何读写。仓库名、keyPath 和索引名均为草案，M1 同步骨架
// 验证前不得作为持久化契约引用；Web 与 Native SQLite 不共享同一套 schema。

/** 当前草案包含的对象仓库。 */
export type WebObjectStoreName =
  | "stream_cursors"
  | "pending_ops"
  | "applied_ops"
  | "agenda_items"
  | "plugin_states"
  | "timer_docs";

export interface WebIndexDescriptor {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly unique: boolean;
  readonly multiEntry?: boolean;
}

export interface WebObjectStoreDescriptor {
  readonly name: WebObjectStoreName;
  readonly keyPath: string | string[];
  readonly indexes: readonly WebIndexDescriptor[];
}

/** 每个账号、每条流一个 cursor；复合主键避免跨账号串号。 */
export const STREAM_CURSORS_STORE: WebObjectStoreDescriptor = {
  name: "stream_cursors",
  keyPath: ["account_id", "stream"],
  indexes: [
    { name: "by_account", keyPath: "account_id", unique: false },
    { name: "by_updated_at", keyPath: "updated_at", unique: false },
  ],
};

/** 待确认操作；由同步适配器写入，不直接暴露给 UI。 */
export const PENDING_OPS_STORE: WebObjectStoreDescriptor = {
  name: "pending_ops",
  keyPath: "op_id",
  indexes: [
    { name: "by_account_stream", keyPath: ["account_id", "stream"], unique: false },
    { name: "by_state", keyPath: "state", unique: false },
    { name: "by_created_at", keyPath: "created_at", unique: false },
  ],
};

/** 已应用操作的去重索引；用于至少一次投递下的幂等判断。 */
export const APPLIED_OPS_STORE: WebObjectStoreDescriptor = {
  name: "applied_ops",
  keyPath: "op_id",
  indexes: [
    { name: "by_account_stream", keyPath: ["account_id", "stream"], unique: false },
    { name: "by_applied_at", keyPath: "applied_at", unique: false },
  ],
};

/** 日程投影的本地只读缓存；权威数据仍在领域层/服务端。 */
export const AGENDA_ITEMS_STORE: WebObjectStoreDescriptor = {
  name: "agenda_items",
  keyPath: "item_id",
  indexes: [
    { name: "by_account_range", keyPath: ["account_id", "starts_at"], unique: false },
    { name: "by_source", keyPath: ["source_plugin_id", "source_ref"], unique: false },
    { name: "by_updated_at", keyPath: "updated_at", unique: false },
  ],
};

/** 插件四态与授权版本引用；不在此缓存 capability 判定结果。 */
export const PLUGIN_STATES_STORE: WebObjectStoreDescriptor = {
  name: "plugin_states",
  keyPath: ["account_id", "plugin_id"],
  indexes: [
    { name: "by_plugin_id", keyPath: "plugin_id", unique: false },
    { name: "by_updated_at", keyPath: "updated_at", unique: false },
  ],
};

/** 番茄钟时间锚点与状态文档；详细秒数本地推导，不做网络 tick。 */
export const TIMER_DOCS_STORE: WebObjectStoreDescriptor = {
  name: "timer_docs",
  keyPath: "timer_id",
  indexes: [
    { name: "by_account", keyPath: "account_id", unique: false },
    { name: "by_updated_at", keyPath: "updated_at", unique: false },
  ],
};

/** 全量对象仓库描述，供后续存储适配器与迁移测试按顺序创建。 */
export const WEB_OBJECT_STORES: readonly WebObjectStoreDescriptor[] = [
  STREAM_CURSORS_STORE,
  PENDING_OPS_STORE,
  APPLIED_OPS_STORE,
  AGENDA_ITEMS_STORE,
  PLUGIN_STATES_STORE,
  TIMER_DOCS_STORE,
];

/** 草案 schema 版本；尚未写入任何真实数据库。 */
export const WEB_STORAGE_SCHEMA_VERSION = 1;
