// GIF 帧延时归一化的单元测试（`scripts/gif-timing.mjs`）。
//
// 背景（实测 1324/1324 个官方 GIF，ffprobe 逐帧确认）：每个循环里只有 1 秒在动
// （10 帧 × 100 ms），另外 2 秒是人不动 1 s 的定格——一次下放 0.5 秒。归一化把
// 「运动帧」统一到 200 ms、定格帧原样保留，也就是一次动作 2 s、循环 ~4 s。
// 这里用合成的 GIF 锁住三条：只改延时字段、定格帧不动、幂等。

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GIF_HOLD_MIN_MS,
  GIF_MOTION_FRAME_MS,
  gifFrameDelaysMs,
  normalizeGifTiming,
} from "../../../scripts/gif-timing.mjs";

/** 造一个每帧延时为 `delaysCs`（1/100 秒）的最小 GIF。 */
function makeGif(delaysCs) {
  const bytes = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // "GIF89a"
    0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, // 逻辑屏幕描述符：1×1，无全局调色板
  ];
  for (const delay of delaysCs) {
    bytes.push(
      0x21, 0xf9, 0x04, 0x00, // 图形控制扩展（延时见下）
      delay & 0xff,
      (delay >> 8) & 0xff,
      0x00,
      0x00, // 子块终止符
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // 图像描述符：1×1
      0x02, // LZW 最小码长
      0x02, 0x44, 0x01, 0x00, // 一个数据子块 + 终止符
    );
  }
  bytes.push(0x3b); // 尾
  return Buffer.from(bytes);
}

/** 官方素材的典型节奏：1 s 定格 + 5 帧运动 + 1 s 定格 + 5 帧运动（12 帧 / 3 s）。 */
const TYPICAL = [100, 10, 10, 10, 10, 10, 100, 10, 10, 10, 10, 10];

test("读得出每帧的延时（1/100 秒 → 毫秒）", () => {
  assert.deepEqual(gifFrameDelaysMs(makeGif([100, 10, 10])), [1000, 100, 100]);
  assert.deepEqual(GIF_MOTION_FRAME_MS, 200);
  assert.deepEqual(GIF_HOLD_MIN_MS, 500);
});

test("运动帧统一到 200 ms，1 s 的定格帧原样保留", () => {
  const patch = normalizeGifTiming(makeGif(TYPICAL));
  assert.equal(patch.ok, true);
  assert.equal(patch.frames, 12);
  assert.equal(patch.motion, 10);
  assert.equal(patch.holds, 2);
  assert.deepEqual(gifFrameDelaysMs(patch.buffer), [
    1000, 200, 200, 200, 200, 200, 1000, 200, 200, 200, 200, 200,
  ]);
});

test("一个循环的时长：3.0 s → 4.0 s（报告得出来）", () => {
  const patch = normalizeGifTiming(makeGif(TYPICAL));
  assert.equal(patch.beforeMs, 3000);
  assert.equal(patch.afterMs, 4000);
});

test("只改延时字节：长度与像素数据原样", () => {
  const gif = makeGif([10, 100]);
  const patch = normalizeGifTiming(gif);
  assert.equal(patch.buffer.length, gif.length);
  const changed = [];
  for (let index = 0; index < gif.length; index += 1) {
    if (gif[index] !== patch.buffer[index]) {
      changed.push(index);
    }
  }
  // 只有运动帧那一个字节变了（10 cs → 20 cs，0.1 s → 0.2 s），定格帧的 100 cs 不动。
  assert.equal(changed.length, 1);
  assert.equal(gif[changed[0]], 0x0a);
  assert.equal(patch.buffer[changed[0]], 0x14);
});

test("幂等：再跑一次什么都不改", () => {
  const once = normalizeGifTiming(makeGif(TYPICAL)).buffer;
  const twice = normalizeGifTiming(once);
  assert.equal(twice.changed, 0);
  assert.ok(twice.buffer.equals(once));
});

test("已经比标准慢的运动帧不动（只抬不降）", () => {
  const patch = normalizeGifTiming(makeGif([30, 10])); // 300 ms 的运动帧
  assert.deepEqual(gifFrameDelaysMs(patch.buffer), [300, 200]);
  assert.equal(patch.changed, 1);
});

test("不是 GIF 的报告 ok=false，不猜", () => {
  const notGif = Buffer.from("hello world, not a gif");
  const patch = normalizeGifTiming(notGif);
  assert.equal(patch.ok, false);
  assert.equal(patch.buffer, notGif);
  assert.equal(gifFrameDelaysMs(notGif), null);
});

test("定格门槛必须高于运动帧标准，否则报错而不是默默乱改", () => {
  const gif = makeGif([10]);
  assert.throws(() => normalizeGifTiming(gif, { holdMinMs: 200, motionFrameMs: 200 }), RangeError);
  assert.throws(() => normalizeGifTiming(gif, { motionFrameMs: 0 }), RangeError);
});
