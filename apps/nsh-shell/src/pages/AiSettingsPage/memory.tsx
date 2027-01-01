// 「记忆与总结」分段：用户画像、每日 Reflect 卡片、手动添加记忆、
// 时间分桶记忆列表（今天 / 近 7 天 / 近 30 天 / 更早）、PillTrack 筛选条与删除确认弹窗。

import { Text, View, signal } from "nsh";
import { AlertDialog } from "../../components/AlertDialog";
import type {
  MemoriesResponse,
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProfileResponse,
  ProviderView,
  ReflectResponse,
} from "../../host/http";
import {
  bucketMemoriesByTime,
  filterMemories,
  type MemorySourceFilter,
} from "../../lib/memoryBuckets";
import { palette } from "../../theme";
import {
  AppleNoticeBanner,
  AppleTextField,
  IosButton,
  IosEmptyState,
  IosSearchField,
  IosSegmentedControl,
} from "../../ui/controls";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";
import { formatDate } from "./shared";
import { MemoryProfileView } from "./memoryProfile";
import { MemoryEmbeddingCard } from "./memoryEmbedding";

const SOURCE_FILTER_ITEMS = [
  { id: "all", label: "全部" },
  { id: "user_explicit", label: "你指定的" },
  { id: "model_candidate", label: "AI 总结的" },
] as const;

export function MemoryTab(props: {
  readonly view?: MemoriesResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onCreate: (content: string) => Promise<boolean>;
  readonly onDelete: (memoryId: string) => void;
  readonly reflectBusy: boolean;
  readonly reflectResult?: ReflectResponse | null;
  readonly reflectError?: string | null;
  readonly onRunReflect: (force: boolean) => void;
  readonly profile?: ProfileResponse;
  readonly profileError?: string | null;
  readonly profileBusy: boolean;
  readonly profileNotice?: AiSettingsNotice | null;
  readonly onSaveProfile: (text: string) => Promise<boolean>;
  readonly providers?: readonly ProviderView[];
  readonly embeddingStatus?: MemoryEmbeddingStatusView;
  readonly embeddingBusy?: boolean;
  readonly embeddingError?: string | null;
  readonly embeddingNotice?: AiSettingsNotice | null;
  readonly onSaveEmbedding?: (input: MemoryEmbeddingConfigInput) => Promise<boolean>;
  readonly onLoadLocalEmbedding?: () => Promise<boolean>;
  readonly onImportLocalEmbedding?: (path: string) => Promise<boolean>;
  readonly onTestEmbedding?: (
    input: MemoryEmbeddingConfigInput,
  ) => Promise<MemoryEmbeddingTestResult | null>;
  readonly onRebuildEmbeddings?: () => Promise<boolean>;
  readonly onRefreshEmbedding?: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const draftMemory = signal("");
  const sourceFilter = signal<MemorySourceFilter>("all");
  const searchQuery = signal("");
  const pendingDelete = signal<{ readonly id: string; readonly content: string } | null>(null);

  const entries = () => props.view?.memories ?? [];
  const filtered = () => filterMemories(entries(), sourceFilter(), searchQuery());
  const buckets = () => bucketMemoriesByTime(filtered());

  const submitMemory = async () => {
    const content = draftMemory().trim();
    if (!content || props.busy) return;
    const ok = await props.onCreate(content);
    if (ok) draftMemory.set("");
  };

  const sourceLabel = (source: string) => {
    if (source === "user_explicit") return "你指定的";
    if (source === "imported") return "导入的";
    return "AI 总结的";
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <MemoryProfileView
        narrow={props.narrow}
        profile={props.profile}
        profileError={props.profileError}
        profileBusy={props.profileBusy}
        profileNotice={props.profileNotice}
        onSaveProfile={props.onSaveProfile}
        reflectBusy={props.reflectBusy}
        reflectResult={props.reflectResult}
        reflectError={props.reflectError}
        onRunReflect={props.onRunReflect}
      />

      <If when={props.onSaveEmbedding !== undefined}>
        <MemoryEmbeddingCard
          narrow={props.narrow}
          status={props.embeddingStatus}
          providers={props.providers}
          busy={props.embeddingBusy === true}
          error={props.embeddingError}
          notice={props.embeddingNotice}
          onSave={props.onSaveEmbedding!}
          onLoadLocal={props.onLoadLocalEmbedding ?? (async () => false)}
          onImportLocal={props.onImportLocalEmbedding ?? (async () => false)}
          onTest={props.onTestEmbedding ?? (async () => null)}
          onRebuild={props.onRebuildEmbeddings ?? (async () => false)}
          onRefresh={props.onRefreshEmbedding ?? (() => undefined)}
        />
      </If>

      {/* 手动添加记忆 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>手动记一条</Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          直接写下希望 AI 长期记住的偏好或约定（例如「晚上九点之后不安排会议」），置信度为 95%。
        </Text>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <AppleTextField
            grow
            value={draftMemory()}
            placeholder="输入要让 AI 记住的事实或偏好…"
            accessibilityLabel="新增记忆内容"
            narrow={narrow()}
            onChange={(value) => draftMemory.set(value)}
          />
          <IosButton
            label="记住"
            accessibilityLabel="记住这条"
            size={narrow() ? "medium" : "small"}
            variant="borderedProminent"
            disabled={props.busy || draftMemory().trim().length === 0}
            onPress={() => void submitMemory()}
          />
        </View>
        <If when={props.notice !== null && props.notice !== undefined}>
          <AppleNoticeBanner
            tone={props.notice!.ok ? "success" : "danger"}
            text={props.notice!.text}
            narrow={narrow()}
          />
        </If>
      </View>

      {/* 记忆列表（含筛选条 + 时间分桶） */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 12 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已记住的事实（${entries().length}）`}
          </Text>
          <IosSegmentedControl
            size="small"
            variant="surface"
            accessibilityLabel="记忆来源筛选"
            items={SOURCE_FILTER_ITEMS}
            activeId={sourceFilter()}
            onChange={(id) => sourceFilter.set(id as MemorySourceFilter)}
          />
        </View>

        {/* 搜索框 */}
        <If when={entries().length > 0}>
          <IosSearchField
            variant="filled"
            height={narrow() ? 36 : 32}
            value={searchQuery()}
            placeholder="搜索记忆内容…"
            accessibilityLabel="搜索记忆"
            onChange={(value) => searchQuery.set(value)}
          />
        </If>

        <If when={(props.view?.corrupt_lines ?? 0) > 0}>
          <AppleNoticeBanner
            tone="warning"
            text={`记忆文件中有 ${props.view?.corrupt_lines ?? 0} 行损坏无法解析，请检查下方文件位置。`}
            narrow={narrow()}
          />
        </If>

        <If when={props.error}>
          <Text style={{ color: c().dangerText, fontSize: 12 }}>
            {`读取记忆失败：${props.error ?? ""}`}
          </Text>
        </If>

        <If
          when={buckets().length > 0}
          else={
            <IosEmptyState
              title={
                entries().length === 0
                  ? "AI 还没记住任何事。你可以在上方手动添加一条，或运行今日总结。"
                  : "当前筛选条件下没有记忆条目。"
              }
              variant="titleOnly"
              density="inline"
              style={{ paddingTop: 8, paddingBottom: 8 }}
            />
          }
        >
          <View class="flex-col" style={{ gap: 14 }}>
            {buckets().map((bucket) => (
              <View class="flex-col" style={{ gap: 6 }}>
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <Text style={{ color: c().label3, fontSize: 11.5, fontWeight: 600 }}>
                    {bucket.label}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 11 }}>
                    {`· ${bucket.items.length}`}
                  </Text>
                </View>

                <View
                  class="flex-col"
                  style={{
                    borderRadius: 14,
                    backgroundColor: c().fill2,
                    paddingLeft: 12,
                    paddingRight: 12,
                  }}
                >
                  {bucket.items.map((entry, idx) => (
                    <View
                      class="flex-row items-start justify-between"
                      style={{
                        gap: 10,
                        paddingTop: 10,
                        paddingBottom: 10,
                        borderBottomWidth: idx < bucket.items.length - 1 ? 1 : 0,
                        borderBottomColor: c().separator,
                      }}
                    >
                      <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 0 }}>
                        <Text style={{ color: c().label1, fontSize: 13 }}>{entry.content}</Text>
                        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
                          <Text style={{ color: c().label3, fontSize: 11 }}>
                            {`${sourceLabel(entry.source)} · 置信度 ${Math.round(entry.confidence * 100)}%`}
                          </Text>
                          <If when={entry.created_at > 0}>
                            <Text style={{ color: c().label3, fontSize: 11 }}>
                              {formatDate(entry.created_at)}
                            </Text>
                          </If>
                        </View>
                      </View>
                      <IosButton
                        label="删除"
                        accessibilityLabel={`删除记忆 ${entry.content}`}
                        size="small"
                        variant="bordered"
                        role="destructive"
                        disabled={props.busy}
                        onPress={() =>
                          pendingDelete.set({ id: entry.memory_id, content: entry.content })
                        }
                        style={{ height: 26, borderRadius: 13 }}
                      />
                    </View>
                  ))}
                </View>
              </View>
            ))}
          </View>
        </If>

        <If when={(props.view?.config_path ?? "").length > 0}>
          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>存储文件</Text>
            <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
              {props.view?.config_path ?? ""}
            </Text>
          </View>
        </If>
      </View>

      {/* 删除记忆二次确认（AlertDialog） */}
      <AlertDialog
        open={pendingDelete() !== null}
        narrow={narrow()}
        title="删除这条记忆？"
        message={pendingDelete()?.content ?? ""}
        onDismiss={() => pendingDelete.set(null)}
        actions={[
          {
            id: "cancel",
            label: "取消",
            tone: "default",
            onPress: () => pendingDelete.set(null),
          },
          {
            id: "confirm",
            label: "删除",
            tone: "danger",
            onPress: () => {
              const target = pendingDelete();
              pendingDelete.set(null);
              if (target) props.onDelete(target.id);
            },
          },
        ]}
      />
    </View>
  );
}
