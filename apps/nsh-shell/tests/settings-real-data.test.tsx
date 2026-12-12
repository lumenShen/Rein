// 设置页「真实数据投影」的验收。
//
// 这一页之前显示的是 `DEMO_DEVICES` / `DEMO_CURSORS` / 编造的邮箱：看起来像真的，
// 但没有一条来自服务端。这里钉住三件事：
// - 读不到的值显示 `—`（`0` 是一个具体断言，不能拿来占位）；
// - 「没有设备」「正在读取」「读取失败」是三种不同状态；
// - 账号只显示真实 id（短形式可见、完整 id 进 accessibilityLabel），不编造邮箱。

import { expect, open, test } from "nsh/test";

import * as demo from "../src/demo";
import type { DeviceDto } from "../src/host/http";
import type { SettingsSectionView } from "../src/pages/SettingsPage";

type DevicesSection = Extract<SettingsSectionView, { kind: "devices" }>;
type KeyValuesSection = Extract<SettingsSectionView, { kind: "keyValues" }>;

const ACCOUNT = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";
const CONVERSATION = "conv_01a25fe3-0000-7000-8000-0000000000ff";

function device(overrides: Partial<DeviceDto> = {}): DeviceDto {
  return {
    device_id: "dev_01a25fe3-0000-7000-8000-000000000001",
    platform: "windows",
    device_name: "工作台式机",
    app_version: "0.8.1",
    protocol_version: 1,
    capabilities: ["windows.app.launch", "windows.screen.capture"],
    capability_version: 1,
    last_seen_at: Date.UTC(2026, 11, 11, 7, 30),
    revoked_at: null,
    ...overrides,
  };
}

function host(overrides: Partial<demo.SettingsHostFacts> = {}): demo.SettingsHostFacts {
  return {
    accountId: ACCOUNT,
    connected: true,
    devices: [],
    devicesError: false,
    sync: {
      agendaCursor: 7,
      conversationId: CONVERSATION,
      conversationsFailed: false,
      conversationCursor: 41,
      conversationCursorExact: true,
      timerRevision: 18,
    },
    syncError: false,
    ...overrides,
  };
}

function sections(facts: demo.SettingsHostFacts): readonly SettingsSectionView[] {
  return demo.demoSettingsProps(demo.initialDemoState(), facts).sections;
}

function devicesSection(facts: demo.SettingsHostFacts): DevicesSection {
  const section = sections(facts).find((item) => item.kind === "devices");
  if (!section || section.kind !== "devices") {
    throw new Error("设置页缺少「账号与设备」分区");
  }
  return section;
}

function syncSection(facts: demo.SettingsHostFacts): KeyValuesSection {
  const section = sections(facts).find(
    (item) => item.kind === "keyValues" && item.title === "同步状态",
  );
  if (!section || section.kind !== "keyValues") {
    throw new Error("设置页缺少「同步状态」分区");
  }
  return section;
}

test("已读到但没有设备：显示「暂无已注册设备」", () => {
  const section = devicesSection(host());
  expect(section.devices.length).toBe(0);
  expect(section.emptyHint).toBe("暂无已注册设备");
  expect(section.error).toBe(undefined);
  expect(section.loading).toBe(false);
});

test("读取失败不是「没有设备」：给出错误文案（界面据此显示重试）", () => {
  const section = devicesSection(host({ devices: null, devicesError: true }));
  expect(section.error).toBe("无法读取设备列表");
  expect(section.loading).toBe(false);
});

test("还没读到：是「正在读取」，不是「没有设备」", () => {
  const section = devicesSection(host({ devices: null, devicesError: false }));
  expect(section.loading).toBe(true);
  expect(section.error).toBe(undefined);
});

test("设备行用真实字段：名称 / 平台 / 能力 / 最近活动", () => {
  const section = devicesSection(host({ devices: [device()] }));
  const first = section.devices[0];
  expect(first.name).toBe("工作台式机");
  expect(first.platformLabel).toBe("windows");
  expect(first.capsLabel).toBe("windows.app.launch · windows.screen.capture");
  expect(first.statusLabel.startsWith("最近活动 ")).toBe(true);
  expect(first.statusTone).toBe("ok");
});

test("已撤销设备显示「已撤销」，不显示一个服务端从未观测过的「在线/离线」", () => {
  const section = devicesSection(
    host({ devices: [device({ revoked_at: Date.UTC(2026, 11, 11, 8, 0) })] }),
  );
  const first = section.devices[0];
  expect(first.statusTone).toBe("warn");
  expect(first.statusLabel.startsWith("已撤销 ")).toBe(true);
});

test("没有上报能力的设备如实写「无上报能力」", () => {
  const section = devicesSection(host({ devices: [device({ capabilities: [] })] }));
  expect(section.devices[0].capsLabel).toBe("无上报能力");
});

test("账号：短形式可见，完整 id 进 accessibilityLabel（没有邮箱）", () => {
  const section = devicesSection(host());
  expect(section.accountLabel).toBe("acc_01a25fe3…d813");
  expect(section.accountAriaLabel).toBe(ACCOUNT);
  expect(String(section.accountLabel).includes("@")).toBe(false);
});

test("同步状态：三条流用真实高水位，未知显示 — 而不是 0", () => {
  const ready = syncSection(host());
  expect(ready.rows.map((row) => row.key).join(" | ")).toBe(
    "agenda:acc_01a25fe3…d813 | conv:conv_01a25fe3…00ff | timer:main",
  );
  expect(ready.rows.map((row) => row.value).join(" | ")).toBe("7 | 41 | rev 18");

  const unknown = syncSection(host({ sync: null, syncError: true }));
  expect(unknown.rows.map((row) => row.value).join(" | ")).toBe("— | — | rev —");
  expect(unknown.footnote).toContain("—");
});

test("没有会话：conv 行说明「无会话」，数值是 — 而不是 0", () => {
  const section = syncSection(
    host({
      sync: {
        agendaCursor: 0,
        conversationId: null,
        conversationsFailed: false,
        conversationCursor: null,
        conversationCursorExact: true,
        timerRevision: 0,
      },
    }),
  );
  expect(section.rows[1].key).toBe("conv:（无会话）");
  expect(section.rows[1].value).toBe("—");
  // agenda / timer 的 0 是真实值（流上没有事件 / revision 0），照实显示 0。
  expect(section.rows[0].value).toBe("0");
  expect(section.rows[2].value).toBe("rev 0");
});

test("会话列表读取失败与会话为空是两件事", () => {
  const section = syncSection(
    host({
      sync: {
        agendaCursor: 3,
        conversationId: null,
        conversationsFailed: true,
        conversationCursor: null,
        conversationCursorExact: true,
        timerRevision: 2,
      },
    }),
  );
  expect(section.rows[1].key).toBe("conv:（会话列表读取失败）");
  expect(section.rows[1].value).toBe("—");
});

test("没有 run 流：壳没有读 run 游标的入口，就不显示它", () => {
  const keys = syncSection(host()).rows.map((row) => row.key);
  expect(keys.some((key) => key.startsWith("run:"))).toBe(false);
});

test("底部账号：设备数用真实条数；读不到写「设备数未知」，不写 0", () => {
  const two = demo.demoAccount({
    accountId: ACCOUNT,
    connected: true,
    deviceCount: 2,
    devicesError: false,
  });
  expect(two.nameLabel).toBe("acc_01a25fe3…d813");
  expect(two.subLabel).toBe("已登录 · 2 台设备");
  expect(two.nameLabel.includes("@")).toBe(false);

  const unknown = demo.demoAccount({
    accountId: ACCOUNT,
    connected: true,
    deviceCount: null,
    devicesError: true,
  });
  expect(unknown.subLabel).toBe("已登录 · 设备数未知（读取失败）");

  const offline = demo.demoAccount({
    accountId: ACCOUNT,
    connected: false,
    deviceCount: null,
    devicesError: false,
  });
  expect(offline.subLabel).toBe("未连接宿主");
});

// 下面这份 payload 是 `GET /v1/devices` 的真实响应（ticket 模式 + 设备自动注册，
// 2026-12-11 抓取），不是按记忆写的形状：服务端没有任何 `online` 字段。
const REAL_RESPONSE = [
  {
    app_version: "0.1.0",
    capabilities: [] as string[],
    capability_version: 0,
    device_id: "dev_2180addb-bd8e-4d6d-a8b0-47c033c839af",
    device_name: "dev_2180addb-bd8e-4d6d-a8b0-47c033c839af",
    last_seen_at: 1796975916359,
    platform: "windows",
    protocol_version: 1,
    revoked_at: null as number | null,
  },
  {
    app_version: "0.1.0",
    capabilities: [] as string[],
    capability_version: 0,
    device_id: "dev_b7753375-2c8a-4719-bfd5-530457272605",
    device_name: "dev_b7753375-2c8a-4719-bfd5-530457272605",
    last_seen_at: 1796975885959,
    platform: "windows",
    protocol_version: 1,
    revoked_at: 1796975908514 as number | null,
  },
];

test("真实 /v1/devices 响应能直接投影：一在线一撤销，空能力如实显示", () => {
  const section = devicesSection(host({ devices: REAL_RESPONSE }));
  expect(section.devices.length).toBe(2);
  expect(section.devices[0].id).toBe("dev_2180addb-bd8e-4d6d-a8b0-47c033c839af");
  expect(section.devices[0].capsLabel).toBe("无上报能力");
  expect(section.devices[0].statusTone).toBe("ok");
  expect(section.devices[1].statusTone).toBe("warn");
  expect(section.devices[1].statusLabel.startsWith("已撤销 ")).toBe(true);
});

test("读取失败的界面：错误文案 + 重试入口 + 禁用按钮（真实 SettingsPage）", async () => {
  const app = await open("./settings-error-entry.tsx", { platform: "windows", width: 1280, height: 900 });
  const texts = app.texts();
  // 失败 ≠ 空列表：文案必须说「无法读取」，且给出重试入口。
  expect(texts).toContain("无法读取设备列表");
  expect(texts).toContain("这不代表「没有设备」：请求没有拿到结果。");
  // 三条流都没读到：agenda / conv 显示 —，timer 显示 rev —，一个 0 都没有。
  expect(texts.filter((text) => text === "—").length).toBe(2);
  expect(texts).toContain("rev —");
  expect(texts).not.toContain("0");
  expect(texts).toContain("无法读取同步状态：游标未知，显示 — 而不是 0（0 是一个具体的断言）。");
  // 「清除本机缓存」必须是禁用态（点了没反应的按钮比禁用的按钮更糟）。
  expect(app.enabled("text:清除本机缓存（未实现）")).toBe(false);
  // 重试按钮真的接上了动作，不是装饰。
  await app.press("重试读取设备列表");
  await app.wait(100);
  expect(app.texts()).toContain("retries=1");
});

test("没有账号 id（ticket 模式）：显示账号未知，不编一个", () => {
  const rail = demo.demoAccount({
    accountId: null,
    connected: false,
    deviceCount: null,
    devicesError: false,
  });
  expect(rail.nameLabel).toBe("账号未知");
  const section = devicesSection(host({ accountId: null }));
  expect(section.accountLabel).toBe("账号未知");
});
