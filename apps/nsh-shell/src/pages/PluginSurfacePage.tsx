// 动态挂载的插件独立页面（例如开启导航的「课表」，或用户安装的「习惯打卡 / 读书笔记 / 自定义插件」）。
// 展示该插件的实时投影条目、生效配置、已挂载插槽，并提供一键跳回插件管理页的入口。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { Icon } from "../components/Icon";
import { safePluginIcon, type ManagedPlugin } from "../lib/plugins";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, palette } from "../theme";

export interface PluginSurfaceItemView {
  readonly id: string;
  readonly title: string;
  readonly timeLabel: string;
  readonly meta?: string;
}

export interface PluginSurfacePageProps {
  readonly plugin: ManagedPlugin;
  readonly items: readonly PluginSurfaceItemView[];
  readonly onOpenPluginSettings: (pluginId: string) => void;
  readonly onOpenAgenda?: () => void;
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

export function PluginSurfacePage(props: PluginSurfacePageProps) {
  const narrow = () => props.narrow === true;
  const plugin = () => props.plugin;
  const configEntries = () =>
    plugin().config_schema.map((field) => ({
      label: field.label,
      value: String(plugin().config[field.key] ?? field.default_value ?? "—"),
    }));

  return (
    <View
      class="flex-col"
      accessibilityLabel={plugin().name}
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      {/* 插件头部卡片 */}
      <View style={cardStyle(narrow())}>
        <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
          <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
            <View
              class="items-center justify-center"
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                backgroundColor: palette().accentSoft,
                flexShrink: 0,
              }}
            >
              <Icon name={safePluginIcon(plugin().icon)} size={18} color={palette().accent} />
            </View>
            <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
              <Text style={{ color: palette().label1, fontSize: 16, fontWeight: 600 }}>
                {plugin().name}
              </Text>
              <Text style={{ color: palette().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                {`${plugin().id} · v${plugin().version} · ${plugin().routes[0] ?? ""}`}
              </Text>
            </View>
          </View>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="管理此插件"
            onPress={() => props.onOpenPluginSettings(plugin().id)}
            class="flex-row items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: palette().ctlBg,
              boxShadow: palette().ctlShadow,
            }}
          >
            <Text style={{ color: palette().label1, fontSize: 12 }}>插件设置</Text>
          </View>
        </View>

        <Text style={{ color: palette().label2, fontSize: 12, marginTop: 10 }}>
          {plugin().description}
        </Text>
      </View>

      {/* 当前生效配置摘要 */}
      <If when={configEntries().length > 0}>
        {() => (
          <View style={cardStyle(narrow())}>
            <Text style={{ color: palette().label1, fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              当前生效配置
            </Text>
            <View class="flex-col" style={{ gap: 6 }}>
              <Each of={configEntries()} key={(row) => row.label}>
                {(row) => (
                  <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                    <Text style={{ color: palette().label2, fontSize: 12 }}>{row().label}</Text>
                    <Text style={{ color: palette().label1, fontSize: 12, fontFamily: MONO_FONT }}>
                      {row().value === "true" ? "开启" : row().value === "false" ? "关闭" : row().value}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        )}
      </If>

      {/* 插件投影条目列表 */}
      <View style={cardStyle(narrow())}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 10 }}>
          <Text style={{ color: palette().label1, fontSize: 13, fontWeight: 600 }}>
            {`关联日程条目（${props.items.length}）`}
          </Text>
          <If when={props.onOpenAgenda}>
            {() => (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="在日程中查看"
                onPress={() => props.onOpenAgenda?.()}
                style={{
                  paddingLeft: 8,
                  paddingRight: 8,
                  paddingTop: 3,
                  paddingBottom: 3,
                  borderRadius: 6,
                  backgroundColor: palette().accentSoft,
                }}
              >
                <Text style={{ color: palette().accentText, fontSize: 11 }}>前往日程 ↗</Text>
              </View>
            )}
          </If>
        </View>

        <If when={props.items.length === 0}>
          {() => (
            <Text style={{ color: palette().label2, fontSize: 12 }}>
              该插件暂未产生日程条目。你可以在日程页创建条目或等待插件同步流写入数据。
            </Text>
          )}
        </If>

        <View class="flex-col" style={{ gap: 6 }}>
          <Each of={props.items} key={(item) => item.id}>
            {(item) => (
              <View
                class="flex-row items-center justify-between"
                style={{
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: palette().fill2,
                  gap: 10,
                }}
              >
                <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                  <Text style={{ color: palette().label1, fontSize: 13, fontWeight: 500 }}>
                    {item().title}
                  </Text>
                  <If when={item().meta}>
                    {(meta) => (
                      <Text style={{ color: palette().label2, fontSize: 11 }}>{meta()}</Text>
                    )}
                  </If>
                </View>
                <Text style={{ color: palette().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                  {item().timeLabel}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
