// 设置页的视图模型类型：设备 / 键值 / 动作 / 选项四类分段的形状，
// 服务器面板 props，以及页面总 props。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { ServerProbeResult } from "../../host/http";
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
} from "../../host/serverProfiles";
import { focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";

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

export type DevicesSectionView = Extract<SettingsSectionView, { kind: "devices" }>;
export type KeyValuesSectionView = Extract<SettingsSectionView, { kind: "keyValues" }>;
export type ActionsSectionView = Extract<SettingsSectionView, { kind: "actions" }>;
export type ChoiceSectionView = Extract<SettingsSectionView, { kind: "choice" }>;

export const SECTION_TABS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "account", label: "我的与账号" },
  { id: "server", label: "服务器" },
  { id: "sync", label: "同步" },
  { id: "data", label: "数据安全" },
  { id: "appearance", label: "外观" },
  { id: "all", label: "全部" },
];

