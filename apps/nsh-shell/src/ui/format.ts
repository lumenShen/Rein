// 通用格式化与数值工具。
//
// 这里是全仓**唯一**允许定义 `pad2` / `percent` / `clamp` / `formatBytes` / `formatDuration`
// 的地方（`scripts/check-modularity.mjs` 的 R5 守门）。此前这些函数在 9 个文件里各抄一份，
// 连「同样的名字、不同的语义」都出现了——下面每一对都保留了两套具名导出，就是为了
// **不改行为**地集中存放：调用方换 import 即可，输出逐字节不变。
//
// 注意：不在这里做「看起来同名就合并」。例如 `host/local/training.ts` 的 `clamp`
// 让 NaN 传播（上层的容量校验依赖这个传播），与本文件的 `clamp`（NaN 回落 `lo`）
// 语义不同，因此那边保留自己的实现。

/** 两位零填充：`2` → `"02"`。 */
export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * NSH 的长度只接受 `number | \`${number}%\``，百分比只能这样拼。
 * 直接写 `"40%"` 会被类型检查拒绝。
 */
export function percent(value: number): `${number}%` {
  return `${value}%` as `${number}%`;
}

/**
 * 通用钳制：**非有限值（NaN / Infinity）回落 `lo`**。
 *
 * 这个回落策略来自 `lib/glassShader.ts`（shader uniform 拿到脏值时必须给个安全值）。
 * 需要「NaN 向上传播、让上层发现」的场景不要用这个版本。
 */
export function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/**
 * 秒数 → `12:34` / `1:02:03`（分秒补零，小时不补零）。
 *
 * 负数按 0 处理；这是心率与跑步轨迹的时长口径。
 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(rest)}`;
  }
  return `${minutes}:${pad2(rest)}`;
}

/**
 * 秒数 → `05:03` / `01:02:03`（**全部**补零），非法输入返回 `null`。
 *
 * 与 {@link formatDuration} 的差异不只是补零：这里的 `null` 用于「这一项没有数据」，
 * 调用方据此显示 `—` 而不是 `0:00`。工具计算器与时长表格用这个口径。
 */
export function formatDurationOrNull(totalSeconds: number | null | undefined): string | null {
  if (typeof totalSeconds !== "number" || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return null;
  }
  const rounded = Math.round(totalSeconds);
  if (!Number.isFinite(rounded) || !Number.isSafeInteger(rounded)) return null;
  const hours = Math.floor(rounded / 3_600);
  const minutes = Math.floor((rounded % 3_600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/**
 * 字节数 → `812 B` / `24 KB` / `1.4 MB`，非法或非正数返回 `null`。
 *
 * 用于「有这个数值但格式化失败」应显示 `—` 的场合（应用更新包体积）。
 */
export function formatBytes(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

/**
 * 字节数 → 同上，但无值时返回空串（直接拼进文案，不显示 `—`）。
 *
 * 与 {@link formatBytes} 的差异：KB 档取 `max(1, round)`，避免 1024–1535 字节
 * 的附件显示成 `0 KB`。
 */
export function formatBytesOrEmpty(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
