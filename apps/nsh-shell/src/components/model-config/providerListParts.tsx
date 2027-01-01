// 「管理服务商」列表页的卡片部件：
// - ProviderCard：对齐 AI-Bulter `ModelProvidersPage.renderProviderCard`（品牌角标 / 名称 /
//   默认徽章 / 模型数量 / 检测状态 / 更多菜单：编辑、测试连通性、设为默认、删除）；
// - LocalEmbeddingSourceCard：本地向量引擎入口（状态徽章 / 更多菜单 / 管理模型）。

import { Text, View, effect, signal, windowSize } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { Icon } from "../Icon";
import { ProviderBrandIcon } from "../ModelBrandIcon";
import { AppleButton, IosBadge } from "../../ui/controls";
import { focusRing, palette } from "../../theme";
import { cardStyle } from "../../ui/surfaces";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import { resolveMenuAnchor } from "../../lib/menuAnchor";
import { IosMenu } from "../../ui/ios27";
import { allowsKeylessBaseUrl } from "../../lib/aiModel.ts";
import type { MemoryEmbeddingStatusView, ProviderView } from "../../host/http";
import { describeLocalEmbeddingBadge } from "../../lib/embeddingStatus.ts";

// modularity-allow: 与 ui/format.ts 的通用 clamp 语义不同（这里只用于菜单估算宽度）。
function menuWidthFor(narrow: boolean): number {
  return Math.min(narrow ? 250 : 244, Math.max(180, windowSize().width - 16));
}

function useAnchoredMenu(open: () => boolean, estimatedHeight: number, align: "start" | "end") {
  const anchor = signal<ReturnType<typeof resolveMenuAnchor> | null>(null);
  let triggerRef: ViewRef | undefined;
  effect(() => {
    if (!open()) return;
    anchor.set(null);
    const target = triggerRef;
    if (target === undefined) return;
    void measureMotionRect(target).then((rect) => {
      if (rect === null || !open()) return;
      const size = windowSize();
      anchor.set(
        resolveMenuAnchor(rect, {
          viewportWidth: size.width,
          viewportHeight: size.height,
          menuWidth: menuWidthFor(false),
          estimatedHeight,
          align,
        }),
      );
    });
  });
  return {
    anchor,
    setTrigger: (node: ViewRef | null) => {
      triggerRef = node ?? undefined;
    },
  };
}

export interface ProviderCardProps {
  readonly provider: ProviderView;
  readonly narrow: boolean;
  readonly active: boolean;
  readonly testing: boolean;
  readonly testResult?: { readonly ok: boolean; readonly message: string } | null;
  readonly onOpenDetail: (provider: ProviderView) => void;
  readonly onEdit: (provider: ProviderView) => void;
  readonly onTest: (provider: ProviderView) => void;
  readonly onSetDefault: (provider: ProviderView) => void;
  readonly onDelete: (provider: ProviderView) => void;
}

export function ProviderCard(props: ProviderCardProps): JSX.Element {
  const c = () => palette();
  const provider = () => props.provider;
  const menuOpen = signal(false);
  const menu = useAnchoredMenu(menuOpen, 190, "end");

  const missingKey = () =>
    provider().has_key !== true &&
    provider().is_local !== true &&
    !allowsKeylessBaseUrl(provider().base_url);

  const status = (): { readonly text: string; readonly color: string } => {
    if (props.testing) return { text: "检测中…", color: c().label2 };
    if (missingKey()) return { text: "不可连通", color: c().dangerText };
    if (props.testResult) {
      return props.testResult.ok
        ? { text: "可连通", color: c().successText }
        : { text: "不可连通", color: c().dangerText };
    }
    return { text: "未检测", color: c().label2 };
  };

  const close = () => menuOpen.set(false);

  return (
    <>
      <View
        testID={`provider-card-${provider().id}`}
        class="flex-row items-center"
        style={{ ...cardStyle(props.narrow), padding: 0, gap: 0, overflow: "hidden" }}
      >
        <View
          role="button"
          accessibilityLabel={`服务商 ${provider().name || provider().id}`}
          focusVisibleStyle={focusRing()}
          onPress={() => props.onOpenDetail(provider())}
          class="flex-row items-center"
          style={{
            flex: 1,
            minWidth: 0,
            gap: 12,
            paddingLeft: 14,
            paddingRight: 4,
            paddingTop: 12,
            paddingBottom: 12,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
          activeStyle={{ transform: [{ scale: 0.99 }] }}
        >
          <ProviderBrandIcon
            name={provider().name}
            id={provider().id}
            baseUrl={provider().base_url}
            size={24}
          />
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
              <Text
                class="truncate"
                style={{ color: c().label1, fontSize: 15, fontWeight: "600", minWidth: 0 }}
              >
                {provider().name || provider().id}
              </Text>
              <If when={props.active}>
                <IosBadge label="默认" tone="accent" variant="soft" size="micro" />
              </If>
            </View>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <Text style={{ color: c().label2, fontSize: 12 }}>
                {`${provider().models.length} 个模型`}
              </Text>
              <Text style={{ color: status().color, fontSize: 12, fontWeight: "600" }}>
                {status().text}
              </Text>
            </View>
          </View>
        </View>

        <View
          ref={(node: ViewRef | null) => menu.setTrigger(node)}
          style={{ flexShrink: 0, paddingRight: 6 }}
        >
          <AppleButton
            icon="more"
            accessibilityLabel={`${provider().name || provider().id} 更多操作`}
            narrow={props.narrow}
            size="small"
            tone="borderless"
            onPress={() => menuOpen.set(!menuOpen())}
          />
        </View>
      </View>

      <IosMenu
        testID={`provider-menu-${provider().id}`}
        fixed
        open={menuOpen() && menu.anchor() !== null}
        density={props.narrow ? "phone" : "desktop"}
        width={menuWidthFor(props.narrow)}
        anchorStyle={menu.anchor() ?? undefined}
        accessibilityLabel={`${provider().name || provider().id} 操作菜单`}
        onClose={close}
        sections={[
          {
            items: [
              {
                id: "edit",
                label: "编辑",
                icon: "edit",
                onPress: () => {
                  close();
                  props.onEdit(provider());
                },
              },
              {
                id: "test",
                label: "测试连通性",
                icon: "plug",
                disabled: props.testing,
                onPress: () => {
                  close();
                  props.onTest(provider());
                },
              },
              ...(props.active
                ? []
                : [
                    {
                      id: "default",
                      label: "设为默认",
                      icon: "check" as const,
                      onPress: () => {
                        close();
                        props.onSetDefault(provider());
                      },
                    },
                  ]),
              {
                id: "delete",
                label: "删除",
                icon: "trash" as const,
                role: "destructive" as const,
                onPress: () => {
                  close();
                  props.onDelete(provider());
                },
              },
            ],
          },
        ]}
      />
    </>
  );
}

export interface LocalEmbeddingSourceCardProps {
  readonly narrow: boolean;
  readonly status?: MemoryEmbeddingStatusView;
  readonly busy: boolean;
  readonly onOpenSheet: () => void;
  readonly onLoadLocal: () => void;
}

export function LocalEmbeddingSourceCard(props: LocalEmbeddingSourceCardProps): JSX.Element {
  const c = () => palette();
  const badge = () => describeLocalEmbeddingBadge(props.status);
  const statusColor = () => {
    const tone = badge().tone;
    if (tone === "success" || tone === "accent") return c().accentText;
    if (tone === "danger") return c().dangerText;
    return c().label2;
  };
  const menuOpen = signal(false);
  const menu = useAnchoredMenu(menuOpen, 150, "end");

  return (
    <>
      <View
        class="flex-row items-center"
        style={{ ...cardStyle(props.narrow), padding: 0, gap: 0, overflow: "hidden" }}
      >
        <View
          role="button"
          accessibilityLabel="本地向量引擎"
          focusVisibleStyle={focusRing()}
          onPress={props.onOpenSheet}
          class="flex-row items-center"
          style={{
            flex: 1,
            minWidth: 0,
            gap: 12,
            paddingLeft: 14,
            paddingRight: 4,
            paddingTop: 12,
            paddingBottom: 12,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
          activeStyle={{ transform: [{ scale: 0.99 }] }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 26,
              height: 26,
              borderRadius: 7,
              backgroundColor: c().accentSoft,
              flexShrink: 0,
            }}
          >
            <Icon name="brain" size={15} color={c().accent} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
              <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
                本地向量引擎
              </Text>
              <IosBadge label="词嵌入" tone="neutral" variant="soft" size="micro" />
              <If when={props.status?.source === "local"}>
                <IosBadge label="当前使用" tone="accent" variant="soft" size="micro" />
              </If>
            </View>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <Text style={{ color: c().label2, fontSize: 12 }}>1 个模型</Text>
              <Text style={{ color: statusColor(), fontSize: 12, fontWeight: "600" }}>
                {badge().label}
              </Text>
            </View>
          </View>
        </View>
        <View
          ref={(node: ViewRef | null) => menu.setTrigger(node)}
          style={{ flexShrink: 0, paddingRight: 6 }}
        >
          <AppleButton
            icon="more"
            accessibilityLabel="本地向量引擎 更多操作"
            narrow={props.narrow}
            size="small"
            tone="borderless"
            onPress={() => menuOpen.set(!menuOpen())}
          />
        </View>
      </View>

      <IosMenu
        testID="local-embedding-menu"
        fixed
        open={menuOpen() && menu.anchor() !== null}
        density={props.narrow ? "phone" : "desktop"}
        width={menuWidthFor(props.narrow)}
        anchorStyle={menu.anchor() ?? undefined}
        accessibilityLabel="本地向量引擎操作菜单"
        onClose={() => menuOpen.set(false)}
        sections={[
          {
            items: [
              {
                id: "manage",
                label: "管理模型",
                icon: "sliders",
                onPress: () => {
                  menuOpen.set(false);
                  props.onOpenSheet();
                },
              },
              {
                id: "load",
                label: props.status?.local_state === "ready" ? "重新加载" : "下载并加载",
                icon: "download",
                disabled: props.busy || props.status?.local_state === "loading",
                onPress: () => {
                  menuOpen.set(false);
                  props.onLoadLocal();
                },
              },
              {
                id: "import-zip",
                label: "从 zip 导入",
                icon: "file",
                onPress: () => {
                  menuOpen.set(false);
                  props.onOpenSheet();
                },
              },
              {
                id: "import-folder",
                label: "从文件夹导入",
                icon: "folder",
                onPress: () => {
                  menuOpen.set(false);
                  props.onOpenSheet();
                },
              },
            ],
          },
        ]}
      />
    </>
  );
}
