// 长按模型卡唤起的编辑抽屉（对齐 AI-Bulter `ModelConfigDrawer` 的抽屉视觉）：
// - 右上角「保存」主操作；字段采用 Apple 填充输入框；
// - Rein 服务端只持久化模型清单字符串，所以这里提供本机显示名备注与「从列表移除」（仅本机隐藏）。
// - 抽屉本身由全局统一的 FloatingSheet 渲染（窄屏底部工作表 / 桌面居中卡片）。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { METRICS, palette } from "../../theme";
import { MONO_FONT } from "../../ui/surfaces";
import { IosButton, IosTextField } from "../../ui/controls";

export interface ModelEditSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly modelId: string;
  readonly initialName: string;
  readonly providerName?: string;
  readonly onSave: (name: string) => void;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}

export function ModelEditSheet(props: ModelEditSheetProps): JSX.Element {
  const c = () => palette();
  const draft = signal(props.initialName);

  effect(() => {
    if (props.open) draft.set(props.initialName);
  });

  const save = () => props.onSave(draft().trim());

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="配置模型"
      desktopMaxWidth={Math.max(METRICS.sheetWidth, 520)}
      primaryAction={{
        label: "保存",
        disabled: props.modelId.length === 0,
        onPress: save,
      }}
      testID="model-edit-sheet"
      onClose={props.onClose}
    >
      <Scroll
        contentStyle={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 4,
          paddingBottom: 18,
          gap: 16,
        }}
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>模型 ID</Text>
          <View
            class="flex-row items-center"
            style={{
              minHeight: 38,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: 12,
              backgroundColor: c().fill3,
            }}
          >
            <Text
              class="truncate"
              style={{
                color: c().label2,
                fontSize: 13.5,
                fontFamily: MONO_FONT,
                flex: 1,
                minWidth: 0,
              }}
            >
              {props.modelId}
            </Text>
          </View>
          <If when={(props.providerName ?? "").length > 0}>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {`服务商：${props.providerName ?? ""}`}
            </Text>
          </If>
        </View>

        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>显示名称</Text>
          <IosTextField
            value={draft()}
            placeholder="输入显示名称"
            accessibilityLabel="显示名称"
            variant="filled"
            size="compact"
            clearable={false}
            onChange={(value) => draft.set(value)}
            onSubmit={save}
          />
          <Text style={{ color: c().label3, fontSize: 11 }}>
            仅本机展示，不会改动服务商配置与模型 ID。
          </Text>
        </View>

        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>模型列表</Text>
          <View class="flex-row" style={{ paddingTop: 2 }}>
            <IosButton
              label="从列表移除"
              accessibilityLabel="从列表移除"
              icon="trash"
              size="small"
              variant="bordered"
              role="destructive"
              onPress={props.onRemove}
            />
          </View>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            只从本机模型选择器隐藏，不会删除服务商里的模型配置。
          </Text>
        </View>
      </Scroll>
    </FloatingSheet>
  );
}
