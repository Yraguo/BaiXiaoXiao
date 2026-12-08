import type { ParseResult } from '../../types.ts';
import { PdfImportError, PDF_ERROR_HINTS, type PdfErrorKind } from './errors.ts';
import { inflateZlib, toBytes } from './inflate.ts';
import { extractTextItems, decodeLiteral } from './extract.ts';
import {
  parsePdfTimetable,
  rowsToParseResult,
  parseWeeks,
  formatWeeks,
  maxWeekOf,
  parseBlock,
  headerDay,
  type RawCourseRow,
  type PdfTimetableRawResult
} from './parser.ts';

export interface BuctJwExamItem {
  name: string;
  time: string;
  room: string;
  seat: string;
  form: string;
  type: string;
  campus: string;
  remark: string;
}

export interface BuctJwRoomItem {
  room: string;
  building: string;
  campus: string;
  capacity: string;
  type: string;
}

export interface BuctJwPair {
  label: string;
  value: string;
}

export interface BuctJwDirectResponse {
  ok: boolean;
  kind?: string;
  error?: string;
  courses?: RawCourseRow[];
  exams?: BuctJwExamItem[];
  /** 空闲教室结果（action=freeroom） */
  rooms?: BuctJwRoomItem[];
  total?: number;
  channel?: string;
  /** 学业情况的「指标：数值」，school 已算好，前端原样展示 */
  pairs?: BuctJwPair[];
  /** 学业情况页面里的表格（每个表格是「行 × 单元格」） */
  tables?: string[][][];
  /** 诊断步骤，出错时给人看 */
  steps?: Array<Record<string, unknown>>;
  term?: { xnm: string; xqm: string; semester: number; label: string } | null;
}

export function parsePdfToUnimateResult(buffer: ArrayBuffer | Uint8Array, defaultTerm = ''): {
  parsed: ParseResult;
  maxWeek: number;
} {
  const raw = parsePdfTimetable(buffer);
  const parsed = rowsToParseResult(raw.rows, {
    semesterLabel: raw.term || defaultTerm,
    studentName: '课表 PDF 本机解析',
    warnings: raw.warnings
  });
  return { parsed, maxWeek: raw.maxWeek };
}

/**
 * 调用本地网页服务端 `/api/buct-jw`（百小鸮正方协议层：单连接 keep-alive + RSA 加密 + 同会话取考试）。
 * 密码仅随本次 POST 发给当前站点同源中间件，用完即弃，不落盘。
 */
export async function requestBuctJwDirect(payload: {
  username: string;
  password: string;
  xnm: string;
  semester: number;
  action?: 'timetable' | 'exam' | 'probe' | 'grades' | 'freeroom';
  /** 仅 action=freeroom：周次 / 星期 / 节次 */
  weeks?: number[];
  weekdays?: number[];
  periods?: number[];
}): Promise<BuctJwDirectResponse> {
  let resp: Response;
  try {
    resp = await fetch('/api/buct-jw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch {
    return {
      ok: false,
      kind: 'NO_LOCAL_PROXY',
      error: '当前为纯静态网页环境，未连接本地教务代理服务。请改用旁边的「PDF 课表导入」（纯浏览器解析，无需服务端），或在本地运行 npm run dev 使用教务直连。'
    };
  }
  if (resp.status === 404 || resp.status === 405) {
    return {
      ok: false,
      kind: 'NO_LOCAL_PROXY',
      error: '当前静态托管未开启教务代理接口。推荐直接使用「PDF 课表导入」在浏览器本地秒解课表！'
    };
  }
  try {
    return (await resp.json()) as BuctJwDirectResponse;
  } catch {
    return { ok: false, kind: 'BAD_RESPONSE', error: '教务代理返回了无法解析的响应，请重试或改用 PDF 导入。' };
  }
}

export {
  PdfImportError,
  PDF_ERROR_HINTS,
  inflateZlib,
  toBytes,
  extractTextItems,
  decodeLiteral,
  parsePdfTimetable,
  rowsToParseResult,
  parseWeeks,
  formatWeeks,
  maxWeekOf,
  parseBlock,
  headerDay
};
export type { PdfErrorKind, RawCourseRow, PdfTimetableRawResult };
