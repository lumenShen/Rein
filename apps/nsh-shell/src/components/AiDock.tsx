// 常驻 AI 输入区：停在窗口底部，AI 页时就是会话输入框，其余视图点一下跳进会话。
// 输入框节点常驻不重建，因此「点一下就切到 AI 会话并聚焦」不会因页面重绘丢焦点。

import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./Icon";
import { METRICS, palette } from "../theme";
import { homeBarSlot, keyboardLift } from "../lib/systemBars";
import type { AiDockView } from "../view";

export interface AiDockProps {
  readonly view: AiDockView;
  /** 窄窗口：悬浮在 Tab Bar 之上的玻璃输入条 */
  readonly narrow: boolean;
  /** 桌面端输入区左边缘的偏移（侧栏 + 列表宽度；AI 页列表宽度为 0） */
  readonly leftInset: number;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onFocus: () => void;
  readonly onStop: () => void;
  /** 布局后回传高度，供收纳面板定位（面板底边落在输入框之上 8px） */
  readonly onDockHeight?: (height: number) => void;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";

export function AiDock(props: AiDockProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const streaming = () => props.view.streaming;

  return (
    <If when={props.view.enabled}>
      <View
        class="flex-col items-center"
        onLayout={(event) => props.onDockHeight?.(event.bounds.size.height)}
        style={
          narrow()
            ? {
                position: "absolute",
                left: 0,
                right: 0,
                // 键盘打开时贴着键盘顶，否则落在 Tab Bar 之上（并让出手势条）
                bottom: keyboardLift() > 0 ? keyboardLift() : METRICS.tabBarH + homeBarSlot(),
                zIndex: 6,
                gap: 6,
                paddingLeft: 12,
                paddingRight: 12,
                pointerEvents: "none",
              }
            : {
                position: "absolute",
                left: props.leftInset,
                right: 0,
                // 桌面布局（含手机横屏）也要让出系统横条；键盘打开时贴键盘顶。
                bottom: Math.max(keyboardLift(), homeBarSlot()),
                zIndex: 6,
                gap: 8,
                paddingLeft: 20,
                paddingRight: 20,
                paddingTop: 26,
                paddingBottom: 16,
                pointerEvents: "none",
              }
        }
      >
        {narrow() ? null : (
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0), ${c().winBg} 58%)`,
              pointerEvents: "none",
            }}
          />
        )}

        {streaming() ? (
          <View
            class="flex-row items-center"
            style={{
              alignSelf: "center",
              gap: 8,
              paddingLeft: 12,
              paddingRight: 6,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 999,
              backgroundColor: c().accentSoft,
              pointerEvents: "auto",
            }}
          >
            <Text style={{ color: c().accent, fontSize: narrow() ? 12 : 11 }}>
              {props.view.streamLabel ?? "正在生成…"}
            </Text>
            <View
              role="button"
              accessibilityLabel="停止生成"
              onPress={props.onStop}
              class="items-center justify-center"
              style={{
                height: 24,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 999,
                backgroundColor: c().winBg,
                boxShadow: c().ctlShadow,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 11 }}>停止</Text>
            </View>
          </View>
        ) : null}

        <View
          class="flex-row items-center"
          style={
            narrow()
              ? {
                  width: "100%",
                  boxSizing: "border-box",
                  gap: 6,
                  paddingLeft: 14,
                  paddingRight: 6,
                  paddingTop: 6,
                  paddingBottom: 6,
                  borderRadius: METRICS.composerRadiusNarrow,
                  backgroundColor: c().glassBg,
                  boxShadow: c().glassShadow,
                  backdropFilter: GLASS_BLUR,
                  pointerEvents: "auto",
                }
              : {
                  width: "100%",
                  maxWidth: 760,
                  boxSizing: "border-box",
                  gap: 6,
                  paddingLeft: 12,
                  paddingRight: 5,
                  paddingTop: 5,
                  paddingBottom: 5,
                  borderRadius: METRICS.composerRadius,
                  backgroundColor: c().winBg,
                  boxShadow: c().composerShadow,
                  pointerEvents: "auto",
                }
          }
          focusWithinStyle={{ boxShadow: c().composerFocusShadow }}
        >
          <View class="items-center justify-center" style={{ width: narrow() ? 22 : 20, height: narrow() ? 22 : 20 }}>
            <Icon name="spark" size={narrow() ? 20 : 18} color={c().accent} />
          </View>
          <Input
            class="flex-1"
            style={{
              height: narrow() ? METRICS.composerInputHNarrow : METRICS.composerInputH,
              paddingLeft: 4,
              paddingRight: 4,
              fontSize: narrow() ? 15 : 13,
              color: c().label1,
              backgroundColor: "transparent",
            }}
            value={props.view.value}
            placeholder={props.view.placeholder}
            accessibilityLabel="给 AI 发消息"
            submitBehavior="submit"
            onChange={({ value }) => props.onChange(value)}
            onSubmit={() => props.onSubmit()}
            onFocus={() => props.onFocus()}
          />
          <View
            role="button"
            accessibilityLabel="发送"
            tooltip="发送"
            disabled={streaming()}
            onPress={props.onSubmit}
            class="items-center justify-center"
            style={
              narrow()
                ? {
                    width: METRICS.composerBtnNarrow,
                    height: METRICS.composerBtnNarrow,
                    borderRadius: METRICS.composerBtnNarrow / 2,
                    backgroundColor: c().iosAccent,
                    opacity: streaming() ? 0.35 : 1,
                  }
                : {
                    height: METRICS.composerBtn,
                    minWidth: METRICS.composerBtn,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: 18,
                    backgroundColor: c().accent,
                    opacity: streaming() ? 0.35 : 1,
                  }
            }
            hoverStyle={{ filter: "brightness(0.9)" }}
          >
            <Icon name="send" size={narrow() ? 19 : 16} color="#ffffff" />
          </View>
        </View>
      </View>
    </If>
  );
}
