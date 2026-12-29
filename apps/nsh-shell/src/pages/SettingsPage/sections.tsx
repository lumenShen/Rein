// 通用分段渲染：键值卡、动作卡、选项卡，以及四个 `as*` 类型收窄与分组 id。

import { Text, View } from "nsh";
import { palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import {
  AppleButton,
  AppleCardFootnote,
  AppleCardHead,
  AppleNoticeBanner,
  IosSegmentedControl,
} from "../../ui/controls";
import type {
  ActionsSectionView,
  ChoiceSectionView,
  DevicesSectionView,
  KeyValuesSectionView,
  SettingsNotice,
  SettingsSectionView,
} from "./types";

export function KeyValuesCard(props: {
  readonly section: () => KeyValuesSectionView;
  readonly narrow: boolean;
  readonly syncing?: boolean;
  readonly onRefreshAll?: () => void;
}) {
  const section = () => props.section();
  const fontSize = () => (props.narrow ? 13 : 12);
  const showRefresh = () => section().title === "同步状态" && props.onRefreshAll !== undefined;
  return (
    <View style={cardStyle(props.narrow)}>
      <AppleCardHead
        title={section().title}
        note={section().note}
        narrow={props.narrow}
        rightAction={
          showRefresh()
            ? {
                label: props.syncing ? "刷新中…" : "立即刷新",
                disabled: props.syncing === true,
                onPress: () => props.onRefreshAll?.(),
              }
            : undefined
        }
      />
      {/* `.rein-kv`：auto + 1fr 两列网格，dt / dd 必须是同一行的两个直接网格单元，
          所以这里用 map 铺平（不经过 Each 的行包装），值换行时各行仍能对齐。 */}
      <View
        style={{
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          columnGap: 14,
          rowGap: 6,
        }}
      >
        {section().rows.map((row) => [
          <Text style={{ color: palette().label2, fontSize: fontSize() }}>{row.key}</Text>,
          <Text style={{ color: palette().label1, fontSize: fontSize(), fontFamily: MONO_FONT }}>
            {row.value}
          </Text>,
        ])}
      </View>
      <AppleCardFootnote text={section().footnote} />
    </View>
  );
}

export function ActionsCard(props: {
  readonly section: () => ActionsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly dataNotice?: SettingsNotice | null;
  readonly pendingWipe?: boolean;
  readonly onCancelWipe?: () => void;
}) {
  const section = () => props.section();
  return (
    <View style={cardStyle(props.narrow)}>
      <AppleCardHead title={section().title} note={section().note} narrow={props.narrow} />
      <If when={props.dataNotice}>
        {(notice) => (
          <View style={{ marginBottom: 10 }}>
            <AppleNoticeBanner
              tone={notice().ok ? "success" : "danger"}
              text={notice().text}
              narrow={props.narrow}
            />
          </View>
        )}
      </If>
      <View class="flex-row" style={{ flexWrap: "wrap", gap: 8 }}>
        <Each of={section().actions} key={(action) => action.id}>
          {(action) => {
            const isDanger = () => action().id === "wipe" && props.pendingWipe === true;
            return (
              <AppleButton
                label={action().label}
                accessibilityLabel={action().label}
                narrow={props.narrow}
                size="regular"
                tone={isDanger() ? "danger" : "default"}
                disabled={action().disabled === true}
                onPress={() => props.onAction(action().id)}
              />
            );
          }}
        </Each>
        {props.pendingWipe && props.onCancelWipe ? (
          <AppleButton
            label="取消"
            accessibilityLabel="取消删除账号数据"
            narrow={props.narrow}
            size="regular"
            tone="default"
            onPress={props.onCancelWipe}
          />
        ) : null}
      </View>
      <AppleCardFootnote text={section().footnote} />
    </View>
  );
}

/** `.rein-seg`：统一委托至 Apple iOS 27 `IosSegmentedControl`（窄屏 48pt 液态玻璃 / 桌面 32pt 胶囊）。 */
export function ChoiceCard(props: {
  readonly section: () => ChoiceSectionView;
  readonly narrow: boolean;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const section = () => props.section();
  const c = () => palette();
  const activeId = () => section().items.find((it) => it.pressed === true)?.id ?? section().items[0]?.id ?? "";
  return (
    <View style={cardStyle(props.narrow)}>
      <AppleCardHead title={section().title} note={section().note} narrow={props.narrow} />
      <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 12 }}>
        <IosSegmentedControl
          size={props.narrow ? "large" : "small"}
          variant={props.narrow ? "glass" : "surface"}
          accessibilityLabel={section().ariaLabel}
          items={section().items.map((it) => ({ id: it.id, label: it.label }))}
          activeId={activeId()}
          onChange={(id) => props.onChoice(section().title, id)}
          style={{ minWidth: props.narrow ? 240 : 210 }}
        />
        {section().currentLabel ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{section().currentLabel}</Text>
        ) : null}
      </View>
      <AppleCardFootnote text={section().footnote} />
    </View>
  );
}

export function asDevices(section: SettingsSectionView): DevicesSectionView | null {
  return section.kind === "devices" ? section : null;
}

export function asKeyValues(section: SettingsSectionView): KeyValuesSectionView | null {
  return section.kind === "keyValues" ? section : null;
}

export function asActions(section: SettingsSectionView): ActionsSectionView | null {
  return section.kind === "actions" ? section : null;
}

export function asChoice(section: SettingsSectionView): ChoiceSectionView | null {
  return section.kind === "choice" ? section : null;
}

/** 将标准设置分区归类到侧栏/顶部标签的 5 个分组里。 */
export function sectionGroupId(section: SettingsSectionView): string {
  if (section.kind === "devices") return "account";
  if (section.kind === "choice") return "appearance";
  if (section.kind === "actions") return "data";
  if (section.title === "同步状态") return "sync";
  return "data";
}

