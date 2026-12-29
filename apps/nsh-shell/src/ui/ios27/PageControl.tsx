// Apple iOS 27 UI Kit · Page Control（1:1 对照 `Page Controls` 44 个 Symbol）。
// 44pt 高度容器 + 可选 24pt 胶囊背景（r=12，paddingX 12），8pt 标准圆点（10pt 槽），
// 页数 ≥ 8 时精确呈现 iOS 渐进缩放边缘点（8pt → 6pt → 4pt）。

import { View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27 } from "./theme";

export interface PageControlDotSpec {
  readonly index: number;
  readonly selected: boolean;
  /** 8 / 6 / 4 pt（Sketch `Dots` 三个规格）。 */
  readonly diameter: 8 | 6 | 4;
}

/**
 * 纯函数计算当前可见圆点列表与渐进缩放尺寸（与 Sketch 2..7 Dots & 8+ Dots 对齐）。
 * - count <= 7: 全部 8pt；
 * - count >= 8: 最多显示 9 颗窗口，边缘两档缩到 6pt / 4pt。
 */
export function computePageControlDots(
  count: number,
  currentIndex: number,
): readonly PageControlDotSpec[] {
  const total = Math.max(0, Math.floor(count));
  if (total === 0) return [];
  const active = Math.max(0, Math.min(total - 1, Math.floor(currentIndex)));

  if (total <= 7) {
    const out: PageControlDotSpec[] = [];
    for (let i = 0; i < total; i++) {
      out.push({ index: i, selected: i === active, diameter: 8 });
    }
    return out;
  }

  const maxVisible = 9;
  const half = Math.floor(maxVisible / 2);
  let start = Math.max(0, active - half);
  let end = start + maxVisible - 1;
  if (end >= total) {
    end = total - 1;
    start = Math.max(0, end - maxVisible + 1);
  }

  const out: PageControlDotSpec[] = [];
  for (let i = start; i <= end; i++) {
    const distStart = i - start;
    const distEnd = end - i;
    let diameter: 8 | 6 | 4 = 8;
    if (start > 0 && distStart === 0) diameter = 4;
    else if (start > 0 && distStart === 1) diameter = 6;
    else if (end < total - 1 && distEnd === 0) diameter = 4;
    else if (end < total - 1 && distEnd === 1) diameter = 6;
    out.push({ index: i, selected: i === active, diameter });
  }
  return out;
}

export interface Ios27PageControlProps {
  readonly count: number;
  readonly currentIndex: number;
  readonly onChange?: (index: number) => void;
  /** 是否显示 24pt 胶囊背景（Sketch `Background` vs `No Background`）。 */
  readonly background?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosPageControl(props: Ios27PageControlProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const dots = () => computePageControlDots(props.count, props.currentIndex);

  const dotsRow = (
    <View class="flex-row items-center justify-center" style={{ gap: 8 }}>
      <Each of={dots()}>
        {(dot) => (
          <View
            role={props.onChange ? "button" : undefined}
            hitSlop={props.onChange ? 12 : undefined}
            accessibilityLabel={props.onChange ? `第 ${dot().index + 1} 页` : undefined}
            accessibilityState={props.onChange ? { selected: dot().selected } : undefined}
            focusVisibleStyle={props.onChange ? focusRing() : undefined}
            onPress={props.onChange ? () => props.onChange!(dot().index) : undefined}
            class="items-center justify-center"
            style={{ width: 10, height: 10 }}
          >
            <View
              style={{
                width: dot().diameter,
                height: dot().diameter,
                borderRadius: dot().diameter / 2,
                backgroundColor: dot().selected ? c().label1 : k().labels.tertiary,
              }}
            />
          </View>
        )}
      </Each>
    </View>
  );

  return (
    <View
      testID={props.testID}
      role="group"
      accessibilityLabel={props.accessibilityLabel ?? `第 ${props.currentIndex + 1} / ${props.count} 页`}
      class="flex-row items-center justify-center"
      style={{
        height: IOS27_METRICS.pageControlH,
        ...props.style,
      }}
    >
      {props.background ? (
        <GlassSurface
          kind="pill"
          class="flex-row items-center justify-center"
          style={{
            height: IOS27_METRICS.pageControlPillH,
            borderRadius: IOS27_METRICS.pageControlPillH / 2,
            paddingLeft: 12,
            paddingRight: 12,
          }}
        >
          {dotsRow}
        </GlassSurface>
      ) : (
        dotsRow
      )}
    </View>
  );
}
