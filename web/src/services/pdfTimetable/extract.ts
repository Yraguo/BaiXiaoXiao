/**
 * 从课表 PDF 里提取「文字 + 坐标」（移植自百小鸮 utils/pdf/extract.js）。
 *
 * 北化导出的课表 PDF 内容流使用 FlateDecode 压缩，文字由 (...) Tj / <...> Tj 绘制，
 * 坐标由 Tm / Td 给出，中文按 UniGB-UCS2-H 双字节 UCS-2 编码。
 */
import { inflateZlib, toBytes } from './inflate.ts';
import { PdfImportError } from './errors.ts';

export interface PdfTextItem {
  group: number;
  x: number;
  y: number;
  text: string;
}

const TOKEN = /([-\d.]+(?:\s+[-\d.]+){5})\s+Tm|([-\d.]+)\s+([-\d.]+)\s+Td|\(((?:\\.|[^()\\])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj/g;

function latin1(bytes: Uint8Array): string {
  let text = '';
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const slice = bytes.subarray(offset, offset + CHUNK);
    let part = '';
    for (let i = 0; i < slice.length; i += 1) part += String.fromCharCode(slice[i]);
    text += part;
  }
  return text;
}

function streamsOf(bytes: Uint8Array, raw: string): Uint8Array[] {
  const streams: Uint8Array[] = [];
  let cursor = 0;
  while ((cursor = raw.indexOf('stream', cursor)) >= 0) {
    if (cursor > 0 && raw.slice(cursor - 3, cursor) === 'end') { cursor += 6; continue; }
    let start = cursor + 6;
    if (raw[start] === '\r') start += 1;
    if (raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let stop = end;
    if (raw[stop - 1] === '\n') stop -= 1;
    if (raw[stop - 1] === '\r') stop -= 1;
    if (stop > start) streams.push(bytes.subarray(start, stop));
    cursor = end + 9;
  }
  return streams;
}

function decodeBytes(bytes: number[], ucs2: boolean): string {
  let text = '';
  if (ucs2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return text;
  }
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

export function decodeLiteral(raw: string, ucs2: boolean): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') { bytes.push(ch.charCodeAt(0) & 0xff); continue; }
    const next = raw[++i];
    if (next >= '0' && next <= '7') {
      let octal = next;
      for (let c = 0; c < 2 && raw[i + 1] >= '0' && raw[i + 1] <= '7'; c += 1) {
        octal += raw[++i];
      }
      bytes.push(parseInt(octal, 8) & 0xff);
    } else {
      const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
      bytes.push(escapes[next] !== undefined ? escapes[next] : next.charCodeAt(0));
    }
  }
  return decodeBytes(bytes, ucs2);
}

function decodeHex(raw: string, ucs2: boolean): string {
  const hex = raw.replace(/\s+/g, '');
  const bytes: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return decodeBytes(bytes, ucs2);
}

function scanContent(content: string, group: number, ucs2: boolean, items: PdfTextItem[]): void {
  TOKEN.lastIndex = 0;
  let x = 0;
  let y = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(content)) !== null) {
    if (match[1] !== undefined) {
      const matrix = match[1].split(/\s+/).map(Number);
      x = matrix[4];
      y = matrix[5];
    } else if (match[2] !== undefined) {
      x += Number(match[2]);
      y += Number(match[3]);
    } else if (match[4] !== undefined) {
      items.push({ group, x, y, text: decodeLiteral(match[4], ucs2) });
    } else if (match[5] !== undefined) {
      items.push({ group, x, y, text: decodeHex(match[5], ucs2) });
    }
  }
}

export function extractTextItems(input: unknown): PdfTextItem[] {
  const bytes = toBytes(input);
  const raw = latin1(bytes);
  if (raw.slice(0, 5) !== '%PDF-') {
    throw new PdfImportError('NOT_PDF', '这不是 PDF 文件，请选择从学校课表页导出的 PDF。');
  }
  if (/\/Encrypt\b/.test(raw)) {
    throw new PdfImportError('ENCRYPTED', '这份 PDF 已加密，请重新导出一份未加密的课表。');
  }

  const ucs2 = /UniGB-UCS2-H|Identity-H|UCS2|UTF-16/i.test(raw);
  const items: PdfTextItem[] = [];
  let decodedStreams = 0;
  streamsOf(bytes, raw).forEach((chunk, group) => {
    let content: string | null = null;
    try {
      content = latin1(inflateZlib(chunk));
      decodedStreams += 1;
    } catch {
      const plain = latin1(chunk);
      if (!/BT|Tm|Tj/.test(plain)) return;
      content = plain;
    }
    scanContent(content, group, ucs2, items);
  });

  if (!items.length) {
    if (!decodedStreams) {
      throw new PdfImportError('INFLATE_FAILED', '无法读取 PDF 内容，文件可能已损坏或使用了不支持的压缩方式。');
    }
    throw new PdfImportError('NO_TEXT_LAYER', '这份 PDF 没有可读取的文字层（可能是截图或扫描件），请在课表页用「输出 PDF」重新导出。');
  }
  if (!items.some((item) => /[\u4e00-\u9fa5]/.test(item.text))) {
    throw new PdfImportError('UNSUPPORTED_FORMAT', '无法识别 PDF 里的中文，可能不是学校导出的课表文件。');
  }
  return items;
}
