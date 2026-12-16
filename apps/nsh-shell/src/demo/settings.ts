// 设置页的数据投影：设备、同步状态、账号、隐私说明、主题。
//
// 为什么单独成文件：设置页是**唯一**一个「显示宿主事实」而不是「显示业务数据」
// 的页面。它的数字全部来自 GET /v1/devices 与各流的 cursor，
// 一旦和日程投影混在一起，就很容易有人顺手塞一个演示值进来——
// UI 审计发现的 `Pixel 8 · 在线` 与 `acc_0190…0001 128` 就是这么来的。

import type { DeviceDto } from "../host/http";
import {
  GLASS_DIVISORS,
  choiceIdForDivisor,
  choiceIdForQuality,
  glassDivisorLabel,
  glassQualityLabel,
} from "../lib/glass";
import { glassSamplingNote, glassStatusLabel } from "../lib/glassRuntime";
import type { DemoState, SettingsHostFacts } from "./types";
import type {
  SettingsDeviceView,
  SettingsKeyValueView,
  SettingsPageProps,
  SettingsSectionView,
} from "../pages/SettingsPage";

/**
 * 未知值的统一占位。
 *
 * 刻意不是 `0`、不是 `—` 的变体、也不是空串：`0` 是一个具体断言（「确实是零」），
 * 空串看起来像渲染失败，而 `—` 明确表示「不知道」。UI 审计里所有
 * 「假数据冒充真实」的问题，起点都是把未知写成了已知。
 */
export const UNKNOWN_VALUE = "—";

export function shortId(id: string): string {
  const dash = id.indexOf("-");
  const head = dash > 0 ? id.slice(0, dash) : id;
  if (id.length <= head.length + 5) {
    return id;
  }
  return `${head}…${id.slice(-4)}`;
}

function shortStamp(atMs: number): string {
  const at = new Date(atMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function toSettingsDevice(device: DeviceDto, currentDeviceId?: string | null): SettingsDeviceView {
  const revokedAt = device.revoked_at;
  return {
    id: device.device_id,
    name: device.device_name,
    platformLabel: device.platform,
    capsLabel:
      device.capabilities.length > 0 ? device.capabilities.join(" · ") : "无上报能力",
    statusLabel:
      revokedAt === null
        ? `最近活动 ${shortStamp(device.last_seen_at)}`
        : `已撤销 ${shortStamp(revokedAt)}`,
    statusTone: revokedAt === null ? "ok" : "warn",
    revoked: revokedAt !== null,
    isCurrent: currentDeviceId !== null && currentDeviceId !== undefined && device.device_id === currentDeviceId,
  };
}

/**
 * 画面档位 / 分辨率除数：两条**客户端偏好**，不是宿主事实。
 *
 * 单独成函数而不是塞进 `sections` 字面量：这两条只有壳自己知道（`glassRuntime` 的信号），
 * 放在字面量里会和「设备 / 游标 / 隐私」这些来自服务端的行混在一起，读代码的人分不清
 * 哪一行改一下就真的会改变行为。
 */
function glassChoiceSections(state: DemoState): SettingsSectionView[] {
  return [
    {
      kind: "choice",
      title: "画面档位",
      note: "低：不透明底；中：背景模糊；高：液态玻璃",
      ariaLabel: "画面档位",
      items: [
        { id: choiceIdForQuality("low"), label: "低", pressed: state.glassQuality === "low" },
        { id: choiceIdForQuality("medium"), label: "中", pressed: state.glassQuality === "medium" },
        { id: choiceIdForQuality("high"), label: "高", pressed: state.glassQuality === "high" },
      ],
      currentLabel: glassQualityLabel(state.glassQuality),
      // 「当前」由运行时算：用户选了高、但机器画不了背景滤镜时，这里会写「自动降级」，
      // 而不是让界面假装还在画液态玻璃。
      footnote: `${glassStatusLabel()}。高 = 折射层（模糊 + 边缘位移 + 色散 + 镜面，无着色器时退回背景模糊）；中 = 背景模糊；低 = 不透明底。`,
    },
    {
      kind: "choice",
      title: "分辨率除数",
      note: "背景滤镜的采样粒度：1 = 全采样，4 = 最省电",
      ariaLabel: "分辨率除数",
      items: GLASS_DIVISORS.map((divisor) => ({
        id: choiceIdForDivisor(divisor),
        label: glassDivisorLabel(divisor),
        pressed: state.glassDivisor === divisor,
      })),
      currentLabel: glassSamplingNote(state.glassDivisor),
      footnote:
        "除数作用在模糊核（半径 / 除数）、折射采样数（1× 12 / 2× 8 / 4× 5）与着色器渲染比例上，越大越省电、背景越清透。档位为「低」时不画滤镜，除数不生效。",
    },
  ];
}

export function demoSettingsProps(state: DemoState, host: SettingsHostFacts): SettingsPageProps {
  const sync = host.sync;
  const agendaCursor = sync?.agendaCursor ?? null;
  const conversationId = sync?.conversationId ?? null;
  const conversationCursor = sync?.conversationCursor ?? null;
  const timerRevision = sync?.timerRevision ?? null;
  /** 未知一律渲染成 `—`：`0` 是一个具体的断言（「这条流上没有事件」），不能拿来表示「读不到」。 */
  const numberText = (value: number | null) => (value === null ? UNKNOWN_VALUE : String(value));

  // 会话那一行的「流 id」本身也要如实说明：
  // - 列表读不到 → 不知道最近会话是谁；
  // - 列表读到了但没有会话 → 这条流不存在（不是 cursor=0）。
  const conversationKey =
    sync !== null && sync.conversationsFailed
      ? "conv:（会话列表读取失败）"
      : conversationId !== null
        ? `conv:${shortId(conversationId)}`
        : "conv:（无会话）";
  const conversationValue =
    conversationCursor === null
      ? UNKNOWN_VALUE
      : sync?.conversationCursorExact === false
        ? `≥${conversationCursor}`
        : String(conversationCursor);

  const syncFootnote = (): string => {
    if (sync === null) {
      return host.syncError
        ? "无法读取同步状态：游标未知，显示 — 而不是 0（0 是一个具体的断言）。"
        : "正在读取宿主游标…";
    }
    if (host.syncError) {
      return "无法读取同步状态：游标未知，显示 — 而不是 0（0 是一个具体的断言）。";
    }
    const missing =
      agendaCursor === null ||
      timerRevision === null ||
      sync.conversationsFailed ||
      (conversationId !== null && conversationCursor === null);
    if (missing) {
      return "部分流读不到：— 表示未知，不能拿 0 占位。";
    }
    if (sync.conversationCursorExact === false) {
      return "conv 行是下界（≥）：消息超过单次读取上限，真实高水位更大。";
    }
    return "agenda / conv 是流高水位，timer:main 是服务端 revision；壳只展示当前值。";
  };

  const syncRows: SettingsKeyValueView[] = [
    {
      key: `agenda:${host.accountId === null ? "（账号未知）" : shortId(host.accountId)}`,
      value: numberText(agendaCursor),
    },
    { key: conversationKey, value: conversationValue },
    // 只列真实存在的三条流。`run:<id>` 曾经出现在这里，但壳没有任何读 run 游标的入口，
    // 那一行的数值只能是编出来的——界面上没有读取路径的东西，就不该出现在「同步状态」里。
    { key: "timer:main", value: `rev ${numberText(timerRevision)}` },
  ];

  const sections: SettingsSectionView[] = [
    {
      kind: "devices",
      title: "账号与设备",
      note: "一条连接只绑定一个账号 + 一台设备",
      // 服务端没有邮箱字段：这里只显示账号 id 的短形式，完整 id 进 accessibilityLabel。
      accountLabel: host.accountId === null ? "账号未知" : shortId(host.accountId),
      accountAriaLabel: host.accountId ?? "账号未知（连接没有账号 id）",
      devices: host.devices === null ? [] : host.devices.map((d) => toSettingsDevice(d, host.deviceId)),
      error: host.devicesError ? "无法读取设备列表" : undefined,
      loading: host.devices === null && !host.devicesError,
      emptyHint: "暂无已注册设备",
    },
    {
      kind: "keyValues",
      title: "同步状态",
      note: "每流独立 seq / cursor",
      rows: syncRows,
      footnote: syncFootnote(),
    },
    {
      kind: "keyValues",
      title: "隐私说明",
      note: "数据在哪、谁能看、怎么拿走、怎么删",
      rows: [
        {
          key: "存储位置",
          value: host.localMode
            ? "本机持久化存储（rein.local.v1），连接服务器后按需同步"
            : "本机持久化存储 + 你连接的 Rein 服务端（SQLite 持久化或内存后端）",
        },
        { key: "传输安全", value: "本机模式不产生业务网络流量；公网自托管应置于 HTTPS 反向代理之后" },
        { key: "第三方", value: "仅在你主动配置外部 AI 模型服务商时向对应接口发请求" },
        { key: "取回数据", value: "数据与安全 → 导出数据（NDJSON，不含明文 API Key）" },
        { key: "删除数据", value: "数据与安全 → 删除账号数据（不可逆）" },
      ],
      footnote: host.localMode
        ? "当前为本机模式：日程、专注、训练、AI 对话与插件配置全部落在本机，离线也能完整使用。"
        : "所有核心数据均优先落在本机副本中，连接服务器作为可选的跨设备同步能力。",
    },
    {
      kind: "actions",
      title: "数据与安全",
      note: "导出可用",
      actions: [
        // 两个能力缺一不可，且 `capabilities` 是**整体替换**默认权限集：
        //   application / windows / network.http / fs.write 必须同时声明。
        // `network.http` 的元素是对象 `{ host, port }`——写成字符串会被静默忽略。
        { id: "export", label: "导出数据" },
        {
          id: "wipe",
          label: state.pendingWipe ? "再点一次确认删除账号数据" : "删除账号数据",
        },
        // 壳没有本地业务缓存（每次从宿主读），「清除本机缓存」没有可清的对象。
        // 一个点了没反应的按钮比一个禁用的按钮更糟，所以这里禁用并在标签上写明未实现。
        { id: "clear-cache", label: "清除本机缓存（未实现）", disabled: true },
      ],
      footnote:
        "导出写入应用数据目录的 rein-export.ndjson（单文件上限 8 MiB）。本机缓存未实现：壳不缓存业务数据，没有可清除的内容。",
    },
    {
      kind: "choice",
      title: "外观与窗口",
      note: "主题跟随系统，或强制浅色 / 深色",
      ariaLabel: "主题",
      items: [
        { id: "system", label: "跟随系统", pressed: state.theme === "system" },
        { id: "light", label: "浅色", pressed: state.theme === "light" },
        { id: "dark", label: "深色", pressed: state.theme === "dark" },
      ],
      currentLabel:
        state.theme === "system" ? "跟随系统" : state.theme === "light" ? "浅色" : "深色",
      footnote: "窗口控件由平台绘制：Windows 右上角、macOS 左上角。",

    },
  ];
  return {
    title: "设置",
    note: "壳只展示服务端数据；账号、设备与游标都不在客户端缓存。",
    sections: [...sections, ...glassChoiceSections(state)],
    onAction: () => undefined,
    onChoice: () => undefined,
  };
}
