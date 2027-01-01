// AI 控制中心：模型配置（管理服务商 / 新增来源 / 选用模型）、记忆与每日总结（Reflect）、
// 自动放行管理与连接器。分段与共用小件分别在 constants / shared 中维护。

import { View } from "nsh";
import { IosSegmentedControl } from "../../ui/ios27";
import type { AiSettingsPageProps } from "./types";
import { TABS } from "./constants";
import { ProvidersTab } from "./providers";
import { SelectionTab } from "./modelSelection";
import { MemoryTab } from "./memory";
import { ApprovalsTab } from "./approvals";
import { ConnectorsTab } from "./connectors";

export type { AiSettingsTab, AiSettingsNotice, ProviderFormDraft, AiSettingsPageProps } from "./types";

export function AiSettingsPage(props: AiSettingsPageProps) {
  const narrow = () => props.narrow === true;

  return (
    <View
      class="flex-col"
      style={{
        width: "100%",
        maxWidth: 760,
        alignSelf: "center",
        paddingTop: narrow() ? 8 : 0,
        paddingBottom: narrow() ? 24 : 32,
        gap: 14,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <IosSegmentedControl
          items={TABS}
          activeId={props.activeTab}
          onChange={(id) => props.onSelectTab(id as AiSettingsPageProps["activeTab"])}
          variant="surface"
          size={narrow() ? "compact" : "small"}
          accessibilityLabel="AI 控制中心分区"
          style={{ width: "100%", maxWidth: 520 }}
        />
      </View>

      <If when={props.activeTab === "providers"}>
        <ProvidersTab
          view={props.providers}
          error={props.providersError}
          busy={props.providerBusy === true}
          notice={props.providerNotice}
          onSelectModel={props.onSelectModel}
          onTestProvider={props.onTestProvider}
          onRevealProviderKey={props.onRevealProviderKey}
          onFetchProviderModels={props.onFetchProviderModels}
          onSaveProvider={props.onSaveProvider}
          onDeleteProvider={props.onDeleteProvider}
          onRefresh={props.onRefreshProviders}
          initialProviderId={props.initialProviderId}
          onOpenProviderDetail={props.onOpenProviderDetail}
          onExitDetail={props.onExitProviderDetail}
          onOpenModelPicker={props.onOpenModelPicker}
          embeddingStatus={props.memoryEmbedding}
          embeddingBusy={props.memoryEmbeddingBusy === true}
          onSaveMemoryEmbedding={props.onSaveMemoryEmbedding}
          onLoadLocalMemoryEmbedding={props.onLoadLocalMemoryEmbedding}
          onImportLocalMemoryEmbedding={props.onImportLocalMemoryEmbedding}
          onRefreshMemoryEmbedding={props.onRefreshMemoryEmbedding}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "selection"}>
        <SelectionTab
          narrow={narrow()}
          view={props.providers}
          processSettings={props.processSettings}
          processSettingsBusy={props.processSettingsBusy === true}
          processSettingsError={props.processSettingsError}
          processSettingsNotice={props.processSettingsNotice}
          onSaveProcessSettings={props.onSaveProcessSettings}
          embeddingStatus={props.memoryEmbedding}
          embeddingBusy={props.memoryEmbeddingBusy === true}
          embeddingError={props.memoryEmbeddingError}
          embeddingNotice={props.memoryEmbeddingNotice}
          onSaveEmbedding={props.onSaveMemoryEmbedding}
          onLoadLocalEmbedding={props.onLoadLocalMemoryEmbedding}
          onImportLocalEmbedding={props.onImportLocalMemoryEmbedding}
          onTestEmbedding={props.onTestMemoryEmbedding}
          onRebuildEmbeddings={props.onRebuildMemoryEmbeddings}
          onRefreshEmbedding={props.onRefreshMemoryEmbedding}
        />
      </If>

      <If when={props.activeTab === "memory"}>
        <MemoryTab
          view={props.memories}
          error={props.memoriesError}
          busy={props.memoryBusy === true}
          notice={props.memoryNotice}
          onCreate={props.onCreateMemory}
          onDelete={props.onDeleteMemory}
          reflectBusy={props.reflectBusy === true}
          reflectResult={props.reflectResult}
          reflectError={props.reflectError}
          onRunReflect={props.onRunReflect}
          profile={props.profile}
          profileError={props.profileError}
          profileBusy={props.profileBusy === true}
          profileNotice={props.profileNotice}
          onSaveProfile={props.onSaveProfile}
          providers={props.providers?.providers}
          embeddingStatus={props.memoryEmbedding}
          embeddingBusy={props.memoryEmbeddingBusy === true}
          embeddingError={props.memoryEmbeddingError}
          embeddingNotice={props.memoryEmbeddingNotice}
          onSaveEmbedding={props.onSaveMemoryEmbedding}
          onLoadLocalEmbedding={props.onLoadLocalMemoryEmbedding}
          onImportLocalEmbedding={props.onImportLocalMemoryEmbedding}
          onTestEmbedding={props.onTestMemoryEmbedding}
          onRebuildEmbeddings={props.onRebuildMemoryEmbeddings}
          onRefreshEmbedding={props.onRefreshMemoryEmbedding}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "approvals"}>
        <ApprovalsTab
          view={props.standing}
          error={props.standingError}
          busy={props.standingBusy === true}
          notice={props.standingNotice}
          onRevoke={props.onRevokeStanding}
          onRefresh={props.onRefreshStanding}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "connectors"}>
        <ConnectorsTab
          view={props.connectors}
          error={props.connectorsError}
          notice={props.connectorsNotice}
          busy={props.connectorsBusy === true}
          onPatchConnector={props.onPatchConnector}
          onRefresh={props.onRefreshConnectors}
          narrow={narrow()}
        />
      </If>
    </View>
  );
}
