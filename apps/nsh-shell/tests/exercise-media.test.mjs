// 媒体来源的分层解析（`src/data/exerciseMedia.ts`）。
//
// 这里测的是「地址怎么来」，不测网络：包内清单 → 本地资产（探针打开后）→ 远程根 → null。
// 包内清单在仓库里默认是空的（`exerciseMediaBundled.ts` 由脚本生成），所以包内分支由生成器
// + 端到端的 `nsh build` 覆盖（见 `docs/design/workout-immersive.md` §9），这里覆盖本地、
// 远程与关闭三条。
//
// 转译钩子与 `exercise-library.test.mjs` / `load-basis.test.mjs` 同一套：node 直接跑 .ts
// 需要把无扩展名的相对路径补成 `.ts`。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  EXERCISE_MEDIA_ATTRIBUTION,
  EXERCISE_MEDIA_COMMIT,
  EXERCISE_MEDIA_REMOTE_BASE,
  EXERCISE_MEDIA_REMOTE_FALLBACK,
  exerciseGifFallbackUrl,
  exerciseImageFallbackUrl,
  exerciseMediaFallbackUrl,
  exerciseMediaFallbackBase,
  localAssetExerciseMediaUrl,
  localExerciseMediaAvailable,
  exerciseMediaBase,
  exerciseMediaUrl,
  normalizeExerciseMediaPath,
  resolveExerciseMedia,
  setExerciseMediaBase,
  setLocalExerciseMedia,
} = await import("../src/data/exerciseMedia.ts");

test("相对路径归一化：去空白与前导斜杠，空路径是 null", () => {
  assert.equal(normalizeExerciseMediaPath("  videos/a.gif "), "videos/a.gif");
  assert.equal(normalizeExerciseMediaPath("//images/a.jpg"), "images/a.jpg");
  assert.equal(normalizeExerciseMediaPath("   "), null);
});

test("默认来源是远程：固定 commit 的 jsDelivr 地址（immutable 缓存）", () => {
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  assert.equal(localExerciseMediaAvailable(), false, "本地资产默认关闭，要探针实测后才打开");
  assert.ok(EXERCISE_MEDIA_REMOTE_BASE.startsWith("https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@"));
  assert.ok(EXERCISE_MEDIA_REMOTE_BASE.endsWith(EXERCISE_MEDIA_COMMIT), "根地址必须钉在固定 commit 上");
  assert.deepEqual(resolveExerciseMedia("videos/0001-2gPfomN.gif"), {
    url: `${EXERCISE_MEDIA_REMOTE_BASE}/videos/0001-2gPfomN.gif`,
    source: "remote",
  });
  assert.equal(exerciseMediaBase(), EXERCISE_MEDIA_REMOTE_BASE);
});

test("回退地址：默认根退到同 commit 的 raw，且不正文缓存", () => {
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  const primary = "videos/0001-2gPfomN.gif";
  const resolved = resolveExerciseMedia(primary);
  assert.equal(
    exerciseMediaFallbackUrl(resolved.url),
    `${EXERCISE_MEDIA_REMOTE_FALLBACK}/${primary}`,
  );
  assert.ok(EXERCISE_MEDIA_REMOTE_FALLBACK.endsWith(EXERCISE_MEDIA_COMMIT), "回退也必须钉在同一 commit");
  assert.equal(exerciseGifFallbackUrl({ gif: primary }), `${EXERCISE_MEDIA_REMOTE_FALLBACK}/${primary}`);
  assert.equal(
    exerciseImageFallbackUrl({ image: "images/a.jpg" }),
    `${EXERCISE_MEDIA_REMOTE_FALLBACK}/images/a.jpg`,
  );
  // 不是这个根下的地址（回退自己、别的站）没有回退。
  assert.equal(exerciseMediaFallbackUrl(`${EXERCISE_MEDIA_REMOTE_FALLBACK}/${primary}`), null);
  assert.equal(exerciseMediaFallbackUrl("https://example.com/a.gif"), null);
  assert.equal(exerciseMediaFallbackUrl(""), null);
});

test("本地资产地址：拼在 asset:/assets/exercises/ 下，空路径是 null", () => {
  assert.equal(
    localAssetExerciseMediaUrl("videos/0001-2gPfomN.gif"),
    "asset:/assets/exercises/videos/0001-2gPfomN.gif",
  );
  assert.equal(localAssetExerciseMediaUrl(" /images/0001-2gPfomN.jpg "), "asset:/assets/exercises/images/0001-2gPfomN.jpg");
  assert.equal(localAssetExerciseMediaUrl("   "), null);
});

test("本地媒体可用（探针测到文件）后默认走 asset:，不再联网", () => {
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  setLocalExerciseMedia(true);
  try {
    assert.equal(localExerciseMediaAvailable(), true);
    assert.deepEqual(resolveExerciseMedia("videos/0001-2gPfomN.gif"), {
      url: "asset:/assets/exercises/videos/0001-2gPfomN.gif",
      source: "local",
    });
    // 关掉远程来源也照样有地址：本地这一层不依赖网络。
    setExerciseMediaBase(null);
    assert.equal(
      exerciseMediaUrl("images/0001-2gPfomN.jpg"),
      "asset:/assets/exercises/images/0001-2gPfomN.jpg",
    );
  } finally {
    setLocalExerciseMedia(false);
    setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  }
  // 关掉本地：回到远程。
  assert.equal(resolveExerciseMedia("videos/a.gif")?.source, "remote");
});

test("自建镜像：结尾斜杠归一化，不拼出双斜杠；也不替部署者加回退", () => {
  setExerciseMediaBase("https://media.example.com/exercises///");
  assert.equal(
    exerciseMediaUrl("images/0001-2gPfomN.jpg"),
    "https://media.example.com/exercises/images/0001-2gPfomN.jpg",
  );
  // 换过根就没有回退：不该被悄悄请求上游 raw。
  assert.equal(exerciseMediaFallbackBase(), null);
  assert.equal(
    exerciseMediaFallbackUrl("https://media.example.com/exercises/images/0001-2gPfomN.jpg"),
    null,
  );
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  assert.equal(exerciseMediaFallbackBase(), EXERCISE_MEDIA_REMOTE_FALLBACK);
});

test("关掉远程来源：没有包内清单就是 null（界面留占位，不发请求）", () => {
  setExerciseMediaBase(null);
  assert.equal(exerciseMediaBase(), null);
  assert.equal(exerciseMediaUrl("videos/0001-2gPfomN.gif"), null);
  assert.equal(resolveExerciseMedia(""), null);
  setExerciseMediaBase("   ");
  assert.equal(exerciseMediaBase(), null);
  // 还原默认值：同一个进程里后面的用例还会解析地址。
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  assert.notEqual(exerciseMediaUrl("videos/a.gif"), null);
});

test("署名文案是媒体版权方要求的那一句", () => {
  assert.equal(EXERCISE_MEDIA_ATTRIBUTION, "© Gym visual — https://gymvisual.com/");
});
