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
import type { AiSettingsPageProps } from "./types";
import { TABS } from "./constants";
import { buttonStyle } from "./shared";
import { ProvidersTab } from "./providers";
import { MemoryTab } from "./memory";
import { ApprovalsTab } from "./approvals";
import { ConnectorsTab } from "./connectors";

export type { AiSettingsTab, AiSettingsNotice, ProviderFormDraft, AiSettingsPageProps } from "./types";

export function AiSettingsPage(props: AiSettingsPageProps) {
  const c = () => palette();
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
      {/* 顶部标题与分段切换 */}
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <If when={!narrow()}>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="返回 AI 对话"
              onPress={props.onBackToAi}
              class="flex-row items-center justify-center"
              style={buttonStyle(false)}
              hoverStyle={{ backgroundColor: c().fill2 }}
            >
              <Icon name="chevL" size={14} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>返回对话</Text>
            </View>
          </If>
          <Text style={{ color: c().label1, fontSize: narrow() ? 19 : 16, fontWeight: 700 }}>
            AI 控制中心
          </Text>
        </View>

        {/* 分段控件 */}
        <View
          role="group"
          accessibilityLabel="AI 管理分区"
          class="flex-row items-center"
          style={{
            padding: 3,
            borderRadius: 10,
            gap: 2,
            flexWrap: "wrap",
            backgroundColor: c().fill3,
          }}
        >
          {TABS.map((tab) => {
            const active = () => props.activeTab === tab.id;
            return (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityState={{ pressed: active() }}
                onPress={() => props.onSelectTab(tab.id)}
                class="items-center justify-center"
                style={{
                  height: narrow() ? 32 : 26,
                  paddingLeft: narrow() ? 12 : 10,
                  paddingRight: narrow() ? 12 : 10,
                  borderRadius: 8,
                  backgroundColor: active() ? c().ctlBg : "transparent",
                  boxShadow: active() ? c().ctlShadow : undefined,
                }}
              >
                <Text
                  style={{
                    color: active() ? c().label1 : c().label2,
                    fontSize: narrow() ? 13 : 12,
                    fontWeight: active() ? 600 : 400,
                  }}
                >
                  {tab.label}
                </Text>
              </View>
            );
          })}
        </View>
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
          onSaveProvider={props.onSaveProvider}
          onDeleteProvider={props.onDeleteProvider}
          onRefresh={props.onRefreshProviders}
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
