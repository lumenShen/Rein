// 「管理服务商」列表页（对齐 AI-Bulter `ModelProvidersPage`）：
// 当前生效模型卡 + 预设服务商 / 自定义分组（卡片含检测状态与更多菜单）+
// 本地内置向量引擎入口 + 添加服务商入口 + 配置自证（warnings / requested_missing / config_path）。

import { Text, View } from "nsh";
import type { JSX, Signal } from "nsh";
import { Icon } from "../../components/Icon";
import { ModelPickerCard } from "../../components/ModelCard";
import { LocalEmbeddingSourceCard, ProviderCard } from "../../components/model-config/providerListParts";
import type {
  MemoryEmbeddingStatusView,
  ProviderView,
  ProvidersResponse,
} from "../../host/http";
import { defaultModelOfProvider } from "../../lib/modelConfig.ts";
import { isPresetProviderConfig } from "../../lib/modelPresets.ts";
import { focusRing, palette } from "../../theme";
import { AppleNoticeBanner, IosBadge } from "../../ui/controls";
import { cardStyle, groupedSurfaceStyle, MONO_FONT } from "../../ui/surfaces";

export interface ProviderListViewProps {
  readonly narrow: () => boolean;
  readonly view: () => ProvidersResponse | undefined;
  readonly subview: Signal<Subview>;
  readonly activeModel: () => ProviderView["models"][number] | undefined;
  readonly activeProvider: () => ProviderView | undefined;
  readonly onOpenDetail: (provider: ProviderView) => void;
  readonly onOpenCreateForm: () => void;
  readonly onOpenModelPicker?: () => void;
  readonly onSelectModel: (modelId: string, providerId?: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly testingProviderId?: string | null;
  readonly testResults?: Readonly<Record<string, { readonly ok: boolean; readonly message: string }>>;
  readonly onRequestDelete: (provider: ProviderView) => void;
  readonly embeddingStatus?: MemoryEmbeddingStatusView;
  readonly embeddingBusy?: boolean;
  readonly onOpenLocalEmbeddingSheet?: () => void;
  readonly onLoadLocalEmbedding?: () => void;
}

type Subview = "list" | "detail" | "create" | "edit";

export function ProviderListView(props: ProviderListViewProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow();
  const view = () => props.view();
  const providers = (): readonly ProviderView[] => view()?.providers ?? [];
  const presetConfigs = (): readonly ProviderView[] =>
    providers().filter((provider) => isPresetProviderConfig({
      preset_id: provider.preset_id,
      base_url: provider.base_url,
    }));
  const customConfigs = (): readonly ProviderView[] =>
    providers().filter((provider) => !isPresetProviderConfig({
      preset_id: provider.preset_id,
      base_url: provider.base_url,
    }));
  const warnCount = () => view()?.warnings.length ?? 0;

  const addEntry = (): JSX.Element => (
    <View
      focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel="添加服务商"
      onPress={props.onOpenCreateForm}
      class="flex-row items-center"
      style={{
        minHeight: narrow() ? 56 : 48,
        gap: 10,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 14,
        backgroundColor: c().fill2,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.99 }] }}
    >
      <View
        class="items-center justify-center"
        style={{
          width: narrow() ? 36 : 32,
          height: narrow() ? 36 : 32,
          borderRadius: narrow() ? 18 : 16,
          backgroundColor: c().accentSoft,
          flexShrink: 0,
        }}
      >
        <Icon name="plus" size={16} color={c().accent} />
      </View>
      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ color: c().accentText, fontSize: narrow() ? 14.5 : 13.5, fontWeight: "600" }}>
          添加服务商
        </Text>
        <Text style={{ color: c().label3, fontSize: 11 }}>
          新增来源 · OpenAI 兼容或本地模型
        </Text>
      </View>
      <Icon name="chevR" size={15} color={c().label3} />
    </View>
  );

  const renderGroup = (
    label: string,
    items: readonly ProviderView[],
  ): JSX.Element => (
    <If when={items.length > 0}>
      <View class="flex-col" style={{ gap: 8 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
          {label}
        </Text>
        <View class="flex-col" style={{ gap: 8 }}>
          {items.map((provider) => (
            <ProviderCard
              provider={provider}
              narrow={narrow()}
              active={view()?.active?.provider === provider.id}
              testing={props.testingProviderId === provider.id}
              testResult={props.testResults?.[provider.id] ?? null}
              onOpenDetail={props.onOpenDetail}
              onEdit={props.onOpenDetail}
              onTest={(target) => props.onTestProvider(target.id)}
              onSetDefault={(target) => {
                const modelId = defaultModelOfProvider(target);
                if (modelId !== null) props.onSelectModel(modelId, target.id);
              }}
              onDelete={props.onRequestDelete}
            />
          ))}
        </View>
      </View>
    </If>
  );

  return (
    <If when={props.subview() === "list"}>
      {/* 页首摘要 */}
      <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4 }}>
        {view() === undefined
          ? "正在加载服务商…"
          : `${providers().length} 个服务商 · ${providers().filter((p) => p.enabled && (p.has_key || p.is_local)).length} 个可用`}
      </Text>

      {/* 当前生效模型 */}
      <View class="flex-col" style={{ gap: 6 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
          当前生效模型
        </Text>
        <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
          <ModelPickerCard
            loading={view() === undefined}
            model={view()?.configured === true ? props.activeModel() : undefined}
            fallbackModelId={view()?.configured === true ? (view()?.active?.model ?? undefined) : undefined}
            providerName={props.activeProvider()?.name || props.activeProvider()?.id || ""}
            providerId={props.activeProvider()?.id}
            providerBaseUrl={props.activeProvider()?.base_url}
            emptyTitle="还没有配置模型"
            emptyHint="在下方添加一个 OpenAI 兼容服务商，填入地址与密钥后即可启用真实模型与工具调用。"
            disabled={props.onOpenModelPicker === undefined || view()?.configured !== true}
            onPress={() => props.onOpenModelPicker?.()}
          />

          <If when={view()?.configured === true}>
            <Text style={{ color: c().label3, fontSize: 11, paddingLeft: 2 }}>
              新消息将使用这个模型；点击卡片可随时切换或查看全部模型。
            </Text>
          </If>

          <If
            when={
              view()?.active?.requested_missing !== null &&
              view()?.active?.requested_missing !== undefined
            }
          >
            <AppleNoticeBanner
              tone="warning"
              text={`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不在可用清单中，系统已退回使用 ${props.activeModel()?.display_name || view()?.active?.model || ""}。`}
              narrow={narrow()}
            />
          </If>

          <If when={warnCount() > 0}>
            <View
              class="flex-col"
              style={{
                gap: 4,
                padding: 10,
                borderRadius: 10,
                backgroundColor: c().warningSoft,
              }}
            >
              <Text style={{ color: c().warningText, fontSize: 12, fontWeight: "600" }}>
                {`以下 ${warnCount()} 条配置被忽略`}
              </Text>
              {(view()?.warnings ?? []).map((warning) => (
                <Text style={{ color: c().label1, fontSize: 11.5 }}>{`• ${warning}`}</Text>
              ))}
            </View>
          </If>
        </View>
      </View>

      {renderGroup("预设服务商", presetConfigs())}
      {renderGroup("自定义", customConfigs())}

      <If when={view() !== undefined && providers().length === 0}>
        <View
          class="flex-col items-center justify-center"
          style={{
            ...groupedSurfaceStyle(narrow()),
            paddingTop: 28,
            paddingBottom: 28,
            gap: 6,
          }}
        >
          <IosBadge label="未配置" tone="neutral" variant="soft" size="compact" />
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
            还没有服务商配置
          </Text>
          <Text style={{ color: c().label2, fontSize: 12, textAlign: "center" }}>
            添加一套 OpenAI 兼容服务后即可开始对话。
          </Text>
        </View>
      </If>

      {/* 本地内置向量引擎 */}
      <If when={props.onOpenLocalEmbeddingSheet !== undefined}>
        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
            本地内置
          </Text>
          <LocalEmbeddingSourceCard
            narrow={narrow()}
            status={props.embeddingStatus}
            busy={props.embeddingBusy === true}
            onOpenSheet={props.onOpenLocalEmbeddingSheet!}
            onLoadLocal={() => props.onLoadLocalEmbedding?.()}
          />
        </View>
      </If>

      {addEntry()}

      <If when={(view()?.config_path ?? "").length > 0}>
        <View class="flex-col" style={{ gap: 2, paddingLeft: 4, paddingRight: 4 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>配置文件</Text>
          <Text style={{ color: c().label2, fontSize: 10.5, fontFamily: MONO_FONT }}>
            {view()?.config_path ?? ""}
          </Text>
        </View>
      </If>
    </If>
  );
}
