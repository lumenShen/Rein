// 动作演示媒体：缩略图或动画，加载不到就退回占位。
//
// 媒体不在仓库里（© Gym visual，不在 MIT 之内），来源有两种（`src/data/exerciseMedia.ts`）：
//
//   - **包内资产**：清单里有的文件随包发出，离线直接出图；
//   - **远程按需**：给的是 `https://…`，NSH 的 `<Image>` 自己下载并写磁盘缓存，
//     同一条动作只下一次，之后离线也能复用。
//
// 所以这里只有三件事：来源没就绪（探针还没成功）、正在下载、失败。失败给一次重试：
// 重试会重新探一次来源（`onRetry` 由调用方接到 `retryExerciseMedia()`），而不是让这张
// 卡片自己无限重连。署名在详情抽屉里，占位本身不重复写。
//
// ## 静帧 + 动画（`poster` / `play`）
//
// 动作库的卡片要的是「用户看得见时才动」：`List` 会把屏幕外的行回收，但紧挨视口的那
// 几行仍然存在，一次滚过去几十个 GIF 同时解码，滚动手感直接崩（`docs/performance.md`
// §13 的预算只有 8 ms/帧）。所以卡片给两个地址：
//
//   - `poster`：180×180 的静帧，便宜，先垫在底下（也是动画没开始时唯一显示的东西）；
//   - `src`：GIF，只有 `play` 为真（这一行真的在视口里）时才挂上去解码播放。
//
// 不给 `poster` 时行为和以前一样：只有 `src`，没有就画占位图标。

import { Image, Text, View, effect, signal } from "nsh";
import { Icon } from "../../components/Icon";
import { palette } from "../../theme";

export interface ExerciseMediaProps {
  /** 媒体地址（`asset:` 或 `https:`）；null = 这条动作没有媒体 */
  readonly src: string | null;
  /** 高度交给父容器（`height` 忽略）：状态板上那张卡片按剩余空间撑满。 */
  readonly fill?: boolean;
  /** 媒体来源是否可用（`src/lib/exerciseMedia.ts` 的探针结果） */
  readonly ready: boolean;
  readonly height: number;
  readonly radius?: number;
  /** 占位时的一行说明；不给就只画图标 */
  readonly hint?: string;
  readonly testID?: string;
  readonly fit?: "contain" | "cover";
  /** 垫在动画底下的静帧（缩略图）：动画没开始 / 没下载完时显示它。 */
  readonly poster?: string | null;
  /** 动画是否挂上去播放（默认 true）。false = 只显示静帧。 */
  readonly play?: boolean;
}

export function ExerciseMedia(props: ExerciseMediaProps) {
  const c = () => palette();
  /** 这次加载失败了：退回占位，等用户重试。 */
  const failed = signal(false);
  /** 正在下载/解码（远程媒体第一次显示会走这里）。 */
  const loading = signal(false);
  let currentSrc: string | null = null;
  effect(() => {
    if (props.src !== currentSrc) {
      currentSrc = props.src;
      failed.set(false);
      loading.set(false);
    }
  });
  const available = () => props.ready && props.src !== null && !failed();
  const poster = () => props.poster ?? null;
  const posterReady = () => props.ready && poster() !== null;
  const playing = () => available() && (props.play ?? true);
  const mediaStyle = () => ({
    width: "100%" as const,
    height: "100%" as const,
    objectFit: props.fit ?? ("contain" as const),
  });

  return (
    <View
      testID={props.testID}
      class="items-center justify-center"
      style={{
        width: "100%",
        height: props.fill === true ? "100%" : props.height,
        borderRadius: props.radius ?? 0,
        backgroundColor: c().fill2,
        overflow: "hidden",
      }}
    >
      {/* 静帧在下：动画没开始、正在下载、或者根本播不了的时候，用户看到的是这一张。 */}
      <If
        when={posterReady()}
        else={
          <If when={!available()}>
            <View
              class="flex-col items-center justify-center"
              style={{ gap: 4, width: "100%", height: "100%" }}
            >
              <Icon name="dumbbell" size={18} color={c().label4} />
              <If when={(props.hint ?? "").length > 0}>
                <Text style={{ color: c().label3, fontSize: 10 }}>{props.hint ?? ""}</Text>
              </If>
            </View>
          </If>
        }
      >
        <Image
          src={poster() ?? ""}
          style={mediaStyle()}
          fadeDuration={0}
          onError={() => failed.set(true)}
        />
      </If>

      {/* 动画在上：只有需要它动的时候才挂上去（不在视口里就不解码）。 */}
      <If when={playing()}>
        <Image
          src={props.src ?? ""}
          style={[
            mediaStyle(),
            { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
          ]}
          onLoadStart={() => loading.set(true)}
          onLoad={() => loading.set(false)}
          onError={() => {
            loading.set(false);
            failed.set(true);
          }}
        />
      </If>

      {/* 远程媒体第一次显示：图还没到，先标一句，免得看上去像卡住。 */}
      <If when={available() && loading()}>
        <View
          class="items-center justify-center"
          style={{ position: "absolute", left: 0, right: 0, bottom: 6 }}
        >
          <Text style={{ color: c().label3, fontSize: 9 }}>加载演示动画…</Text>
        </View>
      </If>
    </View>
  );
}
