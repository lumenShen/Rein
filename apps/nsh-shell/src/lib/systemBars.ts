// 系统栏安全区（pt）：手机由系统画状态栏、手势条/导航栏，壳必须让位；
// 桌面与网页没有系统状态栏，壳沿用原型里自绘的 44pt「手机状态栏」。
//
// 为什么不直接把 `safeArea().top` 当状态栏高度用：桌面上（Windows 标题栏、
// 浏览器视口）NSH 也可能报出非 0 的内边距，那时再自绘一条状态栏就会多出
// 一条假时钟。判断依据只能是「这个平台是否真的画了系统栏」。

import { keyboardFrame, platform, safeArea } from "nsh";
import { METRICS } from "../theme";

/** 系统自己画状态栏与底部条的平台：iOS 与 Android。 */
export function systemDrawsBars(): boolean {
  return platform.os === "ios" || platform.os === "android";
}

/**
 * 顶部要让出的高度：有系统状态栏时是真实安全区（状态栏 / 刘海 / 挖孔），
 * 没有时是壳自绘状态栏的高度。窄屏的工具栏 `top` 与壳顶部的空行用同一个值。
 */
export function statusBarSlot(): number {
  return systemDrawsBars() ? safeArea().top : METRICS.statusBarH;
}

/** 壳是否要自绘状态栏（时钟 + 信号 / Wi-Fi / 电量）。 */
export function showsMockStatusBar(): boolean {
  return !systemDrawsBars();
}

/**
 * 底部要让出的高度：手势条 / 三键导航栏的安全区；桌面与网页为 0。
 * 玻璃条与常驻输入区都按它上移，内容背景仍然铺到屏幕最底（沉浸）。
 *
 * Android 上要有个下限：HyperOS 这类 ROM 在手势模式下会把手势提示线藏起来，
 * 于是 `navigationBars` 干脆不报（实测小米 24069RA21C / Android 16 上
 * `safeArea().bottom === 0`），但底部那圈上滑手势区照样在。完全没有下限时，
 * 玻璃条会贴到离屏幕边只有组件自身内边距的位置，最底一排控件落进手势区。
 * 取 12pt：标准手势区 24dp 的一半，够躲开手势又不白占一条明显的高度。
 */
const ANDROID_BOTTOM_FLOOR = 12;

export function homeBarSlot(): number {
  if (!systemDrawsBars()) return 0;
  const inset = safeArea().bottom;
  if (platform.os !== "android") return inset;
  return Math.max(inset, ANDROID_BOTTOM_FLOOR);
}

/** 壳是否要自绘底部横条（桌面预览里代表 home indicator）。 */
export function showsMockHomeBar(): boolean {
  return !systemDrawsBars();
}

/**
 * 只算真实系统状态栏的高度（桌面 / 网页为 0）。
 * 全屏沉浸页（训练会话）与浮层用它：那里没有壳自绘的状态栏可以顶替。
 */
export function realTopInset(): number {
  return systemDrawsBars() ? safeArea().top : 0;
}

/** Windows 隐藏标题栏仍保留拖动区和窗口按钮，训练与课程浮层共用这个高度。 */
export const WINDOW_TITLE_HEIGHT = 52;

export function workoutTopInset(): number {
  return platform.os === "windows" ? Math.max(WINDOW_TITLE_HEIGHT, safeArea().top) : realTopInset();
}

/** 横屏挖孔 / 圆角的左右让位；桌面与网页为 0。 */
export function sideInsets(): { left: number; right: number } {
  if (!systemDrawsBars()) return { left: 0, right: 0 };
  const area = safeArea();
  return { left: area.left, right: area.right };
}

/**
 * 软件键盘盖住的高度（pt，0 表示没打开）。
 * edge-to-edge 下 `adjustResize` 不会缩窗口：输入区必须自己按这个值上移，
 * 否则点开输入框时键盘直接盖在输入框上。
 */
export function keyboardLift(): number {
  return Math.max(0, keyboardFrame().height);
}
