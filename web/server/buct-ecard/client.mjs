/**
 * 北化一卡通 Web 查询平台（https://ecard.buct.edu.cn）直连同步客户端。
 *
 * 协议说明（实测页面 /index、/static/common/my-encryption.js、/static/js/login/userlogin.js、
 * /static/js/user/accountinfo.js、/static/js/user/query.js）：
 * 1. GET /index 提取 Cookie（webportal）与页面注入的 RSA-1024 公钥（sessionStorage rasPublicKey）。
 * 2. POST /business/loginWebUser：提交 { data: AES_ECB_PKCS7(param, aesKey), aesKey: RSA_PKCS1(aesKey, pubKey) }。
 * 3. POST /core/getCardUserInfoByIdserial：同上加密请求，返回结果经 AES-128-CBC（固定测试串 abcdef0123456789 / iv 0123456789abcdef）ZeroPadding 解密，得 balance（单位：分）与 accstatus。
 * 4. POST /business/thirdQuerSelfTrade：拉取近 30 天消费/充值明细。
 *
 * 【隐私红线（AGENTS.md 硬规则 2 & 安全）】
 * - 密码仅在当前请求内存中使用，绝不落盘、绝不打印日志。
 * - 严禁将 cardUserinfo.username 真实姓名写入返回 JSON 或日志！
 */
import https from 'node:https';
import crypto from 'node:crypto';

const ECARD_ORIGIN = 'https://ecard.buct.edu.cn';
const RESULT_AES_KEY = Buffer.from('abcdef0123456789', 'latin1');
const RESULT_AES_IV = Buffer.from('0123456789abcdef', 'latin1');
const TLS_AGENT = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

export function genAesKey(len = 16) {
  const dict = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += dict[bytes[i] % dict.length];
  }
  return out;
}

export function encryptEcardAes(payload, key) {
  const plain = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

export function wrapRsaPublicKeyPem(base64Key) {
  const clean = String(base64Key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const lines = clean.match(/.{1,64}/g) || [];
  return '-----BEGIN PUBLIC KEY-----\n' + lines.join('\n') + '\n-----END PUBLIC KEY-----';
}

export function encryptEcardRsa(aesKey, base64PublicKey) {
  const pem = wrapRsaPublicKeyPem(base64PublicKey);
  return crypto.publicEncrypt(
    { key: pem, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(String(aesKey), 'utf8')
  ).toString('base64');
}

export function decryptEcardResult(base64Cipher) {
  const raw = Buffer.from(String(base64Cipher || '').trim(), 'base64');
  const decipher = crypto.createDecipheriv('aes-128-cbc', RESULT_AES_KEY, RESULT_AES_IV);
  decipher.setAutoPadding(false);
  const dec = Buffer.concat([decipher.update(raw), decipher.final()]);
  // ZeroPadding：剥离末尾连续的 0x00 字节
  let end = dec.length;
  while (end > 0 && dec[end - 1] === 0) end -= 1;
  const text = dec.subarray(0, end).toString('utf8').trim();
  if (!text) return null;
  if (text.startsWith('{') || text.startsWith('[')) {
    return JSON.parse(text);
  }
  return text;
}

export function fenToYuanNumber(fen) {
  return Math.round((Number(fen) || 0)) / 100;
}

function formatTradeTime(val) {
  const s = String(val ?? '').trim();
  if (!s) return new Date().toISOString().slice(0, 16).replace('T', ' ');
  if (/^\d{14}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
  }
  if (/^\d{12,13}$/.test(s) && Number(s) > 1e11) {
    const d = new Date(Number(s));
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  const isoLike = s.replace(/\//g, '-');
  if (/^\d{4}-\d{2}-\d{2}/.test(isoLike)) {
    return isoLike.slice(0, 16);
  }
  return s.slice(0, 16);
}

export function normalizeEcardTradeRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const txcode = String(row.txcode || '');
    const rawMer = String(row.mername || '').trim();
    const rawTxName = String(row.txname || '').trim();
    const rawSummary = String(row.summary || '').trim();
    const fallbackName = rawMer || rawTxName || rawSummary || '校园卡交易';
    let title = fallbackName;
    if (txcode === '2239' || txcode === '2240') {
      title = rawSummary || fallbackName;
    } else if (txcode === '2241') {
      title = '发放补助';
    }
    const amount = Math.round(Math.abs(fenToYuanNumber(row.txamt)) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const isRecharge = ['2239', '2240', '2241'].includes(txcode)
      || /(充值|圈存|补助|存款|转入)/.test(rawTxName + title);
    const place = String(row.stationname || '').trim()
      || (row.poscode ? `终端 ${row.poscode}` : '北化一卡通');

    out.push({
      title,
      place,
      amount,
      kind: isRecharge ? 'recharge' : 'expense',
      createdAt: formatTradeTime(row.txdate)
    });
  }
  return out;
}

function mergeCookies(jar, setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders)) return;
  for (const line of setCookieHeaders) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
}

function cookieHeader(jar) {
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function httpRequest(path, { method = 'GET', jar, body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, ECARD_ORIGIN);
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Accept: method === 'POST' ? 'application/json, text/javascript, */*; q=0.01' : 'text/html,application/xhtml+xml,*/*',
      Origin: ECARD_ORIGIN,
      Referer: `${ECARD_ORIGIN}/index`
    };
    if (jar && jar.size > 0) {
      headers.Cookie = cookieHeader(jar);
    }
    let payloadStr = null;
    if (body !== null) {
      payloadStr = typeof body === 'string' ? body : JSON.stringify(body);
      headers['Content-Type'] = 'application/json; charset=UTF-8';
      headers['Content-Length'] = Buffer.byteLength(payloadStr);
      headers['X-Requested-With'] = 'XMLHttpRequest';
    }

    const req = https.request(url, { method, headers, agent: TLS_AGENT, timeout: timeoutMs }, (res) => {
      mergeCookies(jar, res.headers['set-cookie']);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('请求北化一卡通平台超时'));
    });
    req.on('error', reject);
    if (payloadStr !== null) req.write(payloadStr);
    req.end();
  });
}

function extractPublicKey(html) {
  const m = String(html || '').match(/rasPublicKey['"]?\s*,\s*["']([^"']+)["']/);
  return m ? m[1].replace(/\\\//g, '/') : '';
}

function friendlyEcardError(msg) {
  const s = String(msg || '').trim();
  if (!s) return '登录失败，请确认学号与一卡通 6 位查询密码';
  if (/CORE|密码|password/i.test(s)) return '学号或一卡通密码有误（初始密码一般为身份证后 6 位）';
  return s;
}

export async function probeEcard() {
  const jar = new Map();
  const res = await httpRequest('/index', { method: 'GET', jar, timeoutMs: 8000 });
  const pubKey = extractPublicKey(res.text);
  return {
    ok: res.status === 200 && Boolean(pubKey),
    status: res.status,
    hasPublicKey: Boolean(pubKey),
    hasCookie: jar.size > 0,
    portalUrl: `${ECARD_ORIGIN}/index`
  };
}

export async function syncBuctEcard({ studentId, password }) {
  const idserial = String(studentId || '').trim();
  const pwd = String(password || '');
  if (!idserial || !pwd) {
    return { ok: false, kind: 'BAD_INPUT', error: '请填写学号与校园卡查询密码' };
  }

  const jar = new Map();
  let pubKey = '';
  try {
    const indexRes = await httpRequest('/index', { method: 'GET', jar, timeoutMs: 8000 });
    pubKey = extractPublicKey(indexRes.text);
    if (!pubKey) {
      return {
        ok: false,
        kind: 'PORTAL_CHANGED',
        error: '未能从 ecard.buct.edu.cn 获取加密公钥，可直接点「网页大厅」查看余额'
      };
    }
  } catch (err) {
    return {
      ok: false,
      kind: 'NETWORK_ERROR',
      error: `无法连接北化一卡通 Web 平台（${err?.message || '网络异常'}），请确认校园网/VPN 或使用「网页大厅」`
    };
  }

  // 1. 登录认证
  const loginAesKey = genAesKey();
  const loginBody = {
    data: encryptEcardAes({
      username: idserial,
      password: pwd,
      orgid: '2',
      organcode: '11111',
      type: 'idserial'
    }, loginAesKey),
    aesKey: encryptEcardRsa(loginAesKey, pubKey)
  };

  let loginJson;
  try {
    const loginRes = await httpRequest('/business/loginWebUser', {
      method: 'POST',
      jar,
      body: loginBody,
      timeoutMs: 8000
    });
    loginJson = JSON.parse(loginRes.text || '{}');
  } catch {
    return { ok: false, kind: 'LOGIN_ERROR', error: '登录请求异常，请稍后重试或通过网页大厅登录' };
  }

  if (!loginJson || !loginJson.success) {
    return {
      ok: false,
      kind: 'AUTH_FAILED',
      error: friendlyEcardError(loginJson?.message)
    };
  }

  // 2. 获取实时余额与卡状态（不采集、不回传真实姓名）
  const infoAesKey = genAesKey();
  const infoBody = {
    data: encryptEcardAes({ idserial }, infoAesKey),
    aesKey: encryptEcardRsa(infoAesKey, pubKey)
  };

  let balance = null;
  let cardStatus = 'normal';
  try {
    const infoRes = await httpRequest('/core/getCardUserInfoByIdserial', {
      method: 'POST',
      jar,
      body: infoBody,
      timeoutMs: 8000
    });
    const infoJson = JSON.parse(infoRes.text || '{}');
    if (infoJson?.success && infoJson.resultData) {
      const dec = decryptEcardResult(infoJson.resultData);
      if (dec && dec.accountinfo) {
        balance = Math.round(fenToYuanNumber(dec.accountinfo.balance) * 100) / 100;
      }
      const cards = dec && dec.cardinfos ? Object.values(dec.cardinfos) : [];
      if (cards.some((c) => String(c?.accstatus || '') === '2')) {
        cardStatus = 'lost';
      }
    }
  } catch {
    // 若读取账户接口异常，返回失败提示
  }

  if (balance === null) {
    return { ok: false, kind: 'INFO_FAILED', error: '登录成功但未读取到一卡通余额，可直接在网页大厅查看' };
  }

  // 3. 顺手拉取近 30 天流水（流水失败不阻断余额主线）
  let bills = [];
  let tradeNote = '';
  try {
    const now = new Date();
    const start = new Date(now.getTime() - 29 * 86400000);
    const fmtDay = (d) => {
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const tradeRes = await httpRequest('/business/thirdQuerSelfTrade', {
      method: 'POST',
      jar,
      body: {
        starttime: fmtDay(start),
        endtime: fmtDay(now),
        tradetype: '-1',
        datetype: '1',
        pageNumber: 0,
        pageSize: 15,
        idserial
      },
      timeoutMs: 8000
    });
    const tradeJson = JSON.parse(tradeRes.text || '{}');
    if (tradeJson?.success && tradeJson.resultData?.rows) {
      bills = normalizeEcardTradeRows(tradeJson.resultData.rows);
    } else if (tradeJson?.message) {
      tradeNote = '余额已同步，流水明细未返回（不影响余额使用）';
    }
  } catch {
    tradeNote = '余额已同步，流水明细拉取超时';
  }

  return {
    ok: true,
    cardNo: idserial,
    balance,
    status: cardStatus,
    bills,
    note: tradeNote
  };
}
