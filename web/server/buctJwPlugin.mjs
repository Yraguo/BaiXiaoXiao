/**
 * Vite 开发/预览服务端插件：挂载百小鸮正方教务直连代理 `/api/buct-jw`。
 *
 * 复用 BaiXiaoXiao 的单连接 keep-alive + RSA 前导零修正 + 课表与考试同会话抓取。
 * 【安全】密码只在内存里过一手，不打日志、不写磁盘、不回显。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { importTimetable } = require('./buct-jw/lib/importer.js');
const { runProbe } = require('./buct-jw/lib/probe.js');

const HARD_TIMEOUT_MS = 18000;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 32 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('JSON 格式不正确'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

async function handleBuctJw(req, res, next) {
  if (!req.url || !req.url.startsWith('/api/buct-jw')) {
    next();
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, kind: 'METHOD_NOT_ALLOWED', error: '请使用 POST 请求' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, kind: 'BAD_REQUEST', error: err.message || '请求格式错误' });
    return;
  }

  const action = String(body.action || '');
  if (action === 'probe' || (!body.username && !body.password)) {
    try {
      const probe = await runProbe(body);
      sendJson(res, 200, probe);
    } catch (err) {
      sendJson(res, 200, { ok: false, kind: 'NETWORK_RETRYABLE', error: String(err?.message || '探测失败') });
    }
    return;
  }

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({
        ok: false,
        kind: 'TIMEOUT',
        error: '北化教务系统响应超时（若不在校园网内，请先连接北化 VPN / WebVPN，或直接使用零联网的「PDF 课表导入」）',
        courses: [],
        exams: [],
        rooms: [],
        pairs: [],
        tables: [],
        term: null
      });
    }, HARD_TIMEOUT_MS);
  });

  try {
    const TASKS = ['exam', 'grades', 'freeroom'];
    const task = TASKS.includes(action) ? action : 'timetable';
    const result = await Promise.race([
      importTimetable({
        username: body.username,
        password: body.password,
        xnm: body.xnm,
        semester: body.semester,
        address: body.address,
        // 空闲教室需要：周次 / 星期 / 节次（位掩码由服务端算）
        weeks: Array.isArray(body.weeks) ? body.weeks : [],
        weekdays: Array.isArray(body.weekdays) ? body.weekdays : [],
        periods: Array.isArray(body.periods) ? body.periods : [],
        task
      }),
      timeout
    ]);
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 200, {
      ok: false,
      kind: 'UNKNOWN',
      error: String(err?.message || '教务导入异常'),
      courses: [],
      exams: [],
      rooms: [],
      pairs: [],
      tables: [],
      term: null
    });
  } finally {
    clearTimeout(timer);
  }
}

export function buctJwPlugin() {
  return {
    name: 'buct-jw-direct-import',
    configureServer(server) {
      server.middlewares.use(handleBuctJw);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleBuctJw);
    }
  };
}
