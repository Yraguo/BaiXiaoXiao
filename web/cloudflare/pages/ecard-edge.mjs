/**
 * Cloudflare Worker 边缘北化一卡通同步客户端（纯 JS 加密 + Web fetch，零 Node 依赖）。
 */
const ECARD_ORIGIN = 'https://ecard.buct.edu.cn';
const RESULT_AES_KEY = new TextEncoder().encode('abcdef0123456789');
const RESULT_AES_IV = new TextEncoder().encode('0123456789abcdef');

// --- 纯 JS AES-128 (ECB PKCS7 加密 + CBC ZeroPadding 解密) ---
const SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
]);
const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
const RCON = [0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36];

function xtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff; }
function gmul(a, b) {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    a = xtime(a);
    b >>= 1;
  }
  return p;
}

function expandKey128(key) {
  const rk = new Uint8Array(176);
  rk.set(key);
  for (let i = 16, r = 0; i < 176; i += 4) {
    let t0 = rk[i - 4], t1 = rk[i - 3], t2 = rk[i - 2], t3 = rk[i - 1];
    if (i % 16 === 0) {
      const tmp = t0;
      t0 = SBOX[t1] ^ RCON[r++];
      t1 = SBOX[t2];
      t2 = SBOX[t3];
      t3 = SBOX[tmp];
    }
    rk[i] = rk[i - 16] ^ t0;
    rk[i + 1] = rk[i - 15] ^ t1;
    rk[i + 2] = rk[i - 14] ^ t2;
    rk[i + 3] = rk[i - 13] ^ t3;
  }
  return rk;
}

function addRoundKey(s, rk, off) {
  for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
}

function aesEncryptBlock(block, rk) {
  const s = new Uint8Array(block);
  addRoundKey(s, rk, 0);
  for (let r = 1; r <= 10; r++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
    // ShiftRows
    let t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
    if (r < 10) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c], a1 = s[c + 1], a2 = s[c + 2], a3 = s[c + 3];
        s[c] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
        s[c + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
        s[c + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
        s[c + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
      }
    }
    addRoundKey(s, rk, r * 16);
  }
  return s;
}

function aesDecryptBlock(block, rk) {
  const s = new Uint8Array(block);
  addRoundKey(s, rk, 160);
  for (let r = 9; r >= 0; r--) {
    // InvShiftRows
    let t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]];
    addRoundKey(s, rk, r * 16);
    if (r > 0) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c], a1 = s[c + 1], a2 = s[c + 2], a3 = s[c + 3];
        s[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
        s[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
        s[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
        s[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
      }
    }
  }
  return s;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function genAesKey(len = 16) {
  const dict = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += dict[bytes[i] % dict.length];
  return out;
}

function encryptEcardAes(payload, key) {
  const plain = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const raw = new TextEncoder().encode(plain);
  const pad = 16 - (raw.length % 16);
  const padded = new Uint8Array(raw.length + pad);
  padded.set(raw);
  padded.fill(pad, raw.length);
  const rk = expandKey128(new TextEncoder().encode(key));
  const out = new Uint8Array(padded.length);
  for (let i = 0; i < padded.length; i += 16) {
    out.set(aesEncryptBlock(padded.subarray(i, i + 16), rk), i);
  }
  return bytesToBase64(out);
}

function decryptEcardResult(base64Cipher) {
  const raw = base64ToBytes(String(base64Cipher || '').trim());
  const rk = expandKey128(RESULT_AES_KEY);
  const out = new Uint8Array(raw.length);
  let prev = RESULT_AES_IV;
  for (let i = 0; i < raw.length; i += 16) {
    const blk = raw.subarray(i, i + 16);
    const dec = aesDecryptBlock(blk, rk);
    for (let j = 0; j < 16; j++) out[i + j] = dec[j] ^ prev[j];
    prev = blk;
  }
  let end = out.length;
  while (end > 0 && out[end - 1] === 0) end -= 1;
  const text = new TextDecoder().decode(out.subarray(0, end)).trim();
  if (!text) return null;
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text);
  return text;
}

// --- 纯 JS SPKI RSA PKCS#1 v1.5 加密 ---
function readDerLen(bytes, pos) {
  const first = bytes[pos++];
  if (first < 0x80) return { len: first, pos };
  const n = first & 0x7f;
  let len = 0;
  for (let i = 0; i < n; i++) len = (len << 8) | bytes[pos++];
  return { len, pos };
}

function parseSpkiPublicKey(base64Key) {
  const clean = String(base64Key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = base64ToBytes(clean);
  let p = 0;
  if (der[p++] !== 0x30) throw new Error('Invalid SPKI');
  p = readDerLen(der, p).pos;
  // AlgorithmIdentifier SEQUENCE
  if (der[p++] !== 0x30) throw new Error('Invalid AlgId');
  const alg = readDerLen(der, p);
  p = alg.pos + alg.len;
  // BIT STRING
  if (der[p++] !== 0x03) throw new Error('Invalid BIT STRING');
  p = readDerLen(der, p).pos;
  p++; // unused bits (0x00)
  // RSAPublicKey SEQUENCE
  if (der[p++] !== 0x30) throw new Error('Invalid RSAPublicKey');
  p = readDerLen(der, p).pos;
  if (der[p++] !== 0x02) throw new Error('Invalid modulus');
  const modLen = readDerLen(der, p);
  const modBytes = der.subarray(modLen.pos, modLen.pos + modLen.len);
  p = modLen.pos + modLen.len;
  if (der[p++] !== 0x02) throw new Error('Invalid exponent');
  const expLen = readDerLen(der, p);
  const expBytes = der.subarray(expLen.pos, expLen.pos + expLen.len);
  const toBig = (arr) => {
    let v = 0n;
    for (let i = 0; i < arr.length; i++) v = (v << 8n) | BigInt(arr[i]);
    return v;
  };
  let k = modBytes.length;
  if (modBytes[0] === 0) k -= 1;
  return { n: toBig(modBytes), e: toBig(expBytes), k };
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

function encryptEcardRsa(aesKey, base64PublicKey) {
  const { n, e, k } = parseSpkiPublicKey(base64PublicKey);
  const msg = new TextEncoder().encode(String(aesKey));
  const psLen = k - msg.length - 3;
  if (psLen < 8) throw new Error('RSA key too short');
  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  const rnd = new Uint8Array(psLen * 2);
  let filled = 0;
  while (filled < psLen) {
    crypto.getRandomValues(rnd);
    for (let i = 0; i < rnd.length && filled < psLen; i++) {
      if (rnd[i] !== 0) em[2 + filled++] = rnd[i];
    }
  }
  em[2 + psLen] = 0x00;
  em.set(msg, 3 + psLen);
  let m = 0n;
  for (let i = 0; i < em.length; i++) m = (m << 8n) | BigInt(em[i]);
  let c = modPow(m, e, n);
  const out = new Uint8Array(k);
  for (let i = k - 1; i >= 0; i--) {
    out[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  return bytesToBase64(out);
}

// --- 业务逻辑 ---
function fenToYuanNumber(fen) {
  return Math.round((Number(fen) || 0)) / 100;
}

function formatTradeTime(val) {
  const s = String(val ?? '').trim();
  if (!s) return new Date().toISOString().slice(0, 16).replace('T', ' ');
  if (/^\d{14}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
  if (/^\d{12,13}$/.test(s) && Number(s) > 1e11) {
    const d = new Date(Number(s));
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  const isoLike = s.replace(/\//g, '-');
  if (/^\d{4}-\d{2}-\d{2}/.test(isoLike)) return isoLike.slice(0, 16);
  return s.slice(0, 16);
}

function normalizeEcardTradeRows(rows) {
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
    if (txcode === '2239' || txcode === '2240') title = rawSummary || fallbackName;
    else if (txcode === '2241') title = '发放补助';
    const amount = Math.round(Math.abs(fenToYuanNumber(row.txamt)) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const isRecharge = ['2239', '2240', '2241'].includes(txcode) || /(充值|圈存|补助|存款|转入)/.test(rawTxName + title);
    const place = String(row.stationname || '').trim() || (row.poscode ? `终端 ${row.poscode}` : '北化一卡通');
    out.push({ title, place, amount, kind: isRecharge ? 'recharge' : 'expense', createdAt: formatTradeTime(row.txdate) });
  }
  return out;
}

function mergeCookies(jar, headers) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
  for (const line of list) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
}

async function httpRequest(path, { method = 'GET', jar, body = null, timeoutMs = 8000 } = {}) {
  const url = new URL(path, ECARD_ORIGIN).toString();
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    Accept: method === 'POST' ? 'application/json, text/javascript, */*; q=0.01' : 'text/html,application/xhtml+xml,*/*',
    Origin: ECARD_ORIGIN,
    Referer: `${ECARD_ORIGIN}/index`
  };
  if (jar && jar.size > 0) {
    headers.Cookie = Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  let payloadStr;
  if (body !== null) {
    payloadStr = typeof body === 'string' ? body : JSON.stringify(body);
    headers['Content-Type'] = 'application/json; charset=UTF-8';
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body: payloadStr, redirect: 'manual', signal: controller.signal });
    mergeCookies(jar, res.headers);
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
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
    portalUrl: `${ECARD_ORIGIN}/index`,
    via: 'cloudflare-pages'
  };
}

export async function syncBuctEcard({ studentId, password }) {
  const idserial = String(studentId || '').trim();
  const pwd = String(password || '');
  if (!idserial || !pwd) return { ok: false, kind: 'BAD_INPUT', error: '请填写学号与校园卡查询密码' };

  const jar = new Map();
  let pubKey = '';
  try {
    const indexRes = await httpRequest('/index', { method: 'GET', jar, timeoutMs: 8000 });
    pubKey = extractPublicKey(indexRes.text);
    if (!pubKey) {
      return { ok: false, kind: 'PORTAL_CHANGED', error: '未能从 ecard.buct.edu.cn 获取加密公钥，可直接点「网页大厅」查看余额' };
    }
  } catch (err) {
    return { ok: false, kind: 'NETWORK_ERROR', error: `无法连接北化一卡通 Web 平台（${err?.message || '网络异常'}），请确认校园网/VPN 或使用「网页大厅」` };
  }

  const loginAesKey = genAesKey();
  const loginBody = {
    data: encryptEcardAes({ username: idserial, password: pwd, orgid: '2', organcode: '11111', type: 'idserial' }, loginAesKey),
    aesKey: encryptEcardRsa(loginAesKey, pubKey)
  };
  let loginJson;
  try {
    const loginRes = await httpRequest('/business/loginWebUser', { method: 'POST', jar, body: loginBody, timeoutMs: 8000 });
    loginJson = JSON.parse(loginRes.text || '{}');
  } catch {
    return { ok: false, kind: 'LOGIN_ERROR', error: '登录请求异常，请稍后重试或通过网页大厅登录' };
  }
  if (!loginJson || !loginJson.success) {
    return { ok: false, kind: 'AUTH_FAILED', error: friendlyEcardError(loginJson?.message) };
  }

  const infoAesKey = genAesKey();
  const infoBody = {
    data: encryptEcardAes({ idserial }, infoAesKey),
    aesKey: encryptEcardRsa(infoAesKey, pubKey)
  };
  let balance = null;
  let cardStatus = 'normal';
  try {
    const infoRes = await httpRequest('/core/getCardUserInfoByIdserial', { method: 'POST', jar, body: infoBody, timeoutMs: 8000 });
    const infoJson = JSON.parse(infoRes.text || '{}');
    if (infoJson?.success && infoJson.resultData) {
      const dec = decryptEcardResult(infoJson.resultData);
      if (dec && dec.accountinfo) balance = Math.round(fenToYuanNumber(dec.accountinfo.balance) * 100) / 100;
      const cards = dec && dec.cardinfos ? Object.values(dec.cardinfos) : [];
      if (cards.some((c) => String(c?.accstatus || '') === '2')) cardStatus = 'lost';
    }
  } catch { /* ignore */ }

  if (balance === null) {
    return { ok: false, kind: 'INFO_FAILED', error: '登录成功但未读取到一卡通余额，可直接在网页大厅查看' };
  }

  let bills = [];
  let tradeNote = '';
  try {
    const now = new Date();
    const start = new Date(now.getTime() - 29 * 86400000);
    const fmtDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const tradeRes = await httpRequest('/business/thirdQuerSelfTrade', {
      method: 'POST',
      jar,
      body: { starttime: fmtDay(start), endtime: fmtDay(now), tradetype: '-1', datetype: '1', pageNumber: 0, pageSize: 15, idserial },
      timeoutMs: 8000
    });
    const tradeJson = JSON.parse(tradeRes.text || '{}');
    if (tradeJson?.success && tradeJson.resultData?.rows) bills = normalizeEcardTradeRows(tradeJson.resultData.rows);
    else if (tradeJson?.message) tradeNote = '余额已同步，流水明细未返回（不影响余额使用）';
  } catch {
    tradeNote = '余额已同步，流水明细拉取超时';
  }

  return { ok: true, cardNo: idserial, balance, status: cardStatus, bills, note: tradeNote };
}
