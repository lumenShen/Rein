// 文字对比度计算（WCAG 2.1）。
//
// 为什么需要这个文件：`Palette` 里的 `label1/2/3` 是**透明度**叠在背景上，
// 肉眼看「灰一点」很难判断是否还看得清。上一轮发现浅色 `label3`
// 只有 1.83:1（WCAG AA 要求正文 4.5:1），而它在 24 处渲染真实文字
// （「没有事项」「还有 N 项」、月视图的非本月日期）。
//
// 只靠人眼审查无法防止回退，所以把计算抽成纯函数，由测试守住阈值。

/** `[r, g, b]`，各 0-255。 */
export type Rgb = readonly [number, number, number];

/** WCAG 定义：sRGB 分量先线性化，再按 0.2126/0.7152/0.0722 加权。 */
export function relativeLuminance(color: Rgb): number {
  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

/**
 * 把 `rgba(r,g,b,a)` 叠到实色背景上，返回最终看到的颜色。
 *
 * `Palette` 的文字色都是半透明黑或白，必须先把它们合成到实际背景色
 * 才能算对比度——直接拿 `rgba` 的 RGB 值算会得到虚高的结果。
 */
export function blendOver(foreground: Rgb, alpha: number, background: Rgb): Rgb {
  return [
    Math.round(alpha * foreground[0] + (1 - alpha) * background[0]),
    Math.round(alpha * foreground[1] + (1 - alpha) * background[1]),
    Math.round(alpha * foreground[2] + (1 - alpha) * background[2]),
  ] as const;
}

/** 对比度，1:1 到 21:1。 */
export function contrastRatio(left: Rgb, right: Rgb): number {
  const a = relativeLuminance(left);
  const b = relativeLuminance(right);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * 解析 `rgba(r,g,b,a)` 或 `#rrggbb`。
 *
 * 只支持这两种格式——`theme.ts` 里就这两种。遇到别的形状返回 `null`
 * 而不是抛异常：这个函数的用途是审查，遇到不认识的写法应该让调用方
 * 显式跳过并报告，而不是让整个测试炸掉掩盖其他问题。
 */
export function parseColor(text: string): { rgb: Rgb; alpha: number } | null {
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/u.exec(text.trim());
  if (rgba !== null) {
    const rgb: Rgb = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
    const alpha = rgba[4] === undefined ? 1 : Number(rgba[4]);
    return { rgb, alpha };
  }
  const hex = /^#([0-9a-fA-F]{6})$/u.exec(text.trim());
  if (hex !== null) {
    const value = hex[1];
    return {
      rgb: [
        Number.parseInt(value.slice(0, 2), 16),
        Number.parseInt(value.slice(2, 4), 16),
        Number.parseInt(value.slice(4, 6), 16),
      ],
      alpha: 1,
    };
  }
  return null;
}

/** WCAG 门槛：正文 4.5:1，大字与 UI 组件 3:1。 */
export const AA_NORMAL_TEXT = 4.5;
export const AA_LARGE_TEXT = 3;

/**
 * vivid 填充上的深墨文字色（与 `Palette.dangerContrast / warningContrast / successContrast`
 * 同值）：浅 / 深两套下对这些亮底都 ≥ 4.7:1。
 *
 * 注意 `Palette.accentContrast` 不在这里：蓝色实底改用白字（`readableOn` 会在 accent 上选白）。
 */
export const INK_ON_FILL = "#05080d";

/**
 * 在任意不透明实底上二选一：深墨或白，取对比度更高的那个。
 *
 * 来源色、渐变、选中的周次 / 来源标签等填充不归语义令牌管，白字压在亮橙、亮绿、
 * 亮蓝上只有 2.0–4.2:1（HIG 文本对比度）。解析失败或半透明底回退白字，
 * 让调用方至少保持旧行为而不是拿到一个不可预期色。
 */
export function readableOn(background: string): string {
  const bg = parseColor(background);
  if (bg === null || bg.alpha !== 1) {
    return "#ffffff";
  }
  const ink = parseColor(INK_ON_FILL);
  if (ink === null) {
    return "#ffffff";
  }
  return contrastRatio(ink.rgb, bg.rgb) >= contrastRatio([255, 255, 255], bg.rgb)
    ? INK_ON_FILL
    : "#ffffff";
}

/**
 * 一个令牌在给定背景上的对比度；解析失败返回 `null`。
 *
 * 调用方应当把 `null` 当成失败——「无法解析」不等于「没问题」。
 */
export function tokenContrast(token: string, background: string): number | null {
  const fg = parseColor(token);
  const bg = parseColor(background);
  if (fg === null || bg === null) {
    return null;
  }
  if (bg.alpha !== 1) {
    // 背景本身也半透明时无法得出确定结论（下面还有一层看不见的底色）。
    return null;
  }
  return contrastRatio(blendOver(fg.rgb, fg.alpha, bg.rgb), bg.rgb);
}
