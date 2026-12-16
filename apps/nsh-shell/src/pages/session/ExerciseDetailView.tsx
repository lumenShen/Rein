// 动作详情：状态板里的一张小卡 + 点开后的抽屉。
//
// 数据来自动作库（`src/data/exercises.ts`）：中文名、英文原名、部位 / 目标肌群 /
// 器械，以及上游的中文动作说明。**演示媒体不在仓库里**（只有相对路径，版权归
// Gym visual），所以这里留位并署名，不假装已经接入。

import { Scroll, Text, View, effect } from "nsh";
import { Icon } from "../../components/Icon";
import { DrawerGrabber, createDrawerDrag, sheetSurface } from "../../components/Drawer";
import { createPresence } from "../../lib/motionRuntime";
import { EXERCISE_MEDIA_ATTRIBUTION } from "../../data/exerciseMedia";
import { prefetchExerciseMedia } from "../../lib/exerciseMedia";
import { focusRing, palette } from "../../theme";
import { ExerciseMedia } from "./ExerciseMedia";
import { card } from "./surface";

export interface ExerciseDetailViewProps {
  readonly narrow: boolean;
  readonly open: boolean;
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
  readonly name: string;
  readonly nameEn: string;
  /** `胸部 · 杠铃` */
  readonly meta: string;
  readonly target: string;
  readonly secondary: readonly string[];
  readonly instructions: readonly string[];
  /** 动作库里有媒体路径（文件可能仍未打包） */
  readonly hasMedia: boolean;
  /** 演示动画的 `asset:` 地址；null = 这条动作没有媒体 */
  readonly gifUrl: string | null;
  /** 媒体文件是否随应用提供（`src/lib/exerciseMedia.ts` 的探针结果） */
  readonly mediaReady: boolean;
  /**
   * 抽屉右边要让出的宽度（pt）。
   *
   * 分栏里抽屉只盖住左栏信息区：右边是操控区，看动作说明的时候还能接着按。
   * 竖屏传 0（铺满整个安全区）。
   */
  readonly insetRight?: number;
}

export function ExerciseDetailCard(props: ExerciseDetailViewProps) {
  const c = () => palette();
  // 状态板一显示这个动作就开始预取它的动画：等用户点开抽屉时字节已经在
  // NSH 的图片缓存里（内存 + 磁盘），不必再等一次 97 KB 的下载。
  let prefetched: string | null = null;
  effect(() => {
    const url = props.gifUrl;
    if (url !== prefetched) {
      prefetched = url;
      prefetchExerciseMedia([url]);
    }
  });
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      testID="status-detail"
      accessibilityLabel={`${props.name} 的演示动画`}
      onPress={() => props.onOpen?.()}
      class="flex-col"
      style={[card(props.narrow), { gap: 6, flex: 1, minWidth: 0 }]}
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name="dumbbell" size={14} color={c().label2} />
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>动作详情</Text>
        <View style={{ flex: 1 }} />
        <Icon name="chevR" size={12} color={c().label3} />
      </View>

      {/* 卡片里只放演示动画：文字（名称 / 器械 / 说明）留在点开后的抽屉里，
          状态板这一格本来就只有半行宽，塞文字会挤成一团。动画自己循环播。 */}
      <View style={{ flex: 1, minHeight: 96 }}>
        <ExerciseMedia
          testID="status-gif"
          src={props.gifUrl}
          ready={props.mediaReady}
          fill
          radius={12}
          // 等比缩放放进这张卡：GIF 是 180×180 的方图，卡片比它宽——cover 会把腿裁掉，
          // contain 才是「在给定高宽里完整显示」。
          fit="contain"
          height={96}
          hint={props.hasMedia ? "" : "没有演示"}
        />
      </View>
    </View>
  );
}

function Fact(props: { readonly label: string; readonly value: string }) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 2, minWidth: 96, flex: 1 }}>
      <Text style={{ color: c().label3, fontSize: 10 }}>{props.label}</Text>
      <Text style={{ color: c().label1, fontSize: 12 }}>{props.value}</Text>
    </View>
  );
}

export function ExerciseDetailSheet(props: ExerciseDetailViewProps) {
  const c = () => palette();
  const insetRight = () => (props.insetRight ?? 0) + 8;
  // 把手能拖：往下拖过 28%（或甩一把）就关掉，不够就弹回去。
  const drag = createDrawerDrag({ onDismiss: () => props.onClose?.() });
  // 底部抽屉的进出场：从下缘升起 32 pt + 淡入（与壳里其它 Sheet 同一份节奏）。
  const presence = createPresence({ open: () => props.open === true, kind: "sheet", anchor: "bottom" });
  return (
    <If when={presence.mounted()}>
      <View
        class="flex-col"
        accessibilityLabel="动作详情"
        onLayout={drag.onLayout}
        style={[
          sheetSurface(),
          {
            position: "absolute",
            left: 8,
            // 分栏里让出右边的操控区；竖屏是 8（左右对称）。
            right: insetRight(),
            bottom: 8,
            zIndex: 9,
            // 桌面窗口再宽，抽屉也不该横着铺满一整屏。
            maxWidth: 560,
            maxHeight: "84%",
            gap: 10,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 0,
            paddingBottom: 16,
            borderRadius: 26,
          },
          drag.panelStyle(),
          presence.panelStyle(),
        ]}
      >
        <DrawerGrabber drag={drag} />

        <View class="flex-row items-start" style={{ gap: 8 }}>
          <View class="flex-col" style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>{props.name}</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>{props.nameEn}</Text>
          </View>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            testID="sheet-detail-close"
            accessibilityLabel="关闭动作详情"
            onPress={() => props.onClose?.()}
            class="items-center justify-center"
            style={{ width: 30, height: 30, borderRadius: 8 }}
            hoverStyle={{ backgroundColor: c().fill4 }}
          >
            <Icon name="x" size={15} color={c().label1} />
          </View>
        </View>

        {/* 说明很长，横屏只有 ~360pt 高：抽屉的内容自己滚，不指望窗口够高。 */}
        <Scroll
          scrollbar={false}
          style={{ flexShrink: 1, minHeight: 0 }}
          contentStyle={{ gap: 12 }}
        >
          {/* 演示动画：文件随应用提供就显示，没有就留位；只要留了位就必须署名。 */}
          <View class="flex-col" style={{ gap: 6 }}>
            <ExerciseMedia
              testID="detail-gif"
              src={props.gifUrl}
              ready={props.mediaReady}
              height={168}
              radius={14}
              hint={props.hasMedia ? "" : "没有动作演示"}
            />
            <If when={props.hasMedia}>
              <Text style={{ color: c().label3, fontSize: 10 }}>{EXERCISE_MEDIA_ATTRIBUTION}</Text>
            </If>
          </View>

          <View class="flex-row" style={{ gap: 12, flexWrap: "wrap" }}>
            <Fact label="部位" value={props.meta.split(" · ")[0] ?? "—"} />
            <Fact label="目标肌群" value={props.target} />
            <Fact label="器械" value={props.meta.split(" · ")[1] ?? "—"} />
            <Fact
              label="协同肌群"
              value={props.secondary.length === 0 ? "—" : props.secondary.join("、")}
            />
          </View>

          <View style={{ height: 1, backgroundColor: c().separator }} />

          <View class="flex-col" style={{ gap: 6 }}>
            <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>动作说明</Text>
            <If
              when={props.instructions.length > 0}
              else={
                <Text style={{ color: c().label3, fontSize: 12 }}>动作库里没有这个动作的说明。</Text>
              }
            >
              <Each of={props.instructions}>
                {(line, index) => (
                  <View class="flex-row" style={{ gap: 8 }}>
                    <Text
                      style={{
                        color: c().label3,
                        fontSize: 12,
                        fontVariant: ["tabular-nums"],
                        width: 16,
                      }}
                    >
                      {String(index() + 1)}
                    </Text>
                    <Text style={{ color: c().label1, fontSize: 12, flex: 1 }}>{line()}</Text>
                  </View>
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </View>
    </If>
  );
}
