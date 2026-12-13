// 阶段结束通知。
//
// v2 的实现是「系统通知 + 提示音，发不出去就把结果留在页面上」（`FocusNotice.delivered`）。
// v3 照这个思路做，但把两件事分开：
//
// 1. **系统通知是尽力而为**的：没有权限、平台不支持（终端、未签名的 macOS 包）、被系统
//    限流，都不该让计时器报错。`notify` 绝不抛，只回一个 boolean。
// 2. **返回 `false` 时调用方必须把结果留在界面上**（`AppShell` 的提示条）。否则用户
//    会「什么都没看见」——而这是专注系统里唯一会被真正错过的时刻。
//
// 用同一个 `id`：同一阶段的重复通知互相替换，而不是在通知中心堆一串。

import { Notifications } from "nsh";

/** 一条阶段通知。 */
export interface FocusNotice {
  readonly title: string;
  readonly body: string;
}

/** 通知 ID：固定值，第二次展示会替换第一次。 */
export const FOCUS_NOTICE_ID = "rein.focus.phase";

/**
 * 发一次系统通知，返回「系统是否真的收下了」。
 *
 * 不抛：通知是附带效果。`sound: undefined` 用系统默认提示音（与旧版 chime 同义），
 * 平台不支持时会安静地只显示。
 */
export async function notifyPhaseDone(notice: FocusNotice): Promise<boolean> {
  try {
    return await Notifications.show({
      id: FOCUS_NOTICE_ID,
      title: notice.title,
      body: notice.body,
    });
  } catch (error) {
    // 权限被拒 / 能力未授予 / 平台不支持都会走这里。只记一行，不打断计时。
    console.log(`系统通知未送达：${String(error)}`);
    return false;
  }
}

/**
 * 确保通知权限已就绪，返回是否可用。
 *
 * 必须由**用户动作**触发（浏览器拒绝非用户手势的权限请求，iOS/Android 只问一次），
 * 所以调用点都在「按下开始」上，不在启动时。
 *
 * `denied` 与 `unavailable` 都不再重试：前者只能去系统设置改，后者说明这个平台根本
 * 不显示通知——反复询问只会打扰。
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  try {
    const current = await Notifications.permission();
    if (current === "granted") {
      return true;
    }
    if (current === "denied" || current === "unavailable") {
      return false;
    }
    return (await Notifications.requestPermission()) === "granted";
  } catch (error) {
    console.log(`通知权限不可用：${String(error)}`);
    return false;
  }
}

/**
 * 阶段切换后的通知文案。
 *
 * 说清「现在该做什么」，而不是只报「时间到」：用户看通知的时候人已经在做别的事了，
 * 一句「专注结束」帮不上忙。
 */
export function phaseNotice(mode: string, minutes: number, planDone: boolean): FocusNotice {
  if (planDone) {
    return { title: "这份计划完成了", body: `共专注 ${minutes} 分钟，收工。` };
  }
  switch (mode) {
    case "short_break":
      return { title: "专注结束", body: `休息 ${minutes} 分钟，起来动一下。` };
    case "long_break":
      return { title: "专注结束", body: `长休 ${minutes} 分钟，这轮番茄钟够了。` };
    case "focus":
      return { title: "休息结束", body: `下一颗 ${minutes} 分钟。` };
    default:
      return { title: "这一段结束了", body: `共 ${minutes} 分钟。` };
  }
}
