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

/**
 * 服务端探测详情卡：只在拿到真实探测结果时展示。
 *
 * 从 `server.tsx`（752 行）拆出。依赖极少——只读 `probe` 与 `narrow`，
 * 不发任何命令（探测动作由列表里的「探测」按钮触发）。
 */
export interface ServerProbeCardProps {
  readonly narrow: boolean;
  readonly probe?: ServerProbeResult | null;
}

export function ServerProbeCard(props: ServerProbeCardProps) {
  const c = () => palette();
  return (
      <If when={props.probe}>
        {(probe) => (
          <View style={cardStyle(props.narrow)}>
            <CardHead
              title="服务器探测详情"
              note={probe().baseUrl}
              narrow={props.narrow}
            />
            <If
              when={probe().ok}
              else={
                <NoticeBanner
                  notice={{ ok: false, text: probe().error ?? "无法连接到目标服务器" }}
                />
              }
            >
              <View
                style={{
                  display: "grid",
                  gridTemplateColumns: "auto 1fr",
                  columnGap: 14,
                  rowGap: 6,
                }}
              >
                {[
                  {
                    key: "状态与延迟",
                    value: `${probe().health?.status ?? "ok"} · ${probe().latencyMs} ms`,
                  },
                  {
                    key: "服务版本",
                    value: `${probe().health?.service ?? "rein-server"} v${probe().health?.version ?? "—"} (协议 v${probe().health?.protocol_version ?? "—"})`,
                  },
                  {
                    key: "运行环境",
                    value: `${probe().protocol?.env ?? "—"} · auth=${probe().protocol?.auth_mode ?? "—"}`,
                  },
                  {
                    key: "持久化 / TLS",
                    value: `${probe().protocol?.server_store ?? "—"} · tls=${probe().protocol?.tls_mode ?? "—"}`,
                  },
                  {
                    key: "运行时长",
                    value:
                      probe().health?.uptime_ms !== undefined
                        ? formatUptime(probe().health!.uptime_ms)
                        : "—",
                  },
                ].map((row) => [
                  <Text style={{ color: c().label2, fontSize: 12 }}>{row.key}</Text>,
                  <Text style={{ color: c().label1, fontSize: 12, fontFamily: MONO_FONT }}>
                    {row.value}
                  </Text>,
                ])}
              </View>
            </If>
          </View>
        )}
      </If>
  );
}
