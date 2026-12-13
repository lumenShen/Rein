// 轨迹 HTTP 客户端：PUT 形状、GET 解析、404 错误。
//
// 用假 fetch 钉住线上形状；真实服务端行为由 `apps/server/tests/run_tracks.rs` 覆盖。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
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

const { HttpHostApi, HostApiError } = await import("../src/host/http.ts");

test("uploadRunTrack：PUT + points 数组 + 账号头", async () => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ track_id: "trk_1", points: 2, bytes: 123 }),
    };
  };
  try {
    const api = new HttpHostApi({
      baseUrl: "http://127.0.0.1:8080/",
      accountId: "acc_test",
    });
    const result = await api.uploadRunTrack("trk_1", [
      { t_ms: 1, lat: 1, lon: 2, acc_m: 3, alt_m: null, alt_acc_m: null, brk: false },
    ]);
    assert.equal(result.points, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:8080/v1/run-tracks/trk_1");
    assert.equal(calls[0].init.method, "PUT");
    assert.equal(calls[0].init.headers["x-rein-account"], "acc_test");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.points[0].t_ms, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("downloadRunTrack：GET 解析；404 变成 HostApiError", async () => {
  const original = globalThis.fetch;
  let status = 200;
  globalThis.fetch = async () => ({
    ok: status === 200,
    status,
    text: async () =>
      status === 200
        ? JSON.stringify({
            track_id: "trk_1",
            points: [{ t_ms: 1, lat: 1, lon: 2, acc_m: 3, alt_m: null, alt_acc_m: null, brk: false }],
          })
        : JSON.stringify({ error: "track_not_found" }),
  });
  try {
    const api = new HttpHostApi({ baseUrl: "http://127.0.0.1:8080", accountId: "acc_test" });
    const track = await api.downloadRunTrack("trk_1");
    assert.equal(track.points.length, 1);
    assert.equal(track.points[0].lat, 1);

    status = 404;
    await assert.rejects(
      () => api.downloadRunTrack("trk_1"),
      (error) => error instanceof HostApiError && error.status === 404,
    );
  } finally {
    globalThis.fetch = original;
  }
});
