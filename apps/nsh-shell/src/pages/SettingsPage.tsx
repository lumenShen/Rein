// 设置页：账号与设备、同步状态、数据与安全、外观与窗口。
// 只渲染宿主传入的设置视图模型：不做鉴权、不访问本地库、不执行任何设置副作用；
// 点击只把动作与分段选择上抛。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { METRICS, palette } from "../theme";

export interface SettingsDeviceView {
  readonly id: string;
  readonly name: string;
  readonly platformLabel: string;
  readonly capsLabel: string;
  /**
   * 状态文字。服务端没有「在线」字段（只有 `last_seen_at` 与 `revoked_at`，且没有心跳），
   * 所以这里显示能取证的状态（「已撤销 …」/「最近活动 …」），而不是猜一个在线/离线。
   */
  readonly statusLabel: string;
  /** 状态色调：`ok` 可用、`warn` 已撤销。 */
  readonly statusTone: "ok" | "warn";
}

export interface SettingsKeyValueView {
  readonly key: string;
  readonly value: string;
}

export interface SettingsActionView {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SettingsChoiceItemView {
  readonly id: string;
  readonly label: string;
  readonly pressed?: boolean;
}

export type SettingsSectionView =
  | {
      readonly kind: "devices";
      readonly title: string;
      readonly note?: string;
      /** 账号行的可见文字（短形式）；完整 id 在 `accountAriaLabel`。 */
      readonly accountLabel?: string;
      readonly accountAriaLabel?: string;
      readonly devices: readonly SettingsDeviceView[];
      /** 读取失败：显示错误与重试，而不是「暂无设备」。 */
      readonly error?: string;
      /** 正在读取：与「已读到，但没有设备」区分。 */
      readonly loading?: boolean;
      /** 已读到但为空时的文案。 */
      readonly emptyHint?: string;
    }
  | {
      readonly kind: "keyValues";
      readonly title: string;
      readonly note?: string;
      readonly rows: readonly SettingsKeyValueView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "actions";
      readonly title: string;
      readonly note?: string;
      readonly actions: readonly SettingsActionView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "choice";
      readonly title: string;
      readonly note?: string;
      readonly ariaLabel: string;
      readonly items: readonly SettingsChoiceItemView[];
      readonly currentLabel?: string;
      readonly footnote?: string;
    };

export interface SettingsPageProps {
  readonly title: string;
  readonly note?: string;
  readonly sections: readonly SettingsSectionView[];
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
  /** 窄窗口：卡片变玻璃材质，标题/按钮/分段控件放大，设备状态胶囊隐藏 */
  readonly narrow?: boolean;
}

type DevicesSectionView = Extract<SettingsSectionView, { kind: "devices" }>;
type KeyValuesSectionView = Extract<SettingsSectionView, { kind: "keyValues" }>;
type ActionsSectionView = Extract<SettingsSectionView, { kind: "actions" }>;
type ChoiceSectionView = Extract<SettingsSectionView, { kind: "choice" }>;

const GLASS_BLUR = "saturate(180%) blur(24px)";
/** 原型 --font-mono；Windows 上会落到 Cascadia Mono / monospace。 */
const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

/** `.rein-card`：桌面是淡填充 + 0.5px 描边；窄窗口换成玻璃材质卡片。 */
function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: 14,
        borderRadius: 16,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 12,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** `.rein-btn`（本页面只有默认变体）。 */
function buttonStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 44 : 28,
    paddingLeft: narrow ? 16 : 12,
    paddingRight: narrow ? 16 : 12,
    gap: 6,
    borderRadius: narrow ? 22 : METRICS.radiusCtl,
    backgroundColor: c.ctlBg,
    boxShadow: c.ctlShadow,
  };
}

/** `.rein-card__head`：h2 标题 + 右侧弱化备注。 */
function CardHead(props: {
  readonly title: string;
  readonly note?: string;
  readonly narrow: boolean;
}) {
  return (
    <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 8 }}>
      <Text
        style={{
          color: palette().label1,
          fontSize: props.narrow ? 15 : 13,
          fontWeight: 600,
          flexShrink: 1,
          minWidth: 0,
        }}
      >
        {props.title}
      </Text>
      {props.note ? (
        <Text style={{ color: palette().label2, fontSize: 11, flexShrink: 0 }}>{props.note}</Text>
      ) : null}
    </View>
  );
}

/** 卡片底部脚注（原型 `margin: 10px 0 0`）。 */
function CardFootnote(props: { readonly text?: string }) {
  return (
    <If when={props.text}>
      {(text) => (
        <Text style={{ color: palette().label2, fontSize: 11, marginTop: 10 }}>{text()}</Text>
      )}
    </If>
  );
}

function DevicesCard(props: {
  readonly section: () => DevicesSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
}) {
  const section = () => props.section();
  /** 行间分隔线：最后一行不加。 */
  const rowStyle = (last: boolean) => ({
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: last ? 0 : 1,
    borderBottomColor: palette().separator,
  });
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />

      {/* 账号行：可见文字是短形式，完整 id 放在 accessibilityLabel。
          服务端没有邮箱字段，所以这里不显示任何邮箱——那是编出来的身份。 */}
      <If when={section().accountLabel}>
        {(label) => (
          <View class="flex-row items-center justify-between" style={rowStyle(true)}>
            <Text style={{ color: palette().label2, fontSize: 11 }}>账号</Text>
            <Text
              accessibilityLabel={section().accountAriaLabel ?? label()}
              style={{
                color: palette().label1,
                fontSize: props.narrow ? 13 : 12,
                fontFamily: MONO_FONT,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {label()}
            </Text>
          </View>
        )}
      </If>
      <View style={{ height: 1, backgroundColor: palette().separator }} />

      {/* 三种「没有设备行」的状态必须分开：读取失败 ≠ 正在读取 ≠ 真的没有设备。 */}
      <If
        when={section().error}
        else={
          <If
            when={section().loading}
            else={
              <If
                when={section().devices.length > 0}
                else={
                  <Text style={{ color: palette().label2, fontSize: 12, paddingTop: 8 }}>
                    {section().emptyHint ?? "暂无设备"}
                  </Text>
                }
              >
                <Each of={section().devices} key={(device) => device.id}>
                  {(device, index) => {
                    const last = () => index() === section().devices.length - 1;
                    return (
                      <View class="flex-row justify-between" style={rowStyle(last())}>
                        <View class="flex-col" style={{ minWidth: 0 }}>
                          <Text style={{ color: palette().label1, fontSize: 13 }}>
                            <Text style={{ fontWeight: 700 }}>{device().name}</Text>{" "}
                            <Text style={{ color: palette().label2, fontSize: 11 }}>
                              {`· ${device().platformLabel}`}
                            </Text>
                          </Text>
                          <Text style={{ color: palette().label2, fontSize: 11 }}>{device().capsLabel}</Text>
                        </View>
                        {/* 窄容器下状态胶囊整颗隐藏 */}
                        {props.narrow ? null : (
                          <View
                            class="flex-row items-center"
                            style={{
                              height: 22,
                              gap: 6,
                              paddingLeft: 9,
                              paddingRight: 9,
                              borderRadius: 11,
                              flexShrink: 0,
                              backgroundColor:
                                device().statusTone === "ok" ? palette().fill3 : palette().warningSoft,
                            }}
                          >
                            <View
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 4,
                                backgroundColor:
                                  device().statusTone === "ok" ? palette().success : palette().warning,
                              }}
                            />
                            <Text
                              style={{
                                color:
                                  device().statusTone === "ok" ? palette().label2 : palette().warning,
                                fontSize: 11,
                              }}
                            >
                              {device().statusLabel}
                            </Text>
                          </View>
                        )}
                      </View>
                    );
                  }}
                </Each>
              </If>
            }
          >
            <Text style={{ color: palette().label2, fontSize: 12, paddingTop: 8 }}>
              正在读取设备列表…
            </Text>
          </If>
        }
      >
        {(error) => (
          <View class="flex-col" style={{ gap: 8, paddingTop: 8 }}>
            <Text style={{ color: palette().warning, fontSize: 12 }}>{error()}</Text>
            <Text style={{ color: palette().label2, fontSize: 11 }}>
              这不代表「没有设备」：请求没有拿到结果。
            </Text>
            <View
              role="button"
              accessibilityLabel="重试读取设备列表"
              onPress={() => props.onAction("settings-retry")}
              class="flex-row items-center justify-center"
              style={{ alignSelf: "flex-start", ...buttonStyle(props.narrow) }}
              hoverStyle={{ backgroundColor: palette().fill2 }}
            >
              <Text style={{ color: palette().label1, fontSize: props.narrow ? 15 : 12 }}>重试</Text>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function KeyValuesCard(props: {
  readonly section: () => KeyValuesSectionView;
  readonly narrow: boolean;
}) {
  const section = () => props.section();
  const fontSize = () => (props.narrow ? 13 : 12);
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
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
      <CardFootnote text={section().footnote} />
    </View>
  );
}

function ActionsCard(props: {
  readonly section: () => ActionsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
}) {
  const section = () => props.section();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <View class="flex-row" style={{ flexWrap: "wrap", gap: 8 }}>
        <Each of={section().actions} key={(action) => action.id}>
          {(action) => (
            <View
              role="button"
              accessibilityLabel={action().label}
              accessibilityState={{ disabled: action().disabled === true }}
              disabled={action().disabled === true}
              onPress={() => props.onAction(action().id)}
              class="flex-row items-center justify-center"
              style={buttonStyle(props.narrow)}
              hoverStyle={{ backgroundColor: palette().fill2 }}
              disabledStyle={{ opacity: 0.4 }}
            >
              <Text style={{ color: palette().label1, fontSize: props.narrow ? 15 : 12 }}>
                {action().label}
              </Text>
            </View>
          )}
        </Each>
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

/** `.rein-seg`：与工具栏分段控件同一套视觉（桌面 ctl-bg 浮起，窄窗口玻璃胶囊）。 */
function ChoiceCard(props: {
  readonly section: () => ChoiceSectionView;
  readonly narrow: boolean;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const section = () => props.section();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 12 }}>
        <View
          class="flex-row items-center"
          role="group"
          accessibilityLabel={section().ariaLabel}
          style={
            props.narrow
              ? {
                  height: METRICS.navKey,
                  padding: 4,
                  borderRadius: METRICS.navKeyRadius,
                  gap: 2,
                  backgroundColor: palette().glassBg,
                  boxShadow: palette().glassShadow,
                  backdropFilter: GLASS_BLUR,
                }
              : {
                  padding: METRICS.segPad,
                  borderRadius: METRICS.segRadius,
                  gap: 2,
                  backgroundColor: palette().fill3,
                }
          }
        >
          <Each of={section().items} key={(item) => item.id}>
            {(item) => (
              <View
                role="button"
                accessibilityLabel={item().label}
                accessibilityState={{ pressed: item().pressed === true }}
                onPress={() => props.onChoice(section().title, item().id)}
                class="items-center justify-center"
                style={
                  props.narrow
                    ? {
                        height: 40,
                        paddingLeft: 14,
                        paddingRight: 14,
                        borderRadius: 20,
                        backgroundColor: item().pressed ? palette().iosSel : "transparent",
                      }
                    : {
                        height: METRICS.segBtnH,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: METRICS.segBtnRadius,
                        backgroundColor: item().pressed ? palette().ctlBg : "transparent",
                        ...(item().pressed ? { boxShadow: palette().ctlShadow } : {}),
                      }
                }
                hoverStyle={{ opacity: 0.85 }}
              >
                <Text
                  style={{
                    fontSize: props.narrow ? 14 : METRICS.tbFont,
                    fontWeight: item().pressed ? (props.narrow ? 600 : 500) : 400,
                    color: props.narrow || item().pressed ? palette().label1 : palette().label2,
                  }}
                >
                  {item().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
        {section().currentLabel ? (
          <Text style={{ color: palette().label2, fontSize: 11 }}>{section().currentLabel}</Text>
        ) : null}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

function asDevices(section: SettingsSectionView): DevicesSectionView | null {
  return section.kind === "devices" ? section : null;
}

function asKeyValues(section: SettingsSectionView): KeyValuesSectionView | null {
  return section.kind === "keyValues" ? section : null;
}

function asActions(section: SettingsSectionView): ActionsSectionView | null {
  return section.kind === "actions" ? section : null;
}

function asChoice(section: SettingsSectionView): ChoiceSectionView | null {
  return section.kind === "choice" ? section : null;
}

/** 一个分区：按 kind 选一种卡片；四种卡片互斥，同时只会渲染一张。 */
function SettingsSection(props: {
  readonly section: () => SettingsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const section = () => props.section();
  return (
    <View class="flex-col">
      <If when={asDevices(section())}>
        {(devices) => (
          <DevicesCard section={devices} narrow={props.narrow} onAction={props.onAction} />
        )}
      </If>
      <If when={asKeyValues(section())}>
        {(keyValues) => <KeyValuesCard section={keyValues} narrow={props.narrow} />}
      </If>
      <If when={asActions(section())}>
        {(actions) => (
          <ActionsCard section={actions} narrow={props.narrow} onAction={props.onAction} />
        )}
      </If>
      <If when={asChoice(section())}>
        {(choice) => (
          <ChoiceCard section={choice} narrow={props.narrow} onChoice={props.onChoice} />
        )}
      </If>
    </View>
  );
}

/** 设置页：账号与设备、同步状态、数据与安全、外观与窗口。 */
export function SettingsPage(props: SettingsPageProps) {
  const narrow = () => props.narrow === true;

  return (
    <View
      class="flex-col"
      accessibilityLabel="设置"
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      <View
        class={narrow() ? "flex-col items-start" : "flex-row items-baseline justify-between"}
        style={{ gap: narrow() ? 2 : 8, flexWrap: narrow() ? "nowrap" : "wrap" }}
      >
        <Text
          style={{
            color: palette().label1,
            fontSize: narrow() ? 22 : 20,
            fontWeight: narrow() ? 700 : 600,
            letterSpacing: 0.2,
          }}
        >
          {props.title}
        </Text>
        {props.note ? (
          <Text style={{ color: palette().label2, fontSize: 11 }}>{props.note}</Text>
        ) : null}
      </View>

      <Each of={props.sections} key={(section, index) => `${section.title}-${index}`}>
        {(section) => (
          <SettingsSection
            section={section}
            narrow={narrow()}
            onAction={props.onAction}
            onChoice={props.onChoice}
          />
        )}
      </Each>
    </View>
  );
}
