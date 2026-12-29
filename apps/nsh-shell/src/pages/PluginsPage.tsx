// 插件管理页：插件开关、四态生命周期、显示能力与插槽可视化、配置面板、
// 能力授权与 Host API 实时鉴权、产出统计，以及自定义插件安装/卸载。
// 所有按钮、输入框、开关、步进器、分段控件、徽标与横幅均统一委托至 Apple Design 原语。

import { Text, View, signal } from "nsh";
import { Icon } from "../components/Icon";
import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PluginCapabilityDto,
  PluginSlotDto,
} from "../host/http";
import {
  PLUGIN_EXTENSION_TEMPLATES,
  safePluginIcon,
  type ManagedPlugin,
} from "../lib/plugins";
import { METRICS, palette } from "../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleStepper,
  AppleTextField,
  IosBadge,
  IosSegmentedControl,
  ToggleSwitch,
  type Ios27BadgeTone,
} from "../ui/controls";
import { cardStyle, MONO_FONT } from "../ui/surfaces";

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

function riskMeta(risk: PluginCapabilityDto["risk"]): { readonly label: string; readonly tone: Ios27BadgeTone } {
  switch (risk) {
    case "read":
      return { label: "只读", tone: "neutral" };
    case "write":
      return { label: "写入", tone: "accent" };
    case "sensitive_read":
      return { label: "敏感读取", tone: "warning" };
    case "high_risk_write":
      return { label: "高危写入", tone: "danger" };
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
    (api) =>
      !declared.has(api.capability) &&
      (api.name === "agenda.project" ||
        api.name === "agenda.write" ||
        api.name === "notification.request"),
  );
  const combined = [...matched, ...extras];
  return combined.length > 0 ? combined.slice(0, 6) : plugin.host_apis.slice(0, 4);
}

export function PluginsPage(props: PluginsPageProps) {
  const narrow = () => props.narrow === true;
  const plugin = () => props.plugin;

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
      routes: route
        ? [{ path: route.startsWith("/") ? route : `/${route}`, platforms: ["web", "windows", "android"] }]
        : [],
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
          <AppleNoticeBanner
            tone={notice().ok ? "success" : "danger"}
            text={notice().text}
            narrow={narrow()}
          />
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
              <AppleButton
                label="收起"
                accessibilityLabel="关闭安装面板"
                narrow={narrow()}
                size="small"
                onPress={() => props.onToggleInstall?.()}
              />
            </View>

            {/* 一键扩展模板 */}
            <Text style={{ color: palette().label2, fontSize: 12, fontWeight: 600, marginBottom: 2 }}>
              官方扩展模板（一键安装体验）
            </Text>
            <View class="flex-col" style={{ gap: 8, marginBottom: 14 }}>
              <Each of={PLUGIN_EXTENSION_TEMPLATES} key={(tpl) => tpl.id}>
                {(tpl) => {
                  const alreadyInstalled = () => props.allPlugins.some((p) => p.id === tpl().id);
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
                      <AppleButton
                        label={alreadyInstalled() ? "已安装" : "安装并挂载"}
                        accessibilityLabel={alreadyInstalled() ? `${tpl().name}已安装` : `安装${tpl().name}`}
                        accessibilityState={{ disabled: alreadyInstalled() || props.busy }}
                        disabled={alreadyInstalled() || props.busy}
                        narrow={narrow()}
                        size="small"
                        tone={alreadyInstalled() ? "default" : "primary"}
                        onPress={() => {
                          if (alreadyInstalled() || props.busy) return;
                          props.onInstallPlugin?.({
                            manifest: tpl().manifest,
                            name: tpl().name,
                            description: tpl().description,
                            icon: tpl().icon,
                          });
                        }}
                        style={{ flexShrink: 0 }}
                      />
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
                  <AppleTextField
                    value={customId()}
                    onChange={(v) => customId.set(v)}
                    placeholder="例如 rein.custom_notes"
                    accessibilityLabel="插件 ID"
                    narrow={narrow()}
                    size="compact"
                    variant="filled"
                    mono
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>显示名称</Text>
                  <AppleTextField
                    value={customName()}
                    onChange={(v) => customName.set(v)}
                    placeholder="例如 随手记"
                    accessibilityLabel="显示名称"
                    narrow={narrow()}
                    size="compact"
                    variant="filled"
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>挂载路由</Text>
                  <AppleTextField
                    value={customRoute()}
                    onChange={(v) => customRoute.set(v)}
                    placeholder="/custom-notes"
                    accessibilityLabel="挂载路由"
                    narrow={narrow()}
                    size="compact"
                    variant="filled"
                    mono
                  />
                </View>
              </View>

              <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <View class="flex-col" style={{ gap: 4, flex: 2, minWidth: 220 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>声明能力（逗号分隔）</Text>
                  <AppleTextField
                    value={customCaps()}
                    onChange={(v) => customCaps.set(v)}
                    placeholder="agenda.project, plugin.data.read"
                    accessibilityLabel="声明能力"
                    narrow={narrow()}
                    size="compact"
                    variant="filled"
                    mono
                  />
                </View>
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 140 }}>
                  <Text style={{ color: palette().label2, fontSize: 11 }}>独立同步流</Text>
                  <AppleTextField
                    value={customStreams()}
                    onChange={(v) => customStreams.set(v)}
                    placeholder="custom_notes"
                    accessibilityLabel="独立同步流"
                    narrow={narrow()}
                    size="compact"
                    variant="filled"
                    mono
                  />
                </View>
              </View>

              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: palette().label2, fontSize: 11 }}>简介</Text>
                <AppleTextField
                  value={customDesc()}
                  onChange={(v) => customDesc.set(v)}
                  placeholder="说明插件提供的能力与插槽"
                  accessibilityLabel="插件简介"
                  narrow={narrow()}
                  size="compact"
                  variant="filled"
                />
              </View>

              <View class="flex-row items-center justify-end" style={{ gap: 8, marginTop: 4 }}>
                <AppleButton
                  label="注册并安装"
                  icon="plus"
                  accessibilityLabel="注册并安装自定义插件"
                  accessibilityState={{ disabled: props.busy }}
                  disabled={props.busy}
                  narrow={narrow()}
                  tone="primary"
                  onPress={props.busy ? undefined : submitCustomInstall}
                />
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
                        <IosBadge
                          label={current().active ? "活跃" : "未激活"}
                          tone={current().active ? "accent" : "warning"}
                          variant="soft"
                          size="micro"
                        />
                        <IosBadge
                          label={current().builtin ? "官方内置" : "自定义扩展"}
                          tone="neutral"
                          variant="soft"
                          size="micro"
                        />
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
                      narrow={narrow()}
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
                      <IosBadge
                        label={`${s().label} ${s().on ? "✓" : "✕"}`}
                        tone={s().on ? "success" : "danger"}
                        variant="soft"
                        size="compact"
                      />
                    )}
                  </Each>
                </View>

                {/* 未激活阻塞原因 */}
                <If when={current().blockers.length > 0}>
                  {() => (
                    <AppleNoticeBanner
                      tone="warning"
                      text={`未激活原因：${current().blockers.join("；")}`}
                      narrow={narrow()}
                      style={{ marginTop: 10 }}
                    />
                  )}
                </If>

                {/* 快捷操作行：账号授权、跳转页面、卸载 */}
                <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                  <AppleButton
                    label={current().states.entitled ? "撤销账号授权" : "授予账号授权"}
                    accessibilityLabel={current().states.entitled ? "撤销账号授权" : "授予账号授权"}
                    accessibilityState={{ disabled: props.busy }}
                    disabled={props.busy}
                    narrow={narrow()}
                    size="small"
                    onPress={
                      props.busy ? undefined : () => props.onToggleState?.(current().id, "entitled")
                    }
                  />

                  <If when={primaryNavSlot()}>
                    {(navSlot) => (
                      <AppleButton
                        label={`打开 ${current().name} ↗`}
                        accessibilityLabel={`打开${current().name}页面`}
                        narrow={narrow()}
                        size="small"
                        tone="primary"
                        onPress={() => {
                          const route = navSlot().route;
                          if (route) props.onNavigateRoute?.(route);
                        }}
                      />
                    )}
                  </If>

                  <If when={!current().builtin}>
                    {() => {
                      const confirming = () => confirmUninstallId() === current().id;
                      return (
                        <AppleButton
                          label={confirming() ? "再点一次确认卸载" : "卸载插件"}
                          accessibilityLabel={confirming() ? "确认卸载插件" : "卸载插件"}
                          narrow={narrow()}
                          size="small"
                          tone={confirming() ? "dangerSolid" : "danger"}
                          disabled={props.busy}
                          onPress={() => {
                            if (props.busy) return;
                            if (confirming()) {
                              confirmUninstallId.set(null);
                              props.onUninstallPlugin?.(current().id);
                            } else {
                              confirmUninstallId.set(current().id);
                            }
                          }}
                        />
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
                  <IosBadge
                    label={`已挂载 ${mountedCount()} / ${current().slots.length}`}
                    tone={mountedCount() > 0 ? "accent" : "neutral"}
                    variant="soft"
                    size="compact"
                  />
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
                            <IosBadge
                              label={slotKindLabel(slot().kind)}
                              tone="neutral"
                              variant="soft"
                              size="micro"
                            />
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
                              <AppleButton
                                label="查看 ↗"
                                accessibilityLabel={`前往${slot().label}`}
                                narrow={narrow()}
                                size="small"
                                tone="tinted"
                                onPress={() => props.onNavigateRoute?.(route())}
                              />
                            )}
                          </If>
                          <If when={slot().config_key}>
                            {(cfgKey) => {
                              const cfgOn = () => current().config[cfgKey()] !== false;
                              return (
                                <ToggleSwitch
                                  on={cfgOn()}
                                  narrow={narrow()}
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
                                      narrow={narrow()}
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
                                  const step = () =>
                                    field().max && field().max! >= 100
                                      ? 15
                                      : field().max && field().max! >= 30
                                        ? 5
                                        : 1;
                                  const min = () => field().min ?? 0;
                                  const max = () => field().max ?? 9999;
                                  return (
                                    <AppleStepper
                                      value={num()}
                                      valueText={`${num()}${field().unit ? ` ${field().unit}` : ""}`}
                                      min={min()}
                                      max={max()}
                                      step={step()}
                                      disabled={props.busy}
                                      mono
                                      accessibilityLabel={field().label}
                                      decrementLabel={`减少${field().label}`}
                                      incrementLabel={`增加${field().label}`}
                                      onChange={(next) => {
                                        if (props.busy || next === num()) return;
                                        props.onUpdateConfig?.(current().id, field().key, next);
                                      }}
                                    />
                                  );
                                }}
                              </If>

                              {/* Select 分段选择 */}
                              <If when={field().kind === "select"}>
                                {() => (
                                  <IosSegmentedControl
                                    size="small"
                                    variant="surface"
                                    accessibilityLabel={field().label}
                                    items={(field().options ?? []).map((opt) => ({
                                      id: opt.value,
                                      label: opt.label,
                                    }))}
                                    activeId={String(rawValue())}
                                    onChange={(next) => {
                                      if (props.busy || next === String(rawValue())) return;
                                      props.onUpdateConfig?.(current().id, field().key, next);
                                    }}
                                  />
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
                                      <AppleTextField
                                        value={value()}
                                        onChange={(next) =>
                                          stringDrafts.update((m) => ({ ...m, [draftKey()]: next }))
                                        }
                                        accessibilityLabel={field().label}
                                        narrow={false}
                                        size="compact"
                                        variant="filled"
                                        style={{ width: 140 }}
                                      />
                                      <AppleButton
                                        label="保存"
                                        accessibilityLabel={`保存${field().label}`}
                                        narrow={false}
                                        size="small"
                                        disabled={props.busy}
                                        onPress={() =>
                                          props.onUpdateConfig?.(current().id, field().key, value())
                                        }
                                      />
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
                      <AppleButton
                        label="撤销全部"
                        accessibilityLabel="一键撤销全部授权"
                        accessibilityState={{ disabled: props.busy }}
                        disabled={props.busy}
                        narrow={false}
                        size="small"
                        tone="danger"
                        onPress={
                          props.busy ? undefined : () => props.onRevokeAllCapabilities?.(current().id)
                        }
                      />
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
                              <IosBadge
                                label={risk().label}
                                tone={risk().tone}
                                variant="soft"
                                size="micro"
                              />
                            </View>
                            <Text style={{ color: palette().label2, fontSize: 11 }}>
                              {cap().label}
                            </Text>
                          </View>

                          <ToggleSwitch
                            on={cap().granted}
                            narrow={narrow()}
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
                      <AppleButton
                        label={api().name}
                        accessibilityLabel={`探测 ${api().name}`}
                        narrow={false}
                        size="small"
                        tone={api().authorized ? "tinted" : "danger"}
                        onPress={() => props.onHostApiTest?.(current().id, api().name)}
                      />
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
