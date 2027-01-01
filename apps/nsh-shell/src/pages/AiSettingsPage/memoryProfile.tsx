// 「记忆与总结」的上半部分：用户画像（每次聊天完整注入）+ 每日 Reflect 卡片。

import { Text, View, signal } from "nsh";
import type { ProfileResponse, ReflectResponse } from "../../host/http";
import { palette } from "../../theme";
import { AppleButton, AppleNoticeBanner, AppleTextField } from "../../ui/controls";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";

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
              每次聊天都会把这份画像完整加入模型上下文；下方长期记忆采用「对话前选择性预注入 + 对话中 search_memory 按需检索」两阶段召回。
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
              <AppleButton
                label="编辑画像"
                icon="edit"
                accessibilityLabel="编辑用户画像"
                narrow={narrow()}
                tone="primary"
                size="small"
                onPress={beginProfileEdit}
              />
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
            <AppleTextField
              multiline
              variant="filled"
              narrow={narrow()}
              value={profileDraft()}
              placeholder="例如：称呼李雷，后端工程师；喜欢早上专注；不吃香菜。"
              accessibilityLabel="用户画像内容"
              inputStyle={{ minHeight: 132, paddingTop: 10, paddingBottom: 10 }}
              onChange={(value) => profileDraft.set(value)}
            />
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <AppleButton
                label={props.profileBusy ? "保存中…" : "保存画像"}
                accessibilityLabel="保存用户画像"
                narrow={narrow()}
                tone="primary"
                size="small"
                disabled={props.profileBusy}
                onPress={() => void saveProfileEdit()}
              />
              <AppleButton
                label="取消"
                accessibilityLabel="取消编辑用户画像"
                narrow={narrow()}
                size="small"
                onPress={() => editingProfile.set(false)}
              />
            </View>
          </View>
        </If>

        <If when={props.profileNotice !== null && props.profileNotice !== undefined}>
          <AppleNoticeBanner
            tone={props.profileNotice!.ok ? "success" : "danger"}
            text={props.profileNotice!.text}
            narrow={narrow()}
          />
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
          <AppleButton
            label={props.reflectBusy ? "总结中…" : "立即总结今天"}
            icon="spark"
            accessibilityLabel="立即总结今天"
            narrow={narrow()}
            tone="primary"
            size="small"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(false)}
          />
          <AppleButton
            label="强制重跑"
            accessibilityLabel="强制重跑今日总结"
            narrow={narrow()}
            size="small"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(true)}
          />
        </View>

        <If when={props.reflectError !== null && props.reflectError !== undefined}>
          <AppleNoticeBanner
            tone="danger"
            text={`总结失败：${props.reflectError ?? ""}`}
            narrow={narrow()}
          />
        </If>

        <If when={reflectSummary() !== null}>
          <AppleNoticeBanner
            tone={props.reflectResult?.already_ran_today === true ? "warning" : "success"}
            text={reflectSummary() ?? ""}
            narrow={narrow()}
          />
        </If>
      </View>
    </View>
  );
}
