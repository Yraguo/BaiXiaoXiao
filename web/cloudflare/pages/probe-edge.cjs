/**
 * Cloudflare Worker 边缘连通性探测（替代 node:https 版 probe.js）。
 */
async function runProbe() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://jwglxt.buct.edu.cn/jwglxt/xtgl/login_slogin.html', {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal
    });
    return {
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      ms: Date.now() - started,
      via: 'cloudflare-pages'
    };
  } catch (err) {
    return {
      ok: false,
      kind: 'NETWORK_RETRYABLE',
      error: String(err?.message || '教务探测失败'),
      ms: Date.now() - started,
      via: 'cloudflare-pages'
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { runProbe };
