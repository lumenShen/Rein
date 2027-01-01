// 「模型与服务商」分段（对齐 AI-Bulter 模型配置三页中的「管理服务商 / 新增来源 / 编辑供应商」）：
// 列表页 → 服务商编辑页（真页面跳转或页内子视图）/ 新增来源表单；页首保留错误与通知横幅。

import { Text, View, signal } from "nsh";
import type {
  MemoryEmbeddingConfigInput,
  ProviderCustomHeader,
  ProviderView,
  ProvidersResponse,
  RemoteProviderModel,
} from "../../host/http";
import { allowsKeylessBaseUrl, providerIsUsable } from "../../lib/aiModel";
import { palette } from "../../theme";
import { AppleButton, AppleNoticeBanner } from "../../ui/controls";
import { AlertDialog } from "../../components/AlertDialog";
import { LocalEmbeddingSheet } from "../../components/model-config/LocalEmbeddingSheet";
import type { AiSettingsNotice, ProviderFormDraft } from "./types";
import { ProviderAvatar, hostOf } from "./shared";
import { ProviderListView } from "./providerList";
import { ProviderDetailView } from "./providerDetail";
import { ProviderEditorView } from "./providerEditor";

export interface ProvidersTabProps {
  readonly view?: ProvidersResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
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
  readonly onSaveProvider: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onDeleteProvider: (providerId: string) => void;
  readonly onRefresh: () => void;
  readonly onOpenModelPicker?: () => void;
  readonly initialProviderId?: string | null;
  readonly onOpenProviderDetail?: (providerId: string) => void;
  readonly onExitDetail?: () => void;
  readonly narrow: boolean;
  // 本地向量引擎（与「选用模型」页共用的记忆模型配置）
  readonly embeddingStatus?: import("../../host/http").MemoryEmbeddingStatusView;
  readonly embeddingBusy?: boolean;
  readonly onSaveMemoryEmbedding?: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocalMemoryEmbedding?: () => Promise<boolean>;
  readonly onImportLocalMemoryEmbedding?: (path: string) => Promise<boolean>;
  readonly onRefreshMemoryEmbedding?: () => void;
}

export function ProvidersTab(props: ProvidersTabProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;

  type Subview = "list" | "detail" | "create";
  const shellOwnsDetail = () =>
    props.initialProviderId !== undefined && props.initialProviderId !== null;
  const subview = signal<Subview>(shellOwnsDetail() ? "detail" : "list");
  const selectedProviderId = signal<string | null>(props.initialProviderId ?? null);
  const testingProviderId = signal<string | null>(null);
  const testResults = signal<
    Readonly<Record<string, { readonly ok: boolean; readonly message: string }>>
  >({});
  const pendingDelete = signal<ProviderView | null>(null);
  const localSheetOpen = signal(false);

  const selectedProvider = (): ProviderView | undefined => {
    const current = view();
    const id = selectedProviderId();
    if (!current || !id) return undefined;
    return current.providers.find((provider) => provider.id === id);
  };
  const activeProvider = () => {
    const current = view();
    if (!current) return undefined;
    const id = current.active?.provider;
    return current.providers.find((provider) => provider.id === id) ?? current.providers[0];
  };
  const activeModel = () => {
    const provider = activeProvider();
    const modelId = view()?.active?.model;
    if (!provider || !modelId) return undefined;
    return provider.models.find((model) => model.id === modelId);
  };

  const returnToList = () => {
    if (shellOwnsDetail()) {
      props.onExitDetail?.();
      return;
    }
    subview.set("list");
    selectedProviderId.set(null);
    pendingDelete.set(null);
  };

  const openCreateForm = () => {
    selectedProviderId.set(null);
    pendingDelete.set(null);
    subview.set("create");
  };

  const openDetail = (provider: ProviderView) => {
    if (props.onOpenProviderDetail) {
      props.onOpenProviderDetail(provider.id);
      return;
    }
    selectedProviderId.set(provider.id);
    subview.set("detail");
  };

  const cancelForm = () => returnToList();

  const runTest = async (
    providerId: string,
  ): Promise<{ readonly ok: boolean; readonly message: string } | null> => {
    if (testingProviderId() !== null) return null;
    testingProviderId.set(providerId);
    try {
      const outcome = await Promise.resolve(props.onTestProvider(providerId));
      if (outcome && typeof outcome === "object") {
        const normalized = { ok: outcome.ok === true, message: String(outcome.message ?? "") };
        testResults.set({ ...testResults(), [providerId]: normalized });
        return normalized;
      }
      return null;
    } finally {
      testingProviderId.set(null);
    }
  };

  const save = async (draft: ProviderFormDraft): Promise<boolean> => {
    const ok = await props.onSaveProvider(draft);
    if (ok) returnToList();
    return ok;
  };

  const confirmDelete = () => {
    const target = pendingDelete();
    if (!target) return;
    pendingDelete.set(null);
    if (selectedProviderId() === target.id) returnToList();
    props.onDeleteProvider(target.id);
  };

  const detailProvider = () => selectedProvider();
  const detailTestResult = () => {
    const id = selectedProviderId();
    return id ? (testResults()[id] ?? null) : null;
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 读取失败 / 通知横幅放在子视图判断之外：进入新建 / 编辑后仍可见。 */}
      <If when={props.error !== null && props.error !== undefined}>
        <AppleNoticeBanner
          tone="danger"
          text={`读取服务商配置失败：${props.error ?? ""}`}
          narrow={narrow()}
          action={
            <AppleButton label="重试" narrow={narrow()} size="small" onPress={props.onRefresh} />
          }
        />
      </If>
      <If when={props.notice !== null && props.notice !== undefined}>
        <AppleNoticeBanner
          tone={props.notice!.ok ? "success" : "danger"}
          text={props.notice!.text}
          narrow={narrow()}
        />
      </If>

      <ProviderListView
        narrow={narrow}
        view={view}
        subview={subview}
        activeModel={activeModel}
        activeProvider={activeProvider}
        onOpenDetail={openDetail}
        onOpenCreateForm={openCreateForm}
        onOpenModelPicker={props.onOpenModelPicker}
        onSelectModel={props.onSelectModel}
        onTestProvider={(providerId) => void runTest(providerId)}
        testingProviderId={testingProviderId()}
        testResults={testResults()}
        onRequestDelete={(provider) => pendingDelete.set(provider)}
        embeddingStatus={props.embeddingStatus}
        embeddingBusy={props.embeddingBusy}
        onOpenLocalEmbeddingSheet={
          props.onSaveMemoryEmbedding !== undefined ? () => localSheetOpen.set(true) : undefined
        }
        onLoadLocalEmbedding={() => {
          void props.onLoadLocalMemoryEmbedding?.();
        }}
      />

      <If when={subview() !== "list"}>
        <View class="flex-col" style={{ gap: 12 }}>
          <View class="flex-row items-center" style={{ gap: 10 }}>
            <If when={!(shellOwnsDetail() && subview() === "detail")}>
              <AppleButton
                icon="chevL"
                accessibilityLabel={subview() === "detail" ? "返回服务商列表" : "返回"}
                narrow={narrow()}
                onPress={cancelForm}
                style={{
                  width: narrow() ? 38 : 34,
                  height: narrow() ? 38 : 34,
                  borderRadius: narrow() ? 19 : 17,
                  flexShrink: 0,
                }}
              />
            </If>
            <If
              when={subview() === "detail"}
              else={
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: narrow() ? 17 : 16,
                      fontWeight: 700,
                    }}
                  >
                    新增来源
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 11.5 }}>
                    OpenAI 兼容 · 保存后立即可用
                  </Text>
                </View>
              }
            >
              <View class="flex-row items-center" style={{ flex: 1, minWidth: 0, gap: 10 }}>
                <If when={detailProvider() !== undefined}>
                  <ProviderAvatar provider={detailProvider()!} size={narrow() ? 36 : 32} />
                </If>
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    class="truncate"
                    style={{
                      color: c().label1,
                      fontSize: narrow() ? 17 : 16,
                      fontWeight: 700,
                    }}
                  >
                    {detailProvider()?.name || detailProvider()?.id || "服务商详情"}
                  </Text>
                  <Text class="truncate" style={{ color: c().label2, fontSize: 11.5 }}>
                    {detailProvider() === undefined
                      ? ""
                      : `${providerIsUsable(detailProvider()!) ? "可用" : detailProvider()!.has_key || allowsKeylessBaseUrl(detailProvider()!.base_url) ? "待配置模型" : "未配置密钥"} · ${hostOf(detailProvider()!.base_url)}`}
                  </Text>
                </View>
              </View>
            </If>
          </View>

          <ProviderDetailView
            narrow={narrow}
            provider={subview() === "detail" ? detailProvider() : undefined}
            providers={view()?.providers ?? []}
            busy={props.busy}
            notice={null}
            testBusy={testingProviderId() === selectedProviderId()}
            testResult={detailTestResult()}
            onTest={(providerId) => void runTest(providerId)}
            onRevealKey={props.onRevealProviderKey}
            onSave={save}
            onCancel={cancelForm}
            onFetchModels={
              props.onFetchProviderModels ??
              (async () => {
                throw new Error("当前宿主不支持拉取模型列表");
              })
            }
          />

          <If when={subview() === "create"}>
            <ProviderEditorView
              narrow={narrow}
              providers={view()?.providers ?? []}
              busy={props.busy}
              notice={null}
              onSave={save}
              onCancel={cancelForm}
              onFetchModels={
                props.onFetchProviderModels ??
                (async () => {
                  throw new Error("当前宿主不支持拉取模型列表");
                })
              }
            />
          </If>
        </View>
      </If>

      <AlertDialog
        open={pendingDelete() !== null}
        narrow={narrow()}
        title="删除模型配置"
        message={`「${pendingDelete()?.name ?? ""}」的 API Key 会同时从配置中删除。`}
        onDismiss={() => pendingDelete.set(null)}
        actions={[
          { id: "cancel", label: "取消", tone: "default", onPress: () => pendingDelete.set(null) },
          { id: "confirm", label: "删除", tone: "danger", onPress: confirmDelete },
        ]}
      />

      <If when={props.onSaveMemoryEmbedding !== undefined}>
        <LocalEmbeddingSheet
          open={localSheetOpen()}
          narrow={narrow()}
          status={props.embeddingStatus}
          busy={props.embeddingBusy === true}
          onLoadLocal={() => props.onLoadLocalMemoryEmbedding?.() ?? Promise.resolve(false)}
          onImportLocal={(path) =>
            props.onImportLocalMemoryEmbedding?.(path) ?? Promise.resolve(false)
          }
          onSwitchToLocal={async () => {
            const ok =
              (await props.onSaveMemoryEmbedding?.({
                source: "local",
                provider_id: null,
                model: null,
              })) ?? false;
            if (ok) props.onRefreshMemoryEmbedding?.();
            return ok;
          }}
          onClose={() => localSheetOpen.set(false)}
        />
      </If>
    </View>
  );
}
