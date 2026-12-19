// 「记忆与总结」分段：用户画像、每日 Reflect 卡片、手动添加记忆、记忆列表。


import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../../host/http";
import { glass } from "../../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";
import { NoticeBanner, buttonStyle, formatDate, inputStyle } from "./shared";
import { MemoryProfileView } from "./memoryProfile";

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
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const draftMemory = signal("");
  const sourceFilter = signal<"all" | "user_explicit" | "model_candidate">("all");

  const entries = () => props.view?.memories ?? [];
  const filtered = () => {
    const f = sourceFilter();
    if (f === "all") return entries();
    return entries().filter((item) =>
      f === "user_explicit"
        ? item.source === "user_explicit"
        : item.source !== "user_explicit",
    );
  };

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
      {/* 手动添加记忆 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>手动记一条</Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          直接写下希望 AI 长期记住的偏好或约定（例如「晚上九点之后不安排会议」），置信度为 95%。
        </Text>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <Input
            class="flex-1"
            value={draftMemory()}
            placeholder="输入要让 AI 记住的事实或偏好…"
            accessibilityLabel="新增记忆内容"
            style={inputStyle(narrow())}
            onChange={({ value }) => draftMemory.set(value)}
          />
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="记住这条"
            disabled={props.busy || draftMemory().trim().length === 0}
            onPress={() => void submitMemory()}
            class="items-center justify-center"
            style={{
              ...buttonStyle(narrow(), true),
              opacity: props.busy || draftMemory().trim().length === 0 ? 0.5 : 1,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>记住</Text>
          </View>
        </View>
        <If when={props.notice !== null && props.notice !== undefined}>
          <NoticeBanner notice={props.notice!} />
        </If>
      </View>

      {/* 记忆列表 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已记住的事实（${entries().length}）`}
          </Text>
          <View class="flex-row items-center" style={{ gap: 4 }}>
            {(
              [
                { id: "all", label: "全部" },
                { id: "user_explicit", label: "你指定的" },
                { id: "model_candidate", label: "AI 总结的" },
              ] as const
            ).map((opt) => (
              <View hitSlop={10} focusVisibleStyle={focusRing()}
                role="button"
                onPress={() => sourceFilter.set(opt.id)}
                class="items-center justify-center"
                style={{
                  height: 24,
                  paddingLeft: 9,
                  paddingRight: 9,
                  borderRadius: 12,
                  backgroundColor: sourceFilter() === opt.id ? c().accentSoft : c().fill3,
                }}
              >
                <Text
                  style={{
                    color: sourceFilter() === opt.id ? c().accentText : c().label2,
                    fontSize: 11,
                  }}
                >
                  {opt.label}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <If when={(props.view?.corrupt_lines ?? 0) > 0}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12 }}>
              {`记忆文件中有 ${props.view?.corrupt_lines ?? 0} 行损坏无法解析，请检查下方文件位置。`}
            </Text>
          </View>
        </If>

        <If when={props.error}>
          <Text style={{ color: c().dangerText, fontSize: 12 }}>
            {`读取记忆失败：${props.error ?? ""}`}
          </Text>
        </If>

        <If
          when={filtered().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 6, paddingBottom: 6 }}>
              {entries().length === 0
                ? "AI 还没记住任何事。你可以在上方手动添加一条，或运行今日总结。"
                : "当前筛选条件下没有记忆条目。"}
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {filtered().map((entry) => (
              <View
                class="flex-row items-start justify-between"
                style={{
                  gap: 10,
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderBottomWidth: 1,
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
                <View hitSlop={9} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`删除记忆 ${entry.content}`}
                  disabled={props.busy}
                  onPress={() => props.onDelete(entry.memory_id)}
                  class="items-center justify-center"
                  style={{
                    height: 26,
                    paddingLeft: 9,
                    paddingRight: 9,
                    borderRadius: 13,
                    backgroundColor: c().fill3,
                    opacity: props.busy ? 0.5 : 1,
                  }}
                >
                  <Text style={{ color: c().dangerText, fontSize: 11 }}>删除</Text>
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
    </View>
  );
}

