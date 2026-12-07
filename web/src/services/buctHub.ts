/**
 * 北化「一屏搞定」超级入口：校园卡（ecard Web 直连 + 企业微信 mcard 说明）、
 * 校园跑（闪动校园 / 红蜻蜓 / 自由跑）、北化在线学习待办的数据建模与协议辅助。
 * 遵循 AGENTS.md 硬规则：示例学生统一使用脱敏名"智小汇"、学号 2025040999，不含任何真实个人信息。
 */
import type { CampusHubData, CampusRunPlatform } from '../types.ts';
import { guard } from './guard.ts';
import { dateStamp, nowStamp, uuid } from './id.ts';

export const BUCT_PORTAL_LINKS = {
  buctOnlineCourse: 'https://course.buct.edu.cn/',
  buctOnlineStudy: 'https://online.buct.edu.cn/',
  jwglxt: 'https://jwglxt.buct.edu.cn/',
  ecardWeb: 'https://ecard.buct.edu.cn/index',
  mcardWeCom: 'https://mcard.buct.edu.cn/',
  healthCloud: 'https://tygl.buct.edu.cn/',
  infoPortal: 'https://portal.buct.edu.cn/',
  campusNet: 'https://tree.buct.edu.cn/',
  library: 'https://library.buct.edu.cn/',
  sso: 'https://i.buct.edu.cn/'
} as const;

export const CAMPUS_RUN_PLATFORMS: Record<CampusRunPlatform, {
  id: CampusRunPlatform;
  label: string;
  shortLabel: string;
  ruleSummary: string;
  backendHint: string;
}> = {
  shandong: {
    id: 'shandong',
    label: '闪动校园',
    shortLabel: '闪动',
    ruleSummary: '单次 ≥ 2.0 km 且配速 3\'00"–9\'30"/km 计有效打卡 · 满额记二课体育 30 分',
    backendHint: '闪动校园为原生 App（短信/设备绑定 + SSL 证书绑定与接口签名防刷），无公开 Web 查询页；可用「粘贴结算文本」或「累计进度对齐」一屏同步。'
  },
  hongqingting: {
    id: 'hongqingting',
    label: '红蜻蜓',
    shortLabel: '红蜻蜓',
    ruleSummary: '课外体育锻炼打卡 · 单次 ≥ 2.0 km · 校内地理围栏与配速校验',
    backendHint: '飞翔的红蜻蜓为校园体育打卡专用 App（受校内地理围栏与设备签名风控保护），网页端不强爬账号；推荐在 App 跑完后粘入成绩或一键对齐累计里程。'
  },
  free: {
    id: 'free',
    label: '自由跑',
    shortLabel: '自由跑',
    ruleSummary: '日常体能与体质测试训练 · 自主记录里程、用时与配速',
    backendHint: '自由记一次操场或校内跑步锻炼；体测成绩与体育课程考核结果请点击「健康云」通过统一身份认证查看。'
  }
};

export function defaultCampusHub(studentId = ''): CampusHubData {
  return {
    card: {
      cardNo: studentId || '未绑定卡号',
      balance: 0,
      status: 'normal',
      dailyLimit: 100,
      updatedAt: nowStamp(),
      syncSource: 'manual',
      bills: []
    },
    run: {
      targetCount: 40,
      targetKm: 80,
      ruleLabel: CAMPUS_RUN_PLATFORMS.shandong.ruleSummary,
      platform: 'shandong',
      baseCount: 0,
      baseKm: 0,
      logs: []
    },
    onlineTasks: []
  };
}

export function normalizeCampusHub(raw: Partial<CampusHubData> | null | undefined): CampusHubData {
  const base = defaultCampusHub();
  if (!raw || typeof raw !== 'object') return base;
  const platform: CampusRunPlatform = raw.run?.platform === 'hongqingting' || raw.run?.platform === 'free'
    ? raw.run.platform
    : 'shandong';
  return {
    card: {
      ...base.card,
      ...(raw.card || {}),
      syncSource: raw.card?.syncSource || 'manual',
      bills: Array.isArray(raw.card?.bills) ? raw.card!.bills : []
    },
    run: {
      ...base.run,
      ...(raw.run || {}),
      platform,
      baseCount: Math.max(0, Number(raw.run?.baseCount) || 0),
      baseKm: Math.max(0, Math.round((Number(raw.run?.baseKm) || 0) * 10) / 10),
      logs: Array.isArray(raw.run?.logs) ? raw.run!.logs : []
    },
    onlineTasks: Array.isArray(raw.onlineTasks) ? raw.onlineTasks : []
  };
}

export function buildDemoCampusHub(): CampusHubData {
  const now = Date.now();
  const fmt = (minsOffset: number) => nowStamp(new Date(now + minsOffset * 60000));
  const day = (daysOffset: number) => dateStamp(new Date(now + daysOffset * 86400000));

  return {
    card: {
      cardNo: '2025040999',
      balance: 86.5,
      status: 'normal',
      dailyLimit: 100,
      updatedAt: fmt(-18),
      syncSource: 'demo',
      bills: [
        { id: uuid(), title: '紫竹餐厅 · 二层风味窗口', place: '北区食堂', amount: 14.5, kind: 'expense', createdAt: fmt(-135) },
        { id: uuid(), title: '物美超市（校园店）', place: '北区生活区', amount: 8.0, kind: 'expense', createdAt: fmt(-420) },
        { id: uuid(), title: '校园网自助缴费联动', place: 'tree.buct.edu.cn', amount: 20.0, kind: 'expense', createdAt: fmt(-1560) },
        { id: uuid(), title: '一卡通在线充值', place: '企业微信一卡通', amount: 100.0, kind: 'recharge', createdAt: fmt(-2880) },
        { id: uuid(), title: '樱花餐厅 · 早餐', place: '北区食堂', amount: 6.0, kind: 'expense', createdAt: fmt(-3100) }
      ]
    },
    run: {
      targetCount: 40,
      targetKm: 80,
      ruleLabel: CAMPUS_RUN_PLATFORMS.shandong.ruleSummary,
      platform: 'shandong',
      baseCount: 0,
      baseKm: 0,
      logs: [
        { id: uuid(), date: day(0), distanceKm: 3.2, durationMin: 17, campus: '昌平北区田径场', valid: true, source: 'shandong', note: '晚饭后慢跑，配速稳定' },
        { id: uuid(), date: day(-2), distanceKm: 2.6, durationMin: 14, campus: '昌平北区田径场', valid: true, source: 'shandong', note: '课间阳光长跑打卡' },
        { id: uuid(), date: day(-4), distanceKm: 3.5, durationMin: 19, campus: '东区操场', valid: true, source: 'hongqingting', note: '与室友结伴夜跑' },
        { id: uuid(), date: day(-6), distanceKm: 2.4, durationMin: 13, campus: '昌平北区田径场', valid: true, source: 'shandong', note: '晨跑打卡' },
        { id: uuid(), date: day(-9), distanceKm: 4.1, durationMin: 22, campus: '昌平北区田径场', valid: true, source: 'hongqingting', note: '周末耐力训练' },
        { id: uuid(), date: day(-12), distanceKm: 3.0, durationMin: 16, campus: '昌平北区田径场', valid: true, source: 'shandong', note: '常规打卡' }
      ]
    },
    onlineTasks: [
      {
        id: uuid(),
        courseName: '高等数学(上)',
        title: '第 5 章定积分在线阶段测验',
        deadline: day(1) + ' 23:59',
        kind: 'quiz',
        done: false,
        url: BUCT_PORTAL_LINKS.buctOnlineCourse
      },
      {
        id: uuid(),
        courseName: '大学物理实验',
        title: '迈克尔逊干涉仪实验数据上传与预习问答',
        deadline: day(2) + ' 20:00',
        kind: 'homework',
        done: false,
        url: BUCT_PORTAL_LINKS.buctOnlineCourse
      },
      {
        id: uuid(),
        courseName: '程序设计基础',
        title: '结构体与链表编程作业提交（OJ 同步）',
        deadline: day(4) + ' 22:00',
        kind: 'homework',
        done: false,
        url: BUCT_PORTAL_LINKS.buctOnlineStudy
      },
      {
        id: uuid(),
        courseName: '思想道德与法治',
        title: '课程导论章节讨论区发帖',
        deadline: day(-2) + ' 23:59',
        kind: 'notice',
        done: true,
        url: BUCT_PORTAL_LINKS.buctOnlineCourse
      }
    ]
  };
}

export interface ParsedCampusRunText {
  source: CampusRunPlatform;
  distanceKm: number;
  durationMin: number;
  date: string;
  note: string;
}

/**
 * 解析闪动校园 / 红蜻蜓的分享文案或手写跑步摘要，如：
 * "闪动校园 2026-12-07 跑步 3.28 公里 用时 00:18:12 配速 5'33\""
 * "红蜻蜓 2.5km 14分钟"
 */
export function parseCampusRunShareText(raw: string, fallbackPlatform: CampusRunPlatform = 'shandong'): ParsedCampusRunText | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  const kmMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:km|KM|公里|千米)/i);
  const distanceKm = kmMatch ? Math.round(Number(kmMatch[1]) * 100) / 100 : 0;
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return null;

  let source: CampusRunPlatform = fallbackPlatform;
  if (/红蜻蜓/.test(text)) source = 'hongqingting';
  else if (/闪动/.test(text)) source = 'shandong';

  let durationMin = 0;
  const hmsMatch = text.match(/(\d{1,2}):(\d{2}):(\d{2})/);
  if (hmsMatch) {
    durationMin = Math.max(1, Math.round(Number(hmsMatch[1]) * 60 + Number(hmsMatch[2]) + Number(hmsMatch[3]) / 60));
  } else {
    const msMatch = text.match(/(?:用时|时长|耗时)?\s*(\d{1,3}):(\d{2})(?!\d)/);
    if (msMatch && !/配速/.test(text.slice(Math.max(0, (msMatch.index || 0) - 4), msMatch.index || 0))) {
      durationMin = Math.max(1, Math.round(Number(msMatch[1]) + Number(msMatch[2]) / 60));
    }
  }
  if (!durationMin) {
    const minMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min|分(?!\d))/i);
    if (minMatch) durationMin = Math.max(1, Math.round(Number(minMatch[1])));
  }
  if (!durationMin) {
    const paceMatch = text.match(/(\d{1,2})\s*['’分]\s*(\d{1,2})\s*["”秒]?/);
    if (paceMatch) {
      const paceMin = Number(paceMatch[1]) + Number(paceMatch[2]) / 60;
      durationMin = Math.max(1, Math.round(distanceKm * paceMin));
    }
  }
  if (!durationMin) {
    durationMin = Math.max(1, Math.round(distanceKm * 6));
  }

  const dateMatch = text.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  const date = dateMatch
    ? `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`
    : dateStamp();

  const label = CAMPUS_RUN_PLATFORMS[source].label;
  return {
    source,
    distanceKm,
    durationMin,
    date,
    note: `${label}文本导入`
  };
}

export interface EcardSyncResponse {
  ok: boolean;
  kind?: string;
  error?: string;
  cardNo?: string;
  balance?: number;
  status?: 'normal' | 'lost';
  bills?: Array<{ title: string; place: string; amount: number; kind: 'expense' | 'recharge'; createdAt: string }>;
  note?: string;
}

/** 请求本机 Vite/Preview 服务端直连北化官方 Web 一卡通（ecard.buct.edu.cn） */
export async function requestBuctEcardSync(studentId: string, password: string): Promise<EcardSyncResponse> {
  if (typeof fetch !== 'function') {
    return { ok: false, kind: 'NO_FETCH', error: '当前环境不支持网络请求' };
  }
  const task = fetch('/api/buct-ecard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'sync', studentId: studentId.trim(), password })
  })
    .then(async (res) => {
      const text = await res.text();
      if (!text) return { ok: false, error: '一卡通直连代理未返回内容（HTTP ' + res.status + '）' };
      try {
        return JSON.parse(text) as EcardSyncResponse;
      } catch {
        return {
          ok: false,
          error: res.status === 404
            ? '当前静态托管环境无一卡通直连代理，请点「网页大厅 ecard.buct」查询，或运行本地 npm run dev'
            : '一卡通代理响应格式异常（HTTP ' + res.status + '）'
        };
      }
    })
    .catch((err: unknown) => ({
      ok: false,
      error: '请求一卡通直连服务失败：' + (err instanceof Error ? err.message : String(err))
    }));

  return guard('北化一卡通直连同步', task, 17000, {
    ok: false,
    kind: 'TIMEOUT',
    error: '连接 ecard.buct.edu.cn 超时，请确认校园网/VPN 连接或改用网页大厅查看'
  });
}

export interface ParsedCampusRunOcrRecord {
  date: string;
  distanceKm: number;
  durationMin: number;
  valid: boolean;
}

export interface ParsedCampusRunOcr {
  platform: CampusRunPlatform;
  termLabel: string;
  doneCount: number | null;
  targetCount: number | null;
  totalKm: number | null;
  records: ParsedCampusRunOcrRecord[];
  rawText: string;
}

export interface RunOcrApiResponse {
  ok: boolean;
  engine?: string;
  lines?: string[];
  rawText?: string;
  parsed?: ParsedCampusRunOcr | null;
  message?: string;
}

function normalizeOcrDate(raw: string): string {
  const full = raw.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (full) {
    return `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`;
  }
  const md = raw.match(/(\d{1,2})\/(\d{1,2})/);
  if (md) {
    const year = new Date().getFullYear();
    return `${year}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
  }
  return dateStamp();
}

/**
 * 解析闪动校园 / 红蜻蜓截图 OCR 文本（针对图1「北京化工大学阳光跑」结构化提取）
 */
export function parseCampusRunOcrText(rawText: string, fallbackPlatform: CampusRunPlatform = 'shandong'): ParsedCampusRunOcr | null {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  let platform: CampusRunPlatform = fallbackPlatform;
  if (/红蜻蜓/.test(text)) platform = 'hongqingting';
  else if (/闪动|北京化工大学阳光跑|闪金|免打卡/.test(text)) platform = 'shandong';

  const termLine = lines.find((l) => /20\d{2}\s*-\s*20\d{2}.*学期|春季|秋季/.test(l)) || '';

  let doneCount: number | null = null;
  let targetCount: number | null = null;

  for (const line of lines) {
    if (/km/i.test(line)) continue; // 跳过 0.0km/0次
    const ratio = line.match(/(\d{1,3})\s*次?\s*[/／]\s*(\d{1,3})\s*次/);
    if (ratio) {
      doneCount = Number(ratio[1]);
      targetCount = Number(ratio[2]);
      break;
    }
  }
  if (targetCount === null) {
    const targetMatch = text.match(/目标\s*(\d{1,3})\s*次/);
    if (targetMatch) targetCount = Number(targetMatch[1]);
  }

  let totalKm: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/有效里程/.test(line)) {
      const sameLine = line.match(/(\d+(?:\.\d+)?)/);
      if (sameLine) {
        totalKm = Math.round(Number(sameLine[1]) * 10) / 10;
        break;
      }
      if (i > 0) {
        const prevNum = lines[i - 1].match(/^(\d+(?:\.\d+)?)$/);
        if (prevNum) {
          totalKm = Math.round(Number(prevNum[1]) * 10) / 10;
          break;
        }
      }
    }
  }

  const records: ParsedCampusRunOcrRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/本次总里程|有效里程|跑步奖励/.test(line)) continue;
    const kmMatch = line.match(/^(\d+(?:\.\d+)?)\s*(?:km|KM|Km)\b/);
    if (!kmMatch) continue;
    const distanceKm = Math.round(Number(kmMatch[1]) * 100) / 100;
    if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 42) continue;

    const windowLines = lines.slice(i, Math.min(lines.length, i + 6));
    const windowText = windowLines.join(' ');
    const hms = windowText.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    const durationMin = hms
      ? Math.max(1, Math.round(Number(hms[1]) * 60 + Number(hms[2]) + Number(hms[3]) / 60))
      : Math.max(1, Math.round(distanceKm * 6));
    const dateLine = windowLines.find((w) => /\d{1,2}\/\d{1,2}|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(w)) || '';
    const valid = !/无效|未计入/.test(windowText);

    records.push({
      date: dateLine ? normalizeOcrDate(dateLine) : dateStamp(),
      distanceKm,
      durationMin,
      valid
    });
    if (records.length >= 8) break;
  }

  if (doneCount === null && targetCount === null && totalKm === null && !records.length) {
    return null;
  }

  return {
    platform,
    termLabel: termLine,
    doneCount,
    targetCount,
    totalKm,
    records,
    rawText: text
  };
}

/** 请求本地 Vite 服务端调用 macOS Vision 离线识别校园跑截图 */
export async function requestCampusRunOcr(
  imageDataUrl: string,
  fallbackPlatform: CampusRunPlatform = 'shandong'
): Promise<RunOcrApiResponse> {
  if (typeof fetch !== 'function') {
    return { ok: false, message: '当前环境不支持识图接口' };
  }
  const task = fetch('/api/buct-run-ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageDataUrl })
  })
    .then(async (res) => {
      const text = await res.text();
      if (!text) return { ok: false, message: '识图服务未返回内容（HTTP ' + res.status + '）' };
      const data = JSON.parse(text) as RunOcrApiResponse;
      if (!data.ok) return data;
      return {
        ...data,
        parsed: parseCampusRunOcrText(data.rawText || '', fallbackPlatform)
      };
    })
    .catch((err: unknown) => ({
      ok: false,
      message: '截图识别请求失败：' + (err instanceof Error ? err.message : String(err))
    }));

  return guard('校园跑截图识图', task, 20000, {
    ok: false,
    message: '截图识别超时，请重试或改用手动打卡/文本导入'
  });
}
