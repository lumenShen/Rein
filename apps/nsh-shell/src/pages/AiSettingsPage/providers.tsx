// 「模型与服务商」分段：页首摘要、当前生效模型、渠道清单，以及新建 / 编辑 / 详情子视图。
//
// 从 `AiSettingsPage.tsx`（2244 行）按顶层声明机械切出，约 940 行。
// 内部按 `subview()` 分成「列表」与「表单 / 详情」两条路径；这两条路径的字面边界
// 与 JSX 闭合交错（`<If>` 与 `<View>` 互相包夹），自动切分会让标签配错位，
// 所以暂不拆——**拆之前必须手工确认每个 `<If>` 的闭合行**。


import { Text, View, signal } from "nsh";
import type {
  ProviderView,
  ProvidersResponse,
  RemoteProviderModel,
} from "../../host/http";
import { allowsKeylessBaseUrl, providerIsUsable } from "../../lib/aiModel";
import { palette } from "../../theme";
import { AppleButton, AppleNoticeBanner } from "../../ui/controls";
import type { AiSettingsNotice, ProviderFormDraft } from "./types";
import { PROVIDER_PRESETS } from "./constants";
import { ProviderAvatar, hostOf, serializeModelList } from "./shared";
import { ProviderListView } from "./providerList";
import { ProviderDetailView } from "./providerDetail";
import { ProviderEditorView } from "./providerEditor";

export function ProvidersTab(props: {
  readonly view?: ProvidersResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onSelectModel: (modelId: string, providerId?: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onFetchProviderModels?: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
  }) => Promise<RemoteProviderModel[]>;
  readonly onSaveProvider: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onDeleteProvider: (providerId: string) => void;
  readonly onRefresh: () => void;
  readonly onOpenModelPicker?: () => void;
  /**
   * 二级页（`/ai/settings/providers/:id`）传入要展开的服务商。
   * 挂了它就是「详情页」：一进来就是详情子视图，标题栏与返回键都由页面壳给。
   */
  readonly initialProviderId?: string | null;
  /** 打开详情页（有它就是真页面跳转，没有就退回旧的页内子视图）。 */
  readonly onOpenProviderDetail?: (providerId: string) => void;
  /** 从详情页退回列表页。 */
  readonly onExitDetail?: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;

  type Subview = "list" | "detail" | "create" | "edit";
  /** 详情由页面壳托管时，一挂载就落在详情上（`initialProviderId` 来自路由参数）。 */
  const shellOwnsDetail = () => props.initialProviderId !== undefined && props.initialProviderId !== null;
  const subview = signal<Subview>(shellOwnsDetail() ? "detail" : "list");
  const selectedProviderId = signal<string | null>(props.initialProviderId ?? null);
  // 新增 / 编辑表单状态
  const editingId = signal<string | null>(null);
  const maskedKeyHint = signal<string | null>(null);
  const draftId = signal("");
  const draftName = signal("");
  const draftBaseUrl = signal("");
  const draftApiKey = signal("");
  const draftModelList = signal("");
  const draftApiFormat = signal("chat");
  const draftReasoningDialect = signal("none");
  const draftReasoningEffort = signal("off");
  const formError = signal<string | null>(null);
  const confirmDelete = signal(false);

  const formOpen = () => subview() === "create" || subview() === "edit";
  const detailOpen = () => subview() === "detail" && selectedProvider() !== undefined;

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

  function selectedProvider(): ProviderView | undefined {
    const current = view();
    const id = selectedProviderId();
    if (!current || !id) return undefined;
    return current.providers.find((provider) => provider.id === id);
  }
  const selectedName = () => selectedProvider()?.name || selectedProvider()?.id || "";
  const selectedUsable = () => {
    const provider = selectedProvider();
    return provider ? providerIsUsable(provider) : false;
  };
  const selectedHost = () => hostOf(selectedProvider()?.base_url ?? "");
  const selectedModels = () => selectedProvider()?.models ?? [];

  /**
   * 回到渠道列表（详情、编辑、添加都共用同一页内子视图，不另开 Sheet）。
   *
   * 详情被页面壳托管时，「回列表」= 回到 AI 控制中心那一页：不能在详情页里渲染一份
   * 列表，那会让人以为还有第四层。
   */
  const returnToList = () => {
    if (shellOwnsDetail()) {
      props.onExitDetail?.();
      return;
    }
    subview.set("list");
    selectedProviderId.set(null);
    confirmDelete.set(false);
    formError.set(null);
  };

  const openCreateForm = () => {
    editingId.set(null);
    maskedKeyHint.set(null);
    draftId.set("");
    draftName.set("");
    draftBaseUrl.set("");
    draftApiKey.set("");
    draftModelList.set("");
    draftApiFormat.set("chat");
    draftReasoningDialect.set("none");
    draftReasoningEffort.set("off");
    formError.set(null);
    confirmDelete.set(false);
    selectedProviderId.set(null);
    subview.set("create");
  };

  const openDetail = (provider: ProviderView) => {
    confirmDelete.set(false);
    formError.set(null);
    // 有详情页就跳页面（URL / 标题栏 / 返回键都跟着变），没有就退回页内子视图。
    if (props.onOpenProviderDetail) {
      props.onOpenProviderDetail(provider.id);
      return;
    }
    selectedProviderId.set(provider.id);
    subview.set("detail");
  };

  const openEditForm = (provider: ProviderView) => {
    editingId.set(provider.id);
    maskedKeyHint.set(provider.has_key ? provider.api_key : null);
    draftId.set(provider.id);
    draftName.set(provider.name);
    draftBaseUrl.set(provider.base_url);
    draftApiKey.set("");
    draftModelList.set(serializeModelList(provider));
    draftApiFormat.set(provider.api_format === "responses" ? "responses" : "chat");
    draftReasoningDialect.set(provider.reasoning_dialect ?? "none");
    draftReasoningEffort.set(provider.reasoning_effort ?? "off");
    formError.set(null);
    confirmDelete.set(false);
    selectedProviderId.set(provider.id);
    subview.set("edit");
  };

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    if (!editingId()) draftId.set(preset.id === "custom" ? "" : preset.id);
    draftName.set(preset.name);
    draftBaseUrl.set(preset.baseUrl);
    draftModelList.set(preset.modelList);
    draftApiFormat.set(preset.apiFormat);
    draftReasoningDialect.set(preset.reasoningDialect);
    draftReasoningEffort.set("off");
    formError.set(null);
  };

  const submitForm = async () => {
    const id = draftId().trim();
    const baseUrl = draftBaseUrl().trim();
    if (!id) {
      formError.set("请填写服务商标识（如 deepseek / openai，仅限小写字母、数字、- 或 _）");
      return;
    }
    if (!baseUrl) {
      formError.set("请填写 API 地址（到 /v1 这一层，不要包含 /chat/completions 或 /responses）");
      return;
    }
    if (!allowsKeylessBaseUrl(baseUrl) && !draftApiKey().trim() && !maskedKeyHint()) {
      formError.set("云端服务商需要填写 API Key（本机 Ollama / LM Studio / vLLM 与局域网地址可免填）");
      return;
    }
    formError.set(null);
    const ok = await props.onSaveProvider({
      id,
      name: draftName().trim() || id,
      baseUrl,
      apiKey: draftApiKey().trim(),
      modelList: draftModelList().trim(),
      apiFormat: draftApiFormat(),
      reasoningDialect: draftReasoningDialect(),
      reasoningEffort: draftReasoningEffort(),
    });
    if (ok) returnToList();
  };

  const cancelForm = () => {
    if (subview() === "edit" && selectedProvider() !== undefined) {
      formError.set(null);
      confirmDelete.set(false);
      subview.set("detail");
      return;
    }
    returnToList();
  };

  const deleteSelected = () => {
    const provider = selectedProvider();
    if (!provider) return;
    returnToList();
    props.onDeleteProvider(provider.id);
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 错误与通知放在子视图判断之外：进入新建 / 编辑 / 详情后，读取失败提示与保存通知仍然可见。 */}
      <If when={props.error !== null && props.error !== undefined}>
        <AppleNoticeBanner
          tone="danger"
          text={`读取服务商配置失败：${props.error ?? ""}`}
          narrow={narrow()}
          action={
            <AppleButton
              label="重试"
              narrow={narrow()}
              size="small"
              onPress={props.onRefresh}
            />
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
        onOpenCreateForm={openCreateForm}
        onOpenDetail={openDetail}
        onOpenModelPicker={props.onOpenModelPicker}
      />

      <If when={subview() !== "list"}>
        <View class="flex-col" style={{ gap: 12 }}>
        <View
          class="flex-row items-center"
          style={{ gap: 10 }}
        >
          {/*
            详情页（壳托管）时不画这颗返回：标题栏左侧已经有「‹ AI 控制中心」，
            再画一颗就是同一件事的两个按钮，还各自退回不同的地方。
            表单（新建 / 编辑）仍然留着它，那是页内子视图的取消。
          */}
          <If when={!(shellOwnsDetail() && subview() === "detail")}>
            <AppleButton
              icon="chevL"
              accessibilityLabel={detailOpen() ? "返回服务商列表" : "返回"}
              narrow={narrow()}
              onPress={detailOpen() ? returnToList : cancelForm}
              style={{
                width: narrow() ? 38 : 34,
                height: narrow() ? 38 : 34,
                borderRadius: narrow() ? 19 : 17,
                flexShrink: 0,
              }}
            />
          </If>
          <If
            when={detailOpen()}
            else={
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: narrow() ? 17 : 16,
                    fontWeight: 700,
                  }}
                >
                  {subview() === "create" ? "添加服务商" : "编辑服务商"}
                </Text>
                <Text style={{ color: c().label2, fontSize: 11.5 }}>
                  OpenAI 兼容 · 地址填到 /v1 这一层
                </Text>
              </View>
            }
          >
            <View class="flex-row items-center" style={{ flex: 1, minWidth: 0, gap: 10 }}>
              <If when={selectedProvider() !== undefined}>
                <ProviderAvatar provider={selectedProvider()!} size={narrow() ? 36 : 32} />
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
                  {selectedName()}
                </Text>
                <Text class="truncate" style={{ color: c().label2, fontSize: 11.5 }}>
                  {selectedProvider() === undefined
                    ? ""
                    : `${selectedUsable() ? "可用" : selectedProvider()?.has_key || allowsKeylessBaseUrl(selectedProvider()?.base_url ?? "") ? "待配置模型" : "未配置密钥"} · ${selectedHost()}`}
                </Text>
              </View>
            </View>
          </If>
          <If when={detailOpen()}>
            <AppleButton
              icon="edit"
              accessibilityLabel="编辑服务商"
              narrow={narrow()}
              onPress={() => {
                const provider = selectedProvider();
                if (provider) openEditForm(provider);
              }}
              style={{
                width: narrow() ? 38 : 34,
                height: narrow() ? 38 : 34,
                borderRadius: narrow() ? 19 : 17,
                flexShrink: 0,
              }}
            />
          </If>
        </View>

        <View class="flex-col" style={{ gap: 12 }}>
          <ProviderDetailView
            narrow={narrow}
            view={view}
            busy={props.busy}
            detailOpen={detailOpen}
            selectedProvider={selectedProvider}
            selectedModels={selectedModels}
            onSelectModel={props.onSelectModel}
            onOpenEditForm={openEditForm}
            onTestProvider={props.onTestProvider}
            confirmDelete={confirmDelete}
            onDeleteSelected={deleteSelected}
          />

          <ProviderEditorView
            narrow={narrow}
            busy={props.busy}
            formOpen={formOpen}
            subview={subview}
            maskedKeyHint={maskedKeyHint}
            formError={formError}
            editingId={editingId}
            draftId={draftId}
            draftName={draftName}
            draftBaseUrl={draftBaseUrl}
            draftApiKey={draftApiKey}
            draftModelList={draftModelList}
            draftApiFormat={draftApiFormat}
            draftReasoningDialect={draftReasoningDialect}
            draftReasoningEffort={draftReasoningEffort}
            onFetchProviderModels={props.onFetchProviderModels}
            onApplyPreset={applyPreset}
            onSubmitForm={() => { void submitForm(); }}
            onCancelForm={cancelForm}
          />
          </View>
        </View>
      </If>
    </View>
  );
}

