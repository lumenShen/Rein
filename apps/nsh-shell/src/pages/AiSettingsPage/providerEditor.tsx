// 新增来源页面（对齐 AI-Bulter `ProviderEditorPage mode="create"`）。
// 表单字段统一委托至 `ProviderEditorForm`（内部使用 `AppleTextField` / `AppleButton` /
// `SelectRow` / `MacCheckbox` 等 Apple 设计原语），本文件只做页面壳与回调编排。

import { View } from "nsh";
import type { JSX } from "nsh";
import type { ProviderView } from "../../host/http";
import {
  ProviderEditorForm,
  type ProviderEditorFormProps,
} from "../../components/model-config/ProviderEditorForm";
import type { AiSettingsNotice, ProviderFormDraft } from "./types";

export interface ProviderEditorViewProps {
  readonly narrow: () => boolean;
  readonly providers: readonly ProviderView[];
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onSave: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onCancel: () => void;
  readonly onFetchModels: ProviderEditorFormProps["onFetchModels"];
  readonly onNotify?: (message: string, ok?: boolean) => void;
}

export function ProviderEditorView(props: ProviderEditorViewProps): JSX.Element {
  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <ProviderEditorForm
        mode="create"
        narrow={props.narrow()}
        providers={props.providers}
        busy={props.busy}
        notice={props.notice}
        onFetchModels={props.onFetchModels}
        onSave={props.onSave}
        onCancel={props.onCancel}
        onNotify={props.onNotify}
      />
    </View>
  );
}
