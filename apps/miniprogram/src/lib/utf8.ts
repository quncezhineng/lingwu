/**
 * 小程序没有可靠的 TextDecoder，这里实现增量 UTF-8 解码：
 * 收到半个多字节字符时先缓存，等下一块到达再拼出来，避免中文乱码。
 */
export interface Utf8StreamDecoder {
  push(chunk: ArrayBuffer | Uint8Array): string;
  flush(): string;
  reset(): void;
}

const REPLACEMENT = 0xfffd;

function unitsToString(units: readonly number[]): string {
  if (units.length === 0) return "";
  let out = "";
  const batch = 4096;
  for (let index = 0; index < units.length; index += batch) {
    out += String.fromCharCode(...units.slice(index, index + batch));
  }
  return out;
}

export function createUtf8Decoder(): Utf8StreamDecoder {
  let carry = new Uint8Array(0);

  const decode = (bytes: Uint8Array, final: boolean): string => {
    const units: number[] = [];
    let index = 0;
    while (index < bytes.length) {
      const lead = bytes[index];
      if (lead < 0x80) {
        units.push(lead);
        index += 1;
        continue;
      }
      let needed = 0;
      let codePoint = 0;
      let min = 0;
      if (lead >= 0xc2 && lead <= 0xdf) {
        needed = 2;
        codePoint = lead & 0x1f;
        min = 0x80;
      } else if (lead >= 0xe0 && lead <= 0xef) {
        needed = 3;
        codePoint = lead & 0x0f;
        min = 0x800;
      } else if (lead >= 0xf0 && lead <= 0xf4) {
        needed = 4;
        codePoint = lead & 0x07;
        min = 0x10000;
      } else {
        units.push(REPLACEMENT);
        index += 1;
        continue;
      }
      if (index + needed > bytes.length) break;
      let valid = true;
      for (let offset = 1; offset < needed; offset += 1) {
        const next = bytes[index + offset];
        if ((next & 0xc0) !== 0x80) {
          valid = false;
          break;
        }
        codePoint = (codePoint << 6) | (next & 0x3f);
      }
      if (!valid) {
        units.push(REPLACEMENT);
        index += 1;
        continue;
      }
      if (codePoint < min || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        units.push(REPLACEMENT);
        index += 1;
        continue;
      }
      index += needed;
      if (codePoint <= 0xffff) {
        units.push(codePoint);
      } else {
        const offset = codePoint - 0x10000;
        units.push(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      }
    }
    if (index < bytes.length) {
      carry = bytes.slice(index);
    } else {
      carry = new Uint8Array(0);
    }
    if (final && carry.length > 0) {
      units.push(REPLACEMENT);
      carry = new Uint8Array(0);
    }
    return unitsToString(units);
  };

  return {
    push(chunk) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      if (bytes.length === 0) return "";
      if (carry.length === 0) return decode(bytes, false);
      const combined = new Uint8Array(carry.length + bytes.length);
      combined.set(carry);
      combined.set(bytes, carry.length);
      return decode(combined, false);
    },
    flush() {
      if (carry.length === 0) return "";
      return decode(carry, true);
    },
    reset() {
      carry = new Uint8Array(0);
    },
  };
}
