// 「我的与设置」页：身份与账号、个人/本机服务器连接管理、设备管理与撤销、
// 同步状态、数据与安全、外观与窗口。
//
// 设计原则：
// - 只展示真实可观测事实：未知一律显示 `—`，不编造邮箱、在线态或 0；
// - 交互闭环：所有服务器切换、地址探测、设备撤销、数据导出与清理都给出即时可见反馈；
// - 保持纯视图模型入口：外部不传 `server` 等扩展 props 时退化为轻量设置页，兼容既有测试脚手架。
//
// 原来是一个 2140 行的单文件，按卡片拆成独立模块，本文件只做编排：
// 顶部标题、分段 Tab、账号卡、按选中分段渲染服务器 / 设备 / 通用分段。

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
import type {
  DevicesSectionView,
  SettingsAppUpdateProps,
  SettingsNotice,
  SettingsPageProps,
  SettingsSectionView,
} from "./types";
import { SECTION_TABS } from "./types";
import { asActions, asChoice, asDevices, asKeyValues, ActionsCard, ChoiceCard, KeyValuesCard, sectionGroupId } from "./sections";
import { buttonStyle } from "./shared";
import { AccountHeroCard } from "./account";
import { ServerConnectionCard } from "./server";
import { DevicesCard } from "./devices";

export type {
  SettingsDeviceView,
  SettingsKeyValueView,
  SettingsActionView,
  SettingsChoiceItemView,
  SettingsNotice,
  SettingsServerPanelProps,
  SettingsSectionView,
  SettingsAppUpdateProps,
  SettingsPageProps,
} from "./types";

export function SettingsSection(props: {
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

export function AppUpdateCard(props: {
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
