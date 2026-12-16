// 常驻 AI 输入区：停在窗口底部，AI 页时就是会话输入框，其余视图点一下跳进会话。
// 输入框节点常驻不重建，因此「点一下就切到 AI 会话并聚焦」不会因页面重绘丢焦点。
//
// 布局与交互约定：
// - 默认折叠态与导航栏等高（窄屏 62pt 对齐 Tab Bar 主胶囊，桌面 52pt 对齐工具栏）；
// - 左侧常驻「+」圆键，点击弹出附件菜单（图片 / 视频 / 文件与附件）；
// - 点击/聚焦输入框或添加附件后展开更多高度（多行输入 + 底部操作行：+ / 模型芯片 / 收起 / 发送）；
// - 流式生成时右侧圆键切为停止键；生成中输入仍可继续打字，提交即插话；
// - 输入框正文、占位符、光标与选区色统一走 `inputThemeColors` 跟随浅/深色主题。

import { Keyboard, Text, View, colorScheme, effect, signal } from "nsh";
import type { InputRef } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./Icon";
import { GlassSurface } from "./GlassSurface";
import { METRICS, focusRing, inputThemeColors, palette } from "../theme";
import { createPresence } from "../lib/motionRuntime";
import { homeBarSlot, keyboardLift } from "../lib/systemBars";
import type {
  AiComposerAttachmentKind,
  AiComposerAttachmentView,
  AiDockModelView,
  AiDockView,
} from "../view";

export interface AiDockProps {
  readonly view: AiDockView;
  /** 窄窗口：悬浮在 Tab Bar 之上的玻璃输入条 */
  readonly narrow: boolean;
  /** 桌面端输入区左边缘的偏移（侧栏 + 列表宽度；AI 页列表宽度为 0） */
  readonly leftInset: number;
  /** 当前所在页面 id：切离 AI 且无草稿/附件时自动收起回导航栏高度。 */
  readonly page?: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onFocus: () => void;
  readonly onStop: () => void;
  /** 点模型芯片：由宿主打开模型选择 Sheet（输入条自己不做浮层，避免嵌套）。 */
  readonly onOpenModelPicker: () => void;
  /** 点「+」菜单里的图片 / 视频 / 文件与附件。 */
  readonly onPickAttachment?: (kind: AiComposerAttachmentKind) => void;
  /** 移除待发送附件。 */
  readonly onRemoveAttachment?: (id: string) => void;
  /** 输入框内粘贴图片或文件。 */
  readonly onPasteFiles?: (files: readonly File[]) => void;
  /** 布局后回传输入条自身高度（不含弹出的附件菜单），供任务浮窗与悬浮条定位。 */
  readonly onDockHeight?: (height: number) => void;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentIcon(kind: AiComposerAttachmentKind): "image" | "video" | "file" {
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  return "file";
}

/** 常驻在输入框最左侧的「+」圆键：打开图片 / 视频 / 文件与附件菜单。 */
function AttachButton(props: {
  readonly narrow: boolean;
  readonly expanded: boolean;
  readonly open: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const size = () => {
    if (props.narrow) return props.expanded ? 38 : METRICS.composerBtnNarrow;
    return props.expanded ? 30 : METRICS.composerBtn;
  };
  return (
    <View
      testID="ai-dock-attach"
      role="button"
      accessibilityLabel="添加附件"
      accessibilityState={{ expanded: props.open }}
      tooltip="添加图片、视频或文件"
      onPress={props.onPress}
      class="items-center justify-center"
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: props.open
          ? c().accentSoft
          : props.narrow
            ? c().iosSel
            : c().fill3,
        flexShrink: 0,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={{ backgroundColor: props.open ? c().accentSoft : c().fill4 }}
    >
      <View
        style={{
          transform: props.open ? [{ rotate: "45deg" }] : [],
        }}
      >
        <Icon
          name="plus"
          size={props.narrow ? (props.expanded ? 18 : 20) : props.expanded ? 15 : 16}
          color={props.open ? c().accent : c().label1}
          strokeWidth={2}
        />
      </View>
    </View>
  );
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
        flexShrink: 1,
        minWidth: 0,
        maxWidth: props.narrow ? "62%" : 240,
        gap: 5,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: props.narrow ? 18 : 14,
        backgroundColor: c().iosSel,
      }}
      focusVisibleStyle={focusRing()}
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

/** 发送 / 停止圆键。流式时同一颗键变停止键；非流式且无内容（无文字且无附件）时降低透明度。 */
function SendStopButton(props: {
  readonly narrow: boolean;
  readonly expanded: boolean;
  readonly streaming: boolean;
  readonly hasContent: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const size = () => {
    if (props.narrow) return props.expanded ? 38 : METRICS.composerBtnNarrow;
    return props.expanded ? 32 : METRICS.composerBtn;
  };
  const disabled = () => !props.streaming && !props.hasContent;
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
        width: size(),
        height: size(),
        minWidth: size(),
        borderRadius: size() / 2,
        backgroundColor: props.narrow ? c().iosAccent : c().accent,
        opacity: disabled() ? 0.35 : 1,
        flexShrink: 0,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={{ filter: "brightness(0.9)" }}
    >
      <Icon
        name={props.streaming ? "stop" : "send"}
        size={props.narrow ? (props.expanded ? 17 : 19) : props.expanded ? 15 : 16}
        color={c().accentContrast}
      />
    </View>
  );
}

const ATTACH_OPTIONS: readonly {
  readonly kind: AiComposerAttachmentKind;
  readonly icon: "image" | "video" | "clip";
  readonly label: string;
  readonly hint: string;
  readonly ariaLabel: string;
}[] = [
  { kind: "image", icon: "image", label: "图片", hint: "相册照片或截图", ariaLabel: "添加图片" },
  { kind: "video", icon: "video", label: "视频", hint: "本地视频文件", ariaLabel: "添加视频" },
  { kind: "file", icon: "clip", label: "文件与附件", hint: "文档、压缩包或任意文件", ariaLabel: "添加文件与附件" },
];

export function AiDock(props: AiDockProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const streaming = () => props.view.streaming;
  const attachments = (): readonly AiComposerAttachmentView[] => props.view.attachments ?? [];
  const hasContent = () =>
    props.view.value.trim().length > 0 || attachments().length > 0;

  const expanded = signal(false);
  const attachMenuOpen = signal(false);
  const barHeight = signal<number>(METRICS.tabMainH);
  let inputRef: InputRef | null = null;

  // 附件菜单从「+」键那个角长出来（`menu` 层）：菜单左对齐在圆键上方，所以锚点是左下角。
  const attachMenu = createPresence({
    open: () => attachMenuOpen(),
    kind: "menu",
    anchor: "bottom-left",
  });

  /** 是否处于展开态：点击/聚焦后展开，或带有待发送附件/多行内容时保持展开。 */
  const isExpanded = () =>
    expanded() || attachments().length > 0 || props.view.value.includes("\n");

  // 切离 AI 页且无草稿/附件时自动折叠回导航栏等高，避免占住其他页面的垂直空间。
  let prevPage = props.page;
  effect(() => {
    const current = props.page;
    if (current !== prevPage) {
      prevPage = current;
      if (
        current !== "ai" &&
        props.view.value.trim().length === 0 &&
        attachments().length === 0
      ) {
        expanded.set(false);
        attachMenuOpen.set(false);
        inputRef?.blur();
      }
    }
  });

  const placeholder = () =>
    streaming() ? "生成中 · 可直接插话" : props.view.placeholder;

  const dockBottom = () =>
    narrow()
      ? keyboardLift() > 0
        ? keyboardLift()
        : METRICS.tabBarH + homeBarSlot()
      : Math.max(keyboardLift(), homeBarSlot());

  const expandAndFocus = () => {
    expanded.set(true);
    inputRef?.focus();
    props.onFocus();
  };

  const collapse = () => {
    attachMenuOpen.set(false);
    expanded.set(false);
    inputRef?.blur();
    Keyboard.dismiss();
  };

  const toggleAttachMenu = () => {
    attachMenuOpen.update((open) => !open);
  };

  const pickAttachment = (kind: AiComposerAttachmentKind) => {
    attachMenuOpen.set(false);
    expanded.set(true);
    props.onPickAttachment?.(kind);
  };

  const submitOrStop = () => {
    if (streaming()) {
      props.onStop();
      return;
    }
    attachMenuOpen.set(false);
    inputRef?.commitComposition();
    props.onSubmit();
  };

  return (
    <If when={props.view.enabled}>
      {/* 附件菜单透明遮罩：层级在输入条（展开菜单时 z=8）之下，确保再次点「+」能直接关闭菜单。 */}
      <If when={attachMenu.mounted()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            zIndex: 7,
          }}
          onPress={() => attachMenuOpen.set(false)}
        />
      </If>

      {/* 附件选择菜单：浮在输入条正上方并左对齐到「+」按钮，不计入 dockHeight 避免布局跳动。 */}
      <If when={attachMenu.mounted()}>
        <View
          class="flex-col items-center"
          style={
            narrow()
              ? {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: dockBottom() + barHeight() + 8,
                  zIndex: 9,
                  paddingLeft: METRICS.gutterNarrow,
                  paddingRight: METRICS.gutterNarrow,
                  pointerEvents: "box-none",
                }
              : {
                  position: "absolute",
                  left: props.leftInset,
                  right: 0,
                  bottom: dockBottom() + barHeight() + 24,
                  zIndex: 9,
                  paddingLeft: METRICS.gutter,
                  paddingRight: METRICS.gutter,
                  pointerEvents: "box-none",
                }
          }
        >
          <View
            class="flex-row"
            style={{
              width: "100%",
              maxWidth: narrow() ? undefined : 760,
              pointerEvents: "box-none",
            }}
          >
            <GlassSurface
              testID="ai-dock-attach-menu"
              kind="sheet"
              enabled={narrow()}
              class="flex-col"
              style={
                narrow()
                  ? {
                      width: 224,
                      padding: 6,
                      gap: 2,
                      borderRadius: 22,
                      pointerEvents: "auto",
                      ...attachMenu.panelStyle(),
                    }
                  : {
                      width: 236,
                      padding: 6,
                      gap: 2,
                      borderRadius: 16,
                      backgroundColor: c().panelBg,
                      boxShadow: c().sheetShadow,
                      pointerEvents: "auto",
                      ...attachMenu.panelStyle(),
                    }
              }
            >
              {ATTACH_OPTIONS.map((opt) => (
                <View
                  role="button"
                  accessibilityLabel={opt.ariaLabel}
                  onPress={() => pickAttachment(opt.kind)}
                  class="flex-row items-center"
                  style={{
                    minHeight: narrow() ? 46 : 40,
                    gap: 10,
                    paddingLeft: 10,
                    paddingRight: 12,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderRadius: narrow() ? 16 : 10,
                  }}
                  focusVisibleStyle={focusRing()}
                  hoverStyle={{ backgroundColor: c().iosSel }}
                >
                  <View
                    class="items-center justify-center"
                    style={{
                      width: narrow() ? 32 : 28,
                      height: narrow() ? 32 : 28,
                      borderRadius: narrow() ? 16 : 14,
                      backgroundColor: c().accentSoft,
                      flexShrink: 0,
                    }}
                  >
                    <Icon name={opt.icon} size={narrow() ? 16 : 14} color={c().accent} />
                  </View>
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text style={{ color: c().label1, fontSize: narrow() ? 14 : 13, fontWeight: 500 }}>
                      {opt.label}
                    </Text>
                    <Text class="truncate" style={{ color: c().label3, fontSize: 11 }}>
                      {opt.hint}
                    </Text>
                  </View>
                </View>
              ))}
            </GlassSurface>
          </View>
        </View>
      </If>

      <View
        class="flex-col items-center"
        style={
          narrow()
            ? {
                position: "absolute",
                left: 0,
                right: 0,
                bottom: dockBottom(),
                zIndex: attachMenuOpen() ? 8 : 6,
                gap: 6,
                paddingLeft: METRICS.gutterNarrow,
                paddingRight: METRICS.gutterNarrow,
                pointerEvents: "none",
              }
            : {
                position: "absolute",
                left: props.leftInset,
                right: 0,
                bottom: dockBottom(),
                zIndex: attachMenuOpen() ? 8 : 6,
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
          sharedBackdrop
          testID="ai-dock-surface"
          kind="bar"
          enabled={narrow()}
          onLayout={(event) => {
            const h = event.bounds.size.height;
            barHeight.set(h);
            props.onDockHeight?.(narrow() ? h : h + 42);
          }}
          onPress={isExpanded() ? undefined : expandAndFocus}
          class="flex-col"
          style={
            narrow()
              ? isExpanded()
                ? {
                    width: "100%",
                    boxSizing: "border-box",
                    gap: 8,
                    paddingLeft: 12,
                    paddingRight: 10,
                    paddingTop: 10,
                    paddingBottom: 10,
                    borderRadius: METRICS.composerExpandedRadiusNarrow,
                    pointerEvents: "auto",
                  }
                : {
                    width: "100%",
                    height: METRICS.tabMainH,
                    boxSizing: "border-box",
                    justifyContent: "center",
                    paddingLeft: 9,
                    paddingRight: 9,
                    paddingTop: 0,
                    paddingBottom: 0,
                    borderRadius: METRICS.tabMainRadius,
                    pointerEvents: "auto",
                  }
              : isExpanded()
                ? {
                    width: "100%",
                    maxWidth: 760,
                    boxSizing: "border-box",
                    gap: 8,
                    paddingLeft: 12,
                    paddingRight: 10,
                    paddingTop: 10,
                    paddingBottom: 8,
                    borderRadius: METRICS.composerExpandedRadius,
                    backgroundColor: c().winBg,
                    boxShadow: c().composerShadow,
                    pointerEvents: "auto",
                  }
                : {
                    width: "100%",
                    maxWidth: 760,
                    height: METRICS.composerCollapsedH,
                    boxSizing: "border-box",
                    justifyContent: "center",
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 0,
                    paddingBottom: 0,
                    borderRadius: METRICS.composerRadius,
                    backgroundColor: c().winBg,
                    boxShadow: c().composerShadow,
                    pointerEvents: "auto",
                  }
          }
          focusWithinStyle={{ boxShadow: c().composerFocusShadow }}
        >
          {/* 已选附件预览条（图片 / 视频 / 文件） */}
          <If when={attachments().length > 0}>
            <View
              testID="ai-dock-attachments"
              class="flex-row flex-wrap"
              style={{ gap: 6, width: "100%" }}
            >
              {attachments().map((item) => (
                <View
                  class="flex-row items-center"
                  style={{
                    maxWidth: "100%",
                    height: 30,
                    gap: 6,
                    paddingLeft: 9,
                    paddingRight: 5,
                    borderRadius: 15,
                    backgroundColor: c().iosSel,
                  }}
                >
                  <Icon name={attachmentIcon(item.kind)} size={13} color={c().accent} />
                  <Text
                    class="truncate"
                    style={{
                      color: c().label1,
                      fontSize: 12,
                      maxWidth: narrow() ? 140 : 180,
                    }}
                  >
                    {item.name}
                  </Text>
                  <If when={item.size > 0}>
                    <Text style={{ color: c().label3, fontSize: 10.5, flexShrink: 0 }}>
                      {formatByteSize(item.size)}
                    </Text>
                  </If>
                  <View hitSlop={12}
                    role="button"
                    accessibilityLabel={`移除附件 ${item.name}`}
                    focusVisibleStyle={focusRing()}
                    onPress={() => props.onRemoveAttachment?.(item.id)}
                    class="items-center justify-center"
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      backgroundColor: c().fill4,
                      flexShrink: 0,
                    }}
                  >
                    <Icon name="x" size={11} color={c().label2} />
                  </View>
                </View>
              ))}
            </View>
          </If>

          {/* 输入行：Input 节点始终固定在此槽位不卸载，展开/收起切换不丢焦点与输入法组合态。 */}
          <View
            class="flex-row items-center"
            style={{
              width: "100%",
              minWidth: 0,
              gap: narrow() ? 8 : 6,
            }}
          >
            <If when={!isExpanded()}>
              <AttachButton
                narrow={narrow()}
                expanded={false}
                open={attachMenuOpen()}
                onPress={toggleAttachMenu}
              />
            </If>

            <Input
              ref={(node) => {
                inputRef = node;
              }}
              class="flex-1"
              multiline={isExpanded()}
              style={{
                height: isExpanded()
                  ? narrow()
                    ? METRICS.composerExpandedInputHNarrow
                    : METRICS.composerExpandedInputH
                  : narrow()
                    ? METRICS.composerInputHNarrow
                    : METRICS.composerInputH,
                minWidth: 0,
                paddingLeft: 4,
                paddingRight: 4,
                paddingTop: isExpanded() ? 4 : 0,
                paddingBottom: isExpanded() ? 4 : 0,
                fontSize: narrow() ? 15 : 13.5,
                ...inputThemeColors(narrow() ? "glass" : "solid", narrow()),
                backgroundColor: "transparent",
              }}
              ios={{ keyboardAppearance: colorScheme() }}
              value={props.view.value}
              placeholder={placeholder()}
              accessibilityLabel="给 AI 发消息"
              submitBehavior="submit"
              onChange={({ value }) => props.onChange(value)}
              onSubmit={() => submitOrStop()}
              onFocus={() => {
                expanded.set(true);
                props.onFocus();
              }}
              onPaste={(event) => {
                if (event.files.length > 0) {
                  expanded.set(true);
                  props.onPasteFiles?.(event.files);
                }
              }}
            />

            <If when={!isExpanded() && !narrow() && props.view.model !== undefined}>
              <ModelChip
                model={props.view.model!}
                narrow={false}
                onPress={props.onOpenModelPicker}
              />
            </If>

            <If when={!isExpanded()}>
              <SendStopButton
                narrow={narrow()}
                expanded={false}
                streaming={streaming()}
                hasContent={hasContent()}
                onPress={submitOrStop}
              />
            </If>
          </View>

          {/* 展开态底部操作行：左「+」常驻 + 模型芯片 + 右侧收起键与发送/停止键。 */}
          <If when={isExpanded()}>
            <View
              testID="ai-dock-expanded-actions"
              class="flex-row items-center"
              style={{ gap: 8, minWidth: 0, width: "100%" }}
            >
              <AttachButton
                narrow={narrow()}
                expanded
                open={attachMenuOpen()}
                onPress={toggleAttachMenu}
              />
              <If when={props.view.model !== undefined}>
                <ModelChip
                  model={props.view.model!}
                  narrow={narrow()}
                  onPress={props.onOpenModelPicker}
                />
              </If>
              <View style={{ flexGrow: 1 }} />
              <View
                testID="ai-dock-collapse"
                role="button"
                accessibilityLabel="收起输入框"
                tooltip="收起"
                onPress={collapse}
                class="items-center justify-center"
                style={{
                  width: narrow() ? 34 : 28,
                  height: narrow() ? 34 : 28,
                  borderRadius: narrow() ? 17 : 14,
                  backgroundColor: c().fill3,
                  flexShrink: 0,
                }}
                focusVisibleStyle={focusRing()}
                hoverStyle={{ backgroundColor: c().fill4 }}
              >
                <Icon name="chevD" size={narrow() ? 16 : 14} color={c().label2} />
              </View>
              <SendStopButton
                narrow={narrow()}
                expanded
                streaming={streaming()}
                hasContent={hasContent()}
                onPress={submitOrStop}
              />
            </View>
          </If>
        </GlassSurface>
      </View>
    </If>
  );
}
