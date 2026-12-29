// 桌面端双栏液态玻璃设置浮层（移植自 AI-Bulter `SettingsOverlay`）：
// - 居中尺寸 `min(960, vw - 48) × min(700, vh - 64)`，圆角 `30px`；
// - 左侧 `216px` 液态玻璃导航栏，使用 `PillTrack orientation="vertical"`；
// - 右侧可滚动内容区，光场隔离到 `lightGroup="modal"`；
// - 通过 `createPresence` 驱动弹簧进入/退出与背景遮罩淡入淡出。

import { Scroll, Text, View, windowSize } from "nsh";
import type { JSX } from "nsh";
import { GlassSurface } from "./GlassSurface";
import { Icon } from "./Icon";
import { PillTrack } from "./PillTrack";
import type { IconName } from "../icons";
import { createPresence } from "../lib/motionRuntime";
import { palette } from "../theme";
import { IOS27_METRICS, IosButton } from "../ui/ios27";

export interface SettingsOverlaySection {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
}

export interface SettingsOverlayProps {
  readonly open: boolean;
  readonly title?: string;
  readonly sections: readonly SettingsOverlaySection[];
  readonly activeSectionId: string;
  readonly onSelectSection: (id: string) => void;
  readonly onClose: () => void;
  readonly children?: JSX.Element;
}

export function SettingsOverlay(props: SettingsOverlayProps) {
  const c = () => palette();

  const presence = createPresence({
    open: () => props.open,
    kind: "dialog",
  });

  const modalWidth = () => Math.min(960, Math.max(320, windowSize().width - 48));
  const modalHeight = () => Math.min(700, Math.max(360, windowSize().height - 64));

  return (
    <If when={presence.mounted()}>
      <View
        testID="settings-overlay-root"
        class="items-center justify-center"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 60,
        }}
      >
        {/* 独立遮罩层：点击关闭，不拦截面板内部事件 */}
        <View
          testID="settings-overlay-backdrop"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: c().sheetScrim,
            ...presence.scrimStyle(),
          }}
          onPress={props.onClose}
        />

        <GlassSurface
          testID="settings-overlay-panel"
          kind="sheet"
          lightGroup="modal"
          class="flex-row"
          style={{
            width: modalWidth(),
            height: modalHeight(),
            borderRadius: IOS27_METRICS.sheetCardRadius,
            overflow: "hidden",
            boxShadow: c().sheetShadow,
            ...presence.panelStyle(),
          }}
        >
          {/* 左侧 216px 玻璃导航栏 */}
          <View
            class="flex-col"
            style={{
              width: 216,
              flexShrink: 0,
              padding: 14,
              gap: 12,
              backgroundColor: c().fill2,
              borderRightWidth: 1,
              borderRightColor: c().separator,
            }}
          >
            <View class="flex-row items-center justify-between" style={{ paddingLeft: 6, paddingRight: 2 }}>
              <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                {props.title ?? "设置"}
              </Text>
              <IosButton
                icon="x"
                size="small"
                variant="bordered"
                accessibilityLabel="关闭设置"
                onPress={props.onClose}
              />
            </View>

            <PillTrack
              items={props.sections}
              activeId={props.activeSectionId}
              onSelect={props.onSelectSection}
              orientation="vertical"
              variant="surface"
              lightGroup="modal"
              renderItem={(item, active) => (
                <View
                  class="flex-row items-center"
                  style={{
                    width: "100%",
                    height: 36,
                    paddingLeft: 10,
                    paddingRight: 10,
                    gap: 8,
                  }}
                >
                  <If when={item().icon !== undefined}>
                    <Icon
                      name={item().icon!}
                      size={15}
                      color={active() ? c().accent : c().label2}
                    />
                  </If>
                  <Text
                    class="truncate"
                    style={{
                      color: active() ? c().label1 : c().label2,
                      fontSize: 13.5,
                      fontWeight: active() ? 600 : 400,
                    }}
                  >
                    {item().label}
                  </Text>
                </View>
              )}
            />
          </View>

          {/* 右侧滚动内容区 */}
          <Scroll
            class="flex-1"
            style={{
              minWidth: 0,
              padding: 24,
              backgroundColor: c().winBg,
            }}
          >
            {props.children}
          </Scroll>
        </GlassSurface>
      </View>
    </If>
  );
}
