// 附件来源选择抽屉（1:1 复刻自 AI-Bulter `features/chat/attachment_sheet.tsx`）：
// - 上传文件 / 图片（原生相机桥存在时才额外提供「拍摄」，绝不把相册伪装成拍摄）；
// - 行 min-h 52px、左 40px 圆形 accentSoft 图标 + 15px 标题 + 12.5px 描述。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import type { IconName } from "../../icons";
import { focusRing, palette } from "../../theme";

export interface AttachmentSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly onPick: (kind: "file" | "image" | "camera" | "video") => void;
  readonly onClose: () => void;
  readonly disabled?: boolean;
  readonly cameraAvailable?: boolean;
  readonly testID?: string;
}

interface SheetOption {
  readonly kind: "file" | "image" | "camera";
  readonly icon: IconName;
  readonly label: string;
  readonly description: string;
}

function optionsFor(cameraAvailable: boolean): readonly SheetOption[] {
  const base: SheetOption[] = [
    {
      kind: "file",
      icon: "file",
      label: "上传文件",
      description: "文档、代码、PDF 或文本文件",
    },
    {
      kind: "image",
      icon: "image",
      label: "图片",
      description: "照片或截图，随消息一起发送",
    },
  ];
  if (!cameraAvailable) return base;
  return [
    ...base,
    {
      kind: "camera",
      icon: "image",
      label: "拍摄",
      description: "调用相机拍摄照片",
    },
  ];
}

export function AttachmentSheet(props: AttachmentSheetProps): JSX.Element {
  const c = () => palette();
  const disabled = () => props.disabled === true;

  const choose = (kind: "file" | "image" | "camera") => {
    if (disabled()) return;
    props.onPick(kind);
    props.onClose();
  };

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="添加附件"
      desktopMaxWidth={380}
      showGrabber={false}
      testID={props.testID ?? "attachment-sheet"}
      onClose={props.onClose}
    >
      <View class="flex-col" style={{ gap: 4, paddingLeft: 8, paddingRight: 8, paddingBottom: 12 }}>
        <Each of={optionsFor(props.cameraAvailable === true)}>
          {(option) => (
            <View
              testID={`attachment-sheet-option-${option().kind}`}
              role="button"
              accessibilityLabel={option().label}
              accessibilityState={{ disabled: disabled() }}
              disabled={disabled()}
              tooltip={option().description}
              onPress={() => choose(option().kind)}
              class="flex-row items-center"
              style={{
                minHeight: 52,
                gap: 12,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 8,
                paddingBottom: 8,
                borderRadius: 14,
                opacity: disabled() ? 0.5 : 1,
              }}
              hoverStyle={{ backgroundColor: c().fill2 }}
              activeStyle={{ transform: [{ scale: 0.98 }] }}
              focusVisibleStyle={focusRing()}
            >
              <View
                class="items-center justify-center"
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  backgroundColor: c().accentSoft,
                  flexShrink: 0,
                }}
              >
                <Icon name={option().icon} size={19} color={c().accent} />
              </View>
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: c().label1, fontSize: 15 }}>{option().label}</Text>
                <Text class="truncate" style={{ color: c().label3, fontSize: 12.5 }}>
                  {option().description}
                </Text>
              </View>
            </View>
          )}
        </Each>
      </View>
    </FloatingSheet>
  );
}
