// 插件管理页：插件开关、四态生命周期、显示能力与插槽可视化、配置面板、
// 能力授权与 Host API 实时鉴权、产出统计，以及自定义插件安装/卸载。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../components/Icon";
import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PluginCapabilityDto,
  PluginConfigFieldDto,
  PluginSlotDto,
} from "../host/http";
import {
  PLUGIN_EXTENSION_TEMPLATES,
  safePluginIcon,
  type ManagedPlugin,
} from "../lib/plugins";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, inputThemeColors, palette } from "../theme";

export type PluginStateKey = "installed" | "enabled" | "entitled" | "supported";

export interface PluginStateView {
  readonly key: PluginStateKey;
  readonly label: string;
  readonly on: boolean;
}

export interface PluginUsageRow {
  readonly label: string;
  readonly value: string;
}

export interface PluginNotice {
  readonly ok: boolean;
  readonly text: string;
}

export interface PluginsPageProps {
  readonly plugin: ManagedPlugin | null;
  readonly allPlugins: readonly ManagedPlugin[];
  readonly usage: readonly PluginUsageRow[];
  readonly configPath?: string;
  readonly hostConnected?: boolean;
  readonly busy?: boolean;
  readonly notice?: PluginNotice | null;
  readonly hostApiLog?: string;
  readonly installOpen?: boolean;
  readonly onToggleInstall?: () => void;
  readonly onToggleState?: (pluginId: string, key: "enabled" | "entitled") => void;
  readonly onToggleCapability?: (pluginId: string, capability: string, granted: boolean) => void;
  readonly onRevokeAllCapabilities?: (pluginId: string) => void;
  readonly onUpdateConfig?: (pluginId: string, key: string, value: unknown) => void;
  readonly onHostApiTest?: (pluginId: string, apiName: string) => void;
  readonly onInstallPlugin?: (input: InstallPluginRequestDto) => void;
  readonly onUninstallPlugin?: (pluginId: string) => void;
  readonly onNavigateRoute?: (route: string) => void;
  readonly narrow?: boolean;
}

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

function buttonStyle(narrow: boolean, tone: "default" | "primary" | "danger" = "default"): ViewStyle {
  const c = palette();
  const bg =
    tone === "primary" ? c.accent : tone === "danger" ? c.dangerSoft : c.ctlBg;
  return {
    height: narrow ? 38 : 28,
    paddingLeft: narrow ? 14 : 11,
    paddingRight: narrow ? 14 : 11,
    gap: 5,
    borderRadius: narrow ? 19 : METRICS.radiusCtl,
    backgroundColor: bg,
    boxShadow: tone === "default" ? c.ctlShadow : undefined,
  };
}

function buttonTextColor(tone: "default" | "primary" | "danger" = "default"): string {
  const c = palette();
  if (tone === "primary") return c.accentContrast;
  if (tone === "danger") return c.danger;
  return c.label1;
}

/** 胶囊开关控件：视觉状态与点击反馈清晰可感知。 */
function ToggleSwitch(props: {
  readonly on: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly onToggle: () => void;
}) {
  const c = () => palette();
  return (
    <View hitSlop={10} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.ariaLabel}
      accessibilityState={{ checked: props.on, disabled: props.disabled === true }}
      disabled={props.disabled === true}
      onPress={props.disabled ? undefined : props.onToggle}
      class="flex-row items-center"
      style={{
        width: 42,
        height: 24,
        borderRadius: 12,
        paddingLeft: props.on ? 20 : 2,
        paddingRight: 2,
        backgroundColor: props.on ? c().accent : c().fill3,
        opacity: props.disabled ? 0.5 : 1,
        flexShrink: 0,
      }}
    >
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: "#ffffff",
          boxShadow: "0 1px 3px rgba(0,0,0,0.22)",
        }}
      />
    </View>
  );
}

function riskMeta(risk: PluginCapabilityDto["risk"]): { label: string; bg: string; fg: string } {
  const c = palette();
  switch (risk) {
    case "read":
      return { label: "只读", bg: c.fill3, fg: c.label2 };
    case "write":
      return { label: "写入", bg: c.accentSoft, fg: c.accent };
    case "sensitive_read":
      return { label: "敏感读取", bg: c.warningSoft, fg: c.warning };
    case "high_risk_write":
      return { label: "高危写入", bg: c.dangerSoft, fg: c.danger };
  }
}

function slotKindLabel(kind: PluginSlotDto["kind"]): string {
  switch (kind) {
    case "nav_entry":
      return "导航入口";
    case "agenda_projection":
      return "日程投影";
    case "agenda_detail_slot":
      return "详情插槽";
    case "shell_dock":
      return "底部停靠";
    case "overlay_immersive":
      return "沉浸浮层";
    case "sync_stream":
      return "同步流";
    case "host_api":
      return "Host API";
  }
}

/** 筛选出对当前插件有代表性的 Host API 列表（优先展示插件已声明能力对应的接口 + 通用对比接口）。 */
function relevantHostApis(plugin: ManagedPlugin): readonly HostApiSummaryDto[] {
  const declared = new Set(plugin.capabilities.map((c) => c.id));
  const matched = plugin.host_apis.filter((api) => declared.has(api.capability));
  const extras = plugin.host_apis.filter(
    (api) => !declared.has(api.capability) && (api.name === "agenda.project" || api.name === "agenda.write" || api.name === "notification.request"),
  );
  const combined = [...matched, ...extras];
  return combined.length > 0 ? combined.slice(0, 6) : plugin.host_apis.slice(0, 4);
}

export function PluginsPage(props: PluginsPageProps) {
  const narrow = () => props.narrow === true;
  const plugin = () => props.plugin;

  // 自定义插件安装表单状态
  const customId = signal("rein.custom_notes");
  const customName = signal("随手记");
  const customRoute = signal("/custom-notes");
  const customDesc = signal("自定义扩展插件，支持侧栏入口与日程投影。");
  const customCaps = signal("agenda.project, plugin.data.read, plugin.data.write");
  const customStreams = signal("custom_notes");
  const confirmUninstallId = signal<string | null>(null);
  const stringDrafts = signal<Record<string, string>>({});

  const submitCustomInstall = () => {
    const id = customId().trim();
    const route = customRoute().trim();
    const caps = customCaps()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const streams = customStreams()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const manifest: Record<string, unknown> = {
      id,
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["web", "windows", "android"],
      capabilities: caps,
      routes: route ? [{ path: route.startsWith("/") ? route : `/${route}`, platforms: ["web", "windows", "android"] }] : [],
      sync_streams: streams,
      migration_version: 1,
    };
    props.onInstallPlugin?.({
      manifest,
      name: customName().trim() || undefined,
      description: customDesc().trim() || undefined,
      icon: "plugin",
    });
  };

  return (
    <View
      class="flex-col"
      accessibilityLabel="插件管理"
      style={{
        width: "100%",
        maxWidth: 920,
        alignSelf: "center",
        gap: narrow() ? METRICS.cardGapNarrow : METRICS.cardGap,
      }}
    >
      {/* 操作反馈横幅 */}
      <If when={props.notice}>
        {(notice) => (
          <View
            style={{
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 9,
              paddingBottom: 9,
              borderRadius: 10,
              backgroundColor: notice().ok ? palette().successSoft : palette().dangerSoft,
            }}
          >
            <Text style={{ color: notice().ok ? palette().successText : palette().dangerText, fontSize: 12 }}>
              {notice().text}
            </Text>
          </View>
        )}
      </If>

      {/* 可拓展能力面板：安装扩展模板 / 自定义清单注册 */}
      <If when={props.installOpen === true}>
        {() => (
          <View style={cardStyle(narrow())}>
            <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
              <View class="flex-col" style={{ gap: 2, flexShrink: 1, minWidth: 0 }}>
                <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}>
                  扩展插件市场与清单注册
                </Text>
                <Text style={{ color: palette().label2, fontSize: 11 }}>
                  安装后立即持久化到账号配置，并自动注册导航入口、日程投影与同步流插槽。
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="关闭安装面板"
                onPress={() => props.onToggleInstall?.()}
                class="flex-row items-center justify-center"
                style={buttonStyle(narrow())}
                hoverStyle={{ backgroundColor: palette().fill2 }}
              >
                <Text style={{ color: palette().label1, fontSize: 12 }}>收起</Text>
              </View>
            </View>

            {/* 一键扩展模板 */}
            <Text style={{ color: palette().label2, fontSize: 12, fontWeight: 600, marginBottom: 2 }}>
              官方扩展模板（一键安装体验）
            </Text>
            <View class="flex-col" style={{ gap: 8, marginBottom: 14 }}>
              <Each of={PLUGIN_EXTENSION_TEMPLATES} key={(tpl) => tpl.id}>
                {(tpl) => {
                  const alreadyInstalled = () =>
                    props.allPlugins.some((p) => p.id === tpl().id);
                  return (
                    <View
                      class="flex-row items-center justify-between"
                      style={{
                        gap: 10,
                        paddingTop: 10,
                        paddingBottom: 10,
                        borderBottomWidth: 0.5,
                        borderBottomColor: palette().separator,
                      }}
                    >
                      <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            backgroundColor: palette().accentSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Icon name={tpl().icon} size={16} color={palette().accent} />
                        </View>
                        <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                          <Text style={{ color: palette().label1, fontSize: 13, fontWeight: 600 }}>
                            {tpl().name}{" "}
                            <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                              {tpl().id}
                            </Text>
                          </Text>
                          <Text style={{ color: palette().label2, fontSize: 11 }}>
                            {tpl().description}
                          </Text>
                        </View>
                      </View>
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={alreadyInstalled() ? `${tpl().name}已安装` : `安装${tpl().name}`}
                        accessibilityState={{ disabled: alreadyInstalled() || props.busy }}
                        disabled={alreadyInstalled() || props.busy}
                        onPress={() => {
                          if (alreadyInstalled() || props.busy) return;
                          props.onInstallPlugin?.({
                            manifest: tpl().manifest,
                            name: tpl().name,
                            description: tpl().description,
                            icon: tpl().icon,
                          });
                        }}
                        class="flex-row items-center justify-center"
                        style={{
                          ...buttonStyle(narrow(), alreadyInstalled() ? "default" : "primary"),
                          opacity: alreadyInstalled() || props.busy ? 0.6 : 1,
                          flexShrink: 0,
                        }}
                      >
                        <Text
                          style={{
                            color: buttonTextColor(alreadyInstalled() ? "default" : "primary"),
                            fontSize: 12,
                          }}
                        >
                          {alreadyInstalled() ? "已安装" : "安装并挂载"}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>

            {/* 自定义清单注册表单 */}
            <Text style={{ color: palette().label2, fontSize: 12, fontWeight: 600, marginTop: 4, marginBottom: 2 }}>
              {props.hostConnected
                ? "自定义插件清单注册（服务端按 PluginManifest 规范校验）"
                : "自定义插件清单注册（本机按 PluginManifest 规范校验并持久化）"}
            </Text>
            <View class="flex-col" style={{ gap: 10 }}>
              <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 180 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>插件 ID（namespace.name）</Text>
                  <Input
                    value={customId()}
                    onChange={(e) => customId.set(e.value)}
                    placeholder="例如 rein.custom_notes"
                    style={{
                      height: 30,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 6,
                      backgroundColor: palette().fill2,
                      ...inputThemeColors("solid", false),
                      fontSize: 12,
                    }}
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>显示名称</Text>
                  <Input
                    value={customName()}
                    onChange={(e) => customName.set(e.value)}
                    placeholder="例如 随手记"
                    style={{
                      height: 30,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 6,
                      backgroundColor: palette().fill2,
                      ...inputThemeColors("solid", false),
                      fontSize: 12,
                    }}
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>挂载路由</Text>
                  <Input
                    value={customRoute()}
                    onChange={(e) => customRoute.set(e.value)}
                    placeholder="/custom-notes"
                    style={{
                      height: 30,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 6,
                      backgroundColor: palette().fill2,
                      ...inputThemeColors("solid", false),
                      fontSize: 12,
                    }}
                  />
                </View>
              </View>

              <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <View class="flex-col" style={{ gap: 4, flex: 2, minWidth: 220 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>声明能力（逗号分隔）</Text>
                  <Input
                    value={customCaps()}
                    onChange={(e) => customCaps.set(e.value)}
                    placeholder="agenda.project, plugin.data.read"
                    style={{
                      height: 30,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 6,
                      backgroundColor: palette().fill2,
                      ...inputThemeColors("solid", false),
                      fontSize: 12,
                    }}
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>独立同步流</Text>
                  <Input
                    value={customStreams()}
                    onChange={(e) => customStreams.set(e.value)}
                    placeholder="custom_notes"
                    style={{
                      height: 30,
                      paddingLeft: 8,
                      paddingRight: 8,
                      borderRadius: 6,
                      backgroundColor: palette().fill2,
                      ...inputThemeColors("solid", false),
                      fontSize: 12,
                    }}
                  />
                </View>
              </View>

              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: palette().label2, fontSize: 11 }}>简介</Text>
                <Input
                  value={customDesc()}
                  onChange={(e) => customDesc.set(e.value)}
                  placeholder="说明插件提供的能力与插槽"
                  style={{
                    height: 30,
                    paddingLeft: 8,
                    paddingRight: 8,
                    borderRadius: 6,
                    backgroundColor: palette().fill2,
                    ...inputThemeColors("solid", false),
                    fontSize: 12,
                  }}
                />
              </View>

              <View class="flex-row items-center justify-end" style={{ gap: 8, marginTop: 4 }}>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="注册并安装自定义插件"
                  accessibilityState={{ disabled: props.busy }}
                  disabled={props.busy}
                  onPress={props.busy ? undefined : submitCustomInstall}
                  class="flex-row items-center justify-center"
                  style={{ ...buttonStyle(narrow(), "primary"), opacity: props.busy ? 0.5 : 1 }}
                >
                  <Icon name="plus" size={14} color={palette().accentContrast} />
                  <Text style={{ color: palette().accentContrast, fontSize: 12 }}>注册并安装</Text>
                </View>
              </View>
            </View>
          </View>
        )}
      </If>

      {/* 空态 */}
      <If when={plugin() === null}>
        {() => (
          <View style={cardStyle(narrow())}>
            <Text style={{ color: palette().label1, fontSize: 14, fontWeight: 600, marginBottom: 6 }}>
              未选中插件
            </Text>
            <Text style={{ color: palette().label2, fontSize: 12 }}>
              从左侧列表选择一个插件以管理开关、显示插槽、配置项与能力授权，或点击右上角「安装插件」扩展新能力。
            </Text>
          </View>
        )}
      </If>

      {/* 选中插件的完整管理视图 */}
      <If when={plugin()}>
        {(current) => {
          const states = (): readonly PluginStateView[] => [
            { key: "installed", label: "已安装", on: current().states.installed },
            { key: "enabled", label: "已启用", on: current().states.enabled },
            { key: "entitled", label: "账号授权", on: current().states.entitled },
            { key: "supported", label: "平台支持", on: current().states.supported },
          ];
          const mountedCount = () => current().slots.filter((s) => s.mounted).length;
          const primaryNavSlot = () =>
            current().slots.find((s) => s.kind === "nav_entry" && s.mounted && s.route);
          const anyCapGranted = () => current().capabilities.some((c) => c.granted);
          const apis = () => relevantHostApis(current());

          return (
            <View class="flex-col" style={{ gap: narrow() ? METRICS.cardGapNarrow : METRICS.cardGap }}>
              {/* 卡片 1：总览、主开关与四态生命周期 */}
              <View style={cardStyle(narrow())}>
                <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                  <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
                    <View
                      class="items-center justify-center"
                      style={{
                        width: narrow() ? 40 : 36,
                        height: narrow() ? 40 : 36,
                        borderRadius: 10,
                        backgroundColor: current().active ? palette().accentSoft : palette().fill3,
                        flexShrink: 0,
                      }}
                    >
                      <Icon
                        name={safePluginIcon(current().icon)}
                        size={18}
                        color={current().active ? palette().accent : palette().label2}
                      />
                    </View>
                    <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                      <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                        <Text
                          style={{
                            color: palette().label1,
                            fontSize: narrow() ? 16 : 15,
                            fontWeight: 600,
                          }}
                        >
                          {current().name}
                        </Text>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: current().active ? palette().accentSoft : palette().warningSoft,
                          }}
                        >
                          <Text
                            style={{
                              color: current().active ? palette().accentText : palette().warningText,
                              fontSize: 10,
                              fontWeight: 600,
                            }}
                          >
                            {current().active ? "活跃" : "未激活"}
                          </Text>
                        </View>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: palette().fill3,
                          }}
                        >
                          <Text style={{ color: palette().label2, fontSize: 10 }}>
                            {current().builtin ? "官方内置" : "自定义扩展"}
                          </Text>
                        </View>
                      </View>
                      <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                        {`${current().id} · v${current().version} · Host API v${current().host_api}`}
                      </Text>
                    </View>
                  </View>

                  {/* 醒目主开关 */}
                  <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                    <Text style={{ color: palette().label2, fontSize: 12 }}>
                      {current().states.enabled ? "已启用" : "已停用"}
                    </Text>
                    <ToggleSwitch
                      on={current().states.enabled}
                      disabled={props.busy}
                      ariaLabel={current().states.enabled ? `停用 ${current().name}` : `启用 ${current().name}`}
                      onToggle={() => props.onToggleState?.(current().id, "enabled")}
                    />
                  </View>
                </View>

                <Text style={{ color: palette().label2, fontSize: 12, marginTop: 10 }}>
                  {current().description}
                </Text>

                {/* 四态生命周期矩阵 */}
                <View class="flex-row" style={{ flexWrap: "wrap", gap: 6, marginTop: 12 }}>
                  <Each of={states()} key={(s) => s.key}>
                    {(s) => (
                      <View
                        style={{
                          paddingLeft: 8,
                          paddingRight: 8,
                          paddingTop: 3,
                          paddingBottom: 3,
                          borderRadius: 6,
                          backgroundColor: s().on ? palette().successSoft : palette().dangerSoft,
                        }}
                      >
                        <Text
                          style={{
                            color: s().on ? palette().successText : palette().dangerText,
                            fontSize: 11,
                          }}
                        >
                          {`${s().label} ${s().on ? "✓" : "✕"}`}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>

                {/* 未激活阻塞原因 */}
                <If when={current().blockers.length > 0}>
                  {() => (
                    <View
                      style={{
                        marginTop: 10,
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 7,
                        paddingBottom: 7,
                        borderRadius: 8,
                        backgroundColor: palette().warningSoft,
                      }}
                    >
                      <Text style={{ color: palette().warningText, fontSize: 11 }}>
                        {`未激活原因：${current().blockers.join("；")}`}
                      </Text>
                    </View>
                  )}
                </If>

                {/* 快捷操作行：账号授权、跳转页面、卸载 */}
                <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={current().states.entitled ? "撤销账号授权" : "授予账号授权"}
                    accessibilityState={{ disabled: props.busy }}
                    disabled={props.busy}
                    onPress={
                      props.busy
                        ? undefined
                        : () => props.onToggleState?.(current().id, "entitled")
                    }
                    class="flex-row items-center justify-center"
                    style={{ ...buttonStyle(narrow()), opacity: props.busy ? 0.5 : 1 }}
                    hoverStyle={{ backgroundColor: palette().fill2 }}
                  >
                    <Text style={{ color: palette().label1, fontSize: 12 }}>
                      {current().states.entitled ? "撤销账号授权" : "授予账号授权"}
                    </Text>
                  </View>

                  <If when={primaryNavSlot()}>
                    {(navSlot) => (
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`打开${current().name}页面`}
                        onPress={() => {
                          const route = navSlot().route;
                          if (route) props.onNavigateRoute?.(route);
                        }}
                        class="flex-row items-center justify-center"
                        style={buttonStyle(narrow(), "primary")}
                      >
                        <Text style={{ color: palette().accentContrast, fontSize: 12 }}>
                          {`打开 ${current().name} ↗`}
                        </Text>
                      </View>
                    )}
                  </If>

                  <If when={!current().builtin}>
                    {() => {
                      const confirming = () => confirmUninstallId() === current().id;
                      return (
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={confirming() ? "确认卸载插件" : "卸载插件"}
                          onPress={() => {
                            if (props.busy) return;
                            if (confirming()) {
                              confirmUninstallId.set(null);
                              props.onUninstallPlugin?.(current().id);
                            } else {
                              confirmUninstallId.set(current().id);
                            }
                          }}
                          class="flex-row items-center justify-center"
                          style={buttonStyle(narrow(), "danger")}
                        >
                          <Text style={{ color: palette().dangerText, fontSize: 12 }}>
                            {confirming() ? "再点一次确认卸载" : "卸载插件"}
                          </Text>
                        </View>
                      );
                    }}
                  </If>
                </View>
              </View>

              {/* 卡片 2：显示能力与插槽可视化 */}
              <View style={cardStyle(narrow())}>
                <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
                  <View class="flex-col" style={{ gap: 2 }}>
                    <Text style={{ color: palette().label1, fontSize: narrow() ? 16 : 14, fontWeight: 600 }}>
                      显示能力与插槽挂载
                    </Text>
                    <Text style={{ color: palette().label2, fontSize: 11 }}>
                      实时展示该插件在应用壳中占用的插槽；切换开关立即生效并反映到侧栏、底栏与日程。
                    </Text>
                  </View>
                  <View
                    style={{
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 2,
                      paddingBottom: 2,
                      borderRadius: 999,
                      backgroundColor: mountedCount() > 0 ? palette().accentSoft : palette().fill3,
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        color: mountedCount() > 0 ? palette().accentText : palette().label2,
                        fontSize: 11,
                      }}
                    >
                      {`已挂载 ${mountedCount()} / ${current().slots.length}`}
                    </Text>
                  </View>
                </View>

                <View class="flex-col">
                  <Each of={current().slots} key={(slot) => slot.id}>
                    {(slot) => (
                      <View
                        class="flex-row items-center justify-between"
                        style={{
                          gap: 10,
                          paddingTop: 10,
                          paddingBottom: 10,
                          borderBottomWidth: 0.5,
                          borderBottomColor: palette().separator,
                          opacity: slot().mounted ? 1 : 0.78,
                        }}
                      >
                        <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                            <View
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 4,
                                backgroundColor: slot().mounted ? palette().success : palette().label3,
                              }}
                            />
                            <Text style={{ color: palette().label1, fontSize: 12, fontWeight: 600 }}>
                              {slot().label}
                            </Text>
                            <View
                              style={{
                                paddingLeft: 6,
                                paddingRight: 6,
                                paddingTop: 1,
                                paddingBottom: 1,
                                borderRadius: 5,
                                backgroundColor: palette().fill3,
                              }}
                            >
                              <Text style={{ color: palette().label2, fontSize: 10 }}>
                                {slotKindLabel(slot().kind)}
                              </Text>
                            </View>
                            <Text style={{ color: palette().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                              {slot().target}
                            </Text>
                          </View>
                          <Text style={{ color: palette().label2, fontSize: 11 }}>
                            {slot().status_reason}
                          </Text>
                        </View>

                        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                          <If when={slot().mounted ? (slot().route ?? null) : null}>
                            {(route) => (
                              <View hitSlop={10} focusVisibleStyle={focusRing()}
                                role="button"
                                accessibilityLabel={`前往${slot().label}`}
                                onPress={() => props.onNavigateRoute?.(route())}
                                class="flex-row items-center justify-center"
                                style={{
                                  height: 24,
                                  paddingLeft: 8,
                                  paddingRight: 8,
                                  borderRadius: 6,
                                  backgroundColor: palette().accentSoft,
                                }}
                              >
                                <Text style={{ color: palette().accentText, fontSize: 11 }}>查看 ↗</Text>
                              </View>
                            )}
                          </If>
                          <If when={slot().config_key}>
                            {(cfgKey) => {
                              const cfgOn = () => current().config[cfgKey()] !== false;
                              return (
                                <ToggleSwitch
                                  on={cfgOn()}
                                  disabled={props.busy || !current().active}
                                  ariaLabel={`切换${slot().label}`}
                                  onToggle={() =>
                                    props.onUpdateConfig?.(current().id, cfgKey(), !cfgOn())
                                  }
                                />
                              );
                            }}
                          </If>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </View>

              {/* 卡片 3：插件配置能力 */}
              <If when={current().config_schema.length > 0}>
                {() => (
                  <View style={cardStyle(narrow())}>
                    <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
                      <Text style={{ color: palette().label1, fontSize: narrow() ? 16 : 14, fontWeight: 600 }}>
                        插件配置
                      </Text>
                      <Text style={{ color: palette().label2, fontSize: 11 }}>
                        修改后立即持久化并实时生效
                      </Text>
                    </View>

                    <View class="flex-col" style={{ gap: 10 }}>
                      <Each of={current().config_schema} key={(field) => field.key}>
                        {(field) => {
                          const rawValue = () =>
                            current().config[field().key] ?? field().default_value;
                          return (
                            <View
                              class="flex-row items-center justify-between"
                              style={{
                                gap: 12,
                                paddingTop: 8,
                                paddingBottom: 8,
                                borderBottomWidth: 0.5,
                                borderBottomColor: palette().separator,
                              }}
                            >
                              <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                                <Text style={{ color: palette().label1, fontSize: 12, fontWeight: 500 }}>
                                  {field().label}
                                </Text>
                                <Text style={{ color: palette().label2, fontSize: 11 }}>
                                  {field().description}
                                </Text>
                              </View>

                              {/* Boolean 开关 */}
                              <If when={field().kind === "boolean"}>
                                {() => {
                                  const on = () => Boolean(rawValue());
                                  return (
                                    <ToggleSwitch
                                      on={on()}
                                      disabled={props.busy}
                                      ariaLabel={field().label}
                                      onToggle={() =>
                                        props.onUpdateConfig?.(current().id, field().key, !on())
                                      }
                                    />
                                  );
                                }}
                              </If>

                              {/* Number 步进器 */}
                              <If when={field().kind === "number"}>
                                {() => {
                                  const num = () => Number(rawValue() ?? 0);
                                  const step = () => (field().max && field().max! >= 100 ? 15 : field().max && field().max! >= 30 ? 5 : 1);
                                  const min = () => field().min ?? 0;
                                  const max = () => field().max ?? 9999;
                                  return (
                                    <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0 }}>
                                      <View hitSlop={9} focusVisibleStyle={focusRing()}
                                        role="button"
                                        accessibilityLabel={`减少${field().label}`}
                                        onPress={() => {
                                          if (props.busy) return;
                                          const next = Math.max(min(), num() - step());
                                          if (next !== num()) {
                                            props.onUpdateConfig?.(current().id, field().key, next);
                                          }
                                        }}
                                        class="items-center justify-center"
                                        style={{
                                          width: 26,
                                          height: 26,
                                          borderRadius: 6,
                                          backgroundColor: palette().ctlBg,
                                          boxShadow: palette().ctlShadow,
                                        }}
                                      >
                                        <Text style={{ color: palette().label1, fontSize: 14 }}>−</Text>
                                      </View>
                                      <Text
                                        style={{
                                          color: palette().label1,
                                          fontSize: 12,
                                          fontFamily: MONO_FONT,
                                          minWidth: 52,
                                          textAlign: "center",
                                        }}
                                      >
                                        {`${num()}${field().unit ? ` ${field().unit}` : ""}`}
                                      </Text>
                                      <View hitSlop={9} focusVisibleStyle={focusRing()}
                                        role="button"
                                        accessibilityLabel={`增加${field().label}`}
                                        onPress={() => {
                                          if (props.busy) return;
                                          const next = Math.min(max(), num() + step());
                                          if (next !== num()) {
                                            props.onUpdateConfig?.(current().id, field().key, next);
                                          }
                                        }}
                                        class="items-center justify-center"
                                        style={{
                                          width: 26,
                                          height: 26,
                                          borderRadius: 6,
                                          backgroundColor: palette().ctlBg,
                                          boxShadow: palette().ctlShadow,
                                        }}
                                      >
                                        <Text style={{ color: palette().label1, fontSize: 14 }}>＋</Text>
                                      </View>
                                    </View>
                                  );
                                }}
                              </If>

                              {/* Select 分段选择 */}
                              <If when={field().kind === "select"}>
                                {() => (
                                  <View class="flex-row items-center" style={{ gap: 4, flexShrink: 0 }}>
                                    <Each of={field().options ?? []} key={(opt) => opt.value}>
                                      {(opt) => {
                                        const selected = () => String(rawValue()) === opt().value;
                                        return (
                                          <View focusVisibleStyle={focusRing()}
                                            role="button"
                                            accessibilityLabel={opt().label}
                                            onPress={() => {
                                              if (props.busy || selected()) return;
                                              props.onUpdateConfig?.(
                                                current().id,
                                                field().key,
                                                opt().value,
                                              );
                                            }}
                                            style={{
                                              paddingLeft: 9,
                                              paddingRight: 9,
                                              paddingTop: 4,
                                              paddingBottom: 4,
                                              borderRadius: 7,
                                              backgroundColor: selected()
                                                ? palette().accentSoft
                                                : palette().fill3,
                                            }}
                                          >
                                            <Text
                                              style={{
                                                color: selected()
                                                  ? palette().accent
                                                  : palette().label2,
                                                fontSize: 11,
                                                fontWeight: selected() ? 600 : 400,
                                              }}
                                            >
                                              {opt().label}
                                            </Text>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                )}
                              </If>

                              {/* String 文本输入 */}
                              <If when={field().kind === "string"}>
                                {() => {
                                  const draftKey = () => `${current().id}:${field().key}`;
                                  const value = () =>
                                    stringDrafts()[draftKey()] ?? String(rawValue() ?? "");
                                  return (
                                    <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0 }}>
                                      <Input
                                        value={value()}
                                        onChange={(e) =>
                                          stringDrafts.update((m) => ({ ...m, [draftKey()]: e.value }))
                                        }
                                        style={{
                                          width: 140,
                                          height: 28,
                                          paddingLeft: 8,
                                          paddingRight: 8,
                                          borderRadius: 6,
                                          backgroundColor: palette().fill2,
                                          ...inputThemeColors("solid", false),
                                          fontSize: 12,
                                        }}
                                      />
                                      <View focusVisibleStyle={focusRing()}
                                        role="button"
                                        accessibilityLabel={`保存${field().label}`}
                                        onPress={() =>
                                          props.onUpdateConfig?.(current().id, field().key, value())
                                        }
                                        class="items-center justify-center"
                                        style={buttonStyle(false)}
                                      >
                                        <Text style={{ color: palette().label1, fontSize: 11 }}>保存</Text>
                                      </View>
                                    </View>
                                  );
                                }}
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>
                )}
              </If>

              {/* 卡片 4：能力授权与 Host API 实时鉴权 */}
              <View style={cardStyle(narrow())}>
                <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
                  <View class="flex-col" style={{ gap: 2 }}>
                    <Text style={{ color: palette().label1, fontSize: narrow() ? 16 : 14, fontWeight: 600 }}>
                      能力授权与 Host API 鉴权
                    </Text>
                    <Text style={{ color: palette().label2, fontSize: 11 }}>
                      按账号独立管理每项 capability；撤销后立即在 Host API 鉴权检查中生效。
                    </Text>
                  </View>
                  <If when={anyCapGranted()}>
                    {() => (
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel="一键撤销全部授权"
                        accessibilityState={{ disabled: props.busy }}
                        disabled={props.busy}
                        onPress={
                          props.busy
                            ? undefined
                            : () => props.onRevokeAllCapabilities?.(current().id)
                        }
                        class="flex-row items-center justify-center"
                        style={{ ...buttonStyle(false, "danger"), opacity: props.busy ? 0.5 : 1 }}
                      >
                        <Text style={{ color: palette().dangerText, fontSize: 11 }}>撤销全部</Text>
                      </View>
                    )}
                  </If>
                </View>

                <View class="flex-col" style={{ marginBottom: 12 }}>
                  <Each of={current().capabilities} key={(cap) => cap.id}>
                    {(cap) => {
                      const risk = () => riskMeta(cap().risk);
                      return (
                        <View
                          class="flex-row items-center justify-between"
                          style={{
                            gap: 10,
                            paddingTop: 10,
                            paddingBottom: 10,
                            borderBottomWidth: 0.5,
                            borderBottomColor: palette().separator,
                          }}
                        >
                          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                            <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                              <Text
                                style={{
                                  color: palette().label1,
                                  fontSize: 12,
                                  fontFamily: MONO_FONT,
                                  textDecorationLine: cap().granted ? "none" : "line-through",
                                  opacity: cap().granted ? 1 : 0.6,
                                }}
                              >
                                {cap().id}
                              </Text>
                              <View
                                style={{
                                  paddingLeft: 6,
                                  paddingRight: 6,
                                  paddingTop: 1,
                                  paddingBottom: 1,
                                  borderRadius: 5,
                                  backgroundColor: risk().bg,
                                }}
                              >
                                <Text style={{ color: risk().fg, fontSize: 10 }}>
                                  {risk().label}
                                </Text>
                              </View>
                            </View>
                            <Text style={{ color: palette().label2, fontSize: 11 }}>
                              {cap().label}
                            </Text>
                          </View>

                          <ToggleSwitch
                            on={cap().granted}
                            disabled={props.busy}
                            ariaLabel={`${cap().granted ? "撤销" : "授予"} ${cap().id}`}
                            onToggle={() =>
                              props.onToggleCapability?.(current().id, cap().id, !cap().granted)
                            }
                          />
                        </View>
                      );
                    }}
                  </Each>
                </View>

                {/* Host API 实时探测区 */}
                <Text style={{ color: palette().label2, fontSize: 12, fontWeight: 600, marginBottom: 2 }}>
                  {props.hostConnected
                    ? "Host API 实时鉴权探测（点击向服务端 GrantTable 发起一次真实鉴权）"
                    : "Host API 实时鉴权探测（点击向本机权限表发起一次真实鉴权）"}
                </Text>
                <View class="flex-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  <Each of={apis()} key={(api) => api.name}>
                    {(api) => (
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`探测 ${api().name}`}
                        onPress={() => props.onHostApiTest?.(current().id, api().name)}
                        class="flex-row items-center"
                        style={buttonStyle(false)}
                        hoverStyle={{ backgroundColor: palette().fill2 }}
                      >
                        <View
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: api().authorized ? palette().success : palette().danger,
                          }}
                        />
                        <Text style={{ color: palette().label1, fontSize: 11, fontFamily: MONO_FONT }}>
                          {api().name}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>

                <If when={props.hostApiLog}>
                  {(log) => (
                    <View
                      style={{
                        marginTop: 8,
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 8,
                        paddingBottom: 8,
                        borderRadius: 8,
                        backgroundColor: palette().fill2,
                      }}
                    >
                      <View class="flex-col" style={{ gap: 2 }}>
                        <Each of={log().split("\n")}>
                          {(line) => (
                            <Text style={{ color: palette().label1, fontSize: 11, fontFamily: MONO_FONT }}>
                              {line()}
                            </Text>
                          )}
                        </Each>
                      </View>
                    </View>
                  )}
                </If>
              </View>

              {/* 卡片 5：产出统计与清单元信息 */}
              <View style={cardStyle(narrow())}>
                <Text style={{ color: palette().label1, fontSize: narrow() ? 16 : 14, fontWeight: 600, marginBottom: 8 }}>
                  数据产出与清单元信息
                </Text>

                <If when={props.usage.length > 0}>
                  {() => (
                    <View class="flex-col" style={{ gap: 5, marginBottom: 10 }}>
                      <Text style={{ color: palette().label3, fontSize: 11 }}>日程产出统计</Text>
                      <Each of={props.usage} key={(row) => row.label}>
                        {(row) => (
                          <View class="flex-row" style={{ gap: 10 }}>
                            <Text style={{ color: palette().label3, fontSize: 12, width: 76 }}>
                              {row().label}
                            </Text>
                            <Text style={{ color: palette().label1, fontSize: 12, flex: 1 }}>
                              {row().value}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </If>

                <View class="flex-col" style={{ gap: 4 }}>
                  <View class="flex-row" style={{ gap: 10 }}>
                    <Text style={{ color: palette().label3, fontSize: 11, width: 76 }}>支持平台</Text>
                    <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT, flex: 1 }}>
                      {current().platforms.join(" · ")}
                    </Text>
                  </View>
                  <View class="flex-row" style={{ gap: 10 }}>
                    <Text style={{ color: palette().label3, fontSize: 11, width: 76 }}>入口模块</Text>
                    <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT, flex: 1 }}>
                      {current().entry}
                    </Text>
                  </View>
                  <View class="flex-row" style={{ gap: 10 }}>
                    <Text style={{ color: palette().label3, fontSize: 11, width: 76 }}>同步流</Text>
                    <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT, flex: 1 }}>
                      {current().sync_streams.length > 0 ? current().sync_streams.join(", ") : "无"}
                    </Text>
                  </View>
                  <If when={props.configPath}>
                    {(cfgPath) => (
                      <View class="flex-row" style={{ gap: 10 }}>
                        <Text style={{ color: palette().label3, fontSize: 11, width: 76 }}>落盘位置</Text>
                        <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT, flex: 1 }}>
                          {cfgPath()}
                        </Text>
                      </View>
                    )}
                  </If>
                </View>
              </View>
            </View>
          );
        }}
      </If>

      <Text style={{ color: palette().label2, fontSize: 11, marginTop: 4, marginBottom: 8 }}>
        {props.hostConnected
          ? "插件状态、能力授权与配置均已实时同步到服务端并按账号隔离落盘。"
          : "当前为本机模式，插件开关、配置、授权与自定义安装均已持久化到本机存储；连接服务器时可作为附加同步能力。"}
      </Text>
    </View>
  );
}
