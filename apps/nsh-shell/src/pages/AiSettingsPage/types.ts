// AI 控制中心的公共类型：分段、通知、服务商表单草稿与页面 props。

import type {
  ChatProcessSettingsView,
  ConnectorsResponse,
  MemoriesResponse,
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProfileResponse,
  ProviderCustomHeader,
  ProvidersResponse,
  ReflectResponse,
  RemoteProviderModel,
  StandingApprovalsResponse,
} from "../../host/http";
import type { ModelSetting } from "../../lib/modelConfig.ts";

export type AiSettingsTab = "providers" | "selection" | "memory" | "approvals" | "connectors";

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
  readonly enabled?: boolean;
  readonly apiFormat?: string;
  readonly reasoningDialect?: string;
  readonly reasoningEffort?: string;
  readonly customHeaders?: readonly ProviderCustomHeader[];
  readonly presetId?: string | null;
  readonly contextWindow?: number | null;
  readonly maxTokens?: number | null;
  readonly temperature?: number | null;
  readonly modelSettings?: Readonly<Record<string, ModelSetting>>;
}

export interface AiSettingsPageProps {
  readonly activeTab: AiSettingsTab;
  readonly onSelectTab: (tab: AiSettingsTab) => void;
  // 模型与服务商
  readonly providers?: ProvidersResponse;
  readonly providersError?: string | null;
  readonly providerBusy?: boolean;
  readonly providerNotice?: AiSettingsNotice | null;
  readonly onSelectModel: (modelId: string, providerId?: string) => void;
  readonly onTestProvider: (
    providerId: string,
  ) => Promise<{ readonly ok: boolean; readonly message: string } | null> | void;
  readonly onRevealProviderKey?: (providerId: string) => Promise<string | null>;
  readonly onFetchProviderModels?: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }) => Promise<RemoteProviderModel[]>;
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
  // 选用模型：思考摘要配置（摘要策略 / 摘要模型 / 摘要行常驻）
  readonly processSettings?: ChatProcessSettingsView;
  readonly processSettingsBusy?: boolean;
  readonly processSettingsError?: string | null;
  readonly processSettingsNotice?: AiSettingsNotice | null;
  readonly onSaveProcessSettings?: (
    settings: Partial<ChatProcessSettingsView>,
  ) => Promise<boolean>;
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
  // 记忆向量模型（本地 multilingual-e5-small + 远程 /embeddings）
  readonly memoryEmbedding?: MemoryEmbeddingStatusView;
  readonly memoryEmbeddingBusy?: boolean;
  readonly memoryEmbeddingError?: string | null;
  readonly memoryEmbeddingNotice?: AiSettingsNotice | null;
  readonly onSaveMemoryEmbedding?: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocalMemoryEmbedding?: () => Promise<boolean>;
  readonly onImportLocalMemoryEmbedding?: (path: string) => Promise<boolean>;
  readonly onTestMemoryEmbedding?: (
    input: MemoryEmbeddingConfigInput,
  ) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onRebuildMemoryEmbeddings?: () => Promise<boolean>;
  readonly onRefreshMemoryEmbedding?: () => void;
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

