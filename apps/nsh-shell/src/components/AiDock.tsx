// 常驻 AI 输入区（1:1 复刻 AI-Bulter `features/chat/chat_composer.tsx`）：
// 液态玻璃大圆角胶囊（r=28）↔ 聚焦展开两行（上方编辑层，下方「＋ / 模型 / 发送」）。
//
// 结构与行为：
// - 单行胶囊高度 56，展开后高度 = 56 + 2 + 编辑层高度，600ms ease-in-out 过渡；
// - 编辑层绝对定位，收起态平移 42px 并右侧裁剪 88px（让光标落在「＋」右侧），
//   展开态上移 46px 并放开裁剪，位移与高度同拍；
// - 编辑层内：附件卡片横条（72×64 瓦片，单击插入 `@文件名` 提及、右上角删除）
//   + 富文本编辑区（NSH RichEditor + mention 原子节点）；
// - 底部操作行：左侧「＋」圆键（附件来源抽屉：上传文件 / 图片 / 拍摄），
//   中间模型芯片按展开态淡入上浮，右侧：生成中「加入队列」↑ / 停止 ■、
//   未配置模型「去配置模型」、常规发送 ↑；展开态额外提供收起键；
// - 流式生成时允许继续输入并排队插话；输入框常驻节点不重建，不丢焦点。

import { Keyboard, Scroll, Text, View, cleanup, effect, keymap, signal } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { createRichEditor, starterKit, starterSchema, withMention } from "nsh/base";
import type { RichEditorSession, RichNodeJSON } from "nsh/base";
import { Icon } from "./Icon";
import { GlassSurface } from "./GlassSurface";
import { MarqueeText } from "./MarqueeText";
import { AttachmentSheet } from "./chat/AttachmentSheet";
import { ModelSelector } from "./chat/ModelSelector";
import { registerComposerFlightSource } from "../lib/flightRegistry.ts";
import { ComposerAttachmentCard } from "./chat/AttachmentTile";
import {
  ComposerEditor,
  collectEditorMentionIds,
  editorDocToText,
  insertEditorMention,
  removeEditorMention,
} from "./chat/ComposerEditor";
import { METRICS, focusRing, palette } from "../theme";
import { ios27 } from "../ui/ios27";
import { homeBarSlot, keyboardLift } from "../lib/systemBars";
import {
  COMPOSER_LAYOUT,
  composerHeight,
  isComposerExpanded,
  sortAttachments,
} from "../lib/composerModel";
import type {
  AiComposerAttachmentKind,
  AiComposerAttachmentView,
  AiDockModelView,
  AiDockView,
  PastedFileLike,
} from "../view";

export interface AiDockProps {
  readonly view: AiDockView;
  /** 窄窗口：悬浮在 Tab Bar 之上的玻璃输入条 */
  readonly narrow: boolean;
  /** 「更多」菜单展开时轻度退暗，避免与上方液态玻璃菜单视觉打架。 */
  readonly dimmed?: boolean;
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
  /** 点「+」抽屉里的上传文件 / 图片 / 拍摄。 */
  readonly onPickAttachment?: (kind: AiComposerAttachmentKind) => void;
  /** 移除待发送附件。 */
  readonly onRemoveAttachment?: (id: string) => void;
  /** 输入框内粘贴图片或文件。 */
  readonly onPasteFiles?: (files: readonly PastedFileLike[], uris?: readonly string[]) => void;
  /** 单会话 ChatPage 内嵌在持久舞台里时同样允许 Enter 发送。 */
  readonly aiContextActive?: boolean;
  /** 布局后回传输入条自身高度（不含弹出的菜单与附件抽屉），供任务浮窗与悬浮条定位。 */
  readonly onDockHeight?: (height: number) => void;
}

const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

/** 常驻在输入框左下角的「+」圆键：打开上传文件 / 图片 / 拍摄抽屉。 */
function AttachButton(props: {
  readonly narrow: boolean;
  readonly expanded: boolean;
  readonly open: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const k = () => ios27();
  return (
    <View
      testID="ai-dock-attach"
      role="button"
      accessibilityLabel="添加附件"
      accessibilityState={{ expanded: props.open, disabled: props.disabled === true }}
      tooltip={props.disabled === true ? "附件仍在解析，请稍候" : "添加图片或文件"}
      focusVisibleStyle={focusRing()}
      disabled={props.disabled === true}
      onPress={props.disabled === true ? undefined : props.onPress}
      class="items-center justify-center"
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: props.open
          ? c().accentSoft
          : props.narrow
            ? k().fills.tertiary
            : c().fill2,
        flexShrink: 0,
        opacity: props.disabled === true ? 0.45 : 1,
        transitionProperty: "background-color, transform",
        transitionDuration: 120,
        transitionTimingFunction: EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: props.open ? c().accentSoft : c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.93 }] }}
    >
      <View style={{ transform: props.open ? [{ rotate: "45deg" }] : [] }}>
        <Icon
          name="plus"
          size={19}
          color={props.open ? c().accentText : c().label1}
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
      focusVisibleStyle={focusRing()}
      onPress={props.onPress}
      class="flex-row items-center"
      style={{
        height: props.narrow ? 36 : 28,
        flexShrink: 1,
        minWidth: 0,
        maxWidth: props.narrow ? "62%" : 260,
        gap: 5,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: props.narrow ? 18 : 14,
        backgroundColor: c().iosSel,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.97 }] }}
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
      <MarqueeText
        text={label()}
        style={{
          color: c().label1,
          fontSize: props.narrow ? 12.5 : 11,
          fontWeight: "500",
        }}
      />
      <If when={model().configured && !model().error && model().contextLabel.length > 0}>
        <Text style={{ color: c().label3, fontSize: props.narrow ? 10.5 : 9.5, flexShrink: 0 }}>
          {model().contextLabel}
        </Text>
      </If>
      <Icon name="chevD" size={props.narrow ? 13 : 11} color={c().label3} />
    </View>
  );
}

/** 44pt 圆键（发送 / 停止 / 加入队列）：同一槽位 160ms 缩放淡入切换。 */
function CircleButton(props: {
  readonly testID?: string;
  readonly label: string;
  readonly tooltip?: string;
  readonly icon: "arrowUp" | "square";
  readonly disabled?: boolean;
  readonly emphasis: "accent" | "muted" | "dark";
  readonly onPress?: () => void;
}) {
  const c = () => palette();
  const bg = () =>
    props.disabled === true
      ? c().fill2
      : props.emphasis === "accent"
        ? c().iosAccent
        : props.emphasis === "dark"
          ? "#23262d"
          : c().fill2;
  const fg = () =>
    props.disabled === true
      ? c().label3
      : props.emphasis === "accent"
        ? c().onBrand
        : props.emphasis === "dark"
          ? "#ffffff"
          : c().label1;
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      tooltip={props.tooltip ?? props.label}
      disabled={props.disabled === true}
      onPress={props.disabled === true ? undefined : props.onPress}
      class="items-center justify-center"
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: bg(),
        flexShrink: 0,
        transitionProperty: "background-color, opacity, transform",
        transitionDuration: 160,
        transitionTimingFunction: EASE_OUT,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={props.disabled === true ? undefined : { filter: "brightness(0.96)" }}
      activeStyle={props.disabled === true ? undefined : { transform: [{ scale: 0.94 }] }}
    >
      <Icon
        name={props.icon}
        size={props.icon === "square" ? 13 : 17}
        color={fg()}
        strokeWidth={2.2}
      />
    </View>
  );
}

export function AiDock(props: AiDockProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow;
  const enabled = () => props.view.enabled;
  const streaming = () => props.view.streaming;
  const attachments = (): readonly AiComposerAttachmentView[] =>
    sortAttachments(props.view.attachments ?? []);

  const focused = signal(false);
  const sheetOpen = signal(false);
  const modelSelectorOpen = signal(false);
  const editorLayerHeight = signal<number>(COMPOSER_LAYOUT.textareaMinHeight);
  const editorText = signal(props.view.value ?? "");
  const dragging = signal(false);

  /** 富文本编辑会话：带 `@文件名` mention 节点，持有文档状态与撤销历史。 */
  const session: RichEditorSession = createRichEditor({
    schema: withMention(starterSchema(), { name: "mention", char: "@" }),
    plugins: [starterKit()],
    content: props.view.value ?? "",
    format: "text",
  });

  /** 最近一次从编辑器同步出去的文本：用于区分「外部清空」与「编辑器自身变更」。 */
  let lastEditorText = props.view.value ?? "";
  let syncingExternal = false;

  const currentText = (): string => {
    try {
      return editorDocToText(session.doc);
    } catch {
      return editorText();
    }
  };

  const syncTextFromSession = (): void => {
    const text = currentText();
    if (text !== lastEditorText) {
      lastEditorText = text;
      editorText.set(text);
      if (!syncingExternal) {
        props.onChange(text);
      }
    }
  };

  const stopRevision = session.on("revision", () => {
    syncTextFromSession();
  });

  // 外部改写草稿（发送成功清空、失败回填、快捷卡片）时同步回编辑区。
  effect(() => {
    const external = props.view.value ?? "";
    if (external === lastEditorText) return;
    if (external === currentText()) {
      lastEditorText = external;
      return;
    }
    syncingExternal = true;
    session.setContent(external, "text");
    lastEditorText = external;
    editorText.set(external);
    syncingExternal = false;
  });

  // 附件被移除（输入条或外部）时，把对应的 mention 一并从文档里清掉。
  effect(() => {
    const validIds = new Set((props.view.attachments ?? []).map((item) => item.id));
    let doc: RichNodeJSON;
    try {
      doc = session.doc;
    } catch {
      return;
    }
    const mentionIds = collectEditorMentionIds(doc);
    if (mentionIds.every((id) => validIds.has(id))) return;
    let nextDoc = doc;
    let removed = false;
    for (const id of mentionIds) {
      if (validIds.has(id)) continue;
      const result = removeEditorMention(nextDoc, id);
      if (result.removed) {
        nextDoc = result.doc;
        removed = true;
      }
    }
    if (removed) {
      session.setContent(nextDoc, "json");
    }
  });

  cleanup(() => {
    stopRevision();
    session.dispose();
  });

  const expanded = () =>
    isComposerExpanded({
      focused: focused(),
      modelMenuOpen: props.view.modelMenuOpen === true || modelSelectorOpen(),
      hasText: editorText().trim().length > 0,
      attachmentCount: attachments().length,
    });

  // 切离 AI 页且没有草稿/附件时自动收起，避免占住其他页面的垂直空间。
  let prevPage = props.page;
  effect(() => {
    const current = props.page;
    if (current !== prevPage) {
      prevPage = current;
      if (current !== "ai" && current !== "ai-history" && editorText().trim().length === 0 && attachments().length === 0) {
        focused.set(false);
        sheetOpen.set(false);
        session.blur();
      }
    }
  });

  const hasContent = () => editorText().trim().length > 0 || attachments().length > 0;
  const hasPending = () => attachments().some((item) => item.status === "pending");
  let composerTextRef: ViewRef | undefined;
  const attCardRefs: Array<ViewRef | undefined> = [];
  registerComposerFlightSource({
    text: () => composerTextRef,
    attachments: () => attachments().map((_, i) => () => attCardRefs[i]),
  });
  cleanup(() => registerComposerFlightSource({ text: () => undefined, attachments: () => [] }));
  let lastFocusToken = props.view.focusRequestToken ?? 0;
  effect(() => {
    const token = props.view.focusRequestToken ?? 0;
    if (token !== lastFocusToken) {
      lastFocusToken = token;
      focusEditor();
    }
  });
  const needsModelConfig = () =>
    props.view.model !== undefined &&
    props.view.model.configured !== true &&
    (editorText().trim().length > 0 || attachments().length > 0);

  const placeholder = () =>
    streaming() ? "添加后续消息…" : props.view.placeholder || "发送消息…";

  const dockBottom = () =>
    narrow()
      ? keyboardLift() > 0
        ? keyboardLift()
        : METRICS.tabBarH + homeBarSlot()
      : Math.max(keyboardLift(), homeBarSlot());

  const focusEditor = () => {
    focused.set(true);
    session.focus();
    props.onFocus();
  };

  const collapse = () => {
    sheetOpen.set(false);
    focused.set(false);
    session.blur();
    Keyboard.dismiss();
  };

  const submitOrStop = () => {
    if (hasPending()) {
      props.view.onNotify?.("附件仍在解析，请稍候再发送");
      return;
    }
    const text = currentText().trim();
    if (streaming()) {
      if (text.length === 0 && attachments().length === 0) {
        props.onStop();
        return;
      }
      props.onChange(currentText());
      props.onSubmit();
      session.focus();
      return;
    }
    if (needsModelConfig()) {
      props.onOpenModelPicker();
      return;
    }
    if (text.length === 0 && attachments().length === 0) return;
    props.onChange(currentText());
    props.onSubmit();
    session.focus();
  };

  // Enter 发送 / Ctrl+Enter 加入队列：仅在编辑区聚焦且位于 AI 页时接管 Return；
  // Shift+Enter 不做绑定，由 RichEditor 原生插入换行。
  let unbindEnter: (() => void) | null = null;
  effect(() => {
    const pg = props.page ?? "ai";
    const shouldBind =
      focused() &&
      enabled() &&
      (pg === "ai" || pg === "ai-history" || props.aiContextActive === true) &&
      props.view.modelMenuOpen !== true &&
      !modelSelectorOpen();
    if (shouldBind && unbindEnter === null) {
      const handler = (): void => {
        if (session.composing) return;
        submitOrStop();
      };
      const offEnter = keymap.bind("enter", handler, { when: "always", overFocused: true });
      const offModEnter = keymap.bind("mod+enter", handler, {
        when: "always",
        overFocused: true,
      });
      unbindEnter = () => {
        offEnter();
        offModEnter();
      };
    } else if (!shouldBind && unbindEnter !== null) {
      unbindEnter();
      unbindEnter = null;
    }
  });
  cleanup(() => {
    if (unbindEnter !== null) {
      unbindEnter();
      unbindEnter = null;
    }
  });

  const editorLayerTargetHeight = () =>
    Math.max(COMPOSER_LAYOUT.textareaMinHeight, Math.ceil(editorLayerHeight()));

  const capsuleHeight = () =>
    composerHeight({ expanded: expanded(), editorLayerHeight: editorLayerTargetHeight() });

  const editLayerTransform = () =>
    expanded()
      ? [{ translateY: COMPOSER_LAYOUT.expandedTextareaOffsetY }]
      : [{ translateX: COMPOSER_LAYOUT.collapsedTextareaOffsetX }];

  const editLayerClip = () =>
    expanded()
      ? "inset(0px 0px 0px 0px round 28px)"
      : `inset(0px ${COMPOSER_LAYOUT.collapsedTextareaClipRight}px 0px 0px round 28px)`;

  return (
    <If when={enabled()}>
      <AttachmentSheet
        open={sheetOpen()}
        narrow={narrow()}
        disabled={hasPending()}
        cameraAvailable={props.view.cameraAvailable === true}
        onClose={() => sheetOpen.set(false)}
        onPick={(kind) => {
          if (hasPending()) {
            props.view.onNotify?.("附件仍在解析，请稍候");
            return;
          }
          props.onPickAttachment?.(kind === "camera" ? "image" : kind === "file" ? "file" : "image");
        }}
      />

      <View
        class="flex-col items-center"
        style={
          narrow()
            ? {
                position: "absolute",
                left: 0,
                right: 0,
                bottom: dockBottom(),
                zIndex: sheetOpen() ? 8 : 6,
                gap: 6,
                paddingLeft: METRICS.gutterNarrow,
                paddingRight: METRICS.gutterNarrow,
                opacity: props.dimmed === true ? 0.25 : 1,
                pointerEvents: "none",
              }
            : {
                position: "absolute",
                left: props.leftInset,
                right: 0,
                bottom: dockBottom(),
                zIndex: sheetOpen() ? 8 : 6,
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

        <View
          style={{ width: "100%", flexShrink: 0 }}
          onFileDragEnter={() => dragging.set(true)}
          onFileDragLeave={() => dragging.set(false)}
          onFileDrop={(event) => {
            dragging.set(false);
            const files: PastedFileLike[] = [];
            for (const file of event.files ?? []) {
              if (file.status === "tooLarge") continue;
              files.push({ name: file.name, type: file.type, size: file.size, file: file.file });
            }
            if (files.length > 0) props.onPasteFiles?.(files, event.uris ?? []);
          }}
        >
        <GlassSurface
          sharedBackdrop
          emitLight
          testID="ai-dock-surface"
          kind="bar"
          enabled={narrow()}
          onLayout={(event) => {
            const h = event.bounds.size.height;
            props.onDockHeight?.(narrow() ? h : h + 42);
          }}
          // 整个输入条（含展开态的文字行留白）都可点击聚焦：旧版只在收起态挂 onPress，
          // 展开后点到编辑区 padding / 行间空隙时既不会聚焦也不会有任何反馈，像输入框坏了。
          onPress={focusEditor}
          class="flex-col"
          style={{
            width: "100%",
            ...(narrow()
              ? {}
              : {
                  maxWidth: 760,
                  backgroundColor: c().winBg,
                  boxShadow: c().composerShadow,
                }),
            height: capsuleHeight(),
            boxSizing: "border-box",
            borderRadius: COMPOSER_LAYOUT.capsuleRadius,
            position: "relative",
            overflow: "hidden",
            transitionProperty: "box-shadow",
            transitionDuration: COMPOSER_LAYOUT.heightTransitionMs,
            transitionTimingFunction: EASE_IN_OUT,
            pointerEvents: "auto",
          }}
        >
          {/* 拖拽文件到输入条：显示提示层 */}
          <If when={dragging()}>
            <View
              class="items-center justify-center"
              style={{
                position: "absolute",
                left: 6,
                top: 6,
                right: 6,
                bottom: 6,
                zIndex: 30,
                borderRadius: COMPOSER_LAYOUT.capsuleRadius - 6,
                borderWidth: 2,
                borderStyle: "dashed",
                borderColor: c().accent,
                backgroundColor: c().sheetBg,
                pointerEvents: "none",
              }}
            >
              <Text style={{ color: c().label1, fontSize: 14, fontWeight: "500" }}>
                松开以添加文件
              </Text>
            </View>
          </If>

          {/* 编辑层：附件卡片条 + 富文本编辑区；收起/展开靠位移与 clip-path 过渡。 */}
          <View
            testID="ai-dock-editor-layer"
            class="flex-col"
            style={{
              position: "absolute",
              left: 12,
              right: 12,
              bottom: 6,
              zIndex: 10,
              gap: 6,
              minHeight: COMPOSER_LAYOUT.textareaMinHeight,
              transform: editLayerTransform(),
              clipPath: editLayerClip(),
              transitionProperty: "transform, clip-path",
              transitionDuration: COMPOSER_LAYOUT.heightTransitionMs,
              transitionTimingFunction: EASE_IN_OUT,
            }}
            onLayout={(event) => {
              const h = event.bounds.size.height;
              if (h > 0 && Math.abs(h - editorLayerHeight()) >= 0.5) {
                editorLayerHeight.set(h);
              }
            }}
          >
            <If when={attachments().length > 0}>
              <View testID="ai-dock-attachments" style={{ width: "100%" }}>
                <Scroll horizontal={true} style={{ width: "100%" }}>
                <View
                  class="flex-row items-start"
                  style={{
                    gap: 8,
                    paddingLeft: 4,
                    paddingRight: 4,
                    paddingTop: 2,
                    paddingBottom: 2,
                  }}
                >
                  <Each of={attachments()} key={(item) => item.id}>
                    {(item: () => AiComposerAttachmentView, index: () => number) => (
                      <ComposerAttachmentCard
                        item={{
                          id: item().id,
                          name: item().name,
                          kind: item().kind,
                          sizeBytes: item().size,
                          previewUrl: item().previewUrl ?? null,
                          pending: item().status === "pending",
                        }}
                        viewRef={(ref) => { attCardRefs[index()] = ref; }}
                        onRemove={() => {
                          try {
                            const result = removeEditorMention(session.doc, item().id);
                            if (result.removed) session.setContent(result.doc, "json");
                          } catch {
                            // 编辑器尚未就绪：只移除附件列表项即可。
                          }
                          props.onRemoveAttachment?.(item().id);
                        }}
                        onMention={() => {
                          try {
                            insertEditorMention(session, item().id, item().name);
                          } catch {
                            session.insertContent(`@${item().name} `, "text");
                          }
                          session.focus();
                        }}
                      />
                    )}
                  </Each>
                </View>
                </Scroll>
              </View>
            </If>

            <View ref={(ref: ViewRef) => { composerTextRef = ref; }} style={{ width: "100%", minWidth: 0 }}>
            <ComposerEditor
              session={session}
              placeholder={placeholder()}
              narrow={narrow()}
              focused={focused()}
              onFocus={() => {
                focused.set(true);
                props.onFocus();
              }}
              onBlur={() => {
                // 模型选择 Sheet 打开期间保持展开由 `view.modelMenuOpen` 控制。
                focused.set(false);
              }}
              onPasteFiles={(files) => props.onPasteFiles?.(files, files.flatMap((f) => f.uris ?? []))}
              onContentSizeChange={(height) => {
                if (attachments().length === 0) {
                  const next = Math.max(
                    COMPOSER_LAYOUT.textareaMinHeight,
                    Math.ceil(height) + COMPOSER_LAYOUT.textareaPadY * 2,
                  );
                  if (Math.abs(next - editorLayerHeight()) >= 0.5) {
                    editorLayerHeight.set(next);
                  }
                }
              }}
            />
            </View>
          </View>

          {/* 底部操作行：+ / 模型 / 队列提示 / 收起 / 发送或停止或配置模型 */}
          <View
            testID="ai-dock-expanded-actions"
            class="flex-row items-center"
            style={{
              position: "absolute",
              left: 8,
              right: 8,
              bottom: 6,
              height: 44,
              zIndex: 20,
              gap: 6,
              minWidth: 0,
            }}
          >
            <AttachButton
              narrow={narrow()}
              expanded={expanded()}
              open={sheetOpen()}
              disabled={hasPending()}
              onPress={() => {
                if (hasPending()) {
                  props.view.onNotify?.("附件仍在解析，请稍候");
                  return;
                }
                sheetOpen.update((open) => !open);
              }}
            />

            <View
              class="flex-row items-center"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                opacity:
                  props.view.model === undefined && props.view.selection === undefined
                    ? 0
                    : expanded() || !narrow()
                      ? 1
                      : 0,
                transform:
                  expanded() || !narrow()
                    ? [{ translateY: 0 }, { scale: 1 }]
                    : [{ translateY: 6 }, { scale: 0.97 }],
                pointerEvents: expanded() || !narrow() ? "auto" : "none",
                transitionProperty: "opacity, transform",
                transitionDuration: expanded() ? 180 : 120,
                transitionDelay: expanded() ? 40 : 0,
                transitionTimingFunction: EASE_OUT,
              }}
            >
              <If
                when={props.view.selection !== undefined && props.view.providers !== undefined}
                else={
                  <If when={props.view.model !== undefined}>
                    <ModelChip
                      model={props.view.model!}
                      narrow={narrow()}
                      onPress={props.onOpenModelPicker}
                    />
                  </If>
                }
              >
                <ModelSelector
                  providers={props.view.providers ?? []}
                  selection={props.view.selection!}
                  narrow={narrow()}
                  onSelectionChange={(sel) => props.view.onSelectionChange?.(sel)}
                  onManageConfigs={() => {
                    if (props.view.onManageConfigs) props.view.onManageConfigs();
                    else props.onOpenModelPicker();
                  }}
                  onSaveModelConfig={props.view.onSaveModelConfig}
                  onRemoveModelConfig={props.view.onRemoveModelConfig}
                  onOpenChange={(open) => modelSelectorOpen.set(open)}
                />
              </If>
            </View>

            {/* 队列提示：生成中且有内容时提示 Enter 加入队列 */}
            <If when={streaming() && hasContent() && !narrow()}>
              <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0, paddingRight: 2 }}>
                <Text style={{ color: c().label2, fontSize: 12 }}>加入队列</Text>
                <View
                  style={{
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 3,
                    paddingBottom: 3,
                    borderRadius: 6,
                    backgroundColor: c().fill2,
                  }}
                >
                  <Text style={{ color: c().label2, fontSize: 11 }}>Ctrl ↵</Text>
                </View>
              </View>
            </If>

            <If when={expanded()}>
              <View
                testID="ai-dock-collapse"
                role="button"
                accessibilityLabel="收起输入框"
                tooltip="收起"
                onPress={collapse}
                class="items-center justify-center"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 17,
                  backgroundColor: c().fill2,
                  flexShrink: 0,
                }}
                focusVisibleStyle={focusRing()}
                hoverStyle={{ backgroundColor: c().fill3 }}
                activeStyle={{ transform: [{ scale: 0.93 }] }}
              >
                <Icon name="chevD" size={16} color={c().label2} />
              </View>
            </If>

            <If
              when={streaming()}
              else={
                <If
                  when={needsModelConfig()}
                  else={
                    <CircleButton
                      testID="ai-dock-send"
                      label="发送"
                      tooltip={hasContent() ? "发送" : "请输入消息或添加附件后再发送"}
                      icon="arrowUp"
                      emphasis="dark"
                      disabled={!hasContent() || hasPending()}
                      onPress={submitOrStop}
                    />
                  }
                >
                  <View
                    role="button"
                    accessibilityLabel="尚未配置模型，点击前往设置"
                    tooltip="尚未配置模型，点击前往设置"
                    focusVisibleStyle={focusRing()}
                    onPress={() => props.onOpenModelPicker()}
                    class="items-center justify-center"
                    style={{
                      height: 44,
                      paddingLeft: 12,
                      paddingRight: 12,
                      borderRadius: 22,
                      backgroundColor: c().fill2,
                      flexShrink: 0,
                    }}
                    hoverStyle={{ backgroundColor: c().fill3 }}
                    activeStyle={{ transform: [{ scale: 0.96 }] }}
                  >
                    <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>
                      去配置模型
                    </Text>
                  </View>
                </If>
              }
            >
              <If
                when={hasContent()}
                else={
                  <CircleButton
                    testID="ai-dock-stop"
                    label="停止生成"
                    tooltip="停止生成并清空待发送队列，已生成内容会保留"
                    icon="square"
                    emphasis="muted"
                    onPress={props.onStop}
                  />
                }
              >
                <CircleButton
                  testID="ai-dock-queue"
                  label="加入队列"
                  tooltip="加入队列（Enter 或 Ctrl+Enter），本轮 step 结束后插入"
                  icon="arrowUp"
                  emphasis="dark"
                  disabled={hasPending()}
                  onPress={submitOrStop}
                />
              </If>
            </If>
          </View>

          {/*
            聚焦描边：用绝对定位内描边层而不是 focusWithinStyle 的外投影。
            Android 上 overflow: hidden + 外投影会让 Box.updateClip() 把子节点搬进
            新的裁剪容器（removeView/addView），把正在聚焦的 RichEditor 输入框 detach
            并立刻失焦，表现为“点一下就取消 focus、无法输入”。内描边层无子节点、不会触发该拆分。
          */}
          <If when={focused()}>
            <View
              testID="ai-dock-focus-ring"
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                zIndex: 40,
                borderRadius: COMPOSER_LAYOUT.capsuleRadius,
                boxShadow: `inset 0 0 0 1.5px ${c().accent}`,
                pointerEvents: "none",
              }}
            />
          </If>
        </GlassSurface>
        </View>
      </View>
    </If>
  );
}
