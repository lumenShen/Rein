// 动作演示媒体的地址换算（纯函数，不依赖 NSH，方便在 node 里测）。
//
// 上游数据集只给**相对路径**（`videos/0001-2gPfomN.gif`、`images/0001-2gPfomN.jpg`），
// 媒体文件本身不在仓库里：版权属于 Gym visual，不在 MIT 之内（见
// `assets/exercises/NOTICE.txt`）。所以这里只负责「有文件就显示」：
//
//   apps/nsh-shell/assets/exercises/videos/0001-2gPfomN.gif
//     → asset:/assets/exercises/videos/0001-2gPfomN.gif
//
// 放文件之前界面显示占位并署名；放文件之后同一处直接出图，不用改代码。

import type { LibraryExercise } from "./exercises";

/** 媒体在应用内的根目录（对应 `apps/nsh-shell/assets/exercises/`）。 */
export const EXERCISE_MEDIA_ROOT = "asset:/assets/exercises";

/** 演示媒体的版权标注：只要界面上留了位就必须署名。 */
export const EXERCISE_MEDIA_ATTRIBUTION = "© Gym visual — https://gymvisual.com/";

/** 相对路径 → `asset:` 地址；空路径返回 null（这条动作没有媒体）。 */
export function exerciseMediaUrl(path: string): string | null {
  const trimmed = path.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // 上游路径是 `videos/…` / `images/…`，不带前导斜杠；带了就去掉，免得拼出 `//`。
  return `${EXERCISE_MEDIA_ROOT}/${trimmed.replace(/^\/+/, "")}`;
}

/** 动画（GIF）。 */
export function exerciseGifUrl(entry: Pick<LibraryExercise, "gif">): string | null {
  return exerciseMediaUrl(entry.gif);
}

/** 180×180 缩略图：列表里用它，动画留给详情。 */
export function exerciseImageUrl(entry: Pick<LibraryExercise, "image">): string | null {
  return exerciseMediaUrl(entry.image);
}
