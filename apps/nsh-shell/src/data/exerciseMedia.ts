// 动作演示媒体的地址换算（纯函数，不依赖 NSH，方便在 node 里测）。
//
// 上游数据集只给**相对路径**（`videos/0001-2gPfomN.gif`、`images/0001-2gPfomN.jpg`），
// 媒体文件本身不随仓库提交：版权属于 Gym visual，不在 MIT 之内（见
// `assets/exercises/NOTICE.txt`）。所以这里只负责「给得出地址就显示」，来源按优先级分三层：
//
//   1. **包内资产**：`assets/exercises/<相对路径>` 被 `exerciseMediaBundled.ts` 静态
//      import 过，构建时随包发出 → `asset:/assets/exercises/…`。全离线安装包走这条
//      （生成方式见 `scripts/build-exercise-media-bundle.mjs`）。
//   2. **本地资产**（默认启用）：同步脚本把媒体放进 `assets/exercises/`，但**没有**进包内
//      清单（清单默认是空表）。开发宿主与手工组装的包仍能按 `asset:/assets/exercises/…`
//      读到这些文件，所以只要探针在小样上读到了，就优先走本地：离线、零网络、立刻出动画。
//      打包后这些文件不随包发出（`nsh package` 只带被 import 的资产），探针失败即退回远程。
//   3. **远程按需**：取数据集仓库的 raw 地址 → `https://raw.githubusercontent.com/…`。
//      NSH 的 `<Image>` 自带磁盘缓存（每个应用 256 MiB、按 HTTP 缓存头复用，见
//      https://nsh.dev/docs/images-and-assets ）所以「下载过一次，之后离线也能看」不需要
//      应用自己写缓存代码。地址可以被 embedding 覆盖成自建镜像：
//      `__REIN_HOST__.mediaBaseUrl`（见 `src/lib/exerciseMedia.ts`）。
//   4. **没有**：三层都给不出地址时返回 `null`，界面画占位 + 署名，不发任何请求。
//
// 关键点：`asset:` 地址只在开发宿主里「文件在就能读」，打包后只有被 import 的文件才
// 存在（`docs/design/workout-immersive.md` §5.2/§9）。所以「有没有打包」不能靠猜：包内
// 走 `exerciseMediaBundled.ts` 这份显式清单（生成的，不是手写的），本地资产走探针实测
// （`setLocalExerciseMedia`，见 `src/lib/exerciseMedia.ts`），两者都失败才退回远程。

import { BUNDLED_EXERCISE_MEDIA } from "./exerciseMediaBundled";

/** 包内媒体在应用里的根目录（对应 `assets/exercises/`）。 */
export const EXERCISE_MEDIA_ROOT = "asset:/assets/exercises";

/** 演示媒体的版权标注：只要界面上留了位就必须署名。 */
export const EXERCISE_MEDIA_ATTRIBUTION = "© Gym visual — https://gymvisual.com/";

/**
 * 远程媒体的默认根地址：上游数据集的 raw 路径。
 *
 * 选它当默认值的理由：不用自建任何服务，`nsh run` 起来就能看到动画；文件是
 * 「按需 + 磁盘缓存」，所以同一条动作只会下载一次。要改成自建镜像或 CDN 时，用
 * `setExerciseMediaBase()`（`src/lib/exerciseMedia.ts` 从 `__REIN_HOST__` 读）。
 */
export const EXERCISE_MEDIA_REMOTE_BASE =
  "https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/main";

/** 媒体的来源：包内资产、包外本地资产（已同步但没进清单），还是远程按需。 */
export type ExerciseMediaSource = "bundled" | "local" | "remote";

/** 一条媒体解析结果。 */
export interface ResolvedExerciseMedia {
  readonly url: string;
  readonly source: ExerciseMediaSource;
}

let remoteBase: string | null = EXERCISE_MEDIA_REMOTE_BASE;

/**
 * 本地资产（`assets/exercises/` 里已同步的文件）是否可用。
 *
 * 默认 **关闭**：这份媒体不进 git（© Gym visual），打包时也不随包发出，所以「文件在不在」
 * 只能实测——由 `src/lib/exerciseMedia.ts` 的探针在小样上读一次后再打开
 * （`setLocalExerciseMedia(true)`）。打开后地址优先用 `asset:`：离线、零网络、点开就是
 * 动画，而不是先等一次 raw.githubusercontent.com 的往返。
 *
 * 默认关闭也是为了让纯函数（node 测试、没有宿主环境的调用方）保持原来的解析结果。
 */
let localAssets = false;

/** 打开 / 关掉本地资产来源。探针成功（文件确实在）时由 `src/lib/exerciseMedia.ts` 调用。 */
export function setLocalExerciseMedia(available: boolean): void {
  localAssets = available;
}

/** 当前是否在用本地资产（`asset:/assets/exercises/…`）。 */
export function localExerciseMediaAvailable(): boolean {
  return localAssets;
}

/**
 * 相对路径 → 本地资产地址（不看开关，给探针用）。
 *
 * 探针要能在「还没打开本地资产」的时候先试一次这张图读不读得到，所以这里不做开关判断。
 */
export function localAssetExerciseMediaUrl(path: string): string | null {
  const normalized = normalizeExerciseMediaPath(path);
  return normalized === null ? null : `${EXERCISE_MEDIA_ROOT}/${normalized}`;
}

/**
 * 换远程媒体根（`null` = 关掉远程来源：只用包内 / 本地资产，不发任何网络请求）。
 *
 * 只影响之后解析的地址：已经在显示的图片由 NSH 自己的缓存负责，不会被打断。
 */
export function setExerciseMediaBase(base: string | null): void {
  const trimmed = base?.trim() ?? "";
  remoteBase = trimmed.length === 0 ? null : trimmed.replace(/\/+$/, "");
}

/** 当前的远程媒体根（`null` = 关掉了远程来源）。 */
export function exerciseMediaBase(): string | null {
  return remoteBase;
}

/**
 * 相对路径归一化：上游写 `videos/…`，偶尔带前导斜杠或空白。
 *
 * 返回 `null` 表示这条动作没有媒体（空路径）。
 */
export function normalizeExerciseMediaPath(path: string): string | null {
  const trimmed = path.trim().replace(/^\/+/, "");
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 相对路径 → 实际地址，附带来源。
 *
 * 顺序：包内清单（离线可靠）→ 本地资产（已同步、探针实测可读）→ 远程根（按需下载）；
 * 都没有就是 `null`。
 */
export function resolveExerciseMedia(path: string): ResolvedExerciseMedia | null {
  const normalized = normalizeExerciseMediaPath(path);
  if (normalized === null) {
    return null;
  }
  const bundled = BUNDLED_EXERCISE_MEDIA[normalized];
  if (bundled !== undefined) {
    return { url: bundled.url, source: "bundled" };
  }
  if (localAssets) {
    return { url: `${EXERCISE_MEDIA_ROOT}/${normalized}`, source: "local" };
  }
  if (remoteBase !== null) {
    return { url: `${remoteBase}/${normalized}`, source: "remote" };
  }
  return null;
}

/** 相对路径 → 地址；`null` = 这条动作没有可用的媒体。 */
export function exerciseMediaUrl(path: string): string | null {
  return resolveExerciseMedia(path)?.url ?? null;
}

/** 动画（GIF）的地址。 */
export function exerciseGifUrl(entry: { readonly gif: string }): string | null {
  return exerciseMediaUrl(entry.gif);
}

/** 180×180 缩略图：列表里用它，动画留给详情。 */
export function exerciseImageUrl(entry: { readonly image: string }): string | null {
  return exerciseMediaUrl(entry.image);
}
