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
//
// ## 单张地址回退（jsDelivr → raw）
//
// 远程主地址是 jsDelivr 固定 commit（`immutable` 缓存头：下载一次之后不再发请求）。个别
// 网络下它可能不可达，所以**这张图**失败时先换同 commit 的 raw 再试一次；两次都失败才
// 画占位。回退地址由 `exerciseMediaFallbackUrl` 算——包内 / 本地 / 自建镜像都没有回退。

import { Image, Text, View, effect, signal } from "nsh";
import { Icon } from "../../components/Icon";
import { exerciseMediaFallbackUrl } from "../../data/exerciseMedia";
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
  /** 媒体舞台底色：JPG 静帧为不透明白底时传白底，避免 `contain` 两侧露出灰边。 */
  readonly surfaceColor?: string;
}

export function ExerciseMedia(props: ExerciseMediaProps) {
  const c = () => palette();
  /** 这次加载失败了：退回占位，等用户重试。 */
  const failed = signal(false);
  /** 正在下载/解码（远程媒体第一次显示会走这里）。 */
  const loading = signal(false);
  /** 静帧已经退到回退地址（jsDelivr → raw）：再失败就画占位。 */
  const posterFallback = signal(false);
  /** 动画已经退到回退地址：再失败就画占位。 */
  const animationFallback = signal(false);
  let currentSrc: string | null = null;
  let currentPoster: string | null = null;
  effect(() => {
    const poster = props.poster ?? null;
    if (props.src !== currentSrc || poster !== currentPoster) {
      currentSrc = props.src;
      currentPoster = poster;
      failed.set(false);
      loading.set(false);
      posterFallback.set(false);
      animationFallback.set(false);
    }
  });
  const available = () => props.ready && props.src !== null && !failed();
  const posterUrl = (): string | null => {
    const url = props.poster ?? null;
    return posterFallback() ? exerciseMediaFallbackUrl(url ?? "") : url;
  };
  /**
   * 动画这次该加载哪个地址。
   *
   * 回退过一次之后再失败就把 `animationFallback()` 留在 `true`，`onAnimationError` 会画占位；
   * 这里仍返回回退地址而不是 `null`，是为了让 `<Image>` 的 `src` 始终是字符串——
   * 传 `null` 会让类型检查落到另一个重载上。
   */
  const animationUrl = (): string => {
    const url = props.src ?? "";
    if (!animationFallback()) {
      return url;
    }
    return exerciseMediaFallbackUrl(url) ?? url;
  };
  const posterReady = () => props.ready && posterUrl() !== null;
  const playing = () => available() && (props.play ?? true);
  const mediaStyle = () => ({
    width: "100%" as const,
    height: "100%" as const,
    objectFit: props.fit ?? ("contain" as const),
  });

  /** 静帧失败：有回退地址就换一次，没有再退回占位。 */
  const onPosterError = () => {
    if (!posterFallback()) {
      const fallback = exerciseMediaFallbackUrl(props.poster ?? "");
      if (fallback !== null) {
        posterFallback.set(true);
        return;
      }
    }
    failed.set(true);
  };

  /** 动画失败：同上。回退只做一次，避免两个地址互相抖动。 */
  const onAnimationError = () => {
    loading.set(false);
    if (!animationFallback()) {
      const fallback = exerciseMediaFallbackUrl(props.src ?? "");
      if (fallback !== null) {
        animationFallback.set(true);
        return;
      }
    }
    failed.set(true);
  };

  return (
    <View
      testID={props.testID}
      class="items-center justify-center"
      style={{
        width: "100%",
        height: props.fill === true ? "100%" : props.height,
        borderRadius: props.radius ?? 0,
        backgroundColor: props.surfaceColor ?? c().fill2,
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
          src={posterUrl() ?? ""}
          style={mediaStyle()}
          fadeDuration={0}
          onError={onPosterError}
        />
      </If>

      {/* 动画在上：只有需要它动的时候才挂上去（不在视口里就不解码）。 */}
      <If when={playing()}>
        <Image
          src={animationUrl()}
          style={[
            mediaStyle(),
            { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
          ]}
          onLoadStart={() => loading.set(true)}
          onLoad={() => loading.set(false)}
          onError={onAnimationError}
        />
      </If>

      {/* 远程媒体第一次显示：图还没到，先标一句，免得看上去像卡住。 */}
      <If when={available() && loading()}>
        <View
          class="items-center justify-center"
          style={{ position: "absolute", left: 0, right: 0, bottom: 6 }}
        >
          <View
            style={{
              paddingLeft: 7,
              paddingRight: 7,
              paddingTop: 2,
              paddingBottom: 2,
              borderRadius: 8,
              backgroundColor: c().glassSolid,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 10.5 }}>加载演示动画…</Text>
          </View>
        </View>
      </If>
    </View>
  );
}
