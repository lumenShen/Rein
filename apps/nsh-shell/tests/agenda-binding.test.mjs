// 字段归属与展示工具：见 `src/lib/agendaBinding.ts`。
//
// 关键契约：`effectiveSyncMode` 必须与 Rust 端 `AgendaItem::effective_sync_mode` 一致。
// 不一致的后果不是报错，而是「同一条日程在换服务端前后可编辑性突然变了」。

import assert from "node:assert/strict";
import test from "node:test";

import {
  annotationsEditable,
  businessEditable,
  effectiveSyncMode,
  formatFileSize,
  parseSyncMode,
  shortRef,
} from "../src/lib/agendaBinding.ts";

test("缺省归属按来源推导：壳自己写的可改，插件投影是 shared", () => {
  assert.equal(effectiveSyncMode(null, "rein.manual"), "local");
  assert.equal(effectiveSyncMode(undefined, "rein.app"), "local");
  assert.equal(effectiveSyncMode(null, "rein.agenda"), "local");
  assert.equal(effectiveSyncMode(null, "v2.campus"), "shared");
  assert.equal(effectiveSyncMode(null, "rein.timetable"), "shared");
});

test("服务端显式给了就以服务端为准", () => {
  assert.equal(effectiveSyncMode("plugin", "rein.manual"), "plugin");
  assert.equal(effectiveSyncMode("shared", "rein.manual"), "shared");
  // 未知值不被当成合法枚举：退回按来源推导，而不是把条目变成只读。
  assert.equal(effectiveSyncMode("owner", "rein.manual"), "local");
  assert.equal(parseSyncMode("owner"), null);
  assert.equal(parseSyncMode("plugin"), "plugin");
});

test("编辑能力是归属的函数", () => {
  assert.deepEqual(
    ["local", "shared", "plugin"].map((mode) => businessEditable(mode)),
    [true, false, false],
  );
  assert.deepEqual(
    ["local", "shared", "plugin"].map((mode) => annotationsEditable(mode)),
    [true, true, false],
  );
});

test("附件大小：不编造精度，未知返回 undefined", () => {
  assert.equal(formatFileSize(undefined), undefined);
  assert.equal(formatFileSize(null), undefined);
  assert.equal(formatFileSize(Number.NaN), undefined);
  assert.equal(formatFileSize(-1), undefined);
  assert.equal(formatFileSize(0), "0 B");
  assert.equal(formatFileSize(640), "640 B");
  assert.equal(formatFileSize(2048), "2 KB");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(5 * 1024 * 1024), "5 MB");
  assert.equal(formatFileSize(3.5 * 1024 * 1024 * 1024), "3.5 GB");
});

test("短 ID：过长才截断，空值返回 undefined", () => {
  assert.equal(shortRef("v2:campus:42"), "v2:campus:42");
  assert.equal(shortRef("   "), undefined);
  assert.equal(shortRef(null), undefined);
  assert.equal(shortRef("abcdefghijklmnopqrstuvwxyz", 10), "abcdefghi…");
});
