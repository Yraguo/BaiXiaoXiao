/**
 * 把带坐标的文字片段还原成课程行，并映射为 Unimate 的 ParseResult（移植自百小鸮 utils/pdf/parser.js + weeks.js）。
 *
 * 支持北化教务系统「学生课表查询 → 输出 PDF」导出的两种版式：
 *  1) 表格式：星期在表头，课程块含 "(1-2节)"；自动跨页拼接断行课名。
 *  2) 列表式：星期 / 节次 / 课名 / 详情四列分段。
 */
import type { Course, ParseDiagnostic, ParseResult } from '../../types.ts';
import { courseColorIndex } from '../../catalog/periods.ts';
import { uuid } from '../id.ts';
import { extractTextItems, type PdfTextItem } from './extract.ts';
import { PdfImportError } from './errors.ts';

export interface RawCourseRow {
  name: string;
  day: number;
  startPeriod: number;
  endPeriod: number;
  weeks: number[];
  campus?: string;
  room?: string;
  teacher?: string;
}

export interface PdfTimetableRawResult {
  rows: RawCourseRow[];
  term: string;
  maxWeek: number;
  distinct: number;
  warnings: string[];
}

const DAY_CHARS = '一二三四五六日天';
const COURSE_MARK = '\u2605\u25cb\u25cf\u25c7';
const MAX_WEEKS = 30;
const LIST_DETAIL = /(周数|校区|地点|教师|教学班|考核方式|选课备注|学时|学分)\s*[:：]/;

export function parseWeeks(input: string, totalWeeks = 30): number[] {
  const max = Math.max(1, Number(totalWeeks) || 30);
  const text = String(input || '')
    .replace(/[第周()（）【】\[\]]/g, '')
    .replace(/[，、；;]/g, ',')
    .replace(/[—–~至]/g, '-');
  const values = new Set<number>();

  text.split(',').forEach((part) => {
    const token = part.trim();
    if (!token) return;
    const match = /^(\d+)(?:-(\d+))?\s*(单|双)?$/.exec(token);
    if (!match) return;
    const start = Math.max(1, Number(match[1]));
    const end = Math.min(max, Number(match[2] || match[1]));
    const parity = match[3];
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    for (let w = from; w <= to; w += 1) {
      if (w > max) continue;
      if (parity === '单' && w % 2 === 0) continue;
      if (parity === '双' && w % 2 !== 0) continue;
      values.add(w);
    }
  });

  return Array.from(values).sort((a, b) => a - b);
}

export function formatWeeks(weeks: number[]): string {
  const values = Array.from(new Set((weeks || []).map(Number).filter((v) => v > 0))).sort((a, b) => a - b);
  if (!values.length) return '未设置';
  const ranges: string[] = [];
  let start = values[0];
  let prev = values[0];
  for (let i = 1; i <= values.length; i += 1) {
    const cur = values[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    ranges.push(start === prev ? String(start) : `${start}-${prev}`);
    start = cur;
    prev = cur;
  }
  return `${ranges.join('、')}周`;
}

export function maxWeekOf(rows: RawCourseRow[]): number {
  return (rows || []).reduce((max, row) => {
    const local = (row.weeks || []).reduce((m, w) => Math.max(m, w), 0);
    return Math.max(max, local);
  }, 0);
}

export function headerDay(text: string): number {
  const value = String(text || '').trim();
  const match = /^星期([一二三四五六日天])$/.exec(value) || /^周([一二三四五六日天])$/.exec(value);
  if (!match) return 0;
  const idx = DAY_CHARS.indexOf(match[1]);
  return idx >= 6 ? 7 : idx + 1;
}

function columnAnchors(items: PdfTextItem[]): { edges: number[]; left: number } {
  const anchors: Array<number | undefined> = [];
  for (let day = 1; day <= 7; day += 1) {
    const xs = items.filter((it) => headerDay(it.text) === day).map((it) => it.x).sort((a, b) => a - b);
    if (xs.length) anchors[day - 1] = xs[0];
  }
  const found = anchors.filter((v) => v !== undefined);
  if (found.length < 2 || anchors[0] === undefined || anchors[1] === undefined) {
    throw new PdfImportError('UNSUPPORTED_FORMAT', '没有找到「星期一 ~ 星期日」表头，请用教务课表页的「输出 PDF」重新导出。');
  }
  const step = anchors[1] - anchors[0];
  for (let i = 0; i < 7; i += 1) {
    if (anchors[i] === undefined) anchors[i] = anchors[0] + i * step;
  }
  const edges: number[] = [];
  for (let i = 0; i < 6; i += 1) edges.push(((anchors[i] as number) + (anchors[i + 1] as number)) / 2);
  return { edges, left: anchors[0] - 50 };
}

function clean(text: string): string {
  return String(text || '').replace(/\u0002/g, '-').replace(/\s+/g, '');
}

function isTitleLine(text: string): boolean {
  const value = String(text || '');
  if (!value || headerDay(value) !== 0) return false;
  if (/\(\d+-\d+节\)/.test(value)) return false;
  if (value.indexOf('/') >= 0 || /^[:：]/.test(value.trim())) return false;
  return !/学时|学分|考核方式|教学班|选课备注|校区|场地|教师|备注|组成|学号|打印时间|^\s*$/.test(value);
}

export function parseBlock(text: string, day: number): RawCourseRow | null {
  const source = clean(text);
  const period = /\((\d+)-(\d+)节\)/.exec(source);
  if (!period) return null;
  const rawHead = source.slice(0, period.index).split('/').pop() || '';
  const name = rawHead
    .replace(new RegExp('[' + COURSE_MARK + '].*$'), '')
    .replace(/^\d+/, '')
    .trim();
  const detail = source.slice(period.index + period[0].length);
  const weekMatch = /^(.*?)\/校区/.exec(detail);
  const weekText = (weekMatch ? weekMatch[1] : '').replace(/[()（）]/g, '');
  const room = /\/场地[:：]([^/]*?)(?=\/教师|$)/.exec(detail);
  const teacher = /\/教师[:：]([^/]*?)(?=\/教学班|$)/.exec(detail);
  const campus = /\/校区[:：]([^/]*?)(?=\/|$)/.exec(detail);
  return {
    name: name || '',
    day,
    startPeriod: Number(period[1]),
    endPeriod: Number(period[2]),
    weeks: parseWeeks(weekText, MAX_WEEKS),
    campus: campus ? campus[1].trim() : '',
    room: room ? room[1].trim() : '',
    teacher: teacher ? teacher[1].trim() : ''
  };
}

function isComplete(row: RawCourseRow): boolean {
  return !!row.name && row.day >= 1 && row.day <= 7
    && row.startPeriod >= 1 && row.endPeriod >= row.startPeriod && row.weeks.length > 0;
}

interface ListEntry {
  name: string;
  day: number;
  startPeriod: number;
  endPeriod: number;
  detail: string;
}

function toListRow(entry: ListEntry): RawCourseRow {
  const pick = (label: string): string => {
    const m = new RegExp(label + '\\s*[:：]\\s*([^/]*)').exec(entry.detail);
    return m ? m[1].trim() : '';
  };
  return {
    name: entry.name,
    day: entry.day,
    startPeriod: entry.startPeriod,
    endPeriod: entry.endPeriod,
    weeks: parseWeeks(pick('周数'), MAX_WEEKS),
    campus: pick('校区'),
    room: pick('地点'),
    teacher: pick('教师')
  };
}

function parseListItems(items: PdfTextItem[]): { rows: RawCourseRow[]; markers: number } {
  const rows: RawCourseRow[] = [];
  let day = 0;
  let period: { start: number; end: number } | null = null;
  let entry: ListEntry | null = null;
  let markers = 0;

  const flush = (): void => {
    if (!entry) return;
    rows.push(toListRow(entry));
    entry = null;
  };

  items.forEach((item) => {
    const text = String(item.text || '').trim();
    if (!text) return;
    if (/^其他课程/.test(text) || /^打印时间/.test(text)) return;
    if (new RegExp('^[' + COURSE_MARK + ']\\s*[:：]').test(text)) return;

    const dayNo = headerDay(text);
    if (dayNo) {
      flush();
      day = dayNo;
      period = null;
      return;
    }

    const span = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(text);
    if (span) {
      flush();
      period = { start: Number(span[1]), end: Number(span[2]) };
      return;
    }

    if (!day || !period) return;

    if (LIST_DETAIL.test(text) || /^[/:：]/.test(text)) {
      if (entry) entry.detail += text;
      return;
    }

    flush();
    entry = {
      name: text.replace(new RegExp('[' + COURSE_MARK + '].*$'), '').trim(),
      day,
      startPeriod: period.start,
      endPeriod: period.end,
      detail: ''
    };
    markers += 1;
  });
  flush();

  return { rows, markers };
}

function parseGridItems(items: PdfTextItem[]): { rows: RawCourseRow[]; markers: number } {
  const { edges, left } = columnAnchors(items);
  const groups: Record<number, PdfTextItem[]> = {};
  let markers = 0;

  items.forEach((item) => {
    if (item.x < left) return;
    let day = 1;
    edges.forEach((edge) => { if (item.x > edge) day += 1; });
    if (item.x > edges[5] + (edges[1] - edges[0])) return;
    (groups[day] = groups[day] || []).push(item);
  });

  const rows: RawCourseRow[] = [];
  Object.keys(groups).forEach((key) => {
    const list = groups[Number(key)].sort((a, b) => (a.group - b.group) || (b.y - a.y) || (a.x - b.x));
    const day = Number(key);
    list.forEach((item, index) => {
      if (!/\(\d+-\d+节\)/.test(item.text)) return;
      markers += 1;
      const titleParts: string[] = [];
      for (let back = index - 1; back >= Math.max(0, index - 5); back -= 1) {
        if (!isTitleLine(list[back].text)) break;
        titleParts.unshift(list[back].text);
      }
      const title = titleParts.join('');
      let detail = item.text;
      for (let forward = index + 1; forward < Math.min(list.length, index + 6); forward += 1) {
        if (new RegExp('[' + COURSE_MARK + ']').test(list[forward].text)) break;
        detail += list[forward].text;
        if (/\/教学班/.test(detail)) break;
      }
      const row = parseBlock(title + detail, day);
      if (row) rows.push(row);
    });
  });

  return { rows, markers };
}

export function parsePdfTimetable(input: unknown): PdfTimetableRawResult {
  const items = extractTextItems(input);
  const grid = items.some((it) => /\(\d+-\d+节\)/.test(it.text));
  const { rows, markers } = grid ? parseGridItems(items) : parseListItems(items);

  if (!markers) {
    throw new PdfImportError('NO_COURSES', grid
      ? '没有识别到「(X-Y节)」课程时间信息，请确认选择的是课表 PDF。'
      : '没有识别到「星期 + 节次」的课程行，请确认选的是「学生课表查询」导出的 PDF。');
  }
  if (!rows.length) {
    throw new PdfImportError('PARSE_INCOMPLETE', '找到了课程时间，但没能还原出任何一门课，模板可能已变化。');
  }
  const incomplete = rows.filter((r) => !isComplete(r)).length;
  if (incomplete) {
    throw new PdfImportError('PARSE_INCOMPLETE', `有 ${incomplete} 个课程块信息不完整，为避免导入错误数据已停止，请重新导出课表 PDF。`);
  }

  const warnings: string[] = [];
  if (rows.length !== markers) warnings.push(`识别到 ${markers} 个时间段，成功还原 ${rows.length} 个`);
  const missingDetail = rows.filter((r) => !r.room || !r.teacher).length;
  if (missingDetail) warnings.push(`${missingDetail} 个时间段缺少教室或教师信息`);

  const termItem = items.find((it) => /\d{4}\s*-\s*\d{4}\s*学年第\s*\d+\s*学期/.test(it.text));
  return {
    rows,
    term: termItem ? termItem.text.trim() : '',
    maxWeek: maxWeekOf(rows),
    distinct: new Set(rows.map((r) => r.name)).size,
    warnings
  };
}

/**
 * 将百小鸮 PDF 或正方直连产出的课程行转换为 Unimate 标准的 ParseResult，
 * 使预览、去重合并、覆盖二次确认与多课表逻辑完全复用同一套契约。
 */
export function rowsToParseResult(
  rows: RawCourseRow[],
  meta: { semesterLabel?: string; studentName?: string; studentId?: string; warnings?: string[]; totalWeeks?: number }
): ParseResult {
  const limit = Math.max(18, Number(meta.totalWeeks) || 18, maxWeekOf(rows));
  const diagnostics: ParseDiagnostic[] = [];
  (meta.warnings || []).forEach((msg) => {
    diagnostics.push({ kind: 'missing-fields', message: msg });
  });

  const courses: Course[] = rows.map((row) => {
    const validWeeks = (row.weeks && row.weeks.length
      ? row.weeks
      : Array.from({ length: limit }, (_, idx) => idx + 1)
    ).filter((w) => w >= 1 && w <= 30);

    if (!row.weeks || !row.weeks.length) {
      diagnostics.push({
        kind: 'unparsed-weeks',
        courseName: row.name,
        message: `「${row.name}」未提供具体周次，已默认按 1-${limit} 周排入`
      });
    }

    return {
      id: uuid(),
      timetableId: '',
      name: row.name,
      lessonType: /实验/.test(row.name) ? 'lab' : (/上机/.test(row.name) ? 'machine' : 'lecture'),
      teacher: row.teacher || '',
      campus: row.campus || '',
      room: row.room || '',
      day: row.day,
      startPeriod: row.startPeriod,
      endPeriod: row.endPeriod,
      weeksRaw: formatWeeks(validWeeks),
      weeks: validWeeks,
      credit: null,
      weeklyHours: null,
      totalHours: null,
      examMode: '',
      courseCode: '',
      classNames: '',
      hoursDetail: '',
      colorIndex: courseColorIndex(row.name),
      source: 'jwglxt',
      pendingFilter: false,
      editedFields: [],
      remark: ''
    };
  });

  return {
    semesterLabel: meta.semesterLabel || '',
    studentName: meta.studentName || '本机导入',
    studentId: meta.studentId || '',
    courses,
    blockCount: courses.length,
    distinctCourseNames: new Set(courses.map((c) => c.name)).size,
    diagnostics
  };
}
