// Kimi 风格的玻璃材质参数：**所有浮动面**（圆键 / 条 / 抽屉 / 搜索胶囊）共用一套。
//
// ## 为什么单独一个文件
//
// `glass.ts` 已经贴着 600 行预算（R1），而这一套参数同时被 CSS 档
// （`glassSurface`）、着色器档（`glassShader`）与回归测试三处读。
//
// ## 这套数值是怎么来的
//
// 从 Kimi 端 APK 的分层配方逐层读出，并用一张 1220×2712 的实机截图（密度 2.75，
// 胶囊 144px 高 ≈ 52dp）反解验证：
//
// | 观测量 | 实测 | 对应的层 |
// |---|---|---|
// | 页面底色 | `#1E1E1E`（亮度 30） | 背景 |
// | 胶囊内填充 | `#282828`（亮度 40，竖直方向基本均匀） | 恒定染色 +10 |
// | 描边 | 顶 `#484848`(72)、底 `#3B3B3B`(59)、右弧 `#5A5A5A`(90) | 方向性高光 1px |
// | 外投影 | 胶囊外亮度 = 页面底色，**没有** | 深色不投外影 |
// | 胶囊内 | 能看到被抹开的缩略图 | 背景模糊 24dp 级 |
//
// 三层的关键差别（相对旧的「液态玻璃」实现）：
//
// 1. **染色是恒定值**，不再按主体色给镜面定调——所以圆键压在白卡上和压在
//    深色列表上长得一样，全仓不再有「五种浓淡不同的玻璃」；
// 2. **高光是 1px 的方向性描边**（35°、`pow(|dot(n,dir)|,3)`），不是上/下/整圈
//    三条内描边——三条边在小圆键上会糊成一圈白边；
// 3. **外投影只在浅色出现**（深色玻璃靠描边与染色立住，投影会把深色界面压脏）。

/** 浮动面：唯一走 Kimi 材质的四类。内容面板（`panel`）不吃这一层。 */
export type KimiSurface = "key" | "bar" | "sheet" | "pill";

/** 描边（方向性高光）：`top` 受光峰值，`ring` 整圈厚度，`bottom` 下缘。 */
export interface KimiRim {
  readonly top: number;
  readonly ring: number;
  readonly bottom: number;
  /** 高光方向（度）。Kimi 用 35°，与顶栏镜面同一个光源。 */
  readonly angle: number;
  /** 高光锐度：`pow(|dot(n, dir)|, falloff)`，越大越只亮在最外 1px。 */
  readonly falloff: number;
}

/** 内阴影：一条，从上方 2~4pt 压下来。 */
export interface KimiInner {
  readonly alpha: number;
  /** 模糊半径（点）。按面的短边缩放：44pt 圆键 20、62pt 条 26、抽屉 30。 */
  readonly blur: number;
  /** 垂直偏移（点）。正数 = 阴影从上缘往下压。 */
  readonly offsetY: number;
}

export interface KimiShadow {
  readonly contact: string | null;
  readonly ambient: string | null;
}

export interface KimiTone {
  /** 恒定染色的 α（`glassBg` 的透明度重配）。 */
  readonly tintAlpha: number;
  readonly rim: KimiRim;
  readonly inner: KimiInner;
  /** 顶部镜面。深色几乎看不见（实测只差 +7 亮度），浅色靠它撑通透。 */
  readonly sheenAlpha: number;
  /** 背景饱和度提振。Kimi 是 1.5×。 */
  readonly saturation: number;
  /** 语义模糊半径由各面的 `GLASS_RADIUS` 决定，这里只给折算比例。 */
  readonly blurScale: number;
  readonly blurMax: number;
  /** 覆盖 `renderScale`；不填就用平台默认表（桌面 1× 保持发丝锐度）。 */
  readonly renderScale?: number;
  /** 外投影：深色为 `null`，浅色一层接触影 + 一层环境影。 */
  readonly shadow: KimiShadow;
}

const DARK: KimiTone = {
  tintAlpha: 0.68,
  rim: { top: 0.28, ring: 0.09, bottom: 0.075, angle: 35, falloff: 3 },
  inner: { alpha: 0.1, blur: 26, offsetY: 4 },
  sheenAlpha: 0.07,
  saturation: 1.5,
  // 语义半径 24dp 折成 16pt 采样核；采样数随之抬到 24（见 `kimiTaps`）。
  blurScale: 0.66,
  blurMax: 16,
  shadow: { contact: null, ambient: null },
};

const LIGHT: KimiTone = {
  tintAlpha: 0.52,
  rim: { top: 0.38, ring: 0.2, bottom: 0.16, angle: 35, falloff: 3 },
  inner: { alpha: 0.02, blur: 6, offsetY: 2 },
  sheenAlpha: 0.2,
  saturation: 1.5,
  blurScale: 0.66,
  blurMax: 16,
  shadow: { contact: "0 1px 2px rgba(0,0,0,0.06)", ambient: "0 6px 16px rgba(0,0,0,0.06)" },
};

/** 深浅 → 一套材质参数。纯函数，测试直接断言两列。 */
export function kimiTone(dark: boolean): KimiTone {
  return dark ? DARK : LIGHT;
}

/**
 * 内阴影的模糊半径按面的短边缩放（Kimi 是短边的 ~46%，抽屉放大后封顶 30）。
 *
 * 一条 24pt 的内阴影压在 44pt 圆键上会糊成暗块，压在 400pt 抽屉上又像没画，
 * 所以这个值必须跟着面走，不能像染色 / 描边那样全局一个数。
 */
const INNER_BLUR_DARK: Readonly<Record<KimiSurface, number>> = {
  key: 20,
  bar: 26,
  sheet: 30,
  pill: 24,
};

const INNER_BLUR_LIGHT: Readonly<Record<KimiSurface, number>> = {
  key: 5,
  bar: 6,
  sheet: 8,
  pill: 6,
};

/** 该面的内阴影（深色 10% 黑 / 浅色 2% 黑），blur 按面缩放。 */
export function kimiInner(surface: KimiSurface, dark: boolean): KimiInner {
  const tone = kimiTone(dark);
  const blur = dark ? INNER_BLUR_DARK[surface] : INNER_BLUR_LIGHT[surface];
  return { alpha: tone.inner.alpha, blur, offsetY: tone.inner.offsetY };
}

/**
 * 折射带：Kimi 的带高是短边的 10%、位移 20%，所以带高恒等于位移的一半。
 *
 * 旧口径是 `refract * 2`（位移的 2 倍）：套到 62pt 的胶囊上，48pt 都在折射，
 * 整块玻璃变成放大镜——实机验收时一眼就能看出不对。
 */
export function kimiBand(refract: number): number {
  return Math.max(0, refract) * 0.5;
}

/**
 * 已知短边时算折射（点）：带高 10%、位移 20%。
 *
 * 夹下界 2 / 3：再窄的面画不出透镜，只会看到一圈脏边。
 */
export function kimiRefraction(shortSide: number): { readonly height: number; readonly amount: number } {
  const side = Number.isFinite(shortSide) ? Math.max(0, shortSide) : 0;
  return { height: Math.max(2, side * 0.1), amount: Math.max(3, side * 0.2) };
}

/**
 * 采样数：浮动面 24 / 16 / 8（对应 1× / 2× / 4× 除数）。
 *
 * 旧表是 12 / 8 / 5——那是给 10pt 以下的核配的。核一抬到 16pt，12 点的盘面就稀疏，
 * 压在高频内容上出现「沙粒」（网页对照量化：同一块正文区域，12 点 σ=7.3、
 * 24 点 σ=3.6、32 点 σ≈2.9、48 点 σ=2.4）。浮动面只有 4~6 个，32 点换掉颗粒是值的；
 * 移动端默认 2× 除数，落到 16 点。
 */
export function kimiTaps(divisor: 1 | 2 | 4): number {
  return divisor === 4 ? 8 : divisor === 2 ? 16 : 32;
}
