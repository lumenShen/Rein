// 服务器连接卡：模式切换（个人 / 本机）、地址探测与规范化、登录、断开、预设与诊断。
//
// 从 `SettingsPage.tsx`（2140 行）拆出时保留完整职责（约 720 行）。
// 内部按「模式切换 / 个人服务器表单 / 本机模式 / 诊断」几块组织，下一层沿这些块切。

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
import type { SettingsServerPanelProps } from "./types";
import { CardHead, NoticeBanner, buttonStyle, formatUptime, inputStyle } from "./shared";
import { ServerFormCard } from "./serverForm";
import { createServerForm } from "./serverFormState";
import { ServerProbeCard } from "./serverProbe";

export function ServerConnectionCard(props: {
  readonly server: SettingsServerPanelProps;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const {
    formOpen,
    editingId,
    draftName,
    draftUrl,
    draftAuthMode,
    draftAccountId,
    draftDeviceId,
    draftTicket,
    draftNote,
    formError,
    formProbe,
    formProbing,
    saving,
    armedDeleteId,
    openAddForm,
    openEditForm,
    applyPreset,
    probeDraftUrl,
    submitForm,
  } = createServerForm({ server: props.server });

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

        {/* 新增 / 编辑个人服务器表单（实现在 ./serverForm.tsx） */}
        <ServerFormCard
          narrow={props.narrow}
          formOpen={formOpen}
          editingId={editingId}
          draftName={draftName}
          draftUrl={draftUrl}
          draftAuthMode={draftAuthMode}
          draftAccountId={draftAccountId}
          draftDeviceId={draftDeviceId}
          draftTicket={draftTicket}
          draftNote={draftNote}
          formError={formError}
          formProbe={formProbe}
          formProbing={formProbing}
          saving={saving}
          onApplyPreset={applyPreset}
          onProbeDraftUrl={probeDraftUrl}
          onSubmitForm={submitForm}
        />
      </View>

      {/* 服务端探测详情卡（实现在 ./serverProbe.tsx） */}
      <ServerProbeCard narrow={props.narrow} probe={props.server.probe} />
    </View>
  );
}

