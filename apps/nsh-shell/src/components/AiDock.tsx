// 常驻 AI 输入区：停在窗口底部，AI 页时就是会话输入框，其余视图点一下跳进会话。
// 输入框节点常驻不重建，因此「点一下就切到 AI 会话并聚焦」不会因页面重绘丢焦点。
//
// 2026-12 交互收口（对齐 DSH Go 的输入条体验，仍用 Rein 的设计 token）：
// - 窄屏两行：上行输入，下行左侧模型芯片、右侧发送/停止圆键；
// - 模型芯片就是入口：显示当前模型（和上下文大小），点开模型选择 Sheet；
// - 流式生成时同一颗圆键变成停止键，不再在输入框上方另起一条状态胶囊；
// - 生成中输入仍可继续打字，键盘提交即插话（发送前会取消当前 Run，保留已生成部分）。
// - 不摆假按钮：没有附件/语音能力就不画附件与语音。

import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./Icon";
import { GlassSurface } from "./GlassSurface";
import { METRICS, palette } from "../theme";
import { homeBarSlot, keyboardLift } from "../lib/systemBars";
import type { AiDockModelView, AiDockView } from "../view";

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
  /** 点模型芯片：由宿主打开模型选择 Sheet（输入条自己不做浮层，避免嵌套）。 */
  readonly onOpenModelPicker: () => void;
  /** 布局后回传高度，供收纳面板定位（面板底边落在输入框之上 8px） */
  readonly onDockHeight?: (height: number) => void;
}

/**
 * 模型芯片。未配置时不说「出错了」，而是说「配置模型」；
 * 配置读失败时才显示错误态（真实原因在模型选择 Sheet 里展开）。
 */
function ModelChip(props: {
  readonly model: AiDockModelView;
  readonly narrow: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const model = () => props.model;
  const label = () => {
    if (model().error && !model().configured) return "模型信息读取失败";
    if (!model().configured) return "配置模型";
    return model().label || "未选择模型";
  };
  const dotColor = () => {
    if (model().error) return c().danger;
    if (model().warningCount > 0 || model().requestedMissing !== null) return c().warning;
    return model().configured ? c().success : c().label3;
  };
  const accessibilityLabel = () => {
    if (model().error && !model().configured) return "模型信息读取失败，打开模型配置";
    if (!model().configured) return "还没有配置模型，打开模型选择";
    const context = model().contextLabel.length > 0 ? `，${model().contextLabel} 上下文` : "";
    return `当前模型 ${model().label}${context}，打开模型选择`;
  };
  return (
    <View
      role="button"
      accessibilityLabel={accessibilityLabel()}
      onPress={props.onPress}
      class="flex-row items-center"
      style={{
        height: props.narrow ? 36 : 28,
        // 窄屏整行只有芯片与发送键；给芯片留出被压缩的余地，长模型名截断而不是把发送键挤出去。
        flexShrink: 1,
        minWidth: 0,
        maxWidth: props.narrow ? "76%" : 250,
        gap: 5,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: props.narrow ? 18 : 14,
        backgroundColor: c().iosSel,
      }}
      hoverStyle={{ backgroundColor: c().fill4 }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          flexShrink: 0,
          backgroundColor: dotColor(),
        }}
      />
      <Text
        class="truncate"
        style={{
          color: c().label1,
          fontSize: props.narrow ? 12.5 : 11,
          fontWeight: 500,
          minWidth: 0,
          flexShrink: 1,
        }}
      >
        {label()}
      </Text>
      <If when={model().configured && !model().error && model().contextLabel.length > 0}>
        <Text style={{ color: c().label3, fontSize: props.narrow ? 10.5 : 9.5, flexShrink: 0 }}>
          {model().contextLabel}
        </Text>
      </If>
      <Icon name="chevD" size={props.narrow ? 13 : 11} color={c().label3} />
    </View>
  );
}

/** 发送 / 停止圆键。流式时同一颗键变停止键；非流式且无内容时降低透明度。 */
function SendStopButton(props: {
  readonly narrow: boolean;
  readonly streaming: boolean;
  readonly hasText: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const size = () => (props.narrow ? METRICS.composerBtnNarrow : METRICS.composerBtn);
  const disabled = () => !props.streaming && !props.hasText;
  const label = () => (props.streaming ? "停止生成" : "发送");
  return (
    <View
      role="button"
      accessibilityLabel={label()}
      tooltip={label()}
      disabled={disabled()}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{
        width: props.narrow ? size() : undefined,
        height: size(),
        minWidth: size(),
        borderRadius: size() / 2,
        backgroundColor: props.narrow ? c().iosAccent : c().accent,
        opacity: disabled() ? 0.35 : 1,
        flexShrink: 0,
      }}
      hoverStyle={{ filter: "brightness(0.9)" }}
    >
      <Icon name={props.streaming ? "stop" : "send"} size={props.narrow ? 19 : 16} color="#ffffff" />
    </View>
  );
}

export function AiDock(props: AiDockProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const streaming = () => props.view.streaming;
  const placeholder = () =>
    streaming() ? "生成中 · 可直接插话" : props.view.placeholder;
  const submitOrStop = () => {
    if (streaming()) {
      props.onStop();
      return;
    }
    props.onSubmit();
  };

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
                // 对齐线：输入框与 Tab Bar、页面卡片同一条竖线起步。
                paddingLeft: METRICS.gutterNarrow,
                paddingRight: METRICS.gutterNarrow,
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
                paddingLeft: METRICS.gutter,
                paddingRight: METRICS.gutter,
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

        <GlassSurface
          kind="bar"
          enabled={narrow()}
          class={narrow() ? "flex-col" : "flex-row items-center"}
          style={
            narrow()
              ? {
                  width: "100%",
                  boxSizing: "border-box",
                  gap: 4,
                  paddingLeft: 10,
                  paddingRight: 8,
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderRadius: METRICS.composerRadiusNarrow,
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
          {narrow() ? null : (
            <View
              class="items-center justify-center"
              style={{ width: 20, height: 20, flexShrink: 0 }}
            >
              <Icon name="spark" size={18} color={c().accent} />
            </View>
          )}
          <Input
            class={narrow() ? "" : "flex-1"}
            style={{
              height: narrow() ? METRICS.composerInputHNarrow : METRICS.composerInputH,
              width: narrow() ? "100%" : undefined,
              paddingLeft: 4,
              paddingRight: 4,
              fontSize: narrow() ? 15 : 13,
              color: c().label1,
              backgroundColor: "transparent",
            }}
            value={props.view.value}
            placeholder={placeholder()}
            accessibilityLabel="给 AI 发消息"
            submitBehavior="submit"
            onChange={({ value }) => props.onChange(value)}
            // 键盘的发送/回车键同样是提交：生成中提交就是插话。
            onSubmit={() => props.onSubmit()}
            onFocus={() => props.onFocus()}
          />
          {narrow() ? (
            <View
              class="flex-row items-center"
              style={{ gap: 8, minWidth: 0, width: "100%" }}
            >
              <If when={props.view.model !== undefined}>
                <ModelChip
                  model={props.view.model!}
                  narrow
                  onPress={props.onOpenModelPicker}
                />
              </If>
              <View style={{ flexGrow: 1 }} />
              <SendStopButton
                narrow
                streaming={streaming()}
                hasText={props.view.value.trim().length > 0}
                onPress={submitOrStop}
              />
            </View>
          ) : null}
          <If when={!narrow() && props.view.model !== undefined}>
            <ModelChip
              model={props.view.model!}
              narrow={false}
              onPress={props.onOpenModelPicker}
            />
          </If>
          <If when={!narrow()}>
            <SendStopButton
              narrow={false}
              streaming={streaming()}
              hasText={props.view.value.trim().length > 0}
              onPress={submitOrStop}
            />
          </If>
        </GlassSurface>
      </View>
    </If>
  );
}
