// 统一附件缩略瓦片与输入框附件卡（1:1 复刻 AI-Bulter `features/chat/attachment_tile.tsx`）。
//
// - 宽 72、gap 4、媒体框 72×64 圆角 14（p:4）、内图 64×56 圆角 10；
// - `pending` 卡覆盖半透明遮罩，不响应单击提及；
// - 右上角 18×18 删除圆钮（X 11px，strokeWidth 2.6，阻止冒泡）；
// - `ComposerAttachmentCard`：单击延迟 260ms 插 mention、双击取消单击并全屏预览；
// - `AttachmentFullscreenPreview`：全屏深色遮罩、`#0b0d12` 面板、Esc 关闭、contain 大图。

import { Image, Text, View, cleanup, signal } from "nsh";
import type { JSX, PressEvent, ViewRef, ViewStyle } from "nsh";
import { RootModal } from "../RootModal";
import { Icon } from "../Icon";
import { focusRing, palette } from "../../theme";
import { formatBytesOrEmpty } from "../../ui/format";

export interface AttachmentTileItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "video" | "file";
  readonly sizeBytes?: number;
  readonly previewUrl?: string | null;
  readonly pending?: boolean;
}

export interface FullscreenPreviewState {
  readonly name: string;
  readonly url: string;
}

export function AttachmentFullscreenPreview(props: {
  readonly preview: FullscreenPreviewState | null;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <RootModal
      open={props.preview !== null}
      onClose={props.onClose}
      backdropColor="rgba(8, 10, 14, 0.94)"
      style={{ backgroundColor: "rgba(8, 10, 14, 0.94)" }}
      testID="attachment-fullscreen-preview"
    >
      <If when={props.preview !== null}>
        <View
          class="flex-col"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "#0b0d12",
          }}
        >
          <View
            class="flex-row items-center justify-between"
            style={{
              height: 56,
              paddingLeft: 20,
              paddingRight: 16,
              flexShrink: 0,
            }}
          >
            <Text class="truncate" style={{ color: "#ffffff", fontSize: 14, fontWeight: "500" }}>
              {props.preview?.name ?? ""}
            </Text>
            <View
              role="button" focusVisibleStyle={focusRing()}
              accessibilityLabel="关闭预览"
              onPress={() => props.onClose()}
              class="items-center justify-center"
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: "rgba(255,255,255,0.12)",
              }}
            >
              <Icon name="x" size={18} color="#ffffff" />
            </View>
          </View>
          <View
            class="flex-1 items-center justify-center"
            style={{ minHeight: 0, padding: 16 }}
            onPress={() => props.onClose()}
          >
            <Image
              src={props.preview?.url ?? ""}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          </View>
        </View>
      </If>
    </RootModal>
  );
}

export interface AttachmentTileProps {
  readonly item: AttachmentTileItem;
  readonly variant?: "composer" | "message" | "flight";
  readonly onRemove?: (id: string) => void;
  readonly onPress?: (item: AttachmentTileItem) => void;
  readonly onDoubleClick?: () => void;
  readonly viewRef?: (ref: ViewRef | undefined) => void;
  readonly style?: ViewStyle;
  readonly testID?: string;
}

/** 媒体区：图片预览 / 文件图标 / 解析中遮罩 / 删除钮。 */
function MediaBox(props: {
  readonly item: AttachmentTileItem;
  readonly onRemove?: () => void;
}) {
  const c = () => palette();
  const imageFailed = signal(false);
  const item = () => props.item;
  const showImage = () =>
    !imageFailed() &&
    item().kind === "image" &&
    typeof item().previewUrl === "string" &&
    item().previewUrl!.length > 0;

  return (
    <View
      class="items-center justify-center"
      style={{
        position: "relative",
        width: 72,
        height: 64,
        borderRadius: 14,
        backgroundColor: c().sheetBg,
        boxShadow: c().hairlineShadow,
        padding: 4,
      }}
    >
      <If
        when={showImage()}
        else={
          <View
            class="items-center justify-center"
            style={{
              width: 64,
              height: 56,
              borderRadius: 10,
              backgroundColor: c().fill1,
            }}
          >
            <Icon
              name={item().kind === "image" ? "image" : item().kind === "video" ? "video" : "file"}
              size={24}
              color={c().label2}
              strokeWidth={1.6}
            />
          </View>
        }
      >
        <Image
          src={item().previewUrl ?? ""}
          onError={() => imageFailed.set(true)}
          style={{
            width: 64,
            height: 56,
            borderRadius: 10,
            objectFit: "cover",
          }}
        />
      </If>

      <If when={item().pending === true}>
        <View
          class="items-center justify-center"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            borderRadius: 14,
            backgroundColor: "rgba(255,255,255,0.62)",
            zIndex: 1,
          }}
        >
          <Icon name="sync" size={20} color={c().accent} />
        </View>
      </If>

      <If when={props.onRemove !== undefined}>
        <View
          testID={`attachment-remove-${item().id}`}
          role="button"
          accessibilityLabel={`移除附件 ${item().name}`}
          tooltip="移除附件"
          onPress={() => props.onRemove?.()}
          class="items-center justify-center"
          style={{
            position: "absolute",
            top: -5,
            right: -5,
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: c().label1,
            boxShadow: c().ctlShadow,
            zIndex: 3,
          }}
          focusVisibleStyle={focusRing()}
        >
          <Icon name="x" size={11} color={c().sheetBg} strokeWidth={2.6} />
        </View>
      </If>
    </View>
  );
}

export function AttachmentTile(props: AttachmentTileProps): JSX.Element {
  const c = () => palette();
  const variant = () => props.variant ?? "message";
  const item = () => props.item;
  return (
    <View
      ref={(node: ViewRef) => props.viewRef?.(node)}
      testID={props.testID ?? `attachment-tile-${item().id}`}
      class="flex-col"
      style={{
        width: 72,
        flexShrink: 0,
        gap: 4,
        ...props.style,
        ...(variant() === "flight"
          ? { filter: "drop-shadow(0 10px 18px rgba(16,24,40,0.18))" }
          : {}),
      }}
    >
      <View
        role={props.onPress !== undefined ? "button" : undefined}
        accessibilityLabel={props.onPress !== undefined ? `预览附件 ${item().name}` : undefined}
        onPress={
          props.onPress !== undefined
            ? (event: PressEvent) => {
                if (event.clickCount >= 2 && props.onDoubleClick) props.onDoubleClick();
                else props.onPress?.(item());
              }
            : props.onDoubleClick
              ? () => props.onDoubleClick?.()
              : undefined
        }
      >
        <MediaBox item={props.item} onRemove={props.onRemove ? () => props.onRemove?.(item().id) : undefined} />
      </View>
      <Text
        class="truncate"
        style={{
          width: 70,
          textAlign: "center",
          color: c().label2,
          fontSize: 10.5,
          lineHeight: 16,
        }}
      >
        {item().name}
      </Text>
    </View>
  );
}

export interface ComposerAttachmentCardProps {
  readonly item: AttachmentTileItem;
  readonly onRemove: () => void;
  /** 单击：插入 `@文件名` 提及。 */
  readonly onMention: () => void;
  /** 双击预览；不传时图片有 previewUrl 则内置全屏预览。 */
  readonly onPreview?: () => void;
  readonly testID?: string;
  readonly tooltip?: string;
  readonly viewRef?: (ref: ViewRef | undefined) => void;
}

export function ComposerAttachmentCard(props: ComposerAttachmentCardProps): JSX.Element {
  const c = () => palette();
  const item = () => props.item;
  let singleTimer: ReturnType<typeof setTimeout> | null = null;
  const previewOpen = signal(false);

  const clearTimer = () => {
    if (singleTimer !== null) {
      clearTimeout(singleTimer);
      singleTimer = null;
    }
  };
  cleanup(clearTimer);

  const triggerPreview = () => {
    if (item().pending === true) return;
    if (props.onPreview) props.onPreview();
    else if (item().previewUrl) previewOpen.set(true);
  };

  const handlePress = (event: PressEvent) => {
    if (item().pending === true) return;
    if (event.clickCount >= 2) {
      clearTimer();
      triggerPreview();
      return;
    }
    if (singleTimer !== null) {
      clearTimer();
      triggerPreview();
      return;
    }
    singleTimer = setTimeout(() => {
      singleTimer = null;
      props.onMention();
    }, 260);
  };

  return (
    <View
      ref={(node: ViewRef) => props.viewRef?.(node)}
      testID={props.testID ?? `composer-attachment-${item().id}`}
      class="flex-col"
      style={{
        width: 72,
        flexShrink: 0,
        gap: 4,
        position: "relative",
      }}
    >
      <View
        role="button" focusVisibleStyle={focusRing()}
        accessibilityLabel={item().pending === true ? `附件 ${item().name} 正在解析` : `提及附件 ${item().name}`}
        tooltip={props.tooltip ?? (item().pending === true ? "附件解析中…" : "单击提及，双击预览")}
        onPress={handlePress}
        activeStyle={item().pending === true ? undefined : { transform: [{ scale: 0.96 }] }}
        style={{ position: "relative" }}
      >
        <MediaBox item={item()} onRemove={props.onRemove} />
      </View>
      <Text
        class="truncate"
        style={{
          width: 70,
          textAlign: "center",
          color: item().pending === true ? c().label3 : c().label2,
          fontSize: 10.5,
          lineHeight: 16,
        }}
      >
        {item().pending === true ? "正在解析…" : item().name}
      </Text>
      <If when={previewOpen() && Boolean(item().previewUrl)}>
        <AttachmentFullscreenPreview
          preview={{ name: item().name, url: item().previewUrl! }}
          onClose={() => previewOpen.set(false)}
        />
      </If>
    </View>
  );
}

/** 旧版窄条附件 chip（仅显示文件名 + 大小的场景保留）。 */
export function AttachmentChip(props: {
  readonly item: AttachmentTileItem;
  readonly onRemove?: (id: string) => void;
}): JSX.Element {
  const c = () => palette();
  const sizeLabel = () =>
    props.item.sizeBytes !== undefined ? formatBytesOrEmpty(props.item.sizeBytes) : "";
  return (
    <View
      class="flex-row items-center"
      style={{
        maxWidth: "100%",
        height: 30,
        gap: 6,
        paddingLeft: 9,
        paddingRight: 5,
        borderRadius: 15,
        backgroundColor: c().fill2,
      }}
    >
      <Icon
        name={props.item.kind === "image" ? "image" : props.item.kind === "video" ? "video" : "clip"}
        size={13}
        color={c().accent}
      />
      <Text class="truncate" style={{ color: c().label1, fontSize: 12, maxWidth: 180 }}>
        {props.item.name}
      </Text>
      <If when={sizeLabel().length > 0}>
        <Text style={{ color: c().label3, fontSize: 10.5, flexShrink: 0 }}>{sizeLabel()}</Text>
      </If>
      <If when={props.onRemove !== undefined}>
        <View
          hitSlop={12}
          role="button"
          accessibilityLabel={`移除附件 ${props.item.name}`}
          focusVisibleStyle={focusRing()}
          onPress={() => props.onRemove?.(props.item.id)}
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
      </If>
    </View>
  );
}
