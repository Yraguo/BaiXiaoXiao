import { recognizeCampusRunScreenshot } from './buct-run-ocr/ocr.mjs';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 14 * 1024 * 1024) {
        reject(new Error('截图体积过大（上限 10MB）'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('请求体不是有效 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function createRunOcrMiddleware() {
  return async (req, res, next) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '/api/buct-run-ocr') return next();
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = await recognizeCampusRunScreenshot(body?.imageDataUrl || '');
      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        message: error instanceof Error ? error.message : '截图识别失败'
      });
    }
  };
}

export function buctRunOcrPlugin() {
  const middleware = createRunOcrMiddleware();
  return {
    name: 'buct-run-ocr-proxy',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    }
  };
}
