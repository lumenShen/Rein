// 动作详情：状态板里的一张小卡 + 点开后的抽屉。
//
// 数据来自动作库（`src/data/exercises.ts`）：中文名、英文原名、部位 / 目标肌群 /
// 器械，以及上游的中文动作说明。**演示媒体不在仓库里**（只有相对路径，版权归
// Gym visual），所以这里留位并署名，不假装已经接入。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { EXERCISE_MEDIA_ATTRIBUTION } from "../../data/exerciseMedia";
import { palette } from "../../theme";
import { ExerciseMedia } from "./ExerciseMedia";
import { card, floating } from "./surface";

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
}

export function ExerciseDetailCard(props: ExerciseDetailViewProps) {
  const c = () => palette();
  return (
    <View
      role="button"
      testID="status-detail"
      accessibilityLabel={`${props.name} 的动作详情`}
      onPress={() => props.onOpen?.()}
      class="flex-col"
      style={[card(props.narrow), { gap: 8, flex: 1, minWidth: 0 }]}
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name="dumbbell" size={14} color={c().label2} />
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>动作详情</Text>
        <View style={{ flex: 1 }} />
        <Icon name="chevR" size={12} color={c().label3} />
      </View>

      <View class="flex-col" style={{ gap: 1 }}>
        <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
          {props.name}
        </Text>
        <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 11 }}>
          {props.meta}
        </Text>
      </View>

      {/* 组件体只跑一次：说明的第一行要直接读 props，换动作时才会跟着换。 */}
      <If
        when={props.instructions.length > 0}
        else={
          <Text style={{ color: c().label3, fontSize: 11 }}>动作库里没有这个动作的说明。</Text>
        }
      >
        <Text class="line-clamp-2" style={{ color: c().label2, fontSize: 11 }}>
          {props.instructions[0] ?? ""}
        </Text>
      </If>

      <Text style={{ color: c().label3, fontSize: 10 }}>
        {props.hasMedia
          ? props.mediaReady
            ? "点开看演示动画"
            : "演示媒体未打包"
          : "没有演示媒体"}
      </Text>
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
  return (
    <If when={props.open}>
      <View
        class="flex-col"
        accessibilityLabel="动作详情"
        style={[
          floating(),
          {
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 8,
            zIndex: 9,
            maxHeight: "78%",
            gap: 12,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 20,
            borderRadius: 26,
          },
        ]}
      >
        <View style={{ width: 36, height: 5, borderRadius: 3, alignSelf: "center", backgroundColor: c().fill5 }} />

        <View class="flex-row items-start" style={{ gap: 8 }}>
          <View class="flex-col" style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>{props.name}</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>{props.nameEn}</Text>
          </View>
          <View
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

        {/* 演示动画：文件随应用提供就显示，没有就留位；只要留了位就必须署名。 */}
        <View class="flex-col" style={{ gap: 6 }}>
          <ExerciseMedia
            testID="detail-gif"
            src={props.gifUrl}
            ready={props.mediaReady}
            height={168}
            radius={14}
            hint={props.hasMedia ? "动作演示媒体未打包" : "没有动作演示"}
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
      </View>
    </If>
  );
}
