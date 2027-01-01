// 记忆向量模型卡片：本地内置 multilingual-e5-small（ONNX CPU，下载/离线导入）与
// 服务商 /embeddings（云端或本地 Ollama）切换、连通性测试与向量缓存重建。

import { Text, View, signal } from "nsh";
import type {
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProviderView,
} from "../../host/http";
import { palette } from "../../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleTextField,
  IosBadge,
  IosSegmentedControl,
} from "../../ui/controls";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";

const SOURCE_ITEMS = [
  { id: "local", label: "本地内置 (e5-small)" },
  { id: "remote", label: "服务商 /embeddings" },
] as const;

export interface MemoryEmbeddingCardProps {
  readonly narrow: boolean;
  readonly status?: MemoryEmbeddingStatusView;
  readonly providers?: readonly ProviderView[];
  readonly busy: boolean;
  readonly error?: string | null;
  readonly notice?: AiSettingsNotice | null;
  readonly onSave: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocal: () => Promise<boolean>;
  readonly onImportLocal: (path: string) => Promise<boolean>;
  readonly onTest: (input: MemoryEmbeddingConfigInput) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onRebuild: () => Promise<boolean>;
  readonly onRefresh: () => void;
}

function statusBadgeMeta(status?: MemoryEmbeddingStatusView): {
  readonly label: string;
  readonly tone: "success" | "accent" | "warning" | "danger" | "neutral";
} {
  if (!status) return { label: "读取中", tone: "neutral" };
  if (status.state === "loading") return { label: status.phase === "downloading" ? "下载中" : "加载中", tone: "accent" };
  if (status.active_backend === "local_onnx") return { label: "本地 ONNX 就绪", tone: "success" };
  if (status.active_backend === "remote_api") return { label: "远程接口就绪", tone: "success" };
  if (status.state === "failed") return { label: "异常（兜底中）", tone: "danger" };
  return { label: "轻量语义兜底", tone: "warning" };
}

export function MemoryEmbeddingCard(props: MemoryEmbeddingCardProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const draftSource = signal<"local" | "remote" | null>(null);
  const draftProviderId = signal<string | null>(null);
  const draftModel = signal<string | null>(null);
  const importPath = signal("");
  const importOpen = signal(false);
  const testResult = signal<MemoryEmbeddingTestResult | null>(null);

  const selectedSource = (): "local" | "remote" =>
    draftSource() ?? (props.status?.source === "remote" ? "remote" : "local");
  const selectedProviderId = (): string =>
    draftProviderId() ?? props.status?.provider_id ?? props.providers?.[0]?.id ?? "";
  const selectedModel = (): string =>
    draftModel() ?? (props.status?.source === "remote" ? props.status?.model ?? "" : "");

  const badge = () => statusBadgeMeta(props.status);
  const providerList = () => props.providers ?? [];

  const handleSave = async () => {
    const source = selectedSource();
    const ok = await props.onSave(
      source === "local"
        ? { source: "local", provider_id: null, model: null }
        : { source: "remote", provider_id: selectedProviderId().trim(), model: selectedModel().trim() },
    );
    if (ok) {
      draftSource.set(null);
      draftProviderId.set(null);
      draftModel.set(null);
      testResult.set(null);
    }
  };

  const handleTest = async () => {
    const source = selectedSource();
    const res = await props.onTest(
      source === "local"
        ? { source: "local" }
        : { source: "remote", provider_id: selectedProviderId().trim(), model: selectedModel().trim() },
    );
    if (res) testResult.set(res);
  };

  const handleImport = async () => {
    const trimmed = importPath().trim();
    if (!trimmed) return;
    const ok = await props.onImportLocal(trimmed);
    if (ok) {
      importPath.set("");
      importOpen.set(false);
    }
  };

  return (
    <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
      <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 160 }}>
          <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              记忆向量模型
            </Text>
            <IosBadge label={badge().label} tone={badge().tone} variant="soft" size="compact" />
          </View>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            驱动「首轮纯语义预注入」与「search_memory 按需检索」的向量空间；未加载神经模型时自动使用本地 384 维兜底，绝不静默下载。
          </Text>
        </View>
        <AppleButton
          label="刷新"
          narrow={narrow()}
          size="small"
          disabled={props.busy}
          onPress={props.onRefresh}
        />
      </View>

      <If when={props.status !== undefined}>
        <View class="flex-row flex-wrap items-center" style={{ gap: 8 }}>
          <IosBadge
            label={`当前：${props.status?.model || props.status?.local_model || "multilingual-e5-small"}`}
            tone="neutral"
            variant="soft"
            size="compact"
          />
          <If when={(props.status?.dim ?? 0) > 0}>
            <IosBadge
              label={`${props.status?.dim ?? 0} 维`}
              tone="neutral"
              variant="soft"
              size="compact"
            />
          </If>
          <IosBadge
            label={`${props.status?.total_memory_count ?? 0} 条记忆 · 缓存 ${props.status?.cached_vectors ?? 0} 条`}
            tone="neutral"
            variant="soft"
            size="compact"
          />
        </View>
      </If>

      <IosSegmentedControl
        size="small"
        variant="surface"
        accessibilityLabel="记忆向量模型来源"
        items={SOURCE_ITEMS}
        activeId={selectedSource()}
        onChange={(id) => {
          draftSource.set(id === "remote" ? "remote" : "local");
          testResult.set(null);
        }}
      />

      <If when={selectedSource() === "local"}>
        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 11.5 }}>
            {props.status?.cache_ready
              ? `本地内置模型 ${props.status.local_model}（${props.status.local_dim} 维）缓存文件已就位。`
              : `内置模型：${props.status?.local_model ?? "multilingual-e5-small"}（384 维 CPU ONNX，约 120MB），可点击下方下载或导入离线压缩包。`}
          </Text>
          <If when={(props.status?.cache_dir ?? "").length > 0}>
            <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
              {`缓存目录：${props.status?.cache_dir ?? ""}`}
            </Text>
          </If>
          <View class="flex-row flex-wrap items-center" style={{ gap: 8 }}>
            <AppleButton
              label={
                props.busy
                  ? "处理中…"
                  : props.status?.local_state === "ready"
                    ? "重新加载"
                    : props.status?.cache_ready
                      ? "加载本地模型"
                      : "下载并加载"
              }
              accessibilityLabel="下载或加载本地记忆模型"
              narrow={narrow()}
              tone="primary"
              size="small"
              disabled={props.busy}
              onPress={() => void props.onLoadLocal()}
            />
            <If when={props.status?.source === "remote"}>
              <AppleButton
                label="切回本地模型"
                narrow={narrow()}
                tone="tinted"
                size="small"
                disabled={props.busy}
                onPress={() => void handleSave()}
              />
            </If>
            <AppleButton
              label={importOpen() ? "收起离线导入" : "离线导入"}
              narrow={narrow()}
              size="small"
              disabled={props.busy}
              onPress={() => importOpen.set(!importOpen())}
            />
            <AppleButton
              label="测试"
              narrow={narrow()}
              size="small"
              disabled={props.busy}
              onPress={() => void handleTest()}
            />
            <AppleButton
              label="重建缓存"
              narrow={narrow()}
              size="small"
              disabled={props.busy}
              onPress={() => void props.onRebuild()}
            />
          </View>
          <If when={importOpen()}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <AppleTextField
                grow
                mono
                narrow={narrow()}
                value={importPath()}
                placeholder="填写 multilingual-e5-small 的 .zip 或本地目录路径…"
                accessibilityLabel="离线导入模型路径"
                onChange={(value) => importPath.set(value)}
              />
              <AppleButton
                label="导入"
                narrow={narrow()}
                tone="tinted"
                size="small"
                disabled={props.busy || importPath().trim().length === 0}
                onPress={() => void handleImport()}
              />
            </View>
          </If>
        </View>
      </If>

      <If when={selectedSource() === "remote"}>
        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 11.5 }}>
            复用已配置服务商的 /embeddings 接口（支持云端硅基流动 / 百炼 / OpenAI 或本机免密 Ollama）。
          </Text>
          <If
            when={providerList().length > 0}
            else={
              <Text style={{ color: c().warningText, fontSize: 11.5 }}>
                还没有已配置的服务商，请先到「模型与服务商」添加一个服务商。
              </Text>
            }
          >
            <View class="flex-row flex-wrap" style={{ gap: 6 }}>
              {providerList().map((provider) => (
                <AppleButton
                  label={provider.name || provider.id}
                  narrow={narrow()}
                  size="small"
                  selected={selectedProviderId() === provider.id}
                  onPress={() => draftProviderId.set(provider.id)}
                />
              ))}
            </View>
          </If>
          <AppleTextField
            mono
            narrow={narrow()}
            value={selectedModel()}
            placeholder="词嵌入模型 ID，如 BAAI/bge-m3、text-embedding-3-small、nomic-embed-text"
            accessibilityLabel="远程词嵌入模型 ID"
            onChange={(value) => draftModel.set(value)}
          />
          <View class="flex-row flex-wrap items-center" style={{ gap: 8 }}>
            <AppleButton
              label={props.busy ? "保存中…" : "保存并启用"}
              accessibilityLabel="保存远程记忆模型"
              narrow={narrow()}
              tone="primary"
              size="small"
              disabled={props.busy || !selectedProviderId() || !selectedModel().trim()}
              onPress={() => void handleSave()}
            />
            <AppleButton
              label="测试接口"
              narrow={narrow()}
              size="small"
              disabled={props.busy || !selectedProviderId() || !selectedModel().trim()}
              onPress={() => void handleTest()}
            />
            <AppleButton
              label="重建缓存"
              narrow={narrow()}
              size="small"
              disabled={props.busy}
              onPress={() => void props.onRebuild()}
            />
          </View>
        </View>
      </If>

      <If when={testResult() !== null}>
        <AppleNoticeBanner
          tone={testResult()!.ok ? "success" : "danger"}
          text={`${testResult()!.message}${testResult()!.latency_ms > 0 ? `（${testResult()!.latency_ms}ms）` : ""}`}
          narrow={narrow()}
        />
      </If>
      <If when={props.notice !== null && props.notice !== undefined}>
        <AppleNoticeBanner
          tone={props.notice!.ok ? "success" : "danger"}
          text={props.notice!.text}
          narrow={narrow()}
        />
      </If>
      <If when={(props.error ?? props.status?.error ?? "") !== ""}>
        <AppleNoticeBanner
          tone="danger"
          text={props.error || props.status?.error || ""}
          narrow={narrow()}
        />
      </If>
    </View>
  );
}
