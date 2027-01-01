// 专注沉浸层的用户偏好：设备侧存储的纯解析/序列化。不 import `nsh`，可用
// `node --test` 直测。存储可能被旧版本写过、也可能被手工改过，读不懂的值回退默认值。

/** 强制模式的本地存储键。 */
export const FOCUS_FORCED_MODE_STORAGE_KEY = "rein.focus.forced.v1";

/** 强制模式默认关闭（旧版的无条件失焦结束是破坏性默认值）。 */
export const FOCUS_FORCED_MODE_DEFAULT = false;

/** 把存储里的原始字符串解析成布尔；缺失或非法值回退默认关闭。 */
export function parseFocusForcedMode(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return FOCUS_FORCED_MODE_DEFAULT;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "on" || normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  return FOCUS_FORCED_MODE_DEFAULT;
}

/** 写入存储用的字符串（与提示音偏好同一套 on/off 形式）。 */
export function serializeFocusForcedMode(enabled: boolean): string {
  return enabled ? "on" : "off";
}
