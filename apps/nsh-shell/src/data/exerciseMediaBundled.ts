// 包内动作媒体的清单 —— **由脚本生成，不要手改**。
//
// 生成器：`node scripts/build-exercise-media-bundle.mjs <模式>`
//
//   --all                 2648 个文件全进包（约 139 MB，桌面/内部分发用）
//   --limit 200           前 200 个动作的图与动画
//   --ids 0025,0289       指定动作
//   --images-only         只打缩略图（约 8.9 MB，列表页离线可用）
//   --clear               清空清单（默认状态：媒体全靠远程按需 + 磁盘缓存）
//
// 为什么是一份显式清单：`nsh package` 只打包**被 import 的**资产，
// `asset:/assets/exercises/…` 这种字符串路径在打包后不存在
// （见 `docs/design/workout-immersive.md` §5.2/§9）。键是上游数据集给的相对路径，
// 值是静态 import 出来的 `ImageAsset`。
//
// 本次生成：空清单（媒体走远程按需 + 磁盘缓存） —— 2026-12-13
// 媒体版权：© Gym visual — https://gymvisual.com/（随包分发需单独授权）

import type { ImageAsset } from "nsh";

export const BUNDLED_EXERCISE_MEDIA: Record<string, ImageAsset> = {
};
