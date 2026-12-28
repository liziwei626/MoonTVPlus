/* 落雪（LX Music）自定义音源脚本的浏览器端沙箱运行时。
 *
 * 为什么在浏览器跑：Cloudflare Workers 禁止 eval/new Function，免费套餐也没有
 * Dynamic Workers；LX 源脚本本身是 JS，只能在用户浏览器里执行。脚本运行在
 * 独立的 Web Worker 里（Blob URL），通过 /api/music/lx-proxy 转发网络请求，
 * 主线程只接收解析结果，脚本拿不到页面 DOM 和登录 Cookie。
 */
/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

export interface LxScriptSourceInfo {
  type: string;
  actions: string[];
  qualitys: string[];
}

export interface LxSourceEntry {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
  script: string;
  sources?: Record<string, LxScriptSourceInfo>;
}

export interface LxResolveInput {
  id: string;
  name: string;
  artist: string;
  album?: string;
  pic?: string;
  source: string;
  songmid?: string;
  durationText?: string;
  duration?: number;
}

/**
 * 这个函数会被 toString() 后塞进 Blob Worker 执行，必须完全自包含：
 * 不能引用函数外的任何变量/导入。
 */
export function lxWorkerMain() {
  const scope: any = globalThis as any;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  // ---------------- Buffer polyfill ----------------
  function utf8Encode(str: string): Uint8Array {
    return encoder.encode(str);
  }
  function utf8Decode(bytes: Uint8Array): string {
    return decoder.decode(bytes);
  }
  function bytesToBinaryString(bytes: Uint8Array): string {
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(
        null,
        Array.from(bytes.subarray(i, i + chunk))
      );
    }
    return out;
  }
  function binaryStringToBytes(str: string): Uint8Array {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }
  function bytesToBase64(bytes: Uint8Array): string {
    return btoa(bytesToBinaryString(bytes));
  }
  function base64ToBytes(b64: string): Uint8Array {
    return binaryStringToBytes(atob(b64.replace(/[\r\n\s]/g, '')));
  }
  function bytesToHex(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  }
  function hexToBytes(hex: string): Uint8Array {
    const clean = hex.replace(/[^0-9a-fA-F]/g, '');
    const out = new Uint8Array(clean.length >> 1);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  // @ts-ignore 静态方法签名与 Uint8Array 不同，运行时是独立实现
  class LxBuffer extends Uint8Array {
    constructor(arg?: any, byteOffset?: any, length?: any) {
      if (typeof arg === 'number') {
        super(arg);
      } else if (arg instanceof ArrayBuffer) {
        super(arg, byteOffset, length);
      } else if (arg && typeof arg.length === 'number') {
        super(arg.length);
        for (let i = 0; i < arg.length; i++) (this as any)[i] = arg[i] & 0xff;
      } else {
        super(0);
      }
    }

    static from(value: any, encoding?: string): LxBuffer {
      if (typeof value === 'string') {
        const enc = (encoding || 'utf8').toLowerCase();
        if (enc === 'base64') return new LxBuffer(base64ToBytes(value));
        if (enc === 'hex') return new LxBuffer(hexToBytes(value));
        if (enc === 'binary' || enc === 'latin1' || enc === 'latin-1') {
          return new LxBuffer(binaryStringToBytes(value));
        }
        return new LxBuffer(utf8Encode(value));
      }
      if (value instanceof LxBuffer) return new LxBuffer(value);
      if (value instanceof Uint8Array) return new LxBuffer(value);
      if (value instanceof ArrayBuffer) return new LxBuffer(new Uint8Array(value));
      if (ArrayBuffer.isView(value)) {
        return new LxBuffer(
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
        );
      }
      if (Array.isArray(value)) return new LxBuffer(value);
      if (value == null) return new LxBuffer(0);
      return new LxBuffer(String(value));
    }

    static alloc(size: number, fill?: any): LxBuffer {
      const buf = new LxBuffer(size);
      if (fill !== undefined) buf.fill(fill);
      return buf;
    }

    static concat(list: any[]): LxBuffer {
      let total = 0;
      const arrays = (list || []).map((item) => {
        const buf = item instanceof Uint8Array ? item : LxBuffer.from(item);
        total += buf.length;
        return buf;
      });
      const out = new LxBuffer(total);
      let offset = 0;
      for (const buf of arrays) {
        out.set(buf, offset);
        offset += buf.length;
      }
      return out;
    }

    static isBuffer(value: any): boolean {
      return value instanceof LxBuffer;
    }

    toString(encoding?: string): string {
      const enc = (encoding || 'utf8').toLowerCase();
      if (enc === 'base64') return bytesToBase64(this);
      if (enc === 'hex') return bytesToHex(this);
      if (enc === 'binary' || enc === 'latin1' || enc === 'latin-1' || enc === 'ascii') {
        return bytesToBinaryString(this);
      }
      return utf8Decode(this);
    }
  }

  // ---------------- MD5 ----------------
  function md5(str: string): string {
    const bytes = utf8Encode(String(str));
    const len = bytes.length;
    const bitLen = len * 8;
    const paddedLen = (((len + 8) >> 6) + 1) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, bitLen >>> 0, true);
    dv.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000), true);

    const s = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = new Int32Array(64);
    for (let i = 0; i < 64; i++) {
      K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000);
    }

    let a0 = 0x67452301;
    let b0 = 0xefcdab89 | 0;
    let c0 = 0x98badcfe | 0;
    let d0 = 0x10325476;

    for (let off = 0; off < paddedLen; off += 64) {
      const M = new Int32Array(16);
      for (let i = 0; i < 16; i++) M[i] = dv.getInt32(off + i * 4, true);
      let A = a0;
      let B = b0;
      let C = c0;
      let D = d0;
      for (let i = 0; i < 64; i++) {
        let F: number;
        let g: number;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        F = (F + A + K[i] + M[g]) | 0;
        A = D;
        D = C;
        C = B;
        B = (B + ((F << s[i]) | (F >>> (32 - s[i])))) | 0;
      }
      a0 = (a0 + A) | 0;
      b0 = (b0 + B) | 0;
      c0 = (c0 + C) | 0;
      d0 = (d0 + D) | 0;
    }

    const out = new Uint8Array(16);
    const odv = new DataView(out.buffer);
    odv.setInt32(0, a0, true);
    odv.setInt32(4, b0, true);
    odv.setInt32(8, c0, true);
    odv.setInt32(12, d0, true);
    return bytesToHex(out);
  }

  // ---------------- AES (128/192/256, CBC/ECB) ----------------
  const SBOX = new Uint8Array([
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
  ]);
  const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

  function xtime(x: number): number {
    return ((x << 1) ^ ((x >> 7) * 0x1b)) & 0xff;
  }

  function expandKey(key: Uint8Array): { words: Uint8Array; rounds: number } {
    const nk = key.length / 4;
    const rounds = nk + 6;
    const words = new Uint8Array(16 * (rounds + 1));
    words.set(key);
    const totalWords = 4 * (rounds + 1);
    const temp = new Uint8Array(4);
    for (let i = nk; i < totalWords; i++) {
      temp[0] = words[(i - 1) * 4];
      temp[1] = words[(i - 1) * 4 + 1];
      temp[2] = words[(i - 1) * 4 + 2];
      temp[3] = words[(i - 1) * 4 + 3];
      if (i % nk === 0) {
        const t0 = temp[0];
        temp[0] = SBOX[temp[1]] ^ RCON[i / nk - 1];
        temp[1] = SBOX[temp[2]];
        temp[2] = SBOX[temp[3]];
        temp[3] = SBOX[t0];
      } else if (nk > 6 && i % nk === 4) {
        temp[0] = SBOX[temp[0]];
        temp[1] = SBOX[temp[1]];
        temp[2] = SBOX[temp[2]];
        temp[3] = SBOX[temp[3]];
      }
      for (let j = 0; j < 4; j++) {
        words[i * 4 + j] = words[(i - nk) * 4 + j] ^ temp[j];
      }
    }
    return { words, rounds };
  }

  function encryptBlock(
    input: Uint8Array,
    words: Uint8Array,
    rounds: number
  ): Uint8Array {
    const state = new Uint8Array(input);
    for (let i = 0; i < 16; i++) state[i] ^= words[i];
    for (let round = 1; round <= rounds; round++) {
      for (let i = 0; i < 16; i++) state[i] = SBOX[state[i]];
      const t = state.slice();
      for (let r = 1; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          state[r + 4 * c] = t[r + 4 * ((c + r) % 4)];
        }
      }
      if (round !== rounds) {
        for (let c = 0; c < 4; c++) {
          const i = 4 * c;
          const a0 = state[i];
          const a1 = state[i + 1];
          const a2 = state[i + 2];
          const a3 = state[i + 3];
          const x = a0 ^ a1 ^ a2 ^ a3;
          state[i] = a0 ^ x ^ xtime(a0 ^ a1);
          state[i + 1] = a1 ^ x ^ xtime(a1 ^ a2);
          state[i + 2] = a2 ^ x ^ xtime(a2 ^ a3);
          state[i + 3] = a3 ^ x ^ xtime(a3 ^ a0);
        }
      }
      const keyOffset = round * 16;
      for (let i = 0; i < 16; i++) state[i] ^= words[keyOffset + i];
    }
    return state;
  }

  function aesEncrypt(buffer: any, mode: string, key: any, iv: any): LxBuffer {
    const match = /^aes-(128|192|256)-(cbc|ecb)$/i.exec(String(mode || ''));
    if (!match) throw new Error('不支持的 AES 模式: ' + mode);
    const input =
      buffer instanceof Uint8Array ? buffer : LxBuffer.from(buffer);
    const keyBytes = LxBuffer.from(key);
    const expectedLen = Number(match[1]) / 8;
    if (keyBytes.length !== expectedLen) {
      throw new Error('AES key 长度不匹配');
    }
    const { words, rounds } = expandKey(keyBytes);
    const padLen = 16 - (input.length % 16);
    const padded = new Uint8Array(input.length + padLen);
    padded.set(input);
    padded.fill(padLen, input.length);
    const out = new Uint8Array(padded.length);
    const modeName = match[2].toLowerCase();
    if (modeName === 'ecb') {
      for (let off = 0; off < padded.length; off += 16) {
        out.set(
          encryptBlock(padded.subarray(off, off + 16), words, rounds),
          off
        );
      }
    } else {
      let prev = iv ? LxBuffer.from(iv) : new Uint8Array(16);
      if (prev.length !== 16) throw new Error('AES IV 长度必须是 16');
      for (let off = 0; off < padded.length; off += 16) {
        const block = new Uint8Array(16);
        for (let i = 0; i < 16; i++) block[i] = padded[off + i] ^ prev[i];
        const enc = encryptBlock(block, words, rounds);
        out.set(enc, off);
        prev = enc;
      }
    }
    return new LxBuffer(out);
  }

  // ---------------- RSA (PKCS#1 v1.5 raw / no padding) ----------------
  function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
    let result = BigInt(1);
    let b = base % mod;
    let e = exp;
    while (e > BigInt(0)) {
      if (e & BigInt(1)) result = (result * b) % mod;
      b = (b * b) % mod;
      e >>= BigInt(1);
    }
    return result;
  }

  function parsePublicKeyPem(pem: any): { n: bigint; e: bigint } {
    const text = String(pem);
    const b64 = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const der = base64ToBytes(b64);

    function readNode(offset: number): {
      tag: number;
      start: number;
      end: number;
      next: number;
    } {
      let pos = offset;
      const tag = der[pos++];
      let len = der[pos++];
      if (len & 0x80) {
        const count = len & 0x7f;
        len = 0;
        for (let i = 0; i < count; i++) len = (len << 8) | der[pos++];
      }
      return { tag, start: pos, end: pos + len, next: pos + len };
    }

    function readInt(node: { start: number; end: number }): bigint {
      const bytes = der.subarray(node.start, node.end);
      let i = 0;
      while (i < bytes.length - 1 && bytes[i] === 0) i++;
      return BigInt('0x' + (bytesToHex(bytes.subarray(i)) || '0'));
    }

    const top = readNode(0);
    let rsaSeq = top;
    const first = readNode(top.start);
    if (first.tag === 0x30) {
      const second = readNode(first.next);
      if (second.tag === 0x03) {
        // BIT STRING：首字节是 unused bits
        rsaSeq = readNode(second.start + 1);
      }
    }
    const nNode = readNode(rsaSeq.start);
    const eNode = readNode(nNode.next);
    return { n: readInt(nNode), e: readInt(eNode) };
  }

  function rsaEncrypt(buffer: any, key: any): LxBuffer {
    const input =
      buffer instanceof Uint8Array ? buffer : LxBuffer.from(buffer);
    const { n, e } = parsePublicKeyPem(key);
    const keyBytes = Math.ceil(n.toString(16).length / 2);
    if (input.length > keyBytes) throw new Error('RSA 输入过长');
    const padded = new Uint8Array(keyBytes);
    padded.set(input, keyBytes - input.length);
    let m = BigInt(0);
    for (let i = 0; i < keyBytes; i++) {
      m = (m << BigInt(8)) | BigInt(padded[i]);
    }
    const c = modPow(m, e, n);
    let hex = c.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    const outBytes = hexToBytes(hex);
    const out = new Uint8Array(keyBytes);
    out.set(outBytes, keyBytes - outBytes.length);
    return new LxBuffer(out);
  }

  function randomBytes(size: number): LxBuffer {
    const bytes = new Uint8Array(size);
    (scope.crypto || crypto).getRandomValues(bytes);
    return new LxBuffer(bytes);
  }

  // ---------------- zlib ----------------
  function zlibInflate(buf: any): Promise<LxBuffer> {
    const bytes = buf instanceof Uint8Array ? buf : LxBuffer.from(buf);
    const stream = new Blob([bytes as any])
      .stream()
      .pipeThrough(new DecompressionStream('deflate'));
    return new Response(stream)
      .arrayBuffer()
      .then((ab) => new LxBuffer(new Uint8Array(ab)));
  }
  function zlibDeflate(data: any): Promise<LxBuffer> {
    const bytes = data instanceof Uint8Array ? data : LxBuffer.from(data);
    const stream = new Blob([bytes as any])
      .stream()
      .pipeThrough(new CompressionStream('deflate'));
    return new Response(stream)
      .arrayBuffer()
      .then((ab) => new LxBuffer(new Uint8Array(ab)));
  }

  // ---------------- lx runtime ----------------
  let scriptText = '';
  let proxyUrl = '';
  let scriptInfo: any = {};
  let requestHandler: any = null;
  let initedData: any = null;
  let initedResolve: ((value: any) => void) | null = null;
  let updateAlertData: any = null;

  function lxRequest(
    url: string,
    options: any,
    callback?: (err: any, resp: any, body: any) => void
  ): any {
    const opts = options || {};
    const timeout =
      typeof opts.timeout === 'number' && opts.timeout > 0
        ? Math.min(opts.timeout, 60000)
        : 60000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout + 5000);
    const payload = {
      url,
      method: String(opts.method || 'GET').toUpperCase(),
      headers: opts.headers || {},
      body: opts.body,
      form: opts.form,
      formData: opts.formData,
      timeout,
      followMax: opts.follow_max,
    };

    const promise = fetch(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (res) => {
        const text = await res.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          data = {
            statusCode: res.status,
            statusMessage: res.statusText,
            headers: {},
            body: text,
            raw: text,
            bytes: text.length,
          };
        }
        if (!res.ok && data && data.error) {
          throw new Error(String(data.error));
        }
        return {
          statusCode: data.statusCode ?? res.status,
          statusMessage: data.statusMessage ?? res.statusText,
          headers: data.headers || {},
          bytes: data.bytes || 0,
          raw: data.raw,
          body: data.body !== undefined ? data.body : data.raw,
        };
      })
      .finally(() => clearTimeout(timer));

    const abort: any = () => controller.abort();
    abort.then = (onFulfilled: any, onRejected: any) =>
      promise.then(onFulfilled, onRejected);
    abort.catch = (onRejected: any) => promise.catch(onRejected);
    abort.finally = (fn: any) => promise.finally(fn);

    if (typeof callback === 'function') {
      promise.then(
        (resp) => callback(null, resp, resp.body),
        (err) => callback(err, null, null)
      );
    } else {
      promise.catch(() => {});
    }
    return abort;
  }

  function makeLx() {
    return {
      EVENT_NAMES: {
        request: 'request',
        inited: 'inited',
        updateAlert: 'updateAlert',
      },
      version: '2.0.0',
      env: 'desktop',
      currentScriptInfo: { ...scriptInfo, rawScript: scriptText },
      on(eventName: string, handler: any) {
        if (eventName === 'request') {
          requestHandler = handler;
          return Promise.resolve();
        }
        return Promise.reject(
          new Error('The event is not supported: ' + eventName)
        );
      },
      send(eventName: string, data: any) {
        if (eventName === 'inited') {
          if (initedData) return Promise.reject(new Error('Script is inited'));
          initedData = data;
          if (initedResolve) initedResolve(data);
          return Promise.resolve();
        }
        if (eventName === 'updateAlert') {
          updateAlertData = data;
          return Promise.resolve();
        }
        return Promise.reject(
          new Error('The event is not supported: ' + eventName)
        );
      },
      request: lxRequest,
      utils: {
        crypto: { aesEncrypt, rsaEncrypt, randomBytes, md5 },
        buffer: {
          from: (...args: any[]) => (LxBuffer as any).from(...args),
          bufToString: (buf: any, format: string) =>
            LxBuffer.from(buf, 'binary').toString(format),
        },
        zlib: { inflate: zlibInflate, deflate: zlibDeflate },
      },
    };
  }

  let initResult: any = null;

  async function handleInit(msg: any) {
    scriptText = String(msg.script || '');
    proxyUrl = String(msg.proxyUrl || '');
    scriptInfo = msg.scriptInfo || {};
    scope.window = scope;
    scope.self = scope;
    scope.Buffer = scope.Buffer || LxBuffer;
    scope.document =
      scope.document || {
        getElementsByTagName: () => [{ innerText: scriptText }],
        createElement: () => ({}),
      };
    scope.lx = makeLx();

    const initedPromise = new Promise((resolve) => {
      initedResolve = resolve;
    });
    let runError: any = null;
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function(scriptText);
      fn.call(scope);
    } catch (error) {
      runError = error;
    }
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
    const data = initedData || (await Promise.race([initedPromise, timeout]));
    if (!data) {
      return {
        ok: false,
        error: runError
          ? String((runError as any).message || runError)
          : '脚本未发送 inited 事件（可能不支持当前环境）',
      };
    }
    return {
      ok: true,
      sources: data.sources || {},
      message: data.message || '',
      openDevTools: data.openDevTools === true,
      updateAlert: updateAlertData || undefined,
    };
  }

  scope.onmessage = async (event: any) => {
    const msg = (event && event.data) || {};
    if (msg.type === 'init') {
      if (!initResult) initResult = await handleInit(msg);
      scope.postMessage({ type: 'ready', ...initResult });
      return;
    }
    if (msg.type === 'invoke') {
      const id = msg.id;
      if (!initResult) {
        scope.postMessage({ type: 'error', id, message: 'worker not ready' });
        return;
      }
      if (!initResult.ok) {
        scope.postMessage({ type: 'error', id, message: initResult.error || 'init failed' });
        return;
      }
      if (!requestHandler) {
        scope.postMessage({ type: 'error', id, message: 'Request event is not defined' });
        return;
      }
      try {
        const data = await requestHandler.call(scope, msg.payload || {});
        scope.postMessage({ type: 'result', id, data });
      } catch (error) {
        scope.postMessage({
          type: 'error',
          id,
          message: String((error as any)?.message || error),
        });
      }
      return;
    }
  };
}

// ---------------- main-thread manager ----------------

interface WorkerHandle {
  worker: Worker;
  ready: Promise<{ ok: boolean; sources?: Record<string, LxScriptSourceInfo>; error?: string }>;
  seq: number;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: any }>;
}

function createLxWorker(
  entry: LxSourceEntry,
  proxyUrl: string
): WorkerHandle {
  const source = `(${lxWorkerMain.toString()})();`;
  const blob = new Blob([source], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  const worker = new Worker(url);
  const pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: any }
  >();

  let resolveReady!: (value: any) => void;
  const ready = new Promise<any>((resolve) => {
    resolveReady = resolve;
  });

  worker.onmessage = (event: MessageEvent) => {
    const msg = event.data || {};
    if (msg.type === 'ready') {
      resolveReady({
        ok: !!msg.ok,
        sources: msg.sources,
        error: msg.error,
      });
      return;
    }
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    clearTimeout(item.timer);
    if (msg.type === 'result') item.resolve(msg.data);
    else item.reject(new Error(msg.message || '脚本执行失败'));
  };
  worker.onerror = (event: ErrorEvent) => {
    resolveReady({ ok: false, error: event.message || 'worker error' });
    pending.forEach((item) => {
      clearTimeout(item.timer);
      item.reject(new Error(event.message || 'worker error'));
    });
    pending.clear();
  };

  worker.postMessage({
    type: 'init',
    script: entry.script,
    proxyUrl,
    scriptInfo: {
      name: entry.name,
      description: entry.description,
      version: entry.version,
      author: entry.author,
      homepage: entry.homepage,
    },
  });

  return { worker, ready, seq: 1, pending };
}

class LxSourceRuntime {
  private entries: LxSourceEntry[] | null = null;
  private loading: Promise<LxSourceEntry[]> | null = null;
  private workers = new Map<string, WorkerHandle>();

  async getEntries(force = false): Promise<LxSourceEntry[]> {
    if (this.entries && !force) return this.entries;
    if (this.loading && !force) return this.loading;
    this.loading = fetch('/api/music/v2/lx-sources?include=script', {
      credentials: 'include',
      cache: 'no-store',
    })
      .then((res) => res.json())
      .then((data) => {
        const list: LxSourceEntry[] = Array.isArray(data?.sources)
          ? data.sources
          : [];
        this.entries = list;
        return list;
      })
      .catch(() => {
        this.entries = [];
        return [];
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  async hasSources(): Promise<boolean> {
    return (await this.getEntries()).length > 0;
  }

  private getWorker(entry: LxSourceEntry): WorkerHandle {
    let handle = this.workers.get(entry.id);
    if (!handle) {
      handle = createLxWorker(entry, `${window.location.origin}/api/music/lx-proxy`);
      this.workers.set(entry.id, handle);
    }
    return handle;
  }

  private async invoke(
    handle: WorkerHandle,
    payload: any,
    timeoutMs = 12000
  ): Promise<any> {
    const id = handle.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        handle.pending.delete(id);
        reject(new Error('音源脚本响应超时'));
      }, timeoutMs);
      handle.pending.set(id, { resolve, reject, timer });
      handle.worker.postMessage({ type: 'invoke', id, payload });
    });
  }

  private pickQuality(
    entry: LxSourceEntry,
    source: string,
    requested: string
  ): string | null {
    const info = entry.sources?.[source];
    if (!info) return null;
    if (info.actions && !info.actions.includes('musicUrl')) return null;
    const available = Array.isArray(info.qualitys) ? info.qualitys : [];
    const order = [requested, 'flac', '320k', '192k', '128k'].filter(Boolean);
    for (const q of order) {
      if (available.includes(q)) return q;
    }
    return available[0] || null;
  }

  async resolveMusicUrl(
    song: LxResolveInput,
    quality: string
  ): Promise<{ url: string; sourceName: string } | null> {
    const entries = await this.getEntries();
    if (!entries.length) return null;

    const candidates = entries.filter((entry) => {
      if (!entry.sources) return true; // 没有元数据时乐观尝试
      const info = entry.sources[song.source];
      if (!info) return false;
      return (
        (!info.actions || info.actions.includes('musicUrl')) &&
        (!info.qualitys || info.qualitys.length > 0)
      );
    });
    if (!candidates.length) return null;

    const musicInfo = {
      id: song.id,
      songId: song.id,
      songmid: song.songmid || song.id.split('_').slice(1).join('_'),
      name: song.name,
      singer: song.artist,
      artist: song.artist,
      albumName: song.album,
      album: song.album,
      interval: song.durationText,
      img: song.pic,
      cover: song.pic,
      source: song.source,
    };

    const attempts = candidates.map(async (entry) => {
      const handle = this.getWorker(entry);
      const ready = await handle.ready;
      if (!ready.ok) {
        throw new Error(ready.error || `${entry.name} 初始化失败`);
      }
      const lxQuality = this.pickQuality(entry, song.source, quality) || quality;
      const result = await this.invoke(handle, {
        source: song.source,
        action: 'musicUrl',
        info: { type: lxQuality, musicInfo },
      });
      const url =
        typeof result === 'string'
          ? result
          : result && typeof result.url === 'string'
            ? result.url
            : '';
      if (!/^https?:\/\//i.test(url)) {
        throw new Error(`${entry.name} 未返回有效播放地址`);
      }
      return { url, sourceName: entry.name };
    });

    try {
      return await Promise.any(attempts);
    } catch {
      return null;
    }
  }

  /** 在后台预热所有已启用脚本，减少首次点击播放的等待。 */
  async warmup() {
    try {
      const entries = await this.getEntries();
      for (const entry of entries) {
        const handle = this.getWorker(entry);
        handle.ready.catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  /** 后台校验脚本：返回支持的平台/音质，失败时返回错误信息。 */
  async validateScript(
    script: string,
    name = '临时音源'
  ): Promise<{ ok: boolean; sources?: Record<string, LxScriptSourceInfo>; error?: string }> {
    const entry: LxSourceEntry = { id: `validate_${Date.now()}`, name, script };
    const handle = createLxWorker(entry, `${window.location.origin}/api/music/lx-proxy`);
    try {
      const ready = await Promise.race([
        handle.ready,
        new Promise<any>((resolve) =>
          setTimeout(() => resolve({ ok: false, error: '脚本初始化超时' }), 10000)
        ),
      ]);
      handle.worker.terminate();
      return ready;
    } catch (error) {
      handle.worker.terminate();
      return { ok: false, error: String((error as any)?.message || error) };
    }
  }

  terminateAll() {
    this.workers.forEach((handle) => handle.worker.terminate());
    this.workers.clear();
  }
}

export const lxSourceRuntime = new LxSourceRuntime();
