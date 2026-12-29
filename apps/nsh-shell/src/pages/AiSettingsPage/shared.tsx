// AI 控制中心各分段共用的域辅助：日期与风险语义映射、模型序列化、连接器图标、服务商头像。
//
// 通用控件（按钮、输入框、横幅、分组卡片容器）均已统一收口至 `../../ui/controls` 与 `../../ui/surfaces`。

import { Text, View } from "nsh";
import type { IconName } from "../../icons";
import type { ProviderView } from "../../host/http";
import { providerInitial } from "../../lib/aiModel";
import { palette } from "../../theme";
import type { Ios27BadgeTone } from "../../ui/controls";

export function formatDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function riskBadge(risk: string): { readonly label: string; readonly tone: Ios27BadgeTone } {
  if (risk === "destructive") {
    return { label: "不可撤销", tone: "danger" };
  }
  if (risk === "writes_own_data") {
    return { label: "写入你的数据", tone: "warning" };
  }
  return { label: "只读", tone: "success" };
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
