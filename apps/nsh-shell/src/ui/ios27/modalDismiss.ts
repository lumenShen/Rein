// 浮层的系统级取消手势：桌面 Escape 与 Android 返回键。
// 供直接挂载（没有根级 `<Overlay>` 包装）的 IosSheet / IosAlert / IosActionSheet /
// IosMenu / IosPopover 使用；`FloatingSheet` / `AlertDialog` 的 Overlay 仍负责同一件事，
// 两边重复触发 onClose/onDismiss 是幂等的。

import { effect, keymap } from "nsh";
import { BackHandler } from "nsh/mobile";

/**
 * 在 `open()` 为真期间监听 Escape（桌面 / 硬件键盘）与系统返回键（Android）。
 * 必须在组件体里调用一次，`open` / `onDismiss` 传 getter 以跟随响应式状态。
 */
export function dismissOnBack(open: () => boolean, onDismiss: () => void): void {
  effect(() => {
    if (!open()) return;
    const unbindEscape = keymap.bind("escape", () => {
      onDismiss();
    });
    const offBack = BackHandler.on("press", () => {
      onDismiss();
      return true;
    });
    return () => {
      unbindEscape();
      offBack();
    };
  });
}
