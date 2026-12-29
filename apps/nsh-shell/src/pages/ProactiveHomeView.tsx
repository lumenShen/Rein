// 主动服务首页视图（1:1 复刻 AI-Bulter `features/home/proactive_home_view.tsx`）。
//
// - 内容区顶部下拉越界 → 进入「全部历史」负一层，armed 切顶栏「松手查看历史会话」；
// - 三态居中排版：welcome「让我们先聊聊，我来接手你的安排。」/ idle 三行 IdleHintPhrase /
//   matched「我帮你整理好了这些事情：」+ 日程小组件卡网格；
// - 底部让位 `84px + 16px = 100px` 常驻输入区。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { ElasticScrollView, type LayerCommitDetail } from "../components/ElasticScrollView";
import { IdleHintPhrase } from "../components/home/IdleHintPhrase";
import { Icon } from "../components/Icon";
import { focusRing, palette } from "../theme";
import type { LayerPullStage } from "../lib/overscroll";

export const WELCOME_TEXT = "让我们先聊聊，我来接手你的安排。";
export const MATCHED_TITLE = "我帮你整理好了这些事情：";

export interface HomeAgendaItemLike {
  readonly id: string;
  readonly title: string;
  readonly start: number; // 分钟
  readonly end: number;
  readonly status?: string;
  readonly done?: number;
  readonly need?: number;
}

export interface ProactiveHomeViewProps {
  readonly narrow: boolean;
  readonly homeState?: "welcome" | "idle" | "matched";
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly agendaItems?: readonly HomeAgendaItemLike[];
  readonly onPullTopCommit: (detail: LayerCommitDetail) => void;
  readonly onPullStageChange?: (stage: LayerPullStage) => void;
  readonly onTopPullStart?: () => void;
  readonly onRetry?: () => void;
  readonly onOpenItem?: (id: string) => void;
  readonly onChatAboutItem?: (title: string) => void;
}

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function ProactiveHomeView(props: ProactiveHomeViewProps): JSX.Element {
  const c = () => palette();
  const state = () => props.homeState ?? "idle";
  const narrow = () => props.narrow;

  const centeredTextStyle = () => ({
    maxWidth: 560,
    textAlign: "center" as const,
    fontSize: narrow() ? 24 : 32,
    fontWeight: "500" as const,
    lineHeight: narrow() ? 30 : 40,
    letterSpacing: narrow() ? -0.72 : -0.96,
    color: c().label1,
  });

  const idleText = () => (
    <View class="flex-col items-center" style={{ gap: 0 }}>
      <Text style={centeredTextStyle()}>今天暂时闲下来了呢</Text>
      <Text style={centeredTextStyle()}>或者</Text>
      <View class="flex-row items-center justify-center" style={{ flexWrap: "nowrap" }}>
        <IdleHintPhrase fontSize={narrow() ? 24 : 32} color={c().label1} />
        <Text style={centeredTextStyle()}>，我帮你排上</Text>
      </View>
    </View>
  );

  return (
    <ElasticScrollView
      testID="proactive-home-scroll"
      style={{ flex: 1, minHeight: 0 }}
      contentStyle={{ flexGrow: 1 }}
      onPullTopCommitDetail={props.onPullTopCommit}
      onTopPullStart={props.onTopPullStart}
      onPullStageChange={(stage) => props.onPullStageChange?.(stage)}
    >
      <View
        class="flex-col"
        style={{
          flex: 1,
          minHeight: "100%",
          paddingBottom: 100,
          paddingTop: 16,
        }}
      >
        <If
          when={props.loading === true}
          else={
            <If
              when={props.error}
              else={
                <If
                  when={state() === "welcome"}
                  else={
                    <If
                      when={state() === "idle" || (state() === "matched" && (props.agendaItems?.length ?? 0) === 0)}
                      else={
                        <View class="flex-col" style={{ width: "100%", paddingTop: 28 }}>
                          <View
                            style={{
                              width: "100%",
                              maxWidth: 780,
                              paddingLeft: narrow() ? 12 : 24,
                              paddingRight: narrow() ? 12 : 24,
                              marginBottom: narrow() ? 12 : 16,
                            }}
                          >
                            <Text
                              style={{
                                color: c().label1,
                                fontSize: 17,
                                fontWeight: "600",
                                lineHeight: 24,
                                letterSpacing: -0.25,
                              }}
                            >
                              {MATCHED_TITLE}
                            </Text>
                          </View>
                          <View
                            class="flex-row flex-wrap"
                            style={{
                              width: "100%",
                              maxWidth: 780,
                              alignSelf: "center",
                              paddingLeft: narrow() ? 12 : 24,
                              paddingRight: narrow() ? 12 : 24,
                              gap: 10,
                            }}
                          >
                            <Each of={props.agendaItems ?? []} key={(item) => item.id}>
                              {(item) => (
                                <View
                                  style={{
                                    width: narrow() ? "100%" : "48.8%",
                                    minWidth: narrow() ? undefined : 300,
                                  }}
                                >
                                  <View
                                    testID={`home-widget-${item().id}`}
                                    class="flex-col"
                                    onPress={() => props.onOpenItem?.(item().id)}
                                    style={{
                                      padding: 16,
                                      borderRadius: 20,
                                      backgroundColor: c().sheetBg,
                                      boxShadow: c().hairlineShadow,
                                      gap: 10,
                                    }}
                                  >
                                    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                                      <View
                                        class="items-center justify-center"
                                        style={{ width: 28, height: 28, borderRadius: 9, backgroundColor: c().accentSoft }}
                                      >
                                        <Icon name="calendar" size={15} color={c().accent} />
                                      </View>
                                      <Text style={{ color: c().label3, fontSize: 12 }}>
                                        {`${formatMinutes(item().start)} – ${formatMinutes(item().end)}`}
                                      </Text>
                                    </View>
                                    <Text
                                      style={{ color: c().label1, fontSize: 15, fontWeight: "600", lineHeight: 21 }}
                                      class="truncate"
                                    >
                                      {item().title}
                                    </Text>
                                    <View class="flex-row items-center" style={{ gap: 8 }}>
                                      <View
                                        role="button"
                                        accessibilityLabel={`聊聊「${item().title}」`}
                                        onPress={() => props.onChatAboutItem?.(item().title)}
                                        style={{
                                          height: 30,
                                          paddingLeft: 12,
                                          paddingRight: 12,
                                          borderRadius: 15,
                                          backgroundColor: c().fill2,
                                          justifyContent: "center",
                                        }}
                                        focusVisibleStyle={focusRing()}
                                      >
                                        <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>让 AI 帮我安排</Text>
                                      </View>
                                    </View>
                                  </View>
                                </View>
                              )}
                            </Each>
                          </View>
                        </View>
                      }
                    >
                      <View class="flex-1 items-center justify-center px-3" style={{ paddingLeft: 12, paddingRight: 12, minHeight: 320 }}>
                        {idleText()}
                      </View>
                    </If>
                  }
                >
                  <View class="flex-1 items-center justify-center" style={{ paddingLeft: 12, paddingRight: 12, minHeight: 320 }}>
                    <Text style={centeredTextStyle()}>{WELCOME_TEXT}</Text>
                  </View>
                </If>
              }
            >
              <View class="flex-1 items-center justify-center flex-col" style={{ gap: 10, padding: 16, minHeight: 320 }}>
                <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>加载主动服务失败</Text>
                <Text style={{ color: c().label3, fontSize: 13 }}>{props.error ?? "请稍后重试。"}</Text>
                <If when={props.onRetry}>
                  <View
                    role="button" focusVisibleStyle={focusRing()}
                    onPress={props.onRetry}
                    style={{ paddingLeft: 16, paddingRight: 16, height: 34, borderRadius: 17, backgroundColor: c().fill2, justifyContent: "center" }}
                  >
                    <Text style={{ color: c().label1, fontSize: 13 }}>重试</Text>
                  </View>
                </If>
              </View>
            </If>
          }
        >
          <View class="flex-1 items-center justify-center" style={{ minHeight: 320 }}>
            <Text style={{ color: c().label3, fontSize: 13 }}>正在准备主动服务…</Text>
          </View>
        </If>
      </View>
    </ElasticScrollView>
  );
}
