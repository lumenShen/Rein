// 动作演示媒体：缩略图或动画，加载不到就退回占位。
//
// 媒体文件不在仓库里（© Gym visual，不在 MIT 之内），按需用
// `scripts/sync-exercise-media.mjs` 同步到 `assets/exercises/`。所以这里不假设
// 它们存在：
//
//   - `ready` 是全局探针（`src/lib/exerciseMedia.ts`）：整批都没同步时直接画占位，
//     不发请求；
//   - 单个文件缺失（同步不完整）时由 `onError` 退回占位，不影响别的卡片；
//   - 署名在详情抽屉里，占位本身不重复写。

import { Image, Text, View, effect, signal } from "nsh";
import { Icon } from "../../components/Icon";
import { palette } from "../../theme";

export interface ExerciseMediaProps {
  /** `asset:` 地址；null = 这条动作没有媒体 */
  readonly src: string | null;
  /** 媒体文件是否随应用提供（`src/lib/exerciseMedia.ts` 的探针结果） */
  readonly ready: boolean;
  readonly height: number;
  readonly radius?: number;
  /** 占位时的一行说明；不给就只画图标 */
  readonly hint?: string;
  readonly testID?: string;
  readonly fit?: "contain" | "cover";
}

export function ExerciseMedia(props: ExerciseMediaProps) {
  const c = () => palette();
  /** 这张图加载失败过：退回占位，不再重试。 */
  const failed = signal(false);
  let currentSrc: string | null = null;
  effect(() => {
    if (props.src !== currentSrc) {
      currentSrc = props.src;
      failed.set(false);
    }
  });
  const showImage = () => props.ready && props.src !== null && !failed();

  return (
    <View
      testID={props.testID}
      class="items-center justify-center"
      style={{
        width: "100%",
        height: props.height,
        borderRadius: props.radius ?? 0,
        backgroundColor: c().fill2,
        overflow: "hidden",
      }}
    >
      <If
        when={showImage()}
        else={
          <View class="flex-col items-center justify-center" style={{ gap: 4 }}>
            <Icon name="dumbbell" size={18} color={c().label4} />
            {props.hint === undefined ? null : (
              <Text style={{ color: c().label3, fontSize: 10 }}>{props.hint}</Text>
            )}
          </View>
        }
      >
        <Image
          src={props.src ?? ""}
          style={{ width: "100%", height: "100%", objectFit: props.fit ?? "contain" }}
          onError={() => failed.set(true)}
        />
      </If>
    </View>
  );
}
