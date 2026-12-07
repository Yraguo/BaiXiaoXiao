/**
 * Vite 开发/预览服务端插件：挂载北化一卡通 Web 平台免微信同步接口 `/api/buct-ecard`。
 *
 * 【安全与隐私】学号/卡密码只在本次 HTTP 请求内存中加密转发至 ecard.buct.edu.cn，不写磁盘、不打印日志、不返回真实姓名。
 */
import { probeEcard, syncBuctEcard } from './buct-ecard/client.mjs';

const HARD_TIMEOUT_MS = 15000;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 16 * 1024) {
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
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function handleBuctEcard(req, res, next) {
  if (!req.url || !req.url.startsWith('/api/buct-ecard')) {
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

  const action = String(body.action || 'sync');
  if (action === 'probe') {
    try {
      const probe = await probeEcard();
      sendJson(res, 200, probe);
    } catch (err) {
      sendJson(res, 200, { ok: false, kind: 'NETWORK_ERROR', error: String(err?.message || '探测失败') });
    }
    return;
  }

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({
        ok: false,
        kind: 'TIMEOUT',
        error: '北化一卡通 Web 平台响应超时，请确认校园网/VPN 连接或使用网页大厅手动查询'
      });
    }, HARD_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([
      syncBuctEcard({
        studentId: body.studentId,
        password: body.password
      }),
      timeout
    ]);
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 200, {
      ok: false,
      kind: 'UNKNOWN',
      error: String(err?.message || '一卡通同步异常')
    });
  } finally {
    clearTimeout(timer);
  }
}

export function buctEcardPlugin() {
  return {
    name: 'buct-ecard-sync',
    configureServer(server) {
      server.middlewares.use(handleBuctEcard);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleBuctEcard);
    }
  };
}
