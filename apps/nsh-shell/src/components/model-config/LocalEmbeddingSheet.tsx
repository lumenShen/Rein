// 本地记忆模型管理工作表（对齐 AI-Bulter `LocalEmbeddingSheet`）：
// 展示内置 multilingual-e5-small 状态、缓存目录与下载进度，提供下载/加载/重载与离线导入。

import { Scroll, Text, View, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleTextField,
  IosActivityIndicator,
  IosBadge,
  IosProgressBar,
} from "../../ui/controls";
import { palette } from "../../theme";
import { MONO_FONT } from "../../ui/surfaces";
import type { MemoryEmbeddingStatusView } from "../../host/http";
import {
  describeEmbeddingProgress,
  describeLocalEmbeddingBadge,
  embeddingProgressPercent,
} from "../../lib/embeddingStatus.ts";

export interface LocalEmbeddingSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly status?: MemoryEmbeddingStatusView;
  readonly busy: boolean;
  readonly onLoadLocal: () => Promise<boolean>;
  readonly onImportLocal: (path: string) => Promise<boolean>;
  readonly onSwitchToLocal?: () => Promise<boolean>;
  readonly onClose: () => void;
}

export function LocalEmbeddingSheet(props: LocalEmbeddingSheetProps): JSX.Element {
  const c = () => palette();
  const importPath = signal("");
  const importing = signal(false);
  const status = () => props.status;
  const localState = () => status()?.local_state ?? status()?.state ?? "not_loaded";
  const localModel = () => status()?.local_model || status()?.model || "multilingual-e5-small";
  const localDim = () => status()?.local_dim || status()?.dim || 384;
  const loading = () => localState() === "loading" || props.busy;
  const downloading = () => localState() === "loading" && status()?.phase === "downloading";
  const badge = () => describeLocalEmbeddingBadge(status());
  const percent = () => embeddingProgressPercent(status());
  const progressDesc = () => (status() ? describeEmbeddingProgress(status()!) : null);
  const localError = () =>
    status()?.local_error ?? (status()?.source === "local" ? status()?.error ?? null : null);
  const actionLabel = () =>
    loading()
      ? downloading()
        ? `下载中 ${percent()}%`
        : "加载中…"
      : localState() === "ready"
        ? "重新加载"
        : localState() === "failed"
          ? "重试加载"
          : status()?.cache_ready
            ? "加载模型"
            : "下载并加载模型";

  const handleImport = async (): Promise<void> => {
    const path = importPath().trim();
    if (path.length === 0 || importing()) return;
    importing.set(true);
    try {
      const ok = await props.onImportLocal(path);
      if (ok) importPath.set("");
    } finally {
      importing.set(false);
    }
  };

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="本地记忆模型"
      desktopMaxWidth={500}
      testID="local-embedding-sheet"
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
        <View
          class="flex-col"
          style={{ gap: 12, padding: 14, borderRadius: 14, backgroundColor: c().fill2 }}
        >
          <View class="flex-row items-center" style={{ gap: 10 }}>
            <View
              class="items-center justify-center"
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                backgroundColor: c().accentSoft,
                flexShrink: 0,
              }}
            >
              <Icon name="brain" size={18} color={c().accent} />
            </View>
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                <Text class="truncate" style={{ color: c().label1, fontSize: 14.5, fontWeight: "500" }}>
                  {localModel()}
                </Text>
                <IosBadge label={badge().label} tone={badge().tone} variant="soft" size="compact" />
              </View>
              <Text style={{ color: c().label2, fontSize: 11.5 }}>
                {`${localDim()} 维 · 本地离线 · CPU ONNX`}
              </Text>
            </View>
          </View>

          <If when={(status()?.cache_dir ?? "").length > 0}>
            <View
              class="flex-col"
              style={{
                gap: 3,
                paddingTop: 10,
                borderTopWidth: 1,
                borderTopColor: c().separator,
              }}
            >
              <Text style={{ color: c().label3, fontSize: 11.5 }}>缓存目录</Text>
              <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                {status()?.cache_dir ?? ""}
              </Text>
            </View>
          </If>

          <If when={localState() === "loading"}>
            <View
              class="flex-col"
              style={{
                gap: 6,
                paddingTop: 10,
                borderTopWidth: 1,
                borderTopColor: c().separator,
              }}
            >
              <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                <Text style={{ color: c().label1, fontSize: 12.5 }}>
                  {downloading() ? "正在下载模型文件" : "正在加载模型到内存…"}
                </Text>
                <If when={downloading()}>
                  <Text style={{ color: c().accentText, fontSize: 12.5, fontWeight: "600" }}>
                    {`${percent()}%`}
                  </Text>
                </If>
              </View>
              <If when={downloading()}>
                <IosProgressBar progress={percent() / 100} height={6} />
              </If>
              <If when={(progressDesc() ?? "").length > 0}>
                <Text class="truncate" style={{ color: c().label3, fontSize: 11.5 }}>
                  {progressDesc() ?? ""}
                </Text>
              </If>
            </View>
          </If>

          <If when={localState() === "failed" && (localError() ?? "").length > 0}>
            <AppleNoticeBanner tone="danger" text={localError() ?? ""} narrow={props.narrow} />
          </If>

          <View class="flex-row">
            <AppleButton
              label={actionLabel()}
              icon={localState() === "ready" ? "refresh" : "download"}
              accessibilityLabel="下载或加载本地记忆模型"
              narrow={props.narrow}
              tone={localState() === "ready" ? "default" : "primary"}
              fullWidth
              disabled={loading()}
              onPress={() => void props.onLoadLocal()}
            />
          </View>
          <If when={loading()}>
            <View class="flex-row items-center justify-center" style={{ gap: 6 }}>
              <IosActivityIndicator size="small" />
              <Text style={{ color: c().label2, fontSize: 12 }}>
                {downloading() ? "下载中，请保持联网…" : "加载中…"}
              </Text>
            </View>
          </If>
        </View>

        <View
          class="flex-col"
          style={{ gap: 10, padding: 14, borderRadius: 14, backgroundColor: c().fill2 }}
        >
          <View class="flex-col" style={{ gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 13.5, fontWeight: "500" }}>离线导入</Text>
            <Text style={{ color: c().label2, fontSize: 12, lineHeight: 17 }}>
              已有模型压缩包（.zip）或本地文件夹时可直接导入，无需联网下载。
            </Text>
          </View>
          <View class="flex-col" style={{ gap: 6 }}>
            <Text style={{ color: c().label2, fontSize: 12 }}>模型压缩包或文件夹路径</Text>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <AppleTextField
                grow
                mono
                narrow={props.narrow}
                variant="filled"
                size="compact"
                value={importPath()}
                placeholder="例如 D:\\models\\multilingual-e5-small.zip"
                accessibilityLabel="离线导入模型路径"
                clearable={false}
                onChange={(value) => importPath.set(value)}
              />
              <AppleButton
                label={importing() ? "导入中…" : "导入"}
                narrow={props.narrow}
                size="small"
                tone="tinted"
                disabled={loading() || importing() || importPath().trim().length === 0}
                onPress={() => void handleImport()}
              />
            </View>
          </View>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            支持 .zip 压缩包或本地模型文件夹目录。
          </Text>
        </View>

        <If when={status()?.source === "remote" && props.onSwitchToLocal !== undefined}>
          <View
            class="flex-row items-center justify-between"
            style={{
              gap: 10,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: 12,
              backgroundColor: c().fill2,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12.5, flex: 1, minWidth: 0 }}>
              当前使用在线模型，可随时切回本地离线模型
            </Text>
            <AppleButton
              label="切换使用"
              narrow={props.narrow}
              size="small"
              disabled={loading()}
              onPress={() => void props.onSwitchToLocal?.()}
            />
          </View>
        </If>
      </Scroll>
    </FloatingSheet>
  );
}
