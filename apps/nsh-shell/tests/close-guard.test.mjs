// 关闭守卫的纯逻辑：注册、排序、停止顺序、失败与超时。
//
// 不依赖 nsh，也不依赖窗口；窗口拦截的实机行为在 `nsh test` 里无法模拟，
// 只能靠这里钉住语义、靠真机验收。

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

const { CloseGuard, lockTitle } = await import("../src/lib/closeGuard.ts");

function lock(id, calls, options = {}) {
  return {
    id,
    title: options.title ?? id,
    detail: options.detail,
    blocking: options.blocking ?? true,
    scope: options.scope ?? "owned",
    priority: options.priority,
    stopAndSave: async () => {
      calls.push(id);
      if (options.fail) throw new Error(options.fail);
    },
    open: () => undefined,
  };
}

test("注册与注销：同一个 id 后注册者生效", () => {
  const guard = new CloseGuard();
  const off = guard.register(lock("run", []));
  assert.equal(guard.all().length, 1);
  off();
  assert.equal(guard.all().length, 0);

  const first = lock("run", []);
  const second = lock("run", []);
  guard.register(first);
  guard.register(second);
  assert.equal(guard.all()[0], second);
});

test("排序：priority 小的在前，相同保持注册顺序", () => {
  const guard = new CloseGuard();
  guard.register(lock("c", [], { priority: 20 }));
  guard.register(lock("a", [], { priority: 10 }));
  guard.register(lock("b", [], { priority: 10 }));
  assert.deepEqual(guard.all().map((item) => item.id), ["a", "b", "c"]);
});

test("只有 blocking 的锁会被拦截与停止", async () => {
  const guard = new CloseGuard();
  const calls = [];
  guard.register(lock("draft", calls, { blocking: false }));
  guard.register(lock("run", calls));
  assert.equal(guard.hasBlocking(), true);
  assert.deepEqual(guard.blocking().map((item) => item.id), ["run"]);

  const results = await guard.stopAll();
  assert.deepEqual(calls, ["run"]);
  assert.deepEqual(results.map((item) => item.ok), [true]);
});

test("停止按顺序执行；失败不阻断后面的锁", async () => {
  const guard = new CloseGuard();
  const calls = [];
  guard.register(lock("first", calls, { priority: 1 }));
  guard.register(lock("bad", calls, { priority: 2, fail: "写库失败" }));
  guard.register(lock("last", calls, { priority: 3 }));

  const results = await guard.stopAll();
  assert.deepEqual(calls, ["first", "bad", "last"]);
  assert.deepEqual(
    results.map((item) => item.ok),
    [true, false, true],
  );
  assert.equal(results[1].error, "写库失败");
});

test("超时被当作失败，不会永远卡住关闭", async () => {
  const guard = new CloseGuard();
  guard.register({
    id: "slow",
    title: "慢任务",
    blocking: true,
    scope: "owned",
    stopAndSave: () => new Promise(() => undefined),
    open: () => undefined,
  });
  const result = await guard.stopOne(guard.all()[0], 20);
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /超时/);
});

test("blocking getter 让同一把锁在任务结束后自动失效", () => {
  const guard = new CloseGuard();
  let active = true;
  guard.register({
    id: "live",
    title: "任务",
    blocking: () => active,
    scope: "owned",
    stopAndSave: async () => undefined,
    open: () => undefined,
  });
  assert.equal(guard.hasBlocking(), true);
  active = false;
  assert.equal(guard.hasBlocking(), false);
});

test("标题 getter 每次取最新值，抛错退化成 id", () => {
  let title = "开始";
  const live = lock("run", [], { title: () => title });
  assert.equal(lockTitle(live), "开始");
  title = "5.23 km";
  assert.equal(lockTitle(live), "5.23 km");

  const broken = { ...live, title: () => { throw new Error("x"); } };
  assert.equal(lockTitle(broken), "run");
});
