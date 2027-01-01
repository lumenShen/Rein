import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { crc32, replaceClassesDex } from "../../../scripts/android-runtime-dex.mjs";

/** Build a minimal zip with stored/deflated entries and a local extra field, to stress alignment & stripping. */
function makeZip(entries) {
  const chunks = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const method = e.method ?? 0;
    const data = method === 8 ? deflateRawSync(e.data) : e.data;
    const crc = crc32(e.data);
    const extra = e.localExtra ?? Buffer.alloc(0);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(0x800, 6);
    loc.writeUInt16LE(method, 8);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(data.length, 18);
    loc.writeUInt32LE(e.data.length, 22);
    loc.writeUInt16LE(name.length, 26);
    loc.writeUInt16LE(extra.length, 28);
    chunks.push(loc, name, extra, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([cen, name]));
    offset += 30 + name.length + extra.length + data.length;
  }
  const cenStart = offset;
  let cenSize = 0;
  for (const c of centrals) {
    chunks.push(c);
    cenSize += c.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cenSize, 12);
  eocd.writeUInt32LE(cenStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
}

function parseZip(buf) {
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const localOffset = buf.readUInt32LE(p + 42);
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50);
    const ln = buf.readUInt16LE(localOffset + 26);
    const le = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + ln + le;
    if (method === 0) assert.equal(dataStart % 4, 0, `${name} stored alignment`);
    if (method === 0 && name.endsWith(".so")) assert.equal(dataStart % 4096, 0, `${name} page alignment`);
    out.set(name, { method, crc, compSize, uncompSize, data: buf.subarray(dataStart, dataStart + compSize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

test("replaceClassesDex swaps classes.dex, drops v1 signature blocks and preserves entries", () => {
  const png = Buffer.from("fake-png-bytes-123", "utf8");
  const so = Buffer.from("elf-so-payload".repeat(50), "utf8");
  const apk = makeZip([
    { name: "AndroidManifest.xml", data: Buffer.from("manifest"), method: 8 },
    { name: "res/a.png", data: png, method: 0, localExtra: Buffer.from("old-extra-field!") },
    { name: "lib/arm64-v8a/libnsh.so", data: so, method: 0 },
    { name: "META-INF/REIN-V3.SF", data: Buffer.from("old sf") },
    { name: "META-INF/REIN-V3.RSA", data: Buffer.from("old rsa") },
    { name: "META-INF/MANIFEST.MF", data: Buffer.from("old mf") },
    { name: "META-INF/services/demo", data: Buffer.from("keep service") },
  ]);
  const dex = Buffer.from("dex\n035\0".repeat(100), "utf8");
  const entries = parseZip(replaceClassesDex(apk, dex));

  assert.ok(!entries.has("META-INF/REIN-V3.SF"));
  assert.ok(!entries.has("META-INF/REIN-V3.RSA"));
  assert.ok(!entries.has("META-INF/MANIFEST.MF"));
  assert.equal(entries.get("META-INF/services/demo").data.toString("utf8"), "keep service");
  assert.equal(entries.get("res/a.png").crc, crc32(png));
  assert.ok(entries.get("res/a.png").data.equals(png));
  assert.ok(entries.get("lib/arm64-v8a/libnsh.so").data.equals(so));
  const outDex = entries.get("classes.dex");
  assert.equal(outDex.method, 8);
  assert.equal(outDex.crc, crc32(dex));
  assert.equal(outDex.uncompSize, dex.length);
  assert.ok(outDex.data.equals(deflateRawSync(dex, { level: 9 })));
});
