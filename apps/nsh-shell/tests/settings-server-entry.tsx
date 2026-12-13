// 测试入口：验证「我的与设置」页的身份总览、个人服务器管理、探测与设备撤销交互。

import { Text, View, mount, signal } from "nsh";
import * as demo from "../src/demo";
import {
  DEFAULT_LOCAL_ACCOUNT_ID,
  DEFAULT_LOCAL_DEVICE_ID,
  defaultServerProfilesState,
  upsertServerProfile,
  validateProfileDraft,
  type ServerProfileDraft,
  type ServerProfilesState,
} from "../src/host/serverProfiles";
import { SettingsPage } from "../src/pages/SettingsPage";

const INITIAL_STATE: ServerProfilesState = upsertServerProfile(
  defaultServerProfilesState(),
  {
    id: "srv_nas",
    name: "家庭 NAS 服务器",
    baseUrl: "http://192.168.1.88:8080",
    authMode: "insecure-dev",
    accountId: DEFAULT_LOCAL_ACCOUNT_ID,
    deviceId: DEFAULT_LOCAL_DEVICE_ID,
    ticket: "",
    note: "客厅 24 小时 SQLite 节点",
  },
  false,
);

function Harness() {
  const section = signal("account");
  const profiles = signal<ServerProfilesState>(INITIAL_STATE);
  const revokedIds = signal<string[]>([]);
  const probe = signal({
    ok: true,
    baseUrl: "http://127.0.0.1:8080",
    latencyMs: 14,
    health: {
      status: "ok",
      service: "rein-server",
      version: "0.1.0",
      protocol_version: 1,
      uptime_ms: 120_000,
    },
    protocol: {
      protocol_version: 1,
      min_supported_version: 1,
      auth_mode: "insecure-dev",
      env: "dev",
      server_store: "sqlite",
      tls_mode: "disabled",
    },
  });

  const host: demo.SettingsHostFacts = {
    accountId: DEFAULT_LOCAL_ACCOUNT_ID,
    deviceId: DEFAULT_LOCAL_DEVICE_ID,
    connected: true,
    devices: [
      {
        device_id: DEFAULT_LOCAL_DEVICE_ID,
        platform: "windows",
        device_name: "主力工作站",
        app_version: "0.1.0",
        protocol_version: 1,
        capabilities: ["windows.app.launch"],
        capability_version: 1,
        last_seen_at: Date.UTC(2026, 11, 13, 10, 0),
        revoked_at: null,
      },
    ],
    devicesError: false,
    sync: {
      agendaCursor: 12,
      conversationId: "conv_01a25fe3-0000-7000-8000-0000000000ff",
      conversationsFailed: false,
      conversationCursor: 9,
      conversationCursorExact: true,
      timerRevision: 4,
    },
    syncError: false,
  };

  return (
    <View class="flex-col">
      <Text testID="active-server">{`active=${profiles().activeId}`}</Text>
      <Text testID="revoked-list">{`revoked=${revokedIds().join(",")}`}</Text>
      <SettingsPage
        {...demo.demoSettingsProps(demo.initialDemoState(), host)}
        title="我的与设置"
        activeSection={section()}
        onSelectSection={(id) => section.set(id)}
        server={{
          profiles: profiles().profiles,
          activeId: profiles().activeId,
          connected: true,
          probe: probe(),
          onSelectProfile: (id) => profiles.update((cur) => ({ ...cur, activeId: id })),
          onSaveProfile: async (draft: ServerProfileDraft) => {
            const res = validateProfileDraft(draft);
            if (!res.ok) return false;
            profiles.update((cur) => upsertServerProfile(cur, res.profile, true));
            return true;
          },
          onDeleteProfile: (id) =>
            profiles.update((cur) => ({
              ...cur,
              profiles: cur.profiles.filter((p) => p.id !== id),
            })),
          onProbeUrl: async (baseUrl) => ({
            ...probe(),
            baseUrl,
            latencyMs: 9,
          }),
          onReconnect: () => undefined,
        }}
        onRevokeDevice={(deviceId) => revokedIds.update((cur) => [...cur, deviceId])}
      />
    </View>
  );
}

mount(Harness);
