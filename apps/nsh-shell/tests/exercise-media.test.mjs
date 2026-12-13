// 媒体来源的三层解析（`src/data/exerciseMedia.ts`）。
//
// 这里测的是「地址怎么来」，不测网络：包内清单 → 远程根 → null。包内清单在仓库里默认
// 是空的（`exerciseMediaBundled.ts` 由脚本生成），所以包内分支由生成器 + 端到端的
// `nsh build` 覆盖（见 `docs/design/workout-immersive.md` §9），这里覆盖远程与关闭两条。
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
  EXERCISE_MEDIA_REMOTE_BASE,
  exerciseMediaBase,
  exerciseMediaUrl,
  normalizeExerciseMediaPath,
  resolveExerciseMedia,
  setExerciseMediaBase,
} = await import("../src/data/exerciseMedia.ts");

test("相对路径归一化：去空白与前导斜杠，空路径是 null", () => {
  assert.equal(normalizeExerciseMediaPath("  videos/a.gif "), "videos/a.gif");
  assert.equal(normalizeExerciseMediaPath("//images/a.jpg"), "images/a.jpg");
  assert.equal(normalizeExerciseMediaPath("   "), null);
});

test("默认来源是远程：给出 raw 地址并标明 source", () => {
  setExerciseMediaBase(EXERCISE_MEDIA_REMOTE_BASE);
  assert.deepEqual(resolveExerciseMedia("videos/0001-2gPfomN.gif"), {
    url: "https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/main/videos/0001-2gPfomN.gif",
    source: "remote",
  });
  assert.equal(exerciseMediaBase(), EXERCISE_MEDIA_REMOTE_BASE);
});

test("自建镜像：结尾斜杠归一化，不拼出双斜杠", () => {
  setExerciseMediaBase("https://media.example.com/exercises///");
  assert.equal(
    exerciseMediaUrl("images/0001-2gPfomN.jpg"),
    "https://media.example.com/exercises/images/0001-2gPfomN.jpg",
  );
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
