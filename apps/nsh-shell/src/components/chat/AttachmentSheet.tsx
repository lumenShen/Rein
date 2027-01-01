// 附件来源选择：委托 Apple iOS 27 `IosActionSheet`（与全仓动作表同一份玻璃浮卡），
// 带图标与说明的富选项由 `Ios27ActionSheetAction.icon/description` 承载。
// - 上传文件 / 图片（原生相机桥存在时才额外提供「拍摄」，绝不把相册伪装成拍摄）；
// - 行高 ≥48px、左 32px accentSoft 圆形图标 + 17px 标题 + 12.5px 描述。

import type { JSX } from "nsh";
import type { IconName } from "../../icons";
import { IosActionSheet } from "../../ui/ios27";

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
  const disabled = () => props.disabled === true;

  const choose = (kind: "file" | "image" | "camera") => {
    if (disabled()) return;
    props.onPick(kind);
    props.onClose();
  };

  return (
    <IosActionSheet
      open={props.open}
      narrow={props.narrow}
      title="添加附件"
      testID={props.testID ?? "attachment-sheet"}
      cancelLabel="取消"
      cancelAccessibilityLabel="关闭添加附件"
      style={props.narrow ? undefined : { maxWidth: 380 }}
      onClose={props.onClose}
      actions={optionsFor(props.cameraAvailable === true).map((option) => ({
        id: option.kind,
        label: option.label,
        description: option.description,
        icon: option.icon,
        disabled: disabled(),
        testID: `attachment-sheet-option-${option.kind}`,
        onPress: () => choose(option.kind),
      }))}
    />
  );
}
