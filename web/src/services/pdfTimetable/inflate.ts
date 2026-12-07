/**
 * 极简 zlib / DEFLATE 解压，纯 TS/JS、零第三方依赖（移植自百小鸮 utils/pdf/inflate.js）。
 *
 * 北化正方导出的课表 PDF 内容流是「2 字节 zlib 头 + DEFLATE + 4 字节 Adler32」。
 * 直接在前端内存完成固定 Huffman、动态 Huffman、存储块和 LZ77 回溯解码，
 * 无需引入数 MB 的 pdfjs 运行时或 Web Worker。
 */

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  count: number[];
  symbol: number[];
}

function buildHuffman(lengths: number[]): HuffmanTable {
  const count = new Array(16).fill(0);
  lengths.forEach((len) => { if (len) count[len] += 1; });
  count[0] = 0;
  const offsets = new Array(16).fill(0);
  for (let len = 1; len < 15; len += 1) offsets[len + 1] = offsets[len] + count[len];
  const symbol: number[] = [];
  lengths.forEach((len, idx) => {
    if (!len) return;
    symbol[offsets[len]] = idx;
    offsets[len] += 1;
  });
  return { count, symbol };
}

function fixedTables(): { literal: HuffmanTable; distance: HuffmanTable } {
  const literal: number[] = [];
  for (let i = 0; i < 144; i += 1) literal.push(8);
  for (let i = 144; i < 256; i += 1) literal.push(9);
  for (let i = 256; i < 280; i += 1) literal.push(7);
  for (let i = 280; i < 288; i += 1) literal.push(8);
  return {
    literal: buildHuffman(literal),
    distance: buildHuffman(new Array(32).fill(5))
  };
}

export function toBytes(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (Object.prototype.toString.call(input) === '[object ArrayBuffer]') return new Uint8Array(input as ArrayBuffer);
  if (Array.isArray(input)) return Uint8Array.from(input);
  if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if (obj.type === 'Buffer' && Array.isArray(obj.data)) return Uint8Array.from(obj.data as number[]);
    if (typeof obj.byteLength === 'number') {
      try { return new Uint8Array(input as ArrayBufferLike); } catch { /* 统一落到下方报错 */ }
    }
  }
  if (typeof input === 'string') {
    const bytes = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const code = input.charCodeAt(i);
      if (code > 0xff) throw new Error('文件内容不是二进制数据（请重新选择原始 PDF 文件）');
      bytes[i] = code;
    }
    return bytes;
  }
  throw new Error('文件内容不是二进制数据');
}

export function inflateZlib(input: unknown): Uint8Array {
  const bytes = toBytes(input);
  if (bytes.length < 6) throw new Error('压缩流内容过短');
  const cmf = bytes[0];
  const flg = bytes[1];
  if ((cmf & 0x0f) !== 8 || (cmf >> 4) > 7) throw new Error('不支持的压缩算法');
  if (((cmf << 8) + flg) % 31 !== 0) throw new Error('压缩流头部校验失败');
  if (flg & 0x20) throw new Error('不支持预设字典的压缩流');

  let pos = 2;
  let bitBuffer = 0;
  let bitCount = 0;
  let output = new Uint8Array(8192);
  let length = 0;

  function push(value: number): void {
    if (length === output.length) {
      const bigger = new Uint8Array(output.length * 2);
      bigger.set(output);
      output = bigger;
    }
    output[length] = value;
    length += 1;
  }

  function bits(need: number): number {
    while (bitCount < need) {
      if (pos >= bytes.length) throw new Error('压缩流意外结束');
      bitBuffer |= bytes[pos] << bitCount;
      pos += 1;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << need) - 1);
    bitBuffer >>>= need;
    bitCount -= need;
    return value;
  }

  function decodeSymbol(table: HuffmanTable): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let size = 1; size <= 15; size += 1) {
      code |= bits(1);
      const count = table.count[size];
      if (code - first < count) {
        const sym = table.symbol[index + (code - first)];
        if (sym === undefined) throw new Error('压缩流含无效编码');
        return sym;
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('压缩流含无效 Huffman 编码');
  }

  function dynamicTables(): { literal: HuffmanTable; distance: HuffmanTable } {
    const literalCount = bits(5) + 257;
    const distanceCount = bits(5) + 1;
    const codeLengthCount = bits(4) + 4;
    const codeLengths = new Array(19).fill(0);
    for (let i = 0; i < codeLengthCount; i += 1) codeLengths[CLEN_ORDER[i]] = bits(3);
    const codeTable = buildHuffman(codeLengths);
    const lengths: number[] = [];
    while (lengths.length < literalCount + distanceCount) {
      const sym = decodeSymbol(codeTable);
      if (sym < 16) {
        lengths.push(sym);
      } else if (sym === 16) {
        if (!lengths.length) throw new Error('压缩流长度表损坏');
        const repeat = bits(2) + 3;
        const prev = lengths[lengths.length - 1];
        for (let i = 0; i < repeat; i += 1) lengths.push(prev);
      } else if (sym === 17) {
        const repeat = bits(3) + 3;
        for (let i = 0; i < repeat; i += 1) lengths.push(0);
      } else if (sym === 18) {
        const repeat = bits(7) + 11;
        for (let i = 0; i < repeat; i += 1) lengths.push(0);
      } else {
        throw new Error('压缩流长度表含无效符号');
      }
    }
    return {
      literal: buildHuffman(lengths.slice(0, literalCount)),
      distance: buildHuffman(lengths.slice(literalCount))
    };
  }

  let isFinal = 0;
  do {
    isFinal = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuffer = 0;
      bitCount = 0;
      if (pos + 4 > bytes.length) throw new Error('压缩流存储块不完整');
      const size = bytes[pos] | (bytes[pos + 1] << 8);
      const inverse = bytes[pos + 2] | (bytes[pos + 3] << 8);
      pos += 4;
      if ((size ^ 0xffff) !== inverse) throw new Error('压缩流存储块长度校验失败');
      if (pos + size > bytes.length) throw new Error('压缩流存储块数据不完整');
      for (let i = 0; i < size; i += 1) push(bytes[pos + i]);
      pos += size;
      continue;
    }
    const tables = type === 1 ? fixedTables() : type === 2 ? dynamicTables() : null;
    if (!tables) throw new Error('压缩流含保留块类型');
    for (;;) {
      const sym = decodeSymbol(tables.literal);
      if (sym < 256) {
        push(sym);
        continue;
      }
      if (sym === 256) break;
      const lengthIndex = sym - 257;
      if (lengthIndex >= LEN_BASE.length) throw new Error('压缩流含无效长度码');
      const runLength = LEN_BASE[lengthIndex] + bits(LEN_EXTRA[lengthIndex]);
      const distanceSymbol = decodeSymbol(tables.distance);
      if (distanceSymbol >= DIST_BASE.length) throw new Error('压缩流含无效距离码');
      const distance = DIST_BASE[distanceSymbol] + bits(DIST_EXTRA[distanceSymbol]);
      if (distance > length) throw new Error('压缩流回溯距离越界');
      for (let i = 0; i < runLength; i += 1) {
        push(output[length - distance]);
      }
    }
  } while (!isFinal);

  return output.subarray(0, length);
}
