#!/usr/bin/env node
/**
 * EffiBuddy — GIF 帧延时的读取与归一化（纯函数，无第三方依赖，Node 18+）。
 *
 * ## 官方素材的节奏（实测，1324/1324 个文件）
 *
 * 上游 `hasaneyldrm/exercises-dataset` 的动画 GIF（媒体 © Gym visual）字节级与我们缓存的
 * 一致（MD5 对过）。用 `ffprobe -show_entries frame=duration_time` 逐帧读出来是这样
 * （以 0001「3/4 sit-up」为例，12 帧 / 3 s 一个循环）：
 *
 *     frame 0    : 1.00 s   ← 起始姿势定格
 *     frame 1-5  : 0.10 s   ← 下放，5 帧 = 0.5 s
 *     frame 6    : 1.00 s   ← 底部定格
 *     frame 7-11 : 0.10 s   ← 回位，5 帧 = 0.5 s
 *
 * 也就是说：**每个循环里「真的在动」的部分只有 1 秒（10 帧 × 100 ms），另外 2 秒是人不动
 * 的定格。** 一次下放 0.5 秒——俯卧撑 0.5 秒做完一次，这不是「播放器提速了」，是素材本身
 * 把动作压成了 1 秒。官方 README 与 `data/exercises.schema.json` 都没有声明帧率或时长
 * （字段只有 `image` / `gif_url` / `media_id`），帧延时是唯一的口径，而它表达的是一个
 * 快到不真实的动作。
 *
 * ## 归一化做什么
 *
 * 把「运动帧」统一到一个标准时长，**停顿帧一个不动**：
 *
 *   - 帧延时 < `GIF_HOLD_MIN_MS`（500 ms）→ 运动帧，抬到 `GIF_MOTION_FRAME_MS`（200 ms）；
 *   - 帧延时 ≥ 500 ms → 定格（1 s 的起始/底部停顿等），原样保留；
 *   - 只抬不降，因此幂等：跑第二遍 `changed` 为 0、字节完全一致。
 *
 * 结果：0.5 s 的下放变成 1.0 s，一次动作 2 s、循环 ~4 s——是真人做组的速度。顺带把另一个
 * 坑也堵上：任何解码器都不会再把 ≤10 ms 的帧当成「1 个百分之一秒」飞速播（浏览器对
 * ≤10 ms 的帧钳到 100 ms，原生解码器不钳）。
 *
 * 只改 Graphic Control Extension 里那 2 个字节（延时），**不重新编码、不动像素**：帧数、
 * 调色板、LZW 数据、循环次数全部原样保留，文件大小不变。
 */

/** 运动帧统一的时长（ms）：10 fps → 5 fps，一次 5 帧的动作从 0.5 s 变成 1.0 s。 */
export const GIF_MOTION_FRAME_MS = 200;

/** 到这个时长（ms）就算「定格帧」，不参与归一化：那是人停住不动的时间，不是速度。 */
export const GIF_HOLD_MIN_MS = 500;

/** GIF 的延时单位是 1/100 秒。 */
const CS_TO_MS = 10;

const BLOCK_EXTENSION = 0x21;
const BLOCK_IMAGE = 0x2c;
const BLOCK_TRAILER = 0x3b;
const EXTENSION_GRAPHIC_CONTROL = 0xf9;
/** Graphic Control Extension 的固定长度：flags + delay(2) + transparent index。 */
const GCE_LENGTH = 4;
/** 延时字段在 GCE 数据段里的偏移：flags 之后。 */
const GCE_DELAY_OFFSET = 1;

/**
 * 逐个块走一遍 GIF 流，报告每一帧的延时字段在哪里。
 *
 * 返回 `null` 表示不是 GIF（或结构坏到走不下去）——调用方据此跳过而不是猜。
 */
export function scanGifFrameDelays(buffer) {
  if (buffer.length < 13 || buffer.toString("ascii", 0, 3) !== "GIF") {
    return null;
  }
  const frames = [];
  const packed = buffer[10] ?? 0;
  let offset = 13;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
  }
  /** 上一个 Graphic Control Extension 的延时字段位置：下一个图像块用它。 */
  let pending = null;
  /** 跳过一串长度前缀的子块（0 表示结束）。 */
  const skipSubBlocks = (from) => {
    let at = from;
    for (;;) {
      if (at >= buffer.length) {
        throw new Error("GIF 截断：子块没结束");
      }
      const size = buffer[at];
      at += 1;
      if (size === 0) {
        return at;
      }
      at += size;
    }
  };
  try {
    while (offset < buffer.length) {
      const intro = buffer[offset];
      offset += 1;
      if (intro === BLOCK_TRAILER) {
        break;
      }
      if (intro === BLOCK_EXTENSION) {
        const label = buffer[offset];
        offset += 1;
        if (label === EXTENSION_GRAPHIC_CONTROL) {
          const size = buffer[offset];
          offset += 1;
          if (size < GCE_LENGTH) {
            return null;
          }
          pending = {
            /** 延时字段在文件里的绝对偏移。 */
            offset: offset + GCE_DELAY_OFFSET,
            /** 原始延时（1/100 秒）。 */
            delayCs: buffer.readUInt16LE(offset + GCE_DELAY_OFFSET),
            frame: frames.length,
          };
          offset += size;
          // 子块终止符（GIF89a 的 GCE 后面跟一个 0）。
          offset = skipSubBlocks(offset);
        } else {
          offset = skipSubBlocks(offset);
        }
        continue;
      }
      if (intro === BLOCK_IMAGE) {
        // 图像描述符：left/top/width/height(8) + packed(1)。
        const local = buffer[offset + 8] ?? 0;
        offset += 9;
        if (local & 0x80) {
          offset += 3 * (1 << ((local & 0x07) + 1));
        }
        // LZW 最小码长，然后才是数据子块。
        offset += 1;
        offset = skipSubBlocks(offset);
        if (pending !== null) {
          frames.push(pending);
          pending = null;
        }
        continue;
      }
      // 认不出的块标记：不猜，交给调用方跳过这个文件。
      return null;
    }
    return frames;
  } catch {
    return null;
  }
}

/**
 * 把运动帧统一到 `motionFrameMs`，定格帧原样保留。
 *
 * @param {Buffer} buffer GIF 内容
 * @param {{ motionFrameMs?: number, holdMinMs?: number }} [options]
 * @returns `{ buffer, frames, changed, motion, holds, beforeMs, afterMs, ok }`
 *          —— `motion` / `holds` 是判定出来的帧数，`beforeMs` / `afterMs` 是一个循环的
 *          总时长，调用方可用它报「从 3.0 s 变 4.0 s」。
 */
export function normalizeGifTiming(buffer, options = {}) {
  const motionFrameMs = options.motionFrameMs ?? GIF_MOTION_FRAME_MS;
  const holdMinMs = options.holdMinMs ?? GIF_HOLD_MIN_MS;
  if (!Number.isFinite(motionFrameMs) || motionFrameMs <= 0) {
    throw new RangeError(`motionFrameMs 必须是正数：${String(motionFrameMs)}`);
  }
  if (!Number.isFinite(holdMinMs) || holdMinMs <= motionFrameMs) {
    throw new RangeError(`holdMinMs 必须大于 motionFrameMs（${holdMinMs} <= ${motionFrameMs}）`);
  }
  const frames = scanGifFrameDelays(buffer);
  if (frames === null) {
    return {
      buffer,
      frames: 0,
      changed: 0,
      motion: 0,
      holds: 0,
      beforeMs: 0,
      afterMs: 0,
      ok: false,
    };
  }
  const targetCs = Math.round(motionFrameMs / CS_TO_MS);
  const patched = Buffer.from(buffer);
  let changed = 0;
  let motion = 0;
  let holds = 0;
  let beforeMs = 0;
  let afterMs = 0;
  for (const frame of frames) {
    const ms = frame.delayCs * CS_TO_MS;
    let target = frame.delayCs;
    if (ms >= holdMinMs) {
      // 定格：人没动，那是停顿不是速度，原样保留。
      holds += 1;
    } else {
      motion += 1;
      // 只抬不降：已经比标准慢的运动帧不动（也因此幂等）。
      if (frame.delayCs < targetCs) {
        target = targetCs;
        patched.writeUInt16LE(target, frame.offset);
        changed += 1;
      }
    }
    beforeMs += ms;
    afterMs += target * CS_TO_MS;
  }
  return {
    buffer: patched,
    frames: frames.length,
    changed,
    motion,
    holds,
    beforeMs,
    afterMs,
    ok: true,
  };
}

/** 一个 GIF 的每帧时长（ms）；不是 GIF 返回 null。 */
export function gifFrameDelaysMs(buffer) {
  const frames = scanGifFrameDelays(buffer);
  if (frames === null) {
    return null;
  }
  return frames.map((frame) => frame.delayCs * CS_TO_MS);
}
