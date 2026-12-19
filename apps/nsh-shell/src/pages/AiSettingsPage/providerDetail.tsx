// 「模型与服务商」分段：页首摘要、当前生效模型、渠道清单，以及新建 / 编辑 / 详情子视图。
//
// 从 `AiSettingsPage.tsx`（2244 行）按顶层声明机械切出，约 940 行。
// 内部按 `subview()` 分成「列表」与「表单 / 详情」两条路径；这两条路径的字面边界
// 与 JSX 闭合交错（`<If>` 与 `<View>` 互相包夹），自动切分会让标签配错位，
// 所以暂不拆——**拆之前必须手工确认每个 `<If>` 的闭合行**。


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
import type { Signal } from "nsh";
import { buttonStyle, groupStyle } from "./shared";

/**
 * 「模型与服务商」的详情路径（`subview() !== "list" && detailOpen()`）。
 *
 * 从 `providers.tsx` 拆出。只读当前渠道与它的模型清单，写入口是
 * `onSelectModel` / `onTestProvider` / `onDeleteSelected`。
 *
 * 边界取自 `<If when={detailOpen()}>` 的第 318 行与其闭合的第 561 行。
 */
export interface ProviderDetailViewProps {
  readonly narrow: () => boolean;
  readonly view: () => ProvidersResponse | undefined;
  readonly busy: boolean;
  readonly detailOpen: () => boolean;
  readonly selectedProvider: () => ProviderView | undefined;
  readonly selectedModels: () => readonly ProviderView["models"][number][];
  readonly onSelectModel: (modelId: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onOpenEditForm: (provider: ProviderView) => void;
  readonly confirmDelete: Signal<boolean>;
  readonly onDeleteSelected: () => void;
}

export function ProviderDetailView(props: ProviderDetailViewProps) {
  const c = () => palette();
  const { narrow, view, detailOpen, selectedProvider, selectedModels, confirmDelete, onSelectModel, onTestProvider, onOpenEditForm, onDeleteSelected } = props;
  return (
            <If when={detailOpen()}>
              {/* 计数与协议：先回答"这个渠道接了多少模型、什么协议" */}
              <View class="flex-row" style={{ gap: 28, paddingLeft: 4, paddingTop: 2 }}>
                <View class="flex-col" style={{ gap: 1 }}>
                  <Text style={{ color: c().label1, fontSize: 24, fontWeight: 700 }}>
                    {String(selectedModels().length)}
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 11 }}>模型</Text>
                </View>
                <View class="flex-col" style={{ gap: 1 }}>
                  <Text style={{ color: c().label1, fontSize: 24, fontWeight: 700 }}>
                    OpenAI
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 11 }}>协议</Text>
                </View>
              </View>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                连接
              </Text>
              <View style={{ ...groupStyle(narrow()) }}>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) onOpenEditForm(provider);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Icon name="link" size={17} color={c().label2} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>Base URL</Text>
                    <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                      {selectedProvider()?.base_url ?? ""}
                    </Text>
                  </View>
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) onOpenEditForm(provider);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Icon name="lock" size={17} color={c().label2} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>API Key</Text>
                    <Text class="truncate" style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                      {selectedProvider()?.has_key
                        ? selectedProvider()?.api_key ?? ""
                        : "未填写 API Key"}
                    </Text>
                  </View>
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  disabled={props.busy}
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) props.onTestProvider(provider.id);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                    opacity: props.busy ? 0.5 : 1,
                  }}
                >
                  <Icon name="activity" size={17} color={c().label2} />
                  <Text style={{ color: c().label1, fontSize: 13 }}>
                    {props.busy ? "测试中…" : "测试连接"}
                  </Text>
                </View>
              </View>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                {`模型 · ${selectedModels().length}`}
              </Text>
              <View style={{ ...groupStyle(narrow()) }}>
                <If
                  when={selectedModels().length > 0}
                  else={
                    <Text
                      style={{
                        color: c().label3,
                        fontSize: 12,
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 12,
                        paddingBottom: 12,
                      }}
                    >
                      还没有声明模型。点右上角编辑，填入模型列表。
                    </Text>
                  }
                >
                  {selectedModels().map((model) => {
                    const selected = () =>
                      view()?.active?.provider === selectedProvider()?.id &&
                      view()?.active?.model === model.id;
                    return (
                      <View hitSlop={7} focusVisibleStyle={focusRing()}
                        role="button"
                        disabled={props.busy}
                        onPress={() => props.onSelectModel(model.id)}
                        class="flex-row items-center"
                        style={{
                          gap: 10,
                          minHeight: narrow() ? 58 : 46,
                          paddingLeft: 14,
                          paddingRight: 14,
                          paddingTop: 8,
                          paddingBottom: 8,
                          opacity: props.busy ? 0.6 : 1,
                        }}
                        hoverStyle={{ backgroundColor: c().fill2 }}
                      >
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 15,
                            flexShrink: 0,
                            backgroundColor: selected() ? c().accentSoft : c().fill3,
                          }}
                        >
                          <Icon
                            name="spark"
                            size={15}
                            color={selected() ? c().accent : c().label2}
                          />
                        </View>
                        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text
                            class="truncate"
                            style={{
                              color: selected() ? c().accentText : c().label1,
                              fontSize: 13.5,
                              fontWeight: 600,
                            }}
                          >
                            {model.display_name || model.id}
                          </Text>
                          <Text
                            class="line-clamp-2"
                            style={{ color: c().label2, fontSize: 11 }}
                          >
                            {modelMeta(model)}
                          </Text>
                        </View>
                        <If when={selected()}>
                          <View
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 1,
                              paddingBottom: 1,
                              borderRadius: 999,
                              backgroundColor: c().accentSoft,
                              flexShrink: 0,
                            }}
                          >
                            <Text style={{ color: c().accentText, fontSize: 9.5 }}>使用中</Text>
                          </View>
                        </If>
                        <Icon name="chevR" size={14} color={c().label3} />
                      </View>
                    );
                  })}
                </If>
              </View>

              <View class="flex-col" style={{ gap: 6, paddingTop: 2 }}>
                <If
                  when={confirmDelete()}
                  else={
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={() => confirmDelete.set(true)}
                      class="items-center justify-center"
                      style={{
                        height: narrow() ? 44 : 36,
                        borderRadius: 12,
                        backgroundColor: c().dangerSoft,
                      }}
                    >
                      <Text style={{ color: c().dangerText, fontSize: 13, fontWeight: 600 }}>
                        删除服务商
                      </Text>
                    </View>
                  }
                >
                  <Text style={{ color: c().label2, fontSize: 11.5 }}>
                    {`删除后这个渠道的密钥与模型清单会从配置里移除，不能撤销。`}
                  </Text>
                  <View class="flex-row" style={{ gap: 8 }}>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={onDeleteSelected}
                      class="items-center justify-center"
                      style={{
                        flexGrow: 1,
                        height: narrow() ? 42 : 36,
                        borderRadius: 12,
                        backgroundColor: c().danger,
                      }}
                    >
                      <Text style={{ color: c().dangerContrast, fontSize: 13, fontWeight: 600 }}>
                        确认删除
                      </Text>
                    </View>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={() => confirmDelete.set(false)}
                      class="items-center justify-center"
                      style={{ ...buttonStyle(narrow()), flexGrow: 1, height: narrow() ? 42 : 36 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 13 }}>取消</Text>
                    </View>
                  </View>
                </If>
              </View>
            </If>
  );
}
