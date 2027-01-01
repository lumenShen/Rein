// 服务商详情 / 编辑页（`/ai/settings/providers/:id`，对齐 AI-Bulter `ProviderEditorPage`）。
//
// 点击服务商卡片进入本页：直接编辑预设、Base URL、协议、Key、请求头与模型列表，
// 同时保留连接测试与自证信息（当前保存的地址与打码 Key）。

import { View } from "nsh";
import type { JSX } from "nsh";
import type { ProviderView } from "../../host/http";
import {
  ProviderEditorForm,
  type ProviderEditorFormProps,
} from "../../components/model-config/ProviderEditorForm";
import type { AiSettingsNotice, ProviderFormDraft } from "./types";

export interface ProviderDetailViewProps {
  readonly narrow: () => boolean;
  readonly provider: ProviderView | undefined;
  readonly providers: readonly ProviderView[];
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly testBusy?: boolean;
  readonly testResult?: { readonly ok: boolean; readonly message: string } | null;
  readonly onTest?: (providerId: string) => void;
  readonly onRevealKey?: (providerId: string) => Promise<string | null>;
  readonly onSave: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onCancel: () => void;
  readonly onFetchModels: ProviderEditorFormProps["onFetchModels"];
  readonly onNotify?: (message: string, ok?: boolean) => void;
}

export function ProviderDetailView(props: ProviderDetailViewProps): JSX.Element {
  const provider = () => props.provider;
  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <If when={provider() !== undefined}>
        <ProviderEditorForm
          mode="edit"
          narrow={props.narrow()}
          provider={provider()}
          providers={props.providers}
          busy={props.busy}
          notice={props.notice}
          testBusy={props.testBusy}
          testResult={props.testResult}
          onTest={props.onTest}
          onRevealKey={props.onRevealKey}
          onFetchModels={props.onFetchModels}
          onSave={props.onSave}
          onCancel={props.onCancel}
          onNotify={props.onNotify}
        />
      </If>
    </View>
  );
}
