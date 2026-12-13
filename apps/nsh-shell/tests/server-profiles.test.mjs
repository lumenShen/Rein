// 服务器配置、账号标识、热切换宿主与探测/撤销设备的单元测试。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  DEFAULT_LOCAL_SERVER_ID,
  activeServerProfile,
  defaultServerProfilesState,
  generateAccountId,
  generateDeviceId,
  isValidPrefixedId,
  normalizeServerUrl,
  parseServerProfiles,
  profileToHostConfig,
  removeServerProfile,
  serializeServerProfiles,
  serverHostLabel,
  upsertServerProfile,
  validateProfileDraft,
} = await import("../src/host/serverProfiles.ts");

const { resolveHostConfig, setActiveHostConfig } = await import("../src/host/config.ts");
const { HttpHostApi } = await import("../src/host/http.ts");

test("normalizeServerUrl：支持裸内网 IP、裸域名与去尾斜杠", () => {
  assert.deepEqual(normalizeServerUrl("192.168.1.50:8080/"), {
    ok: true,
    url: "http://192.168.1.50:8080",
  });
  assert.deepEqual(normalizeServerUrl("rein.mydomain.com///"), {
    ok: true,
    url: "https://rein.mydomain.com",
  });
  assert.deepEqual(normalizeServerUrl("http://127.0.0.1:18091/"), {
    ok: true,
    url: "http://127.0.0.1:18091",
  });
  assert.equal(normalizeServerUrl("").ok, false);
  assert.equal(normalizeServerUrl("ftp://example.com").ok, false);
});

test("generateAccountId 与 generateDeviceId 产出合法 UUID 前缀标识", () => {
  const acc = generateAccountId();
  const dev = generateDeviceId();
  assert.equal(isValidPrefixedId(acc, "acc_"), true);
  assert.equal(isValidPrefixedId(dev, "dev_"), true);
  assert.equal(isValidPrefixedId("acc_not-a-uuid", "acc_"), false);
  assert.equal(isValidPrefixedId(dev, "acc_"), false);
});

test("validateProfileDraft：开发身份与票据模式分别校验", () => {
  const devAcc = generateAccountId();
  const devId = generateDeviceId();
  const okDev = validateProfileDraft({
    name: "我的 NAS",
    baseUrl: "192.168.1.20:8080",
    authMode: "insecure-dev",
    accountId: devAcc,
    deviceId: devId,
    ticket: "",
  });
  assert.equal(okDev.ok, true);
  if (okDev.ok) {
    assert.equal(okDev.profile.baseUrl, "http://192.168.1.20:8080");
    assert.equal(okDev.profile.accountId, devAcc);
  }

  const badTicket = validateProfileDraft({
    name: "云服务器",
    baseUrl: "https://rein.example.com",
    authMode: "ticket",
    accountId: "",
    deviceId: devId,
    ticket: "xyz",
  });
  assert.equal(badTicket.ok, false);

  const okTicket = validateProfileDraft({
    name: "云服务器",
    baseUrl: "https://rein.example.com",
    authMode: "ticket",
    accountId: "",
    deviceId: devId,
    ticket: "7b7d",
  });
  assert.equal(okTicket.ok, true);
});

test("服务器列表增删、切换与内置服保护", () => {
  let state = defaultServerProfilesState();
  assert.equal(state.profiles.length, 1);
  assert.equal(activeServerProfile(state).id, DEFAULT_LOCAL_SERVER_ID);

  // 内置服不可删除
  state = removeServerProfile(state, DEFAULT_LOCAL_SERVER_ID);
  assert.equal(state.profiles.length, 1);

  const custom = validateProfileDraft({
    name: "家庭服务器",
    baseUrl: "http://10.0.0.8:8080",
    authMode: "insecure-dev",
    accountId: generateAccountId(),
    deviceId: generateDeviceId(),
    ticket: "",
  });
  assert.equal(custom.ok, true);
  if (!custom.ok) return;

  state = upsertServerProfile(state, custom.profile, true);
  assert.equal(state.profiles.length, 2);
  assert.equal(activeServerProfile(state).id, custom.profile.id);
  assert.equal(serverHostLabel(custom.profile.baseUrl), "10.0.0.8:8080");

  // 序列化与容错反序列化往返一致
  const restored = parseServerProfiles(serializeServerProfiles(state));
  assert.equal(restored.activeId, custom.profile.id);
  assert.equal(restored.profiles.length, 2);

  // 删除当前激活的自定义服后自动回退内置本机服
  const afterRemove = removeServerProfile(restored, custom.profile.id);
  assert.equal(afterRemove.activeId, DEFAULT_LOCAL_SERVER_ID);
  assert.equal(afterRemove.profiles.length, 1);
});

test("parseServerProfiles：损坏 JSON 与缺失内置服均安全恢复", () => {
  const fromCorrupt = parseServerProfiles("{bad json");
  assert.equal(fromCorrupt.activeId, DEFAULT_LOCAL_SERVER_ID);
  assert.equal(fromCorrupt.profiles.length, 1);

  const fromEmpty = parseServerProfiles(JSON.stringify({ activeId: "missing", profiles: [] }));
  assert.equal(fromEmpty.activeId, DEFAULT_LOCAL_SERVER_ID);
  assert.equal(fromEmpty.profiles.length, 1);
});

test("setActiveHostConfig 热切换立即生效，且 __REIN_HOST__ 优先级更高", () => {
  const customProfile = {
    id: "srv_test",
    name: "测试个人服",
    baseUrl: "http://192.168.1.99:8080",
    authMode: "insecure-dev",
    accountId: generateAccountId(),
    deviceId: generateDeviceId(),
    ticket: "",
  };
  setActiveHostConfig(profileToHostConfig(customProfile));
  assert.equal(resolveHostConfig().baseUrl, "http://192.168.1.99:8080");
  assert.equal(resolveHostConfig().accountId, customProfile.accountId);

  globalThis.__REIN_HOST__ = {
    baseUrl: "https://injected.example.com",
    ticket: "7b7d",
  };
  try {
    assert.equal(resolveHostConfig().baseUrl, "https://injected.example.com");
  } finally {
    delete globalThis.__REIN_HOST__;
    setActiveHostConfig(null);
  }
});

test("HttpHostApi.probeServer 与 revokeDevice 正确调用服务端端点", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    const target = String(url);
    if (target.endsWith("/healthz")) {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "rein-server",
          version: "0.1.0",
          protocol_version: 1,
          uptime_ms: 65000,
        }),
        { status: 200 },
      );
    }
    if (target.endsWith("/v1/protocol")) {
      return new Response(
        JSON.stringify({
          protocol_version: 1,
          min_supported_version: 1,
          auth_mode: "ticket",
          env: "production",
          server_store: "sqlite",
          tls_mode: "terminated-by-proxy",
        }),
        { status: 200 },
      );
    }
    if (target.includes("/v1/devices/") && target.endsWith("/revoke")) {
      return new Response(
        JSON.stringify({
          revoked: true,
          device_id: "dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813",
          revoked_at: 1796975908514,
          already_connected: true,
          disconnected: false,
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  try {
    const probe = await HttpHostApi.probeServer("https://rein.example.com/");
    assert.equal(probe.ok, true);
    assert.equal(probe.health?.service, "rein-server");
    assert.equal(probe.protocol?.auth_mode, "ticket");
    assert.equal(probe.protocol?.server_store, "sqlite");

    const api = new HttpHostApi({
      baseUrl: "http://127.0.0.1:8080",
      accountId: generateAccountId(),
      deviceId: "dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813",
    });
    const revoked = await api.revokeDevice("dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813");
    assert.equal(revoked.revoked, true);
    assert.equal(
      calls.some((c) => c.method === "POST" && c.url.includes("/v1/devices/dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813/revoke")),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
