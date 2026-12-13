// 日程条目的「谁拥有这些字段」与展示用的小工具。
//
// `effectiveSyncMode` 是 `crates/domain/src/agenda.rs` 里 `AgendaItem::effective_sync_mode`
// 的镜像：服务端已经把生效值算好放在 `sync_mode` 里，这里只处理「服务端没给」的情况
// （旧版本服务端、演示数据），两边推导规则必须一致，否则同一个账号在换服务端前后
// 会看到不同的编辑能力。
//
// 纯函数、不依赖 NSH：`tests/agenda-binding.test.mjs` 直接断言。

/**
 * 字段归属：
 * - `local`：壳自己写的日程，全部字段可改；
 * - `shared`：标题 / 时间 / 重复归来源插件，备注、打卡、附件归用户；
 * - `plugin`：整条归插件，壳只读。
 */
export type AgendaSyncMode = "local" | "shared" | "plugin";

/** 与 Rust 端 `LOCAL_SOURCE_PLUGINS` 保持一致。 */
export const LOCAL_SOURCE_PLUGINS: readonly string[] = ["rein.manual", "rein.app", "rein.agenda"];

const SYNC_MODES: readonly AgendaSyncMode[] = ["local", "shared", "plugin"];

/** 服务端给的值不合法时返回 null，交给来源推导兜底。 */
export function parseSyncMode(raw: string | null | undefined): AgendaSyncMode | null {
  if (raw === null || raw === undefined) return null;
  return SYNC_MODES.includes(raw as AgendaSyncMode) ? (raw as AgendaSyncMode) : null;
}

/**
 * 生效的字段归属。
 *
 * 缺省按来源推断 —— 与 Rust 端同一个规则。为什么不能统一缺省成 `shared`：
 * 所有 `rein.manual` 的历史条目都是「没有这个字段」的，缺省成 `shared` 会让用户的
 * 自定义日程突然变成「标题不可改」。
 */
export function effectiveSyncMode(
  raw: string | null | undefined,
  sourcePlugin: string,
): AgendaSyncMode {
  return parseSyncMode(raw) ?? (LOCAL_SOURCE_PLUGINS.includes(sourcePlugin) ? "local" : "shared");
}

/** 标题 / 时间 / 重复能否在壳里直接改。 */
export function businessEditable(mode: AgendaSyncMode): boolean {
  return mode === "local";
}

/** 备注 / 打卡 / 附件 / 位置能否在壳里改。 */
export function annotationsEditable(mode: AgendaSyncMode): boolean {
  return mode === "local" || mode === "shared";
}

/** 附件大小：`1.2 MB` / `816 KB` / `640 B`；未知时返回 undefined，不编一个 0。 */
export function formatFileSize(bytes: number | null | undefined): string | undefined {
  if (bytes === null || bytes === undefined) return undefined;
  if (!Number.isFinite(bytes) || bytes < 0) return undefined;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, "")} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1).replace(/\.0$/, "")} GB`;
}

/** 短 ID：`v2:campus:1234:7` → 末尾一段，用于「来源实体」这种诊断信息。 */
export function shortRef(value: string | null | undefined, max = 18): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}
