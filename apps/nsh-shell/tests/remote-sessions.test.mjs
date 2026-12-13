import test from "node:test";
import assert from "node:assert/strict";

import { CloseGuard } from "../src/lib/closeGuard.ts";
import { custodialSessions, syncCustodialLocks } from "../src/lib/remoteSessions.ts";

const baseSession = {
  session_id: "run_100",
  kind: "run",
  title: "户外跑 3.2 km",
  origin_device: "phone_1",
  owner_device: "phone_1",
  lease_epoch: 2,
  lease_until_ms: 1_060_000,
  last_snapshot_at: 1_000_000,
  owner_alive: true,
  active_viewers: ["desktop_1"],
  status: "active",
};

test("观看端在执行端在线时不拦截", () => {
  const result = custodialSessions([baseSession], "desktop_1", 1_030_000);
  assert.equal(result.length, 0);
});

test("执行端离线且本机是唯一存活查看者时成为代管锁", () => {
  const expired = { ...baseSession, owner_alive: false };
  const result = custodialSessions([expired], "desktop_1", 1_070_000);
  assert.equal(result.length, 1);
  assert.equal(result[0].session_id, "run_100");
});

test("存在其他存活查看者时不抢占代管锁", () => {
  const expired = {
    ...baseSession,
    owner_alive: false,
    active_viewers: ["desktop_1", "tablet_2"],
  };
  const result = custodialSessions([expired], "desktop_1", 1_070_000);
  assert.equal(result.length, 0);
});

test("syncCustodialLocks 注册与注销代管锁，且网络失败时明说不假装停止", async () => {
  const guard = new CloseGuard();
  const expired = { ...baseSession, owner_alive: false };

  let failStop = true;
  let stopCalls = 0;
  syncCustodialLocks({
    guard,
    sessions: [expired],
    localDeviceId: "desktop_1",
    serverNowMs: 1_070_000,
    stopRemote: async () => {
      stopCalls += 1;
      if (failStop) throw new Error("NETWORK");
    },
    openRemote: () => {},
  });

  assert.equal(guard.blocking().length, 1);
  assert.equal(guard.blocking()[0].scope, "custodial");

  // 第一次失败：保留锁并返回明确错误
  const failRes = await guard.stopAll();
  assert.equal(failRes[0].ok, false);
  assert.match(failRes[0].error ?? "", /远端停止失败/);
  assert.equal(guard.blocking().length, 1);

  // 第二次成功：移除锁
  failStop = false;
  const okRes = await guard.stopAll();
  assert.equal(okRes[0].ok, true);
  assert.equal(stopCalls, 2);
  assert.equal(guard.blocking().length, 0);
});
