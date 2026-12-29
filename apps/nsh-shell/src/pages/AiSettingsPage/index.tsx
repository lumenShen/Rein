// AI 控制中心：模型与服务商、记忆与每日总结（Reflect）、工具自动放行管理。
//
// 本页面遵循 docs/design/model-provider-onboarding.md 的三条准则：
// - 准则 A（自证）：每个配置项都展示服务端实际读到的值（打码密钥、规范化地址、配置文件路径）；
// - 准则 B（说人话）：校验与连通性错误原文直出，不吞掉上游消息；
// - 准则 C（透明）：被忽略的配置警告、退回默认模型、损坏记忆行数全部显式呈现。
//
// 原来是一个 2244 行的单文件，按四个分段拆成独立模块，本文件只做编排：
// 顶部标题、分段切换、按选中分段渲染。
// 类型在 `./types`，分段与预设常量在 `./constants`，共用小件在 `./shared`。


import { View } from "nsh";
import { IosSegmentedControl } from "../../ui/ios27";
import type { AiSettingsPageProps } from "./types";
import { TABS } from "./constants";
import { ProvidersTab } from "./providers";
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
      {/*
        标题与返回键都交给页面壳的标题栏：这一页在注册表里是「二级页 + hierarchy」，
        宽屏标题栏左侧就是「返回 AI」，窄屏是返回胶囊——页面不再自绘一份。
        内容区这里只留分区切换（统一委托至 Apple iOS 27 `IosSegmentedControl`）。
      */}
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <IosSegmentedControl
          items={TABS}
          activeId={props.activeTab}
          onChange={(id) => props.onSelectTab(id as AiSettingsPageProps["activeTab"])}
          variant="surface"
          size={narrow() ? "compact" : "small"}
          accessibilityLabel="AI 控制中心分区"
          style={{ width: "100%", maxWidth: 420 }}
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
          onOpenModelPicker={props.onOpenModelPicker}
          onFetchProviderModels={props.onFetchProviderModels}
          onSaveProvider={props.onSaveProvider}
          onDeleteProvider={props.onDeleteProvider}
          onRefresh={props.onRefreshProviders}
          initialProviderId={props.initialProviderId}
          onOpenProviderDetail={props.onOpenProviderDetail}
          onExitDetail={props.onExitProviderDetail}
          narrow={narrow()}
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
