// 「记忆模型」设置区块（对齐 AI-Bulter `ModelConfigPage` 的记忆模型分组）：
// 本地内置 / 在线服务商切换、状态卡、下载进度、重建向量、本地与远程选择 Sheet。

import { Text, View, signal } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "../Icon";
import { ModelBrandIcon } from "../ModelBrandIcon";
import { LocalEmbeddingSheet } from "./LocalEmbeddingSheet";
import { RemoteEmbeddingPickerSheet } from "./RemoteEmbeddingPickerSheet";
import {
  AppleButton,
  AppleNoticeBanner,
  IosBadge,
  IosProgressBar,
  IosSegmentedControl,
} from "../../ui/controls";
import { focusRing, palette } from "../../theme";
import { cardStyle } from "../../ui/surfaces";
import type {
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProviderView,
} from "../../host/http";
import {
  describeEmbeddingProgress,
  describeLocalEmbeddingBadge,
  embeddingProgressPercent,
} from "../../lib/embeddingStatus.ts";
import type { AiSettingsNotice } from "../../pages/AiSettingsPage/types";

const MEMORY_SOURCE_ITEMS = [
  { id: "local", label: "本地内置" },
  { id: "remote", label: "在线服务商" },
] as const;

export interface MemoryModelSectionProps {
  readonly narrow: boolean;
  readonly providers: readonly ProviderView[];
  readonly status?: MemoryEmbeddingStatusView;
  readonly busy: boolean;
  readonly error?: string | null;
  readonly notice?: AiSettingsNotice | null;
  readonly onSave?: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocal?: () => Promise<boolean>;
  readonly onImportLocal?: (path: string) => Promise<boolean>;
  readonly onTest?: (input: MemoryEmbeddingConfigInput) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onRebuild?: () => Promise<boolean>;
  readonly onRefresh?: () => void;
}

export function MemoryModelSection(props: MemoryModelSectionProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow;
  const localSheetOpen = signal(false);
  const remoteSheetOpen = signal(false);
  const rebuilding = signal(false);

  const source = () => (props.status?.source === "remote" ? "remote" : "local");

  const handleSourceChange = async (next: string): Promise<void> => {
    if (next === "local") {
      if (source() !== "local") {
        const ok = await props.onSave?.({ source: "local", provider_id: null, model: null });
        if (ok) props.onRefresh?.();
      }
      return;
    }
    if (source() !== "remote" || !props.status?.model) remoteSheetOpen.set(true);
  };

  const localBadge = () => describeLocalEmbeddingBadge(props.status);
  const localModel = () =>
    props.status?.local_model || props.status?.model || "multilingual-e5-small";
  const localDim = () => props.status?.local_dim || props.status?.dim || 384;
  const localDownloading = () =>
    props.status?.local_state === "loading" && props.status?.phase === "downloading";
  const localPercent = () => embeddingProgressPercent(props.status);
  const remoteStatus = () => props.status;
  const remoteModel = () =>
    remoteStatus()?.source === "remote" && (remoteStatus()?.model ?? "").length > 0
      ? (remoteStatus()?.model ?? null)
      : null;
  const remoteDim = () =>
    remoteStatus()?.source === "remote" && (remoteStatus()?.dim ?? 0) > 0
      ? (remoteStatus()?.dim ?? 0)
      : null;
  const remoteFailed = () => remoteStatus()?.state === "failed" && source() === "remote";
  const remoteProviderName = () => {
    const status = remoteStatus();
    if (!status) return "在线服务商";
    if (status.provider_name) return status.provider_name;
    return (
      props.providers.find((provider) => provider.id === status.provider_id)?.name ?? "在线服务商"
    );
  };
  const mismatchedCount = () => {
    const status = props.status;
    if (!status || status.source !== "remote") return 0;
    return Math.max(0, status.total_memory_count - status.cached_vectors);
  };

  const handleRebuild = async (): Promise<void> => {
    if (rebuilding() || props.busy) return;
    rebuilding.set(true);
    try {
      const ok = await props.onRebuild?.();
      if (ok) props.onRefresh?.();
    } finally {
      rebuilding.set(false);
    }
  };

  const localCard = (): JSX.Element => (
    <View
      role="button"
      accessibilityLabel="本地记忆模型"
      focusVisibleStyle={focusRing()}
      onPress={() => localSheetOpen.set(true)}
      class="flex-col"
      style={{ gap: 10, padding: 12, borderRadius: 12, backgroundColor: c().fill2 }}
      hoverStyle={{ backgroundColor: c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.99 }] }}
    >
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <Icon name="brain" size={16} color={c().accent} />
        <Text
          class="truncate"
          style={{ flex: 1, minWidth: 0, color: c().label1, fontSize: 14, fontWeight: "500" }}
        >
          {localModel()}
        </Text>
        <Icon name="chevR" size={16} color={c().label3} />
      </View>
      <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
        <IosBadge label={`${localDim()} 维`} tone="neutral" variant="soft" size="compact" />
        <IosBadge label={localBadge().label} tone={localBadge().tone} variant="soft" size="compact" />
        <Text style={{ color: c().label2, fontSize: 11.5, marginLeft: "auto" }}>本地离线</Text>
      </View>
      <If when={localDownloading()}>
        <IosProgressBar
          progress={localPercent() / 100}
          height={5}
          accessibilityLabel="本地记忆模型下载进度"
        />
        <Text style={{ color: c().label3, fontSize: 11 }}>
          {describeEmbeddingProgress(props.status!) ?? `下载中 ${localPercent()}%`}
        </Text>
      </If>
    </View>
  );

  const remoteCard = (): JSX.Element => (
    <View
      role="button"
      accessibilityLabel="选择在线词嵌入模型"
      focusVisibleStyle={focusRing()}
      onPress={() => remoteSheetOpen.set(true)}
      class="flex-col"
      style={{ gap: 10, padding: 12, borderRadius: 12, backgroundColor: c().fill2 }}
      hoverStyle={{ backgroundColor: c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.99 }] }}
    >
      <If
        when={remoteModel() !== null}
        else={
          <View
            class="flex-row items-center justify-between"
            style={{ gap: 8, paddingTop: 3, paddingBottom: 3 }}
          >
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: "500" }}>
                选择在线词嵌入模型
              </Text>
              <Text class="truncate" style={{ color: c().label2, fontSize: 12 }}>
                {props.providers.length === 0
                  ? "请先前往「模型与服务商」添加服务商"
                  : "从已配置服务商中选择 /embeddings 模型"}
              </Text>
            </View>
            <Icon name="chevR" size={16} color={c().label3} />
          </View>
        }
      >
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <ModelBrandIcon modelId={remoteModel()} size={16} />
          <Text
            class="truncate"
            style={{ flex: 1, minWidth: 0, color: c().label1, fontSize: 14, fontWeight: "500" }}
          >
            {remoteModel() ?? ""}
          </Text>
          <Icon name="chevR" size={16} color={c().label3} />
        </View>
        <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
          <IosBadge
            label={remoteDim() !== null ? `${remoteDim()} 维` : "词嵌入"}
            tone="neutral"
            variant="soft"
            size="compact"
          />
          <IosBadge
            label={remoteFailed() ? "配置异常" : "已选用"}
            tone={remoteFailed() ? "danger" : "accent"}
            variant="soft"
            size="compact"
          />
          <Text class="truncate" style={{ color: c().label2, fontSize: 11.5, marginLeft: "auto" }}>
            {remoteProviderName()}
          </Text>
        </View>
        <If when={remoteFailed() && (props.status?.error ?? "").length > 0}>
          <Text style={{ color: c().dangerText, fontSize: 12, lineHeight: 17 }}>
            {props.status?.error ?? ""}
          </Text>
        </If>
      </If>
    </View>
  );

  return (
    <View class="flex-col" style={{ gap: 8 }}>
      <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
        记忆模型
      </Text>
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 12 }}>
        <IosSegmentedControl
          items={MEMORY_SOURCE_ITEMS.map((item) => ({ id: item.id, label: item.label }))}
          activeId={source()}
          onChange={(id) => void handleSourceChange(id)}
          size="small"
          variant="surface"
          accessibilityLabel="记忆模型来源"
          style={{ width: "100%" }}
        />
        <If when={source() === "local"} else={remoteCard()}>
          {localCard()}
        </If>

        <If when={mismatchedCount() > 0}>
          <View
            class="flex-row items-center"
            style={{
              gap: 10,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: c().separator,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12, lineHeight: 17, flex: 1, minWidth: 0 }}>
              {`有 ${mismatchedCount()} 条既有记忆由其他模型生成，重建向量后可参与当前模型的语义检索。`}
            </Text>
            <AppleButton
              label={rebuilding() || props.busy ? "重建中…" : "重建向量"}
              icon="refresh"
              accessibilityLabel="重建记忆向量"
              narrow={narrow()}
              size="small"
              disabled={rebuilding() || props.busy}
              onPress={() => void handleRebuild()}
            />
          </View>
        </If>

        <If when={props.error !== null && props.error !== undefined}>
          <AppleNoticeBanner tone="danger" text={props.error!} narrow={narrow()} />
        </If>
        <If when={props.notice !== null && props.notice !== undefined}>
          <AppleNoticeBanner
            tone={props.notice!.ok ? "success" : "danger"}
            text={props.notice!.text}
            narrow={narrow()}
          />
        </If>
      </View>

      <LocalEmbeddingSheet
        open={localSheetOpen()}
        narrow={narrow()}
        status={props.status}
        busy={props.busy}
        onLoadLocal={props.onLoadLocal ?? (async () => false)}
        onImportLocal={props.onImportLocal ?? (async () => false)}
        onSwitchToLocal={
          props.onSave
            ? async () => {
                const ok = await props.onSave!({
                  source: "local",
                  provider_id: null,
                  model: null,
                });
                if (ok) props.onRefresh?.();
                return ok;
              }
            : undefined
        }
        onClose={() => localSheetOpen.set(false)}
      />

      <RemoteEmbeddingPickerSheet
        open={remoteSheetOpen()}
        narrow={narrow()}
        providers={props.providers}
        status={props.status}
        busy={props.busy}
        onTest={props.onTest ?? (async () => null)}
        onSave={async (input) => {
          const ok = (await props.onSave?.(input)) ?? false;
          if (ok) props.onRefresh?.();
          return ok;
        }}
        onClose={() => remoteSheetOpen.set(false)}
      />
    </View>
  );
}
