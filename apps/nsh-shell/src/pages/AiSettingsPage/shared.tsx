// 各分段共用的小件：按钮 / 输入框度量、日期与风险徽标、提供商头像、通知横幅。
//
// `cardStyle` 与 `MONO_FONT` 已上移到 `../../ui/surfaces`（全仓唯一来源），
// 这里只 import 使用。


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
import type { AiSettingsNotice } from "./types";

export function buttonStyle(narrow: boolean, primary = false): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 38 : 30,
    paddingLeft: narrow ? 14 : 12,
    paddingRight: narrow ? 14 : 12,
    gap: 6,
    borderRadius: narrow ? 19 : METRICS.radiusCtl,
    backgroundColor: primary ? c.accent : c.ctlBg,
    boxShadow: primary ? undefined : c.ctlShadow,
  };
}

// modularity-allow: AI 控制中心的输入框度量（40/34 高、fill2 底、14/13 字），
// 与设置页（42/32、ctlBg）、EditPane（40/34、fill3）都不同，合并会改视觉。
export function inputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 40 : 34,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: narrow ? 10 : 8,
    backgroundColor: c.fill2,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
    ...inputThemeColors("solid", narrow),
    fontSize: narrow ? 14 : 13,
  };
}

export function formatDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function riskBadge(risk: string): { label: string; color: string; bg: string } {
  const c = palette();
  if (risk === "destructive") {
    return { label: "不可撤销", color: c.danger, bg: c.dangerSoft };
  }
  if (risk === "writes_own_data") {
    return { label: "写入你的数据", color: c.warning, bg: c.warningSoft };
  }
  return { label: "只读", color: c.success, bg: c.successSoft };
}

export function serializeModelList(provider: ProviderView): string {
  if (provider.models.length === 0) return "";
  const entries = provider.models.map((m) => {
    const deploy = m.deployment ? `->${m.deployment}` : "";
    const alias = m.display_name && m.display_name !== m.id ? `=${m.display_name}` : "";
    const metaParts: string[] = [];
    if (m.max_tokens && m.max_tokens > 0) metaParts.push(String(m.max_tokens));
    for (const cap of m.capabilities) metaParts.push(cap);
    const meta = metaParts.length > 0 ? `<${metaParts.join(":")}>` : "";
    return `+${m.id}${deploy}${alias}${meta}`;
  });
  return `-all,${entries.join(",")}`;
}

export function NoticeBanner(props: { readonly notice: AiSettingsNotice }) {
  const c = () => palette();
  const tone = () => (props.notice.ok ? c().success : c().danger);
  const bg = () => (props.notice.ok ? c().successSoft : c().dangerSoft);
  return (
    <View
      class="flex-row items-center"
      style={{
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 9,
        paddingBottom: 9,
        borderRadius: 10,
        backgroundColor: bg(),
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone() }} />
      <Text style={{ color: tone(), fontSize: 12, flex: 1 }}>{props.notice.text}</Text>
    </View>
  );
}

export function hostOf(url: string): string {
  return url.replace(/^https?:\/\//, "").split("/")[0] || url;
}

export const CONNECTOR_ICON_NAMES: ReadonlySet<string> = new Set([
  "timer",
  "calendar",
  "note",
  "user",
  "repeat",
  "plugin",
  "grid",
  "spark",
  "lock",
]);

export function connectorIcon(raw: string | undefined): IconName {
  return (raw && CONNECTOR_ICON_NAMES.has(raw) ? raw : "plugin") as IconName;
}

export function ProviderAvatar(props: {
  readonly provider: ProviderView;
  readonly size: number;
}) {
  const c = () => palette();
  return (
    <View
      class="items-center justify-center"
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size / 2,
        backgroundColor: c().fill3,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: c().label1,
          fontSize: Math.round(props.size * 0.42),
          fontWeight: 700,
        }}
      >
        {providerInitial(props.provider)}
      </Text>
    </View>
  );
}

export function groupStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? { borderRadius: 16, ...glass("panel"), boxShadow: c.hairlineShadow }
    : {
        borderRadius: 12,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

