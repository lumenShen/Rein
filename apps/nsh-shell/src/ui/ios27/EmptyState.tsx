// Apple iOS 27 UI Kit · Empty States（1:1 对照 `Empty States` 6 个 Symbol）。
// 3 种形态：`largeSymbol`（40pt 大图标）、`symbolInCircle`（50×50 浅染圆底 + 21pt 图标）、
// `titleOnly`（纯标题 + 副标题）；支持页级（22pt Bold）与卡内紧凑（15pt Semibold）两档密度与主动作按钮。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { palette, withAlpha } from "../../theme";
import { createRevealMotion } from "../../lib/componentMotionRuntime";
import { IosButton } from "./Button";

export interface Ios27EmptyStateProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: IconName;
  readonly iconColor?: string;
  readonly variant?: "largeSymbol" | "symbolInCircle" | "titleOnly";
  /** `page` 整页空态（Sketch 22pt Bold）；`inline` 列表/卡片内嵌空态。 */
  readonly density?: "page" | "inline";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosEmptyState(props: Ios27EmptyStateProps): JSX.Element {
  const c = () => palette();
  const variant = () =>
    props.variant ?? (props.icon !== undefined ? "symbolInCircle" : "titleOnly");
  const isPage = () => (props.density ?? "inline") === "page";
  const accent = () => props.iconColor ?? c().accent;
  const reveal = createRevealMotion({ preset: "subtle" });

  return (
    <View
      testID={props.testID ?? "ios27-empty-state"}
      class="flex-col items-center justify-center"
      style={{
        paddingLeft: isPage() ? 32 : 16,
        paddingRight: isPage() ? 32 : 16,
        paddingTop: isPage() ? 48 : 24,
        paddingBottom: isPage() ? 48 : 24,
        gap: isPage() ? 14 : 8,
        ...reveal.style(),
        ...props.style,
      }}
    >
      <If when={variant() === "largeSymbol" && props.icon !== undefined}>
        <Icon name={props.icon!} size={isPage() ? 40 : 28} color={accent()} />
      </If>

      <If when={variant() === "symbolInCircle" && props.icon !== undefined}>
        <View
          class="items-center justify-center"
          style={{
            width: isPage() ? 50 : 40,
            height: isPage() ? 50 : 40,
            borderRadius: isPage() ? 25 : 20,
            backgroundColor: withAlpha(accent(), 0.15),
          }}
        >
          <Icon name={props.icon!} size={isPage() ? 22 : 18} color={accent()} />
        </View>
      </If>

      <View class="flex-col items-center" style={{ gap: isPage() ? 6 : 4, maxWidth: 338 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: isPage() ? 22 : 15,
            lineHeight: isPage() ? 26 : 20,
            fontWeight: isPage() ? "700" : "600",
            textAlign: "center",
          }}
        >
          {props.title}
        </Text>
        <If when={(props.subtitle ?? "").length > 0}>
          <Text
            style={{
              color: c().label2,
              fontSize: isPage() ? 17 : 13,
              lineHeight: isPage() ? 24 : 19,
              fontWeight: isPage() ? "500" : "400",
              textAlign: "center",
            }}
          >
            {props.subtitle ?? ""}
          </Text>
        </If>
      </View>

      <If when={props.actionLabel !== undefined && props.onAction !== undefined}>
        <View style={{ marginTop: isPage() ? 8 : 4 }}>
          <IosButton
            variant={isPage() ? "glassProminent" : "bordered"}
            size={isPage() ? "large" : "medium"}
            label={props.actionLabel}
            onPress={props.onAction}
          />
        </View>
      </If>
    </View>
  );
}
