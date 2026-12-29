// 「工具放行」分段：已放行工具列表与服务端已注册工具一览。

import { Text, View } from "nsh";
import type { StandingApprovalsResponse } from "../../host/http";
import { palette } from "../../theme";
import { AppleButton, AppleNoticeBanner, IosBadge } from "../../ui/controls";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { AiSettingsNotice } from "./types";
import { formatDate, riskBadge } from "./shared";

export function ApprovalsTab(props: {
  readonly view?: StandingApprovalsResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onRevoke: (toolName: string) => void;
  readonly onRefresh: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const standing = () => props.view?.standing ?? [];
  const tools = () => props.view?.tools ?? [];

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <If when={props.error}>
        <AppleNoticeBanner
          tone="danger"
          text={`读取自动放行列表失败：${props.error ?? ""}`}
          narrow={narrow()}
          action={
            <AppleButton
              label="重试"
              narrow={narrow()}
              size="small"
              onPress={props.onRefresh}
            />
          }
        />
      </If>

      <If when={props.notice !== null && props.notice !== undefined}>
        <AppleNoticeBanner
          tone={props.notice!.ok ? "success" : "danger"}
          text={props.notice!.text}
          narrow={narrow()}
        />
      </If>

      {/* 已放行工具列表 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-col" style={{ gap: 3 }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已设「以后都不用问」的工具（${standing().length}）`}
          </Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            这些工具在你的账号下会自动执行（不区分参数，跨会话、跨重启生效）。点击「撤销」后，下次调用会重新弹窗向你确认。
          </Text>
        </View>

        <If
          when={standing().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 4, paddingBottom: 4 }}>
              目前没有任何工具被设为自动放行。每次 AI 需要写入或修改你的数据时，都会先弹窗征求同意。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {standing().map((item) => {
              const badge = riskBadge(item.risk);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 8,
                    paddingBottom: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                        {item.title}
                      </Text>
                      <IosBadge
                        label={badge.label}
                        tone={badge.tone}
                        variant="soft"
                        size="micro"
                      />
                    </View>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {`${item.tool}${item.created_at_ms > 0 ? ` · 放行于 ${formatDate(item.created_at_ms)}` : ""}`}
                    </Text>
                  </View>
                  <AppleButton
                    label="撤销放行"
                    accessibilityLabel={`撤销 ${item.tool} 自动放行`}
                    narrow={narrow()}
                    size="small"
                    tone="danger"
                    disabled={props.busy}
                    onPress={() => props.onRevoke(item.tool)}
                  />
                </View>
              );
            })}
          </View>
        </If>
      </View>

      {/* 服务端已注册工具一览 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
          {`AI 可用工具清单（${tools().length}）`}
        </Text>
        <If
          when={tools().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12 }}>
              暂未获取到服务端已注册的工具清单。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {tools().map((tool) => {
              const badge = riskBadge(tool.risk);
              const isStanding = standing().some((s) => s.tool === tool.name);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>{tool.summary}</Text>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {tool.name}
                    </Text>
                  </View>
                  <View class="flex-row items-center" style={{ gap: 6 }}>
                    <If when={isStanding}>
                      <IosBadge
                        label="已自动放行"
                        tone="accent"
                        variant="soft"
                        size="micro"
                      />
                    </If>
                    <IosBadge
                      label={badge.label}
                      tone={badge.tone}
                      variant="soft"
                      size="micro"
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </If>
      </View>
    </View>
  );
}
