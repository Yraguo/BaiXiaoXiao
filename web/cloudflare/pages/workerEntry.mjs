/**
 * Cloudflare Pages 打包入口：在保留 `_worker.js` 原有 R2/账号/AI 中转的基础上，
 * 挂载 `/api/buct-jw`（正方教务边缘直连）与 `/api/buct-ecard`（一卡通边缘直连）。
 */
import baseWorker from './_worker.js';
import importerPkg from '../../server/buct-jw/lib/importer.js';
import probePkg from './probe-edge.cjs';
import { probeEcard, syncBuctEcard } from './ecard-edge.mjs';

const { importTimetable } = importerPkg;
const { runProbe } = probePkg;

function jsonReply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

async function handleBuctJw(request) {
  if (request.method !== 'POST') {
    return jsonReply({ ok: false, kind: 'METHOD_NOT_ALLOWED', error: '请使用 POST 请求' }, 405);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonReply({ ok: false, kind: 'BAD_REQUEST', error: 'JSON 格式不正确' }, 400);
  }
  const action = String(body?.action || '');
  if (action === 'probe' || (!body?.username && !body?.password)) {
    try {
      return jsonReply(await runProbe(body));
    } catch (err) {
      return jsonReply({ ok: false, kind: 'NETWORK_RETRYABLE', error: String(err?.message || '探测失败') });
    }
  }
  try {
    const task = action === 'exam' ? 'exam' : 'timetable';
    const result = await importTimetable({
      username: body.username,
      password: body.password,
      xnm: body.xnm,
      semester: body.semester,
      address: body.address,
      task
    });
    return jsonReply(result);
  } catch (err) {
    return jsonReply({
      ok: false,
      kind: 'UNKNOWN',
      error: String(err?.message || '教务导入异常'),
      courses: [],
      exams: [],
      term: null
    });
  }
}

async function handleBuctEcard(request) {
  if (request.method !== 'POST') {
    return jsonReply({ ok: false, kind: 'METHOD_NOT_ALLOWED', error: '请使用 POST 请求' }, 405);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonReply({ ok: false, kind: 'BAD_REQUEST', error: 'JSON 格式不正确' }, 400);
  }
  const action = String(body?.action || 'sync');
  if (action === 'probe') {
    try {
      return jsonReply(await probeEcard());
    } catch (err) {
      return jsonReply({ ok: false, kind: 'NETWORK_ERROR', error: String(err?.message || '探测失败') });
    }
  }
  try {
    return jsonReply(await syncBuctEcard({ studentId: body?.studentId, password: body?.password }));
  } catch (err) {
    return jsonReply({ ok: false, kind: 'UNKNOWN', error: String(err?.message || '一卡通同步异常') });
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/buct-jw') return handleBuctJw(request);
    if (url.pathname === '/api/buct-ecard') return handleBuctEcard(request);
    return baseWorker.fetch(request, env, ctx);
  }
};
