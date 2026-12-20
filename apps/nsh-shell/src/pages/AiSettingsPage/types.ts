// AI 控制中心的公共类型：分段、通知、服务商表单草稿与页面 props。


import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../../host/http";
import { glass } from "../../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";

export type AiSettingsTab = "providers" | "memory" | "approvals" | "connectors";

export interface AiSettingsNotice {
  readonly ok: boolean;
  readonly text: string;
}

export interface ProviderFormDraft {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelList: string;
}

export interface AiSettingsPageProps {
  readonly activeTab: AiSettingsTab;
  readonly onSelectTab: (tab: AiSettingsTab) => void;
  // 模型与服务商
  readonly providers?: ProvidersResponse;
  readonly providersError?: string | null;
  readonly providerBusy?: boolean;
  readonly providerNotice?: AiSettingsNotice | null;
  readonly onSelectModel: (modelId: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onOpenModelPicker?: () => void;
  readonly onSaveProvider: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onDeleteProvider: (providerId: string) => void;
  readonly onRefreshProviders: () => void;
  /**
   * 这一页是「服务商详情」二级页（`/ai/settings/providers/:id`）时给出服务商 id：
   * 页面挂载即展开它，标题栏与返回键由页面壳负责，页内不再自绘一份。
   */
  readonly initialProviderId?: string | null;
  /**
   * 打开某个服务商的详情页。
   *
   * 没有它时（例如测试直接挂载本页）退回旧的页内子视图，行为不变。
   */
  readonly onOpenProviderDetail?: (providerId: string) => void;
  /** 从详情页退回列表页（二级页 → 一级页）。 */
  readonly onExitProviderDetail?: () => void;
  // 记忆与每日 Reflect
  readonly memories?: MemoriesResponse;
  readonly memoriesError?: string | null;
  readonly memoryBusy?: boolean;
  readonly memoryNotice?: AiSettingsNotice | null;
  readonly onCreateMemory: (content: string) => Promise<boolean>;
  readonly onDeleteMemory: (memoryId: string) => void;
  readonly reflectBusy?: boolean;
  readonly reflectResult?: ReflectResponse | null;
  readonly reflectError?: string | null;
  readonly onRunReflect: (force: boolean) => void;
  // 自动放行与工具权限
  readonly standing?: StandingApprovalsResponse;
  readonly standingError?: string | null;
  readonly standingBusy?: boolean;
  readonly standingNotice?: AiSettingsNotice | null;
  readonly onRevokeStanding: (toolName: string) => void;
  readonly onRefreshStanding: () => void;
  // 用户画像（每次聊天完整注入）
  readonly profile?: ProfileResponse;
  readonly profileError?: string | null;
  readonly profileBusy?: boolean;
  readonly profileNotice?: AiSettingsNotice | null;
  readonly onSaveProfile: (text: string) => Promise<boolean>;
  // AI 连接器：工具分组的导入与开关
  readonly connectors?: ConnectorsResponse;
  readonly connectorsError?: string | null;
  readonly connectorsBusy?: boolean;
  readonly connectorsNotice?: AiSettingsNotice | null;
  readonly onPatchConnector: (
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ) => Promise<boolean>;
  readonly onRefreshConnectors: () => void;
  readonly narrow?: boolean;
}

