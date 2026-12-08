/**
 * Cloudflare Worker 边缘 HTTPS 会话层（替代 node:https 版 net.js）。
 * 使用标准 fetch + manual redirect + 手动 Cookie Jar，零 Node 依赖。
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const BASE_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Upgrade-Insecure-Requests': '1'
};

function hostOf(url) {
  const match = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''));
  return match ? match[1].toLowerCase() : '';
}

function getSetCookies(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function createSession(options) {
  const opts = options || {};
  const timeout = Number(opts.timeout) || 10000;
  const jar = new Map();

  function bucketOf(host) {
    if (!jar.has(host)) jar.set(host, new Map());
    return jar.get(host);
  }

  function cookieHeader(host) {
    const bucket = jar.get(host);
    if (!bucket || bucket.size === 0) return '';
    const parts = [];
    bucket.forEach((value, name) => parts.push(name + '=' + value));
    return parts.join('; ');
  }

  function cookieNames(host) {
    const bucket = jar.get(host);
    return bucket ? Array.from(bucket.keys()) : [];
  }

  function eatCookies(host, setCookie) {
    const bucket = bucketOf(host);
    setCookie.forEach((line) => {
      const first = String(line).split(';')[0];
      const index = first.indexOf('=');
      if (index <= 0) return;
      const name = first.slice(0, index).trim();
      const value = first.slice(index + 1).trim();
      if (!name) return;
      if (value === '' || /max-age=0/i.test(String(line))) bucket.delete(name);
      else bucket.set(name, value);
    });
  }

  async function request(url, config) {
    const cfg = config || {};
    const host = hostOf(url);
    if (!host) throw Object.assign(new Error('地址不正确'), { kind: 'VALIDATION_FAILED' });

    const headers = Object.assign({}, BASE_HEADERS, cfg.headers || {});
    const cookie = cookieHeader(host);
    if (cookie) headers.Cookie = cookie;

    let body;
    if (cfg.form) {
      body = new URLSearchParams(cfg.form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, {
        method: cfg.method || 'GET',
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal
      });
      const setCookie = getSetCookies(res.headers);
      eatCookies(host, setCookie);
      const text = await res.text();
      const headerObj = {};
      res.headers.forEach((v, k) => { headerObj[k.toLowerCase()] = v; });
      return {
        status: res.status,
        headers: headerObj,
        body: text.slice(0, 512 * 1024),
        bytes: text.length,
        ms: Date.now() - started,
        setCookie,
        location: res.headers.get('location') || ''
      };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw Object.assign(new Error('请求超时'), { kind: 'NETWORK_RETRYABLE' });
      }
      throw Object.assign(err || new Error('网络异常'), { kind: 'NETWORK_RETRYABLE' });
    } finally {
      clearTimeout(timer);
    }
  }

  async function get(url) {
    const res = await request(url, { method: 'GET' });
    if (res.status >= 300 && res.status < 400 && res.location) {
      const next = res.location.startsWith('http')
        ? res.location
        : new URL(res.location, url).toString();
      return request(next, { method: 'GET' });
    }
    return res;
  }

  return {
    request,
    get,
    cookieHeader,
    cookieNames,
    close() {}
  };
}

function pickSessionId(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
  for (let i = 0; i < list.length; i += 1) {
    const first = String(list[i]).split(';')[0];
    const index = first.indexOf('=');
    if (index <= 0) continue;
    if (/^JSESSIONID$/i.test(first.slice(0, index).trim())) return first.slice(index + 1).trim();
  }
  return '';
}

module.exports = { createSession, pickSessionId, hostOf };
