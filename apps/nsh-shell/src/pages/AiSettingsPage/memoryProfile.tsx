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


/**
 * 「记忆与总结」的上半部分：用户画像（每次聊天完整注入）+ 每日 Reflect 卡片。
 *
 * 从 `memory.tsx`（430 行）拆出。这两块只被本文件使用，所以连同
 * `editingProfile` / `profileDraft` 两个 signal 一起下沉——组件自治，
 * 不需要从父组件透传编辑态。下半部分「手动添加记忆 + 记忆列表」留在原文件。
 */
export interface MemoryProfileViewProps {
  readonly narrow: boolean;
  readonly profile?: ProfileResponse;
  readonly profileError?: string | null;
  readonly profileBusy: boolean;
  readonly profileNotice?: AiSettingsNotice | null;
  readonly onSaveProfile: (text: string) => Promise<boolean>;
  readonly reflectBusy: boolean;
  readonly reflectResult?: ReflectResponse | null;
  readonly reflectError?: string | null;
  readonly onRunReflect: (force: boolean) => void;
}

export function MemoryProfileView(props: MemoryProfileViewProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const editingProfile = signal(false);
  const profileDraft = signal("");

  const beginProfileEdit = () => {
    profileDraft.set(props.profile?.profile ?? "");
    editingProfile.set(true);
  };
  const saveProfileEdit = async () => {
    if (props.profileBusy) return;
    const ok = await props.onSaveProfile(profileDraft());
    if (ok) editingProfile.set(false);
  };
  const reflectSummary = () => {
    const r = props.reflectResult;
    if (!r) return null;
    if (r.already_ran_today) {
      return `今天已经总结过（写入了 ${r.written ?? 0} 条）。如果需要重新提炼，可点击「强制重跑」。`;
    }
    if (r.material_count === 0) {
      return "今天暂无可总结的对话或笔记素材。";
    }
    return `扫描了 ${r.material_count} 条今日素材，新写入 ${r.memory_ids.length} 条记忆${
      r.skipped > 0 ? `，过滤跳过 ${r.skipped} 条` : ""
    }。`;
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 用户画像：每次聊天都完整注入，不是按相关度检索出来的片段 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              用户画像
            </Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              每次聊天都会把这份画像完整加入模型上下文；下面列出的记忆也会全部注入，不按相关度截断。
            </Text>
          </View>
        </View>

        <If when={!editingProfile()}>
          <View class="flex-col" style={{ gap: 8 }}>
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                backgroundColor: c().fill2,
                minHeight: 44,
              }}
            >
              <Text
                style={{
                  color: (props.profile?.profile ?? "") ? c().label1 : c().label3,
                  fontSize: 13,
                }}
              >
                {(props.profile?.profile ?? "") || "还没有画像。可以记录称呼、职业、长期偏好、目标等稳定信息。"}
              </Text>
            </View>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="编辑用户画像"
                onPress={beginProfileEdit}
                class="flex-row items-center justify-center"
                style={buttonStyle(narrow(), true)}
              >
                <Icon name="edit" size={13} color={c().accentContrast} />
                <Text style={{ color: c().accentContrast, fontSize: 12 }}>编辑画像</Text>
              </View>
              <Text style={{ color: c().label3, fontSize: 10.5, flex: 1 }}>
                {props.profile?.updated_at_ms
                  ? `上次更新：${new Date(props.profile?.updated_at_ms ?? 0).toLocaleString()}`
                  : "尚未更新"}
              </Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
              {props.profile?.config_path || ""}
            </Text>
          </View>
        </If>

        <If when={editingProfile()}>
          <View class="flex-col" style={{ gap: 8 }}>
            <Input
              multiline
              value={profileDraft()}
              placeholder="例如：称呼李雷，后端工程师；喜欢早上专注；不吃香菜。"
              accessibilityLabel="用户画像内容"
              style={{
                minHeight: 132,
                padding: 12,
                fontSize: 14,
                ...inputThemeColors("solid", narrow()),
                backgroundColor: c().fill2,
                borderRadius: 10,
              }}
              onChange={({ value }) => profileDraft.set(value)}
            />
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="保存用户画像"
                onPress={() => void saveProfileEdit()}
                class="flex-row items-center justify-center"
                style={{
                  ...buttonStyle(narrow(), true),
                  opacity: props.profileBusy ? 0.5 : 1,
                }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 12 }}>
                  {props.profileBusy ? "保存中…" : "保存画像"}
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="取消编辑用户画像"
                onPress={() => editingProfile.set(false)}
                class="flex-row items-center justify-center"
                style={buttonStyle(narrow())}
              >
                <Text style={{ color: c().label1, fontSize: 12 }}>取消</Text>
              </View>
            </View>
          </View>
        </If>

        <If when={props.profileNotice !== null && props.profileNotice !== undefined}>
          <NoticeBanner notice={props.profileNotice!} />
        </If>
        <If when={(props.profileError ?? "") !== ""}>
          <Text style={{ color: c().dangerText, fontSize: 11.5 }}>{props.profileError}</Text>
        </If>
      </View>

      {/* 每日 Reflect 卡片 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-col" style={{ gap: 2, flex: 1 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              每日记忆总结（Reflect）
            </Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              每晚 21:00 后自动从当天对话与笔记中提炼长期事实（最多 5 条，自动过滤密钥与密码）。你也可以现在手动运行。
            </Text>
          </View>
        </View>

        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="立即总结今天"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(false)}
            class="flex-row items-center justify-center"
            style={{ ...buttonStyle(narrow(), true), opacity: props.reflectBusy ? 0.5 : 1 }}
          >
            <Icon name="spark" size={13} color={c().accentContrast} />
            <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
              {props.reflectBusy ? "总结中…" : "立即总结今天"}
            </Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="强制重跑今日总结"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(true)}
            class="flex-row items-center justify-center"
            style={{ ...buttonStyle(narrow()), opacity: props.reflectBusy ? 0.5 : 1 }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>强制重跑</Text>
          </View>
        </View>

        <If when={props.reflectError !== null && props.reflectError !== undefined}>
          <NoticeBanner notice={{ ok: false, text: `总结失败：${props.reflectError ?? ""}` }} />
        </If>

        <If when={reflectSummary() !== null}>
          <NoticeBanner
            notice={{
              ok: !(props.reflectResult?.already_ran_today === true),
              text: reflectSummary() ?? "",
            }}
          />
        </If>
      </View>

    </View>
  );
}
