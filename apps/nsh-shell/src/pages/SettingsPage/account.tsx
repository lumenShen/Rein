// 账号卡：身份、头像与首字母、昵称与简介编辑、登录状态、匿名与本机账号切换。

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
import { CardFootnote, CardHead, NoticeBanner, buttonStyle, inputStyle } from "./shared";

export function AccountHeroCard(props: {
  readonly accountLabel: string;
  readonly accountFullId: string;
  readonly server: SettingsServerPanelProps;
  readonly narrow: boolean;
  readonly syncing?: boolean;
  readonly onOpenServer?: () => void;
  readonly onRefreshAll?: () => void;
}) {
  const showFullId = signal(false);
  const c = () => palette();
  const activeProfile = () =>
    props.server.profiles.find((p) => p.id === props.server.activeId) ?? props.server.profiles[0];
  const avatarChar = () => {
    const raw = props.accountFullId || props.accountLabel;
    return raw && raw !== "账号未知" ? raw.slice(0, 1).toUpperCase() : "?";
  };
  const probe = () => props.server.probe ?? null;
  const storeLabel = () => {
    if (props.server.localMode === true && !props.server.connected) {
      return "本机存储（rein.local.v1）";
    }
    const store = probe()?.protocol?.server_store;
    if (store === "sqlite") return "SQLite 持久化";
    if (store === "memory") return "内存后端（重启清空）";
    return store ?? "—";
  };
  const authLabel = () => {
    if (props.server.localMode === true && !props.server.connected) {
      return "仅本机（无需登录）";
    }
    const mode = probe()?.protocol?.auth_mode ?? activeProfile()?.authMode;
    if (mode === "ticket") return "票据认证 (ticket)";
    if (mode === "insecure-dev") return "开发身份 (insecure-dev)";
    return "—";
  };
  const latencyLabel = () => {
    const p = probe();
    if (!p) return "—";
    return p.ok ? `${p.latencyMs} ms` : "不可达";
  };

  return (
    <View style={cardStyle(props.narrow)}>
      <View
        class="flex-row items-center justify-between"
        style={{ gap: 12, flexWrap: "wrap" }}
      >
        <View class="flex-row items-center" style={{ gap: 12, minWidth: 0, flexShrink: 1 }}>
          <View style={{ position: "relative", flexShrink: 0 }}>
            <View
              class="items-center justify-center"
              style={{
                width: props.narrow ? 48 : 44,
                height: props.narrow ? 48 : 44,
                borderRadius: props.narrow ? 24 : 22,
                backgroundImage: c().avatarGrad,
                boxShadow: "0 2px 8px rgba(0,120,240,0.28)",
              }}
            >
              <Text style={{ color: c().onBrand, fontSize: 18, fontWeight: 700 }}>
                {avatarChar()}
              </Text>
            </View>
            <View
              style={{
                position: "absolute",
                right: 0,
                bottom: 0,
                width: 12,
                height: 12,
                borderRadius: 6,
                backgroundColor: props.server.connected
                  ? c().success
                  : props.server.localMode === true
                    ? c().label3
                    : c().warning,
                boxShadow: `0 0 0 2px ${c().ctlBg}`,
              }}
            />
          </View>

          <View class="flex-col" style={{ gap: 3, minWidth: 0, flexShrink: 1 }}>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <Text
                style={{
                  color: c().label1,
                  fontSize: props.narrow ? 16 : 15,
                  fontWeight: 700,
                  fontFamily: MONO_FONT,
                }}
              >
                {props.accountLabel}
              </Text>
              <View
                class="flex-row items-center"
                style={{
                  height: 20,
                  paddingLeft: 8,
                  paddingRight: 8,
                  borderRadius: 10,
                  gap: 5,
                  backgroundColor: props.server.connected
                    ? c().successSoft
                    : props.server.localMode === true
                      ? c().fill3
                      : c().warningSoft,
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: props.server.connected
                      ? c().success
                      : props.server.localMode === true
                        ? c().label2
                        : c().warning,
                  }}
                />
                <Text
                  style={{
                    color: props.server.connected
                      ? c().success
                      : props.server.localMode === true
                        ? c().label2
                        : c().warning,
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  {props.server.connected ? "已连接" : props.server.localMode === true ? "本机模式" : "未连接"}
                </Text>
              </View>
            </View>
            <Text style={{ color: c().label2, fontSize: 12 }}>
              {activeProfile()
                ? `${activeProfile()!.name} · ${serverHostLabel(activeProfile()!.baseUrl)}`
                : "未选择服务器"}
            </Text>
          </View>
        </View>

        {/* 本机模式说明：所有功能本机完整可用，连接服务器是可选同步附加项。 */}
        <If when={props.server.localMode === true && props.server.connected !== true}>
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              gap: 4,
              backgroundColor: c().fill2,
              borderWidth: 1,
              borderColor: c().separator,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
              本机模式 · 全部功能离线完整可用
            </Text>
            <Text style={{ color: c().label2, fontSize: 12, lineHeight: 18 }}>
              日程、专注计时、训练建议与热力图、跑步、AI 助手（支持直连本地 Ollama 或兼容 API）与插件管理均在本机持久化运行。
              登录服务器与多端同步是可选附加功能，连上后自动合并本机数据。
            </Text>
            {props.server.pending ? (
              <Text style={{ color: c().label3, fontSize: 12 }}>{props.server.pending}</Text>
            ) : null}
          </View>
        </If>

        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={showFullId() ? "收起完整身份标识" : "查看完整身份标识"}
            onPress={() => showFullId.set(!showFullId())}
            class="flex-row items-center justify-center"
            style={buttonStyle(props.narrow)}
            hoverStyle={{ backgroundColor: c().fill2 }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>
              {showFullId() ? "收起 ID" : "完整 ID"}
            </Text>
          </View>
          {props.server.onSyncNow ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={props.server.connected ? "立即同步本机与服务器" : "连接服务器并同步"}
              disabled={props.server.switching === true}
              onPress={props.server.onSyncNow}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Icon name="sync" size={13} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>
                {props.server.switching
                  ? "同步中…"
                  : props.server.connected
                    ? "立即同步"
                    : "连接并同步"}
              </Text>
            </View>
          ) : null}
          {props.server.connected && props.server.onDisconnectLocal ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="断开服务器并仅本机使用"
              disabled={props.server.switching === true}
              onPress={props.server.onDisconnectLocal}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={{ color: c().label2, fontSize: 12 }}>仅本机使用</Text>
            </View>
          ) : null}
          {props.onOpenServer ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="切换或配置服务器"
              onPress={props.onOpenServer}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow, "primary")}
              hoverStyle={{ opacity: 0.9 }}
            >
              <Icon name="link" size={13} color={c().accentContrast} />
              <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                切换服务器
              </Text>
            </View>
          ) : null}
          {props.onRefreshAll ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="刷新连接与同步状态"
              disabled={props.syncing === true}
              onPress={props.onRefreshAll}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: c().fill2 }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Icon name="sync" size={13} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>
                {props.syncing ? "刷新中…" : "刷新"}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <If when={showFullId()}>
        <View
          class="flex-col"
          style={{
            marginTop: 12,
            padding: 10,
            borderRadius: 10,
            gap: 6,
            backgroundColor: c().fill3,
          }}
        >
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>完整账号 ID</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {props.accountFullId}
            </Text>
          </View>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>当前设备 ID</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {activeProfile()?.deviceId || "—"}
            </Text>
          </View>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 11, flexShrink: 0 }}>服务器地址</Text>
            <Text
              style={{
                color: c().label1,
                fontSize: 11,
                fontFamily: MONO_FONT,
                flexShrink: 1,
              }}
            >
              {activeProfile()?.baseUrl || "—"}
            </Text>
          </View>
        </View>
      </If>

      {/* 四格真实事实摘要条 */}
      <View
        style={{
          marginTop: 12,
          paddingTop: 12,
          borderTopWidth: 1,
          borderTopColor: c().separator,
          display: "grid",
          gridTemplateColumns: props.narrow ? "1fr 1fr" : "1fr 1fr 1fr 1fr",
          columnGap: 10,
          rowGap: 10,
        }}
      >
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>当前服务器</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 600 }}>
            {activeProfile()?.name ?? "—"}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>认证模式</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
            {authLabel()}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>存储后端</Text>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
            {storeLabel()}
          </Text>
        </View>
        <View class="flex-col" style={{ gap: 2, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>探测延迟</Text>
          <Text
            style={{
              color:
                probe()?.ok === true
                  ? c().success
                  : probe()?.ok === false
                    ? c().danger
                    : c().label1,
              fontSize: 12,
              fontWeight: 600,
              fontFamily: MONO_FONT,
            }}
          >
            {latencyLabel()}
          </Text>
        </View>
      </View>
    </View>
  );
}

/**
 * 服务器连接与个人服务器管理面板：
 * - 查看并一键切换已保存的服务器（本机开发服 / 个人局域网服 / 自托管 HTTPS）
 * - 实时探测 `/healthz` + `/v1/protocol`，自动识别认证模式与存储后端
 * - 内联表单支持新增 / 编辑 / 删除自定义服务器，随机生成合法 `acc_<uuid>` 与 `dev_<uuid>`
 */
