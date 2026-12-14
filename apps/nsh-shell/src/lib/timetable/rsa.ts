// 纯 TypeScript RSAES-PKCS1-v1_5 公钥加密实现（零第三方依赖，兼容 NSH QuickJS/LLRT、浏览器与 Node）。
//
// 为什么不用 WebCrypto `crypto.subtle`：WebCrypto 只支持 RSA-OAEP，不支持高校教务系统
// （树维 JSEncrypt / 正方 jsbn）使用的 PKCS#1 v1.5 加密填充；而 NSH 运行时不提供 Node 的
// `crypto.publicEncrypt`。1024/2048-bit 公钥加密仅需一次模幂运算（e=65537 时仅 17 次平方），
// 使用原生 BigInt 耗时 < 1 ms，且与 OpenSSL / JSEncrypt 字节级等价。

export interface RsaPublicKeyComponents {
  readonly modulus: bigint;
  readonly exponent: bigint;
  readonly keyLengthBytes: number;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (clean.length === 0) return new Uint8Array(0);
  const padLen = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outLen = Math.floor((clean.length * 3) / 4) - padLen;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i] ?? "A");
    const c1 = B64_CHARS.indexOf(clean[i + 1] ?? "A");
    const c2 = clean[i + 2] === "=" ? 0 : B64_CHARS.indexOf(clean[i + 2] ?? "A");
    const c3 = clean[i + 3] === "=" ? 0 : B64_CHARS.indexOf(clean[i + 3] ?? "A");
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error("无效的 Base64 编码");
    }
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outPos < outLen) out[outPos++] = (triple >> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += has1 ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
    out += has2 ? B64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

interface DerElement {
  readonly tag: number;
  readonly value: Uint8Array;
  readonly nextOffset: number;
}

function readDerElement(buf: Uint8Array, offset: number): DerElement {
  if (offset >= buf.length) {
    throw new Error("ASN.1 DER 数据截断");
  }
  const tag = buf[offset];
  let pos = offset + 1;
  if (pos >= buf.length) throw new Error("ASN.1 DER 长度缺失");
  const firstLen = buf[pos++];
  let length = 0;
  if ((firstLen & 0x80) === 0) {
    length = firstLen;
  } else {
    const numOctets = firstLen & 0x7f;
    if (numOctets === 0 || numOctets > 4 || pos + numOctets > buf.length) {
      throw new Error("ASN.1 DER 长度字段非法");
    }
    for (let i = 0; i < numOctets; i += 1) {
      length = (length << 8) | buf[pos++];
    }
  }
  if (pos + length > buf.length) {
    throw new Error("ASN.1 DER 载荷越界");
  }
  return {
    tag,
    value: buf.subarray(pos, pos + length),
    nextOffset: pos + length,
  };
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8n) | BigInt(bytes[i]);
  }
  return value;
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let cur = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  return out;
}

function bitLength(value: bigint): number {
  if (value <= 0n) return 0;
  return value.toString(2).length;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus === 1n) return 0n;
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % modulus;
    }
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

/** 解析 PKCS#8 SPKI DER Base64 公钥（支持裸 Base64 或 PEM 格式）。 */
export function parseSpkiPublicKey(spkiBase64OrPem: string): RsaPublicKeyComponents {
  const stripped = spkiBase64OrPem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "");
  const der = base64ToBytes(stripped);
  const root = readDerElement(der, 0);
  if (root.tag !== 0x30) {
    throw new Error("SPKI 公钥根节点不是 SEQUENCE");
  }
  // 第一个元素是 AlgorithmIdentifier SEQUENCE，跳过后是 BIT STRING
  const algId = readDerElement(root.value, 0);
  if (algId.tag !== 0x30) {
    throw new Error("SPKI 缺少 AlgorithmIdentifier");
  }
  const bitString = readDerElement(root.value, algId.nextOffset);
  if (bitString.tag !== 0x03 || bitString.value.length < 2 || bitString.value[0] !== 0x00) {
    throw new Error("SPKI BIT STRING 非法");
  }
  const rsaSeq = readDerElement(bitString.value.subarray(1), 0);
  if (rsaSeq.tag !== 0x30) {
    throw new Error("RSAPublicKey 不是 SEQUENCE");
  }
  const modElem = readDerElement(rsaSeq.value, 0);
  const expElem = readDerElement(rsaSeq.value, modElem.nextOffset);
  if (modElem.tag !== 0x02 || expElem.tag !== 0x02) {
    throw new Error("RSAPublicKey 缺少模数或指数 INTEGER");
  }
  const modulus = bytesToBigInt(modElem.value);
  const exponent = bytesToBigInt(expElem.value);
  const keyLengthBytes = Math.ceil(bitLength(modulus) / 8);
  if (keyLengthBytes < 64 || exponent <= 1n) {
    throw new Error("RSA 公钥参数非法");
  }
  return { modulus, exponent, keyLengthBytes };
}

/** 从 Base64 模数与指数构造 RSA 公钥（供正方等运行时下发 modulus/exponent 的系统复用）。 */
export function parseModulusExponentKey(
  modulusBase64: string,
  exponentBase64: string,
): RsaPublicKeyComponents {
  const modulus = bytesToBigInt(base64ToBytes(modulusBase64));
  const exponent = bytesToBigInt(base64ToBytes(exponentBase64));
  const keyLengthBytes = Math.ceil(bitLength(modulus) / 8);
  if (keyLengthBytes < 64 || exponent <= 1n) {
    throw new Error("RSA 公钥模数或指数非法");
  }
  return { modulus, exponent, keyLengthBytes };
}

function randomNonZeroBytes(length: number, fillRandom?: (buf: Uint8Array) => void): Uint8Array {
  const out = new Uint8Array(length);
  const rng =
    fillRandom ??
    ((buf: Uint8Array) => {
      globalThis.crypto.getRandomValues(buf);
    });
  const tmp = new Uint8Array(Math.max(16, length));
  let pos = 0;
  while (pos < length) {
    rng(tmp);
    for (let i = 0; i < tmp.length && pos < length; i += 1) {
      if (tmp[i] !== 0) {
        out[pos++] = tmp[i];
      }
    }
  }
  return out;
}

/**
 * RFC 8017 RSAES-PKCS1-v1_5 公钥加密，输出 Base64 密文。
 *
 * `fillRandom` 仅用于确定性单元测试；生产调用留空，默认使用 `crypto.getRandomValues`。
 */
export function rsaEncryptPkcs1v15(
  key: RsaPublicKeyComponents,
  plaintextUtf8: string,
  fillRandom?: (buf: Uint8Array) => void,
): string {
  const message = new TextEncoder().encode(plaintextUtf8);
  const k = key.keyLengthBytes;
  if (message.length > k - 11) {
    throw new Error(`口令过长，超出 RSA-${k * 8} 单块明文上限（${k - 11} 字节）`);
  }
  const psLen = k - message.length - 3;
  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  em.set(randomNonZeroBytes(psLen, fillRandom), 2);
  em[2 + psLen] = 0x00;
  em.set(message, 3 + psLen);

  const m = bytesToBigInt(em);
  const c = modPow(m, key.exponent, key.modulus);
  return bytesToBase64(bigIntToBytes(c, k));
}

export function rsaEncryptSpkiBase64(
  spkiBase64: string,
  plaintextUtf8: string,
  fillRandom?: (buf: Uint8Array) => void,
): string {
  return rsaEncryptPkcs1v15(parseSpkiPublicKey(spkiBase64), plaintextUtf8, fillRandom);
}
