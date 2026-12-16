// 「我的与设置」页：身份与账号、个人/本机服务器连接管理、设备管理与撤销、同步状态、数据与安全、外观与窗口。
//
// 设计原则：
// - 只展示真实可观测事实：未知一律显示 `—`，不编造邮箱、在线态或 0；
// - 交互闭环：所有服务器切换、地址探测、设备撤销、数据导出与清理都给出即时可见反馈；
// - 保持纯视图模型入口：外部不传 `server` 等扩展 props 时退化为轻量设置页，兼容既有测试脚手架。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { GlassSurface } from "../components/GlassSurface";
import { Icon } from "../components/Icon";
import type { ServerProbeResult } from "../host/http";
import {
  DEFAULT_LOCAL_ACCOUNT_ID,
  DEFAULT_LOCAL_DEVICE_ID,
  SERVER_PRESETS,
  generateAccountId,
  generateDeviceId,
  normalizeServerUrl,
  serverHostLabel,
  validateProfileDraft,
  type ServerAuthMode,
  type ServerProfile,
  type ServerProfileDraft,
} from "../host/serverProfiles";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../theme";

export interface SettingsDeviceView {
  readonly id: string;
  readonly name: string;
  readonly platformLabel: string;
  readonly capsLabel: string;
  /**
   * 状态文字。服务端没有「在线」字段（只有 `last_seen_at` 与 `revoked_at`，且没有心跳），
   * 所以这里显示能取证的状态（「已撤销 …」/「最近活动 …」），而不是猜一个在线/离线。
   */
  readonly statusLabel: string;
  /** 状态色调：`ok` 可用、`warn` 已撤销。 */
  readonly statusTone: "ok" | "warn";
  /** 是否已撤销（已撤销设备不再显示撤销按钮）。 */
  readonly revoked?: boolean;
  /** 是否与当前连接配置的 deviceId 一致。 */
  readonly isCurrent?: boolean;
}

export interface SettingsKeyValueView {
  readonly key: string;
  readonly value: string;
}

export interface SettingsActionView {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SettingsChoiceItemView {
  readonly id: string;
  readonly label: string;
  readonly pressed?: boolean;
}

export interface SettingsNotice {
  readonly ok: boolean;
  readonly text: string;
}

export interface SettingsServerPanelProps {
  readonly profiles: readonly ServerProfile[];
  readonly activeId: string;
  readonly connected: boolean;
  /**
   * 是否处于本机模式。
   *
   * 与 `connected` 分开：本机模式是**正常状态**（数据在本机、功能可用），
   * 用「未连接」的警示色会让用户以为出了故障。
   */
  readonly localMode?: boolean;
  /** 用户主动选择了仅本机使用（启动不自动连服务器）。 */
  readonly offlineOnly?: boolean;
  /** 本机待同步条数的摘要（横幅/卡片里的一句话）。 */
  readonly pending?: string | null;
  readonly injectedByHost?: boolean;
  readonly probe?: ServerProbeResult | null;
  readonly probing?: boolean;
  readonly switching?: boolean;
  readonly notice?: SettingsNotice | null;
  readonly onSelectProfile: (id: string) => void;
  readonly onSaveProfile: (draft: ServerProfileDraft) => Promise<boolean>;
  readonly onDeleteProfile: (id: string) => void;
  readonly onProbeUrl: (baseUrl: string) => Promise<ServerProbeResult>;
  readonly onReconnect: () => void;
  /** 主动断开服务器并切换到仅本机使用。 */
  readonly onDisconnectLocal?: () => void;
  /** 手动触发一次与服务器的同步（未连接时自动连接并同步）。 */
  readonly onSyncNow?: () => void;
}

export type SettingsSectionView =
  | {
      readonly kind: "devices";
      readonly title: string;
      readonly note?: string;
      /** 账号行的可见文字（短形式）；完整 id 在 `accountAriaLabel`。 */
      readonly accountLabel?: string;
      readonly accountAriaLabel?: string;
      readonly devices: readonly SettingsDeviceView[];
      /** 读取失败：显示错误与重试，而不是「暂无设备」。 */
      readonly error?: string;
      /** 正在读取：与「已读到，但没有设备」区分。 */
      readonly loading?: boolean;
      /** 已读到但为空时的文案。 */
      readonly emptyHint?: string;
    }
  | {
      readonly kind: "keyValues";
      readonly title: string;
      readonly note?: string;
      readonly rows: readonly SettingsKeyValueView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "actions";
      readonly title: string;
      readonly note?: string;
      readonly actions: readonly SettingsActionView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "choice";
      readonly title: string;
      readonly note?: string;
      readonly ariaLabel: string;
      readonly items: readonly SettingsChoiceItemView[];
      readonly currentLabel?: string;
      readonly footnote?: string;
    };

export interface SettingsAppUpdateProps {
  readonly currentVersion: string;
  readonly checking: boolean;
  readonly hasUpdate: boolean;
  readonly latestVersion: string | null;
  readonly statusMessage: string | null;
  readonly errorMessage: string | null;
  readonly onCheckUpdate: () => void;
  readonly onOpenUpdateDialog: () => void;
}

export interface SettingsPageProps {
  readonly title: string;
  readonly note?: string;
  readonly sections: readonly SettingsSectionView[];
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
  /** 窄窗口：卡片变玻璃材质，标题/按钮/分段控件放大，设备状态胶囊隐藏 */
  readonly narrow?: boolean;
  /** 当前聚焦分区（`"all" | "account" | "server" | "sync" | "data" | "appearance"`）。省略时全部展示。 */
  readonly activeSection?: string;
  readonly onSelectSection?: (sectionId: string) => void;
  /** 服务器连接与个人服务器管理。 */
  readonly server?: SettingsServerPanelProps;
  /** 应用版本与更新状态（省略时不显示更新卡片，兼容轻量脚手架）。 */
  readonly appUpdate?: SettingsAppUpdateProps;
  /** 设备撤销与反馈。 */
  readonly deviceNotice?: SettingsNotice | null;
  readonly revokingDeviceId?: string | null;
  readonly onRevokeDevice?: (deviceId: string) => void;
  /** 数据导出与删除账号反馈。 */
  readonly dataNotice?: SettingsNotice | null;
  readonly pendingWipe?: boolean;
  readonly onCancelWipe?: () => void;
  /** 全局刷新（重新探测服务器、设备与游标）。 */
  readonly syncing?: boolean;
  readonly onRefreshAll?: () => void;
}

type DevicesSectionView = Extract<SettingsSectionView, { kind: "devices" }>;
type KeyValuesSectionView = Extract<SettingsSectionView, { kind: "keyValues" }>;
type ActionsSectionView = Extract<SettingsSectionView, { kind: "actions" }>;
type ChoiceSectionView = Extract<SettingsSectionView, { kind: "choice" }>;

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

const SECTION_TABS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "account", label: "我的与账号" },
  { id: "server", label: "服务器" },
  { id: "sync", label: "同步" },
  { id: "data", label: "数据安全" },
  { id: "appearance", label: "外观" },
  { id: "all", label: "全部" },
];

function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

function buttonStyle(narrow: boolean, tone: "default" | "primary" | "danger" = "default"): ViewStyle {
  const c = palette();
  const bg =
    tone === "primary" ? c.accent : tone === "danger" ? c.dangerSoft : c.ctlBg;
  return {
    height: narrow ? 40 : 28,
    paddingLeft: narrow ? 14 : 11,
    paddingRight: narrow ? 14 : 11,
    gap: 6,
    borderRadius: narrow ? 20 : METRICS.radiusCtl,
    backgroundColor: bg,
    boxShadow: tone === "default" ? c.ctlShadow : undefined,
  };
}

function inputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 42 : 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: narrow ? 10 : METRICS.radiusCtl,
    backgroundColor: c.ctlBg,
    ...inputThemeColors("solid", narrow),
    fontSize: narrow ? 14 : 12,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
  };
}

function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时 ${min % 60} 分`;
  const days = Math.floor(hr / 24);
  return `${days} 天 ${hr % 24} 小时`;
}

function NoticeBanner(props: { readonly notice: SettingsNotice }) {
  const c = () => palette();
  const fg = () => (props.notice.ok ? c().success : c().danger);
  const bg = () => (props.notice.ok ? c().successSoft : c().dangerSoft);
  return (
    <View
      class="flex-row items-center"
      style={{
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        borderRadius: 10,
        backgroundColor: bg(),
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: fg(), flexShrink: 0 }} />
      <Text style={{ color: fg(), fontSize: 12, flexShrink: 1 }}>{props.notice.text}</Text>
    </View>
  );
}

/** `.rein-card__head`：标题 + 右侧弱化备注或操作。 */
function CardHead(props: {
  readonly title: string;
  readonly note?: string;
  readonly narrow: boolean;
  readonly rightAction?: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean };
}) {
  const c = () => palette();
  return (
    <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
      <View class="flex-col" style={{ gap: 2, minWidth: 0, flexShrink: 1 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: props.narrow ? 15 : 13,
            fontWeight: 600,
          }}
        >
          {props.title}
        </Text>
        {props.note ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{props.note}</Text>
        ) : null}
      </View>
      {props.rightAction ? (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={props.rightAction.label}
          disabled={props.rightAction.disabled === true}
          onPress={props.rightAction.onPress}
          class="flex-row items-center justify-center"
          style={{
            height: props.narrow ? 32 : 26,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: props.narrow ? 16 : METRICS.radiusCtl,
            backgroundColor: c().ctlBg,
            boxShadow: c().ctlShadow,
            flexShrink: 0,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
          disabledStyle={{ opacity: 0.45 }}
        >
          <Text style={{ color: c().label1, fontSize: 11, fontWeight: 500 }}>
            {props.rightAction.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function CardFootnote(props: { readonly text?: string }) {
  return (
    <If when={props.text}>
      {(text) => (
        <Text style={{ color: palette().label2, fontSize: 11, marginTop: 10 }}>{text()}</Text>
      )}
    </If>
  );
}

/**
 * 顶部「我的」身份与连接总览卡。
 *
 * 展示真实身份 ID（支持展开完整 ID，不编造邮箱）、当前服务器状态、认证模式、存储后端与探测延迟，
 * 并提供一键跳转「服务器连接」与刷新入口。
 */
function AccountHeroCard(props: {
  readonly accountLabel: string;
  readonly accountFullId: string;
  readonly server: SettingsServerPanelProps;
  readonly narrow: boolean;
  readonly syncing?: boolean;
  readonly onOpenServer?: () => void;
  readonly onRefreshAll?: () => void;
}) {
  const showFullId = signal(false);
  const c = () => palette();
  const activeProfile = () =>
    props.server.profiles.find((p) => p.id === props.server.activeId) ?? props.server.profiles[0];
  const avatarChar = () => {
    const raw = props.accountFullId || props.accountLabel;
    return raw && raw !== "账号未知" ? raw.slice(0, 1).toUpperCase() : "?";
  };
  const probe = () => props.server.probe ?? null;
  const storeLabel = () => {
    if (props.server.localMode === true && !props.server.connected) {
      return "本机存储（rein.local.v1）";
    }
    const store = probe()?.protocol?.server_store;
    if (store === "sqlite") return "SQLite 持久化";
    if (store === "memory") return "内存后端（重启清空）";
    return store ?? "—";
  };
  const authLabel = () => {
    if (props.server.localMode === true && !props.server.connected) {
      return "仅本机（无需登录）";
    }
    const mode = probe()?.protocol?.auth_mode ?? activeProfile()?.authMode;
    if (mode === "ticket") return "票据认证 (ticket)";
    if (mode === "insecure-dev") return "开发身份 (insecure-dev)";
    return "—";
  };
  const latencyLabel = () => {
    const p = probe();
    if (!p) return "—";
    return p.ok ? `${p.latencyMs} ms` : "不可达";
  };

  return (
    <View style={cardStyle(props.narrow)}>
      <View
        class="flex-row items-center justify-between"
        style={{ gap: 12, flexWrap: "wrap" }}
      >
        <View class="flex-row items-center" style={{ gap: 12, minWidth: 0, flexShrink: 1 }}>
          <View style={{ position: "relative", flexShrink: 0 }}>
            <View
              class="items-center justify-center"
              style={{
                width: props.narrow ? 48 : 44,
                height: props.narrow ? 48 : 44,
                borderRadius: props.narrow ? 24 : 22,
                backgroundImage: c().avatarGrad,
                boxShadow: "0 2px 8px rgba(0,120,240,0.28)",
              }}
            >
              <Text style={{ color: c().onBrand, fontSize: 18, fontWeight: 700 }}>
                {avatarChar()}
              </Text>
            </View>
            <View
              style={{
                position: "absolute",
                right: 0,
                bottom: 0,
                width: 12,
                height: 12,
                borderRadius: 6,
                backgroundColor: props.server.connected
                  ? c().success
                  : props.server.localMode === true
                    ? c().label3
                    : c().warning,
                boxShadow: `0 0 0 2px ${c().ctlBg}`,
              }}
            />
          </View>

          <View class="flex-col" style={{ gap: 3, minWidth: 0, flexShrink: 1 }}>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <Text
                style={{
                  color: c().label1,
                  fontSize: props.narrow ? 16 : 15,
                  fontWeight: 700,
                  fontFamily: MONO_FONT,
                }}
              >
                {props.accountLabel}
              </Text>
              <View
                class="flex-row items-center"
                style={{
                  height: 20,
                  paddingLeft: 8,
                  paddingRight: 8,
                  borderRadius: 10,
                  gap: 5,
                  backgroundColor: props.server.connected
                    ? c().successSoft
                    : props.server.localMode === true
                      ? c().fill3
                      : c().warningSoft,
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: props.server.connected
                      ? c().success
                      : props.server.localMode === true
                        ? c().label2
                        : c().warning,
                  }}
                />
                <Text
                  style={{
                    color: props.server.connected
                      ? c().success
                      : props.server.localMode === true
                        ? c().label2
                        : c().warning,
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  {props.server.connected ? "已连接" : props.server.localMode === true ? "本机模式" : "未连接"}
                </Text>
              </View>
            </View>
            <Text style={{ color: c().label2, fontSize: 12 }}>
              {activeProfile()
                ? `${activeProfile()!.name} · ${serverHostLabel(activeProfile()!.baseUrl)}`
                : "未选择服务器"}
            </Text>
          </View>
        </View>

        {/* 本机模式说明：所有功能本机完整可用，连接服务器是可选同步附加项。 */}
        <If when={props.server.localMode === true && props.server.connected !== true}>
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              gap: 4,
              backgroundColor: c().fill2,
              borderWidth: 1,
              borderColor: c().separator,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
              本机模式 · 全部功能离线完整可用
            </Text>
            <Text style={{ color: c().label2, fontSize: 12, lineHeight: 18 }}>
              日程、专注计时、训练建议与热力图、跑步、AI 助手（支持直连本地 Ollama 或兼容 API）与插件管理均在本机持久化运行。
              登录服务器与多端同步是可选附加功能，连上后自动合并本机数据。
            </Text>
            {props.server.pending ? (
              <Text style={{ color: c().label3, fontSize: 12 }}>{props.server.pending}</Text>
            ) : null}
          </View>
        </If>

        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={showFullId() ? "收起完整身份标识" : "查看完整身份标识"}
            onPress={() => showFullId.set(!showFullId())}
            class="flex-row items-center justify-center"
            style={buttonStyle(props.narrow)}
            hoverStyle={{ backgroundColor: c().fill2 }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>
              {showFullId() ? "收起 ID" : "完整 ID"}
            </Text>
          </View>
          {props.server.onSyncNow ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={props.server.connected ? "立即同步本机与服务器" : "连接服务器并同步"}
              disabled={props.server.switching === true}
              onPress={props.server.onSyncNow}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Icon name="sync" size={13} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>
                {props.server.switching
                  ? "同步中…"
                  : props.server.connected
                    ? "立即同步"
                    : "连接并同步"}
              </Text>
            </View>
          ) : null}
          {props.server.connected && props.server.onDisconnectLocal ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="断开服务器并仅本机使用"
              disabled={props.server.switching === true}
              onPress={props.server.onDisconnectLocal}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={{ color: c().label2, fontSize: 12 }}>仅本机使用</Text>
            </View>
          ) : null}
          {props.onOpenServer ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="切换或配置服务器"
              onPress={props.onOpenServer}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow, "primary")}
              hoverStyle={{ opacity: 0.9 }}
            >
              <Icon name="link" size={13} color={c().accentContrast} />
              <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                切换服务器
              </Text>
            </View>
          ) : null}
          {props.onRefreshAll ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="刷新连接与同步状态"
              disabled={props.syncing === true}
              onPress={props.onRefreshAll}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Icon name="sync" size={13} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>
                {props.syncing ? "刷新中…" : "刷新"}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <If when={showFullId()}>
        <View
          class="flex-col"
          style={{
            marginTop: 12,
            padding: 10,
            borderRadius: 10,
            gap: 6,
            backgroundColor: c().fill3,
          }}
        >
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>完整账号 ID</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {props.accountFullId}
            </Text>
          </View>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>当前设备 ID</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {activeProfile()?.deviceId || "—"}
            </Text>
          </View>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>服务器地址</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {activeProfile()?.baseUrl || "—"}
            </Text>
          </View>
        </View>
      </If>

      {/* 四格真实事实摘要条 */}
      <View
        style={{
          marginTop: 12,
          paddingTop: 12,
          borderTopWidth: 1,
          borderTopColor: c().separator,
          display: "grid",
          gridTemplateColumns: props.narrow ? "1fr 1fr" : "1fr 1fr 1fr 1fr",
          columnGap: 10,
          rowGap: 10,
        }}
      >
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>当前服务器</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 600 }}>
            {activeProfile()?.name ?? "—"}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>认证模式</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
            {authLabel()}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>存储后端</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
            {storeLabel()}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>探测延迟</Text>
          <Text
            style={{
              color:
                probe()?.ok === true
                  ? c().success
                  : probe()?.ok === false
                    ? c().danger
                    : c().label1,
              fontSize: 12,
              fontWeight: 600,
              fontFamily: MONO_FONT,
            }}
          >
            {latencyLabel()}
          </Text>
        </View>
      </View>
    </View>
  );
}

/**
 * 服务器连接与个人服务器管理面板：
 * - 查看并一键切换已保存的服务器（本机开发服 / 个人局域网服 / 自托管 HTTPS）
 * - 实时探测 `/healthz` + `/v1/protocol`，自动识别认证模式与存储后端
 * - 内联表单支持新增 / 编辑 / 删除自定义服务器，随机生成合法 `acc_<uuid>` 与 `dev_<uuid>`
 */
function ServerConnectionCard(props: {
  readonly server: SettingsServerPanelProps;
  readonly narrow: boolean;
}) {
  const formOpen = signal(false);
  const editingId = signal<string | null>(null);
  const draftName = signal("");
  const draftUrl = signal("");
  const draftAuthMode = signal<ServerAuthMode>("insecure-dev");
  const draftAccountId = signal(DEFAULT_LOCAL_ACCOUNT_ID);
  const draftDeviceId = signal(DEFAULT_LOCAL_DEVICE_ID);
  const draftTicket = signal("");
  const draftNote = signal("");
  const formError = signal<string | null>(null);
  const formProbe = signal<ServerProbeResult | null>(null);
  const formProbing = signal(false);
  const saving = signal(false);
  const armedDeleteId = signal<string | null>(null);

  const c = () => palette();

  const openAddForm = () => {
    editingId.set(null);
    draftName.set("");
    draftUrl.set("");
    draftAuthMode.set("insecure-dev");
    draftAccountId.set(generateAccountId());
    draftDeviceId.set(generateDeviceId());
    draftTicket.set("");
    draftNote.set("");
    formError.set(null);
    formProbe.set(null);
    formOpen.set(true);
  };

  const openEditForm = (profile: ServerProfile) => {
    editingId.set(profile.id);
    draftName.set(profile.name);
    draftUrl.set(profile.baseUrl);
    draftAuthMode.set(profile.authMode);
    draftAccountId.set(profile.accountId || DEFAULT_LOCAL_ACCOUNT_ID);
    draftDeviceId.set(profile.deviceId || DEFAULT_LOCAL_DEVICE_ID);
    draftTicket.set(profile.ticket || "");
    draftNote.set(profile.note ?? "");
    formError.set(null);
    formProbe.set(null);
    formOpen.set(true);
  };

  const applyPreset = (preset: (typeof SERVER_PRESETS)[number]) => {
    draftName.set(preset.name);
    draftUrl.set(preset.baseUrl);
    draftAuthMode.set(preset.authMode);
    draftNote.set(preset.note);
    if (preset.authMode === "insecure-dev" && !draftAccountId().trim()) {
      draftAccountId.set(generateAccountId());
    }
    if (!draftDeviceId().trim()) {
      draftDeviceId.set(generateDeviceId());
    }
    formError.set(null);
  };

  const probeDraftUrl = async () => {
    const normalized = normalizeServerUrl(draftUrl());
    if (!normalized.ok) {
      formError.set(normalized.error);
      return;
    }
    draftUrl.set(normalized.url);
    formError.set(null);
    formProbing.set(true);
    try {
      const result = await props.server.onProbeUrl(normalized.url);
      formProbe.set(result);
      // 自动根据服务端 `/v1/protocol` 自述的 auth_mode 切换认证方式
      if (result.ok && result.protocol?.auth_mode === "ticket") {
        draftAuthMode.set("ticket");
      } else if (result.ok && result.protocol?.auth_mode === "insecure-dev") {
        draftAuthMode.set("insecure-dev");
      }
    } finally {
      formProbing.set(false);
    }
  };

  const submitForm = async () => {
    const existing = editingId()
      ? props.server.profiles.find((p) => p.id === editingId())
      : undefined;
    const draft: ServerProfileDraft = {
      id: editingId() ?? undefined,
      name: draftName(),
      baseUrl: draftUrl(),
      authMode: draftAuthMode(),
      accountId: draftAccountId(),
      deviceId: draftDeviceId(),
      ticket: draftTicket(),
      note: draftNote(),
    };
    const checked = validateProfileDraft(draft, existing);
    if (!checked.ok) {
      formError.set(checked.error);
      return;
    }
    formError.set(null);
    saving.set(true);
    try {
      const ok = await props.server.onSaveProfile({
        ...draft,
        id: checked.profile.id,
        baseUrl: checked.profile.baseUrl,
      });
      if (ok) {
        formOpen.set(false);
      }
    } finally {
      saving.set(false);
    }
  };

  return (
    <View class="flex-col" style={{ gap: props.narrow ? 12 : 14 }}>
      <View style={cardStyle(props.narrow)}>
        <CardHead
          title="服务器连接"
          note="支持连接本机开发服、局域网 NAS 或自托管个人 Rein 服务器"
          narrow={props.narrow}
          rightAction={{
            label: formOpen() ? "收起表单" : "+ 添加服务器",
            onPress: () => {
              if (formOpen()) {
                formOpen.set(false);
              } else {
                openAddForm();
              }
            },
          }}
        />

        <If when={props.server.injectedByHost}>
          <View
            style={{
              marginBottom: 10,
              padding: 10,
              borderRadius: 10,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12 }}>
              当前宿主通过启动参数（__REIN_HOST__）固定了连接地址，下方保存的个人服务器将在移除注入参数后生效。
            </Text>
          </View>
        </If>

        <If when={props.server.notice}>
          {(notice) => (
            <View style={{ marginBottom: 10 }}>
              <NoticeBanner notice={notice()} />
            </View>
          )}
        </If>

        {/* 仅本机使用状态栏 / 断开服务器开关 */}
        <If when={props.server.connected && props.server.onDisconnectLocal !== undefined}>
          <View
            class="flex-row items-center justify-between"
            style={{
              marginBottom: 10,
              padding: 10,
              borderRadius: 10,
              gap: 8,
              backgroundColor: c().fill2,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12, flexShrink: 1 }}>
              服务器同步为可选附加能力：你可以随时断开服务器，继续离线完整使用全部功能。
            </Text>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="断开服务器并切换到仅本机模式"
              onPress={props.server.onDisconnectLocal}
              class="flex-row items-center justify-center"
              style={buttonStyle(false)}
              hoverStyle={{ backgroundColor: c().fill3 }}
            >
              <Text style={{ color: c().label1, fontSize: 11 }}>断开并仅本机使用</Text>
            </View>
          </View>
        </If>
        <If when={props.server.offlineOnly === true && !props.server.connected}>
          <View
            style={{
              marginBottom: 10,
              padding: 10,
              borderRadius: 10,
              backgroundColor: c().fill2,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12 }}>
              当前为「仅本机使用」模式（启动时不自动连接服务器）。点击下方任意服务器的「连接」或「重连」即可开启同步。
            </Text>
          </View>
        </If>

        {/* 已保存服务器列表 */}
        <View class="flex-col" style={{ gap: 8 }}>
          <Each of={props.server.profiles} key={(item) => item.id}>
            {(profile) => {
              const isActive = () => profile().id === props.server.activeId;
              const isArmedDelete = () => armedDeleteId() === profile().id;
              return (
                <View
                  class="flex-col"
                  style={{
                    padding: props.narrow ? 12 : 11,
                    borderRadius: 12,
                    gap: 8,
                    backgroundColor: isActive() ? c().accentSoft : c().fill2,
                    boxShadow: isActive()
                      ? `0 0 0 1px ${c().accent}`
                      : `0 0 0 0.5px ${c().separator}`,
                  }}
                >
                  <View
                    class="flex-row items-center justify-between"
                    style={{ gap: 8, flexWrap: "wrap" }}
                  >
                    <View class="flex-row items-center" style={{ gap: 8, minWidth: 0, flexShrink: 1 }}>
                      <View
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          flexShrink: 0,
                          backgroundColor: isActive()
                            ? props.server.connected
                              ? c().success
                              : c().warning
                            : c().label4,
                        }}
                      />
                      <Text
                        class="truncate"
                        style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}
                      >
                        {profile().name}
                      </Text>
                      {isActive() ? (
                        <View
                          style={{
                            paddingLeft: 7,
                            paddingRight: 7,
                            paddingTop: 2,
                            paddingBottom: 2,
                            borderRadius: 99,
                            backgroundColor: c().accent,
                          }}
                        >
                          <Text style={{ color: c().accentContrast, fontSize: 10, fontWeight: 600 }}>
                            当前使用
                          </Text>
                        </View>
                      ) : null}
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 99,
                          backgroundColor: c().fill3,
                        }}
                      >
                        <Text style={{ color: c().label2, fontSize: 10 }}>
                          {profile().authMode === "ticket" ? "票据认证" : "开发身份"}
                        </Text>
                      </View>
                    </View>

                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      {isActive() ? (
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={`重新连接 ${profile().name}`}
                          disabled={props.server.switching === true}
                          onPress={props.server.onReconnect}
                          class="flex-row items-center justify-center"
                          style={buttonStyle(false)}
                          hoverStyle={{ backgroundColor: c().fill2 }}
                          disabledStyle={{ opacity: 0.45 }}
                        >
                          <Text style={{ color: c().label1, fontSize: 11 }}>
                            {props.server.switching ? "连接中…" : "重连"}
                          </Text>
                        </View>
                      ) : (
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={`切换到 ${profile().name}`}
                          disabled={props.server.switching === true}
                          onPress={() => props.server.onSelectProfile(profile().id)}
                          class="flex-row items-center justify-center"
                          style={buttonStyle(false, "primary")}
                          hoverStyle={{ opacity: 0.9 }}
                          disabledStyle={{ opacity: 0.45 }}
                        >
                          <Text style={{ color: c().accentContrast, fontSize: 11, fontWeight: 600 }}>
                            连接
                          </Text>
                        </View>
                      )}

                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`探测 ${profile().name}`}
                        disabled={props.server.probing === true}
                        onPress={() => void props.server.onProbeUrl(profile().baseUrl)}
                        class="flex-row items-center justify-center"
                        style={buttonStyle(false)}
                        hoverStyle={{ backgroundColor: c().fill2 }}
                        disabledStyle={{ opacity: 0.45 }}
                      >
                        <Text style={{ color: c().label1, fontSize: 11 }}>
                          {props.server.probing ? "探测中…" : "探测"}
                        </Text>
                      </View>

                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`编辑 ${profile().name}`}
                        onPress={() => openEditForm(profile())}
                        class="flex-row items-center justify-center"
                        style={buttonStyle(false)}
                        hoverStyle={{ backgroundColor: c().fill2 }}
                      >
                        <Text style={{ color: c().label1, fontSize: 11 }}>编辑</Text>
                      </View>

                      {profile().builtin ? null : (
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={
                            isArmedDelete()
                              ? `确认删除 ${profile().name}`
                              : `删除 ${profile().name}`
                          }
                          onPress={() => {
                            if (isArmedDelete()) {
                              armedDeleteId.set(null);
                              props.server.onDeleteProfile(profile().id);
                            } else {
                              armedDeleteId.set(profile().id);
                            }
                          }}
                          class="flex-row items-center justify-center"
                          style={buttonStyle(false, isArmedDelete() ? "danger" : "default")}
                          hoverStyle={{ backgroundColor: c().dangerSoft }}
                        >
                          <Text
                            style={{
                              color: isArmedDelete() ? c().dangerText : c().label2,
                              fontSize: 11,
                              fontWeight: isArmedDelete() ? 600 : 400,
                            }}
                          >
                            {isArmedDelete() ? "确认删除" : "删除"}
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>

                  <Text
                    style={{
                      color: c().label1,
                      fontSize: 12,
                      fontFamily: MONO_FONT,
                    }}
                  >
                    {profile().baseUrl}
                  </Text>

                  {profile().note ? (
                    <Text style={{ color: c().label2, fontSize: 11 }}>{profile().note}</Text>
                  ) : null}
                </View>
              );
            }}
          </Each>
        </View>

        {/* 新增 / 编辑个人服务器表单 */}
        <If when={formOpen()}>
          <View
            class="flex-col"
            style={{
              marginTop: 12,
              padding: props.narrow ? 12 : 14,
              borderRadius: 12,
              gap: 10,
              backgroundColor: c().fill2,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                {editingId() ? "编辑服务器配置" : "添加可用 / 个人服务器"}
              </Text>
              <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                <Each of={SERVER_PRESETS} key={(p) => p.id}>
                  {(preset) => (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`填入模板 ${preset().label}`}
                      onPress={() => applyPreset(preset())}
                      style={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 99,
                        backgroundColor: c().ctlBg,
                        boxShadow: c().ctlShadow,
                      }}
                      hoverStyle={{ backgroundColor: c().fill3 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 11 }}>{preset().label}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>服务器名称</Text>
              <Input
                value={draftName()}
                placeholder="例如：我的家庭 NAS / 个人云服务器"
                accessibilityLabel="服务器名称"
                style={inputStyle(props.narrow)}
                onChange={({ value }) => draftName.set(value)}
              />
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                服务器地址（支持 http://、https:// 或直接输入 IP:端口）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    value={draftUrl()}
                    placeholder="例如：http://192.168.1.100:8080 或 https://rein.mydomain.com"
                    accessibilityLabel="服务器地址"
                    style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftUrl.set(value)}
                  />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="探测此服务器地址"
                  disabled={formProbing()}
                  onPress={() => void probeDraftUrl()}
                  class="flex-row items-center justify-center"
                  style={buttonStyle(props.narrow)}
                  hoverStyle={{ backgroundColor: c().fill3 }}
                  disabledStyle={{ opacity: 0.45 }}
                >
                  <Text style={{ color: c().label1, fontSize: 12 }}>
                    {formProbing() ? "探测中…" : "探测地址"}
                  </Text>
                </View>
              </View>
            </View>

            <If when={formProbe()}>
              {(res) => (
                <NoticeBanner
                  notice={{
                    ok: res().ok,
                    text: res().ok
                      ? `连接成功（${res().latencyMs} ms）· ${res().health?.service ?? "rein-server"} v${res().health?.version ?? "?"} · 认证=${res().protocol?.auth_mode ?? "未知"} · 存储=${res().protocol?.server_store ?? "未知"}`
                      : res().error ?? "无法连接到该地址",
                  }}
                />
              )}
            </If>

            {/* 认证方式分段控件 */}
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>认证方式</Text>
              <View
                class="flex-row items-center"
                style={{
                  alignSelf: "flex-start",
                  padding: METRICS.segPad,
                  borderRadius: METRICS.segRadius,
                  gap: 2,
                  backgroundColor: c().fill3,
                }}
              >
                {(
                  [
                    { id: "insecure-dev", label: "开发身份 (insecure-dev)" },
                    { id: "ticket", label: "连接票据 (ticket)" },
                  ] as const
                ).map((opt) => {
                  const selected = () => draftAuthMode() === opt.id;
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={opt.label}
                      accessibilityState={{ pressed: selected() }}
                      onPress={() => draftAuthMode.set(opt.id)}
                      class="items-center justify-center"
                      style={{
                        height: props.narrow ? 34 : 26,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: METRICS.segBtnRadius,
                        backgroundColor: selected() ? c().ctlBg : "transparent",
                        ...(selected() ? { boxShadow: c().ctlShadow } : {}),
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: selected() ? 600 : 400,
                          color: selected() ? c().label1 : c().label2,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            <If
              when={draftAuthMode() === "ticket"}
              else={
                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>
                    账号 ID（x-rein-account，格式 acc_&lt;uuid&gt;）
                  </Text>
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Input
                        value={draftAccountId()}
                        placeholder="acc_..."
                        accessibilityLabel="账号 ID"
                        style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                        onChange={({ value }) => draftAccountId.set(value)}
                      />
                    </View>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel="随机生成账号 ID"
                      onPress={() => draftAccountId.set(generateAccountId())}
                      class="flex-row items-center justify-center"
                      style={buttonStyle(props.narrow)}
                      hoverStyle={{ backgroundColor: c().fill3 }}
                    >
                      <Text style={{ color: c().label1, fontSize: 12 }}>随机生成</Text>
                    </View>
                  </View>
                </View>
              }
            >
              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: c().label2, fontSize: 11 }}>
                  连接票据（服务端签发的十六进制 SessionTicket，通过 ?ticket= 传递）
                </Text>
                <Input
                  value={draftTicket()}
                  placeholder="粘贴十六进制连接票据…"
                  accessibilityLabel="连接票据"
                  style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                  onChange={({ value }) => draftTicket.set(value)}
                />
              </View>
            </If>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                设备 ID（用于 WebSocket 会话归因，格式 dev_&lt;uuid&gt;）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    value={draftDeviceId()}
                    placeholder="dev_..."
                    accessibilityLabel="设备 ID"
                    style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftDeviceId.set(value)}
                  />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="随机生成设备 ID"
                  onPress={() => draftDeviceId.set(generateDeviceId())}
                  class="flex-row items-center justify-center"
                  style={buttonStyle(props.narrow)}
                  hoverStyle={{ backgroundColor: c().fill3 }}
                >
                  <Text style={{ color: c().label1, fontSize: 12 }}>随机生成</Text>
                </View>
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>备注（可选）</Text>
              <Input
                value={draftNote()}
                placeholder="例如：家里 24 小时运行的 SQLite 服务器"
                accessibilityLabel="服务器备注"
                style={inputStyle(props.narrow)}
                onChange={({ value }) => draftNote.set(value)}
              />
            </View>

            <If when={formError()}>
              {(err) => <NoticeBanner notice={{ ok: false, text: err() }} />}
            </If>

            <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="保存并连接服务器"
                disabled={saving()}
                onPress={() => void submitForm()}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow, "primary")}
                hoverStyle={{ opacity: 0.9 }}
                disabledStyle={{ opacity: 0.45 }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                  {saving() ? "正在连接…" : "保存并连接"}
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="取消编辑服务器"
                onPress={() => formOpen.set(false)}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow)}
                hoverStyle={{ backgroundColor: c().fill3 }}
              >
                <Text style={{ color: c().label1, fontSize: 12 }}>取消</Text>
              </View>
            </View>
          </View>
        </If>
      </View>

      {/* 服务端探测详情卡（仅在有真实探测结果时展示） */}
      <If when={props.server.probe}>
        {(probe) => (
          <View style={cardStyle(props.narrow)}>
            <CardHead
              title="服务器探测详情"
              note={probe().baseUrl}
              narrow={props.narrow}
            />
            <If
              when={probe().ok}
              else={
                <NoticeBanner
                  notice={{ ok: false, text: probe().error ?? "无法连接到目标服务器" }}
                />
              }
            >
              <View
                style={{
                  display: "grid",
                  gridTemplateColumns: "auto 1fr",
                  columnGap: 14,
                  rowGap: 6,
                }}
              >
                {[
                  {
                    key: "状态与延迟",
                    value: `${probe().health?.status ?? "ok"} · ${probe().latencyMs} ms`,
                  },
                  {
                    key: "服务版本",
                    value: `${probe().health?.service ?? "rein-server"} v${probe().health?.version ?? "—"} (协议 v${probe().health?.protocol_version ?? "—"})`,
                  },
                  {
                    key: "运行环境",
                    value: `${probe().protocol?.env ?? "—"} · auth=${probe().protocol?.auth_mode ?? "—"}`,
                  },
                  {
                    key: "持久化 / TLS",
                    value: `${probe().protocol?.server_store ?? "—"} · tls=${probe().protocol?.tls_mode ?? "—"}`,
                  },
                  {
                    key: "运行时长",
                    value:
                      probe().health?.uptime_ms !== undefined
                        ? formatUptime(probe().health!.uptime_ms)
                        : "—",
                  },
                ].map((row) => [
                  <Text style={{ color: c().label2, fontSize: 12 }}>{row.key}</Text>,
                  <Text style={{ color: c().label1, fontSize: 12, fontFamily: MONO_FONT }}>
                    {row.value}
                  </Text>,
                ])}
              </View>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function DevicesCard(props: {
  readonly section: () => DevicesSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly notice?: SettingsNotice | null;
  readonly revokingDeviceId?: string | null;
  readonly onRevokeDevice?: (deviceId: string) => void;
}) {
  const armedRevokeId = signal<string | null>(null);
  const section = () => props.section();
  const c = () => palette();
  /** 行间分隔线：最后一行不加。 */
  const rowStyle = (last: boolean) => ({
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: last ? 0 : 1,
    borderBottomColor: c().separator,
  });
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />

      <If when={props.notice}>
        {(notice) => (
          <View style={{ marginBottom: 8 }}>
            <NoticeBanner notice={notice()} />
          </View>
        )}
      </If>

      {/* 账号行：可见文字是短形式，完整 id 放在 accessibilityLabel。
          服务端没有邮箱字段，所以这里不显示任何邮箱——那是编出来的身份。 */}
      <If when={section().accountLabel}>
        {(label) => (
          <View class="flex-row items-center justify-between" style={rowStyle(true)}>
            <Text style={{ color: c().label2, fontSize: 11 }}>账号</Text>
            <Text
              accessibilityLabel={section().accountAriaLabel ?? label()}
              style={{
                color: c().label1,
                fontSize: props.narrow ? 13 : 12,
                fontFamily: MONO_FONT,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {label()}
            </Text>
          </View>
        )}
      </If>
      <View style={{ height: 1, backgroundColor: c().separator }} />

      {/* 三种「没有设备行」的状态必须分开：读取失败 ≠ 正在读取 ≠ 真的没有设备。 */}
      <If
        when={section().error}
        else={
          <If
            when={section().loading}
            else={
              <If
                when={section().devices.length > 0}
                else={
                  <Text style={{ color: c().label2, fontSize: 12, paddingTop: 8 }}>
                    {section().emptyHint ?? "暂无设备"}
                  </Text>
                }
              >
                <Each of={section().devices} key={(device) => device.id}>
                  {(device, index) => {
                    const last = () => index() === section().devices.length - 1;
                    const armed = () => armedRevokeId() === device().id;
                    const revoking = () => props.revokingDeviceId === device().id;
                    return (
                      <View class="flex-row items-center justify-between" style={rowStyle(last())}>
                        <View class="flex-col" style={{ minWidth: 0, flexShrink: 1, gap: 2 }}>
                          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                            <Text style={{ color: c().label1, fontSize: 13 }}>
                              <Text style={{ fontWeight: 700 }}>{device().name}</Text>{" "}
                              <Text style={{ color: c().label2, fontSize: 11 }}>
                                {`· ${device().platformLabel}`}
                              </Text>
                            </Text>
                            {device().isCurrent ? (
                              <View
                                style={{
                                  paddingLeft: 6,
                                  paddingRight: 6,
                                  paddingTop: 1,
                                  paddingBottom: 1,
                                  borderRadius: 99,
                                  backgroundColor: c().accentSoft,
                                }}
                              >
                                <Text style={{ color: c().accentText, fontSize: 10, fontWeight: 600 }}>
                                  本机
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={{ color: c().label2, fontSize: 11 }}>
                            {device().capsLabel}
                          </Text>
                        </View>

                        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                          {/* 窄容器下状态胶囊整颗隐藏 */}
                          {props.narrow ? null : (
                            <View
                              class="flex-row items-center"
                              style={{
                                height: 22,
                                gap: 6,
                                paddingLeft: 9,
                                paddingRight: 9,
                                borderRadius: 11,
                                flexShrink: 0,
                                backgroundColor:
                                  device().statusTone === "ok" ? c().fill3 : c().warningSoft,
                              }}
                            >
                              <View
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: 4,
                                  backgroundColor:
                                    device().statusTone === "ok" ? c().success : c().warning,
                                }}
                              />
                              <Text
                                style={{
                                  color:
                                    device().statusTone === "ok" ? c().label2 : c().warning,
                                  fontSize: 11,
                                }}
                              >
                                {device().statusLabel}
                              </Text>
                            </View>
                          )}

                          {props.onRevokeDevice && !device().revoked ? (
                            <View focusVisibleStyle={focusRing()}
                              role="button"
                              accessibilityLabel={
                                armed() ? `确认撤销设备 ${device().name}` : `撤销设备 ${device().name}`
                              }
                              disabled={revoking()}
                              onPress={() => {
                                if (armed()) {
                                  armedRevokeId.set(null);
                                  props.onRevokeDevice?.(device().id);
                                } else {
                                  armedRevokeId.set(device().id);
                                }
                              }}
                              class="flex-row items-center justify-center"
                              style={buttonStyle(false, armed() ? "danger" : "default")}
                              hoverStyle={{ backgroundColor: c().dangerSoft }}
                              disabledStyle={{ opacity: 0.45 }}
                            >
                              <Text
                                style={{
                                  color: armed() ? c().dangerText : c().label2,
                                  fontSize: 11,
                                  fontWeight: armed() ? 600 : 400,
                                }}
                              >
                                {revoking() ? "撤销中…" : armed() ? "确认撤销" : "撤销"}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            }
          >
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 8 }}>
              正在读取设备列表…
            </Text>
          </If>
        }
      >
        {(error) => (
          <View class="flex-col" style={{ gap: 8, paddingTop: 8 }}>
            <Text style={{ color: c().warningText, fontSize: 12 }}>{error()}</Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              这不代表「没有设备」：请求没有拿到结果。
            </Text>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="重试读取设备列表"
              onPress={() => props.onAction("settings-retry")}
              class="flex-row items-center justify-center"
              style={{ alignSelf: "flex-start", ...buttonStyle(props.narrow) }}
              hoverStyle={{ backgroundColor: c().fill2 }}
            >
              <Text style={{ color: c().label1, fontSize: props.narrow ? 15 : 12 }}>重试</Text>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function KeyValuesCard(props: {
  readonly section: () => KeyValuesSectionView;
  readonly narrow: boolean;
  readonly syncing?: boolean;
  readonly onRefreshAll?: () => void;
}) {
  const section = () => props.section();
  const fontSize = () => (props.narrow ? 13 : 12);
  const showRefresh = () => section().title === "同步状态" && props.onRefreshAll !== undefined;
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead
        title={section().title}
        note={section().note}
        narrow={props.narrow}
        rightAction={
          showRefresh()
            ? {
                label: props.syncing ? "刷新中…" : "立即刷新",
                disabled: props.syncing === true,
                onPress: () => props.onRefreshAll?.(),
              }
            : undefined
        }
      />
      {/* `.rein-kv`：auto + 1fr 两列网格，dt / dd 必须是同一行的两个直接网格单元，
          所以这里用 map 铺平（不经过 Each 的行包装），值换行时各行仍能对齐。 */}
      <View
        style={{
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          columnGap: 14,
          rowGap: 6,
        }}
      >
        {section().rows.map((row) => [
          <Text style={{ color: palette().label2, fontSize: fontSize() }}>{row.key}</Text>,
          <Text style={{ color: palette().label1, fontSize: fontSize(), fontFamily: MONO_FONT }}>
            {row.value}
          </Text>,
        ])}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

function ActionsCard(props: {
  readonly section: () => ActionsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly dataNotice?: SettingsNotice | null;
  readonly pendingWipe?: boolean;
  readonly onCancelWipe?: () => void;
}) {
  const section = () => props.section();
  const c = () => palette();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <If when={props.dataNotice}>
        {(notice) => (
          <View style={{ marginBottom: 10 }}>
            <NoticeBanner notice={notice()} />
          </View>
        )}
      </If>
      <View class="flex-row" style={{ flexWrap: "wrap", gap: 8 }}>
        <Each of={section().actions} key={(action) => action.id}>
          {(action) => {
            const isDanger = () => action().id === "wipe" && props.pendingWipe === true;
            return (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={action().label}
                accessibilityState={{ disabled: action().disabled === true }}
                disabled={action().disabled === true}
                onPress={() => props.onAction(action().id)}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow, isDanger() ? "danger" : "default")}
                hoverStyle={{ backgroundColor: isDanger() ? c().dangerSoft : c().fill2 }}
                disabledStyle={{ opacity: 0.4 }}
              >
                <Text
                  style={{
                    color: isDanger() ? c().dangerText : c().label1,
                    fontSize: props.narrow ? 14 : 12,
                    fontWeight: isDanger() ? 600 : 400,
                  }}
                >
                  {action().label}
                </Text>
              </View>
            );
          }}
        </Each>
        {props.pendingWipe && props.onCancelWipe ? (
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="取消删除账号数据"
            onPress={props.onCancelWipe}
            class="flex-row items-center justify-center"
            style={buttonStyle(props.narrow)}
            hoverStyle={{ backgroundColor: c().fill2 }}
          >
            <Text style={{ color: c().label2, fontSize: props.narrow ? 14 : 12 }}>取消</Text>
          </View>
        ) : null}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

/** `.rein-seg`：与工具栏分段控件同一套视觉（桌面 ctl-bg 浮起，窄窗口玻璃胶囊）。 */
function ChoiceCard(props: {
  readonly section: () => ChoiceSectionView;
  readonly narrow: boolean;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const section = () => props.section();
  const c = () => palette();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 12 }}>
        <GlassSurface
          kind="bar"
          enabled={props.narrow}
          class="flex-row items-center"
          role="group"
          accessibilityLabel={section().ariaLabel}
          style={
            props.narrow
              ? {
                  height: METRICS.navKey,
                  padding: 4,
                  borderRadius: METRICS.navKeyRadius,
                  gap: 2,
                }
              : {
                  padding: METRICS.segPad,
                  borderRadius: METRICS.segRadius,
                  gap: 2,
                  backgroundColor: c().fill3,
                }
          }
        >
          <Each of={section().items} key={(item) => item.id}>
            {(item) => (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={item().label}
                accessibilityState={{ pressed: item().pressed === true }}
                onPress={() => props.onChoice(section().title, item().id)}
                class="items-center justify-center"
                style={
                  props.narrow
                    ? {
                        height: 40,
                        paddingLeft: 14,
                        paddingRight: 14,
                        borderRadius: 20,
                        backgroundColor: item().pressed ? c().iosSel : "transparent",
                      }
                    : {
                        height: METRICS.segBtnH,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: METRICS.segBtnRadius,
                        backgroundColor: item().pressed ? c().ctlBg : "transparent",
                        ...(item().pressed ? { boxShadow: c().ctlShadow } : {}),
                      }
                }
                hoverStyle={{ opacity: 0.85 }}
              >
                <Text
                  style={{
                    fontSize: props.narrow ? 14 : METRICS.tbFont,
                    fontWeight: item().pressed ? (props.narrow ? 600 : 500) : 400,
                    color: props.narrow || item().pressed ? c().label1 : c().label2,
                  }}
                >
                  {item().label}
                </Text>
              </View>
            )}
          </Each>
        </GlassSurface>
        {section().currentLabel ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{section().currentLabel}</Text>
        ) : null}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

function asDevices(section: SettingsSectionView): DevicesSectionView | null {
  return section.kind === "devices" ? section : null;
}

function asKeyValues(section: SettingsSectionView): KeyValuesSectionView | null {
  return section.kind === "keyValues" ? section : null;
}

function asActions(section: SettingsSectionView): ActionsSectionView | null {
  return section.kind === "actions" ? section : null;
}

function asChoice(section: SettingsSectionView): ChoiceSectionView | null {
  return section.kind === "choice" ? section : null;
}

/** 将标准设置分区归类到侧栏/顶部标签的 5 个分组里。 */
function sectionGroupId(section: SettingsSectionView): string {
  if (section.kind === "devices") return "account";
  if (section.kind === "choice") return "appearance";
  if (section.kind === "actions") return "data";
  if (section.title === "同步状态") return "sync";
  return "data";
}

function SettingsSection(props: {
  readonly section: () => SettingsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
  readonly deviceNotice?: SettingsNotice | null;
  readonly revokingDeviceId?: string | null;
  readonly onRevokeDevice?: (deviceId: string) => void;
  readonly dataNotice?: SettingsNotice | null;
  readonly pendingWipe?: boolean;
  readonly onCancelWipe?: () => void;
  readonly syncing?: boolean;
  readonly onRefreshAll?: () => void;
}) {
  const section = () => props.section();
  return (
    <View class="flex-col">
      <If when={asDevices(section())}>
        {(devices) => (
          <DevicesCard
            section={devices}
            narrow={props.narrow}
            onAction={props.onAction}
            notice={props.deviceNotice}
            revokingDeviceId={props.revokingDeviceId}
            onRevokeDevice={props.onRevokeDevice}
          />
        )}
      </If>
      <If when={asKeyValues(section())}>
        {(keyValues) => (
          <KeyValuesCard
            section={keyValues}
            narrow={props.narrow}
            syncing={props.syncing}
            onRefreshAll={props.onRefreshAll}
          />
        )}
      </If>
      <If when={asActions(section())}>
        {(actions) => (
          <ActionsCard
            section={actions}
            narrow={props.narrow}
            onAction={props.onAction}
            dataNotice={props.dataNotice}
            pendingWipe={props.pendingWipe}
            onCancelWipe={props.onCancelWipe}
          />
        )}
      </If>
      <If when={asChoice(section())}>
        {(choice) => (
          <ChoiceCard section={choice} narrow={props.narrow} onChoice={props.onChoice} />
        )}
      </If>
    </View>
  );
}

function AppUpdateCard(props: {
  readonly update: SettingsAppUpdateProps;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const u = () => props.update;
  return (
    <View style={cardStyle(props.narrow)}>
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 180 }}>
          <View
            class="items-center justify-center"
            style={{
              width: 34,
              height: 34,
              borderRadius: 9,
              backgroundColor: u().hasUpdate ? c().warningSoft : c().accentSoft,
              flexShrink: 0,
            }}
          >
            <Icon
              name="download"
              size={16}
              color={u().hasUpdate ? c().warning : c().accent}
            />
          </View>
          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
              <Text style={{ color: c().label1, fontSize: props.narrow ? 14 : 13, fontWeight: 600 }}>
                版本与更新
              </Text>
              <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                {`v${u().currentVersion}`}
              </Text>
              <If when={u().hasUpdate && u().latestVersion !== null}>
                <View
                  style={{
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 1,
                    paddingBottom: 1,
                    borderRadius: 999,
                    backgroundColor: c().warningSoft,
                  }}
                >
                  <Text style={{ color: c().warningText, fontSize: 10, fontWeight: 600 }}>
                    {`新版本 v${u().latestVersion}`}
                  </Text>
                </View>
              </If>
            </View>
            <Text style={{ color: u().errorMessage ? c().dangerText : c().label2, fontSize: 11 }}>
              {u().checking
                ? "正在检查最新版本…"
                : u().errorMessage ??
                  u().statusMessage ??
                  "启动与切回前台时自动监听新版本（单次更新最多可忽略 1 次）"}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0 }}>
          <If when={u().hasUpdate}>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="查看新版本"
              onPress={() => u().onOpenUpdateDialog()}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow, "primary")}
            >
              <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 500 }}>
                立即更新
              </Text>
            </View>
          </If>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="检查更新"
            accessibilityState={{ disabled: u().checking === true }}
            disabled={u().checking === true}
            onPress={u().checking ? undefined : () => u().onCheckUpdate()}
            class="flex-row items-center justify-center"
            style={{
              ...buttonStyle(props.narrow, "default"),
              opacity: u().checking ? 0.55 : 1,
            }}
            hoverStyle={{ backgroundColor: c().fill2 }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>
              {u().checking ? "检查中…" : "检查更新"}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

/** 「我的与设置」页：身份总览、服务器连接管理、账号与设备、同步状态、数据与安全、外观与窗口。 */
export function SettingsPage(props: SettingsPageProps) {
  const narrow = () => props.narrow === true;
  const c = () => palette();
  const active = () => props.activeSection ?? "all";
  const showHero = () =>
    props.server !== undefined && (active() === "all" || active() === "account");
  const showServerPanel = () =>
    props.server !== undefined && (active() === "all" || active() === "server");

  const devicesSection = () =>
    props.sections.find((s): s is DevicesSectionView => s.kind === "devices");

  const visibleSections = () => {
    const current = active();
    if (current === "all") return props.sections;
    if (current === "server") return [];
    return props.sections.filter((s) => sectionGroupId(s) === current);
  };

  return (
    <View
      class="flex-col"
      accessibilityLabel="设置"
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      <View
        class={narrow() ? "flex-col items-start" : "flex-row items-baseline justify-between"}
        style={{ gap: narrow() ? 2 : 8, flexWrap: narrow() ? "nowrap" : "wrap" }}
      >
        <Text
          style={{
            color: c().label1,
            fontSize: narrow() ? 22 : 20,
            fontWeight: narrow() ? 700 : 600,
            letterSpacing: 0.2,
          }}
        >
          {props.title}
        </Text>
        {props.note ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{props.note}</Text>
        ) : null}
      </View>

      {/* 快速分区切换胶囊（接入 `onSelectSection` 时出现，桌面与窄屏皆可一键切到服务器/账号/同步） */}
      <If when={props.onSelectSection !== undefined}>
        <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
          <Each of={SECTION_TABS} key={(tab) => tab.id}>
            {(tab) => {
              const selected = () => active() === tab().id;
              return (
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={tab().label}
                  accessibilityState={{ selected: selected() }}
                  onPress={() => props.onSelectSection?.(tab().id)}
                  style={{
                    height: narrow() ? 32 : 26,
                    paddingLeft: narrow() ? 12 : 10,
                    paddingRight: narrow() ? 12 : 10,
                    borderRadius: narrow() ? 16 : 13,
                    justifyContent: "center",
                    backgroundColor: selected() ? c().accent : c().fill3,
                  }}
                  hoverStyle={{ opacity: 0.88 }}
                >
                  <Text
                    style={{
                      fontSize: narrow() ? 13 : 12,
                      fontWeight: selected() ? 600 : 400,
                      color: selected() ? c().accentContrast : c().label2,
                    }}
                  >
                    {tab().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* 顶部「我的」身份与连接总览卡 */}
      <If when={showHero()}>
        <AccountHeroCard
          accountLabel={devicesSection()?.accountLabel ?? "账号未知"}
          accountFullId={
            devicesSection()?.accountAriaLabel ?? devicesSection()?.accountLabel ?? "账号未知"
          }
          server={props.server!}
          narrow={narrow()}
          syncing={props.syncing}
          onOpenServer={
            props.onSelectSection ? () => props.onSelectSection?.("server") : undefined
          }
          onRefreshAll={props.onRefreshAll}
        />
      </If>

      {/* 版本监听与更新状态卡片 */}
      <If when={props.appUpdate !== undefined && (active() === "all" || active() === "account")}>
        <AppUpdateCard update={props.appUpdate!} narrow={narrow()} />
      </If>

      {/* 服务器连接与个人服务器管理 */}
      <If when={showServerPanel()}>
        <ServerConnectionCard server={props.server!} narrow={narrow()} />
      </If>

      {/* 标准设置分区 */}
      <Each of={visibleSections()} key={(section, index) => `${section.title}-${index}`}>
        {(section) => (
          <SettingsSection
            section={section}
            narrow={narrow()}
            onAction={props.onAction}
            onChoice={props.onChoice}
            deviceNotice={props.deviceNotice}
            revokingDeviceId={props.revokingDeviceId}
            onRevokeDevice={props.onRevokeDevice}
            dataNotice={props.dataNotice}
            pendingWipe={props.pendingWipe}
            onCancelWipe={props.onCancelWipe}
            syncing={props.syncing}
            onRefreshAll={props.onRefreshAll}
          />
        )}
      </Each>
    </View>
  );
}
