// 设置页共用小件：按钮 / 输入框度量、运行时长文案、通知横幅、卡片头与脚注。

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
import type { SettingsNotice } from "./types";

export function buttonStyle(narrow: boolean, tone: "default" | "primary" | "danger" = "default"): ViewStyle {
  const c = palette();
  const bg =
    tone === "primary" ? c.accent : tone === "danger" ? c.dangerSoft : c.ctlBg;
  return {
    height: narrow ? 40 : 28,
    paddingLeft: narrow ? 14 : 11,
    paddingRight: narrow ? 14 : 11,
    gap: 6,
    borderRadius: narrow ? 20 : METRICS.radiusCtl,
    backgroundColor: bg,
    boxShadow: tone === "default" ? c.ctlShadow : undefined,
  };
}

// modularity-allow: 这里的输入框度量是「设置页」口径（42/32 高、ctlBg 底、14/12 字），
// 与 AiSettingsPage（40/34、fill2）、EditPane（40/34、fill3、圆角固定 10）都不同，
// 合并会改视觉；三处各自保留，等设计统一后再收。
export function inputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 42 : 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: narrow ? 10 : METRICS.radiusCtl,
    backgroundColor: c.ctlBg,
    ...inputThemeColors("solid", narrow),
    fontSize: narrow ? 14 : 12,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
  };
}

export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时 ${min % 60} 分`;
  const days = Math.floor(hr / 24);
  return `${days} 天 ${hr % 24} 小时`;
}

export function NoticeBanner(props: { readonly notice: SettingsNotice }) {
  const c = () => palette();
  const fg = () => (props.notice.ok ? c().success : c().danger);
  const bg = () => (props.notice.ok ? c().successSoft : c().dangerSoft);
  return (
    <View
      class="flex-row items-center"
      style={{
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        borderRadius: 10,
        backgroundColor: bg(),
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: fg(), flexShrink: 0 }} />
      <Text style={{ color: fg(), fontSize: 12, flexShrink: 1 }}>{props.notice.text}</Text>
    </View>
  );
}

/** `.rein-card__head`：标题 + 右侧弱化备注或操作。 */
export function CardHead(props: {
  readonly title: string;
  readonly note?: string;
  readonly narrow: boolean;
  readonly rightAction?: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean };
}) {
  const c = () => palette();
  return (
    <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
      <View class="flex-col" style={{ gap: 2, minWidth: 0, flexShrink: 1 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: props.narrow ? 15 : 13,
            fontWeight: 600,
          }}
        >
          {props.title}
        </Text>
        {props.note ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{props.note}</Text>
        ) : null}
      </View>
      {props.rightAction ? (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={props.rightAction.label}
          disabled={props.rightAction.disabled === true}
          onPress={props.rightAction.onPress}
          class="flex-row items-center justify-center"
          style={{
            height: props.narrow ? 32 : 26,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: props.narrow ? 16 : METRICS.radiusCtl,
            backgroundColor: c().ctlBg,
            boxShadow: c().ctlShadow,
            flexShrink: 0,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
          disabledStyle={{ opacity: 0.45 }}
        >
          <Text style={{ color: c().label1, fontSize: 11, fontWeight: 500 }}>
            {props.rightAction.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function CardFootnote(props: { readonly text?: string }) {
  return (
    <If when={props.text}>
      {(text) => (
        <Text style={{ color: palette().label2, fontSize: 11, marginTop: 10 }}>{text()}</Text>
      )}
    </If>
  );
}

/**
 * 顶部「我的」身份与连接总览卡。
 *
 * 展示真实身份 ID（支持展开完整 ID，不编造邮箱）、当前服务器状态、认证模式、存储后端与探测延迟，
 * 并提供一键跳转「服务器连接」与刷新入口。
 */
