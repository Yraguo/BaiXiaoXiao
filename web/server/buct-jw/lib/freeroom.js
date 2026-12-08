/**
 * 空闲教室查询（教务「查询空闲教室」，模块号 N2155）。
 *
 * 两步：GET 页面拿表单隐藏字段（校区 id 等因校而异）→ POST doType=query。
 * 周次/节次是**位掩码**（第 9 周 = 256，第 1-2 节 = 3），星期是逗号分隔数字串。
 * 参数来自百小鸮小程序里已实测跑通的实现，与 BetterBUCT 的 buildFreeClassroomQuery 一致。
 */

const PAGE_PATH = '/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155&layout=default';
const DATA_PATH = '/cdjy/cdjy_cxKxcdlb.html?doType=query&gnmkdm=N2155';

function bitmask(values, maximum) {
  const list = (Array.isArray(values) ? values : [values])
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= maximum);
  return [...new Set(list)].reduce((mask, value) => mask | (2 ** (value - 1)), 0);
}

function decodeEntity(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** 抓页面表单里的隐藏字段（input + select 当前选中项） */
function formValues(html) {
  const text = String(html || '');
  const values = {};

  const inputRe = /<input\b[^>]*>/gi;
  let hit;
  while ((hit = inputRe.exec(text))) {
    const tag = hit[0];
    const name = (tag.match(/\bname=["']([^"']+)["']/i) || [])[1];
    if (!name) continue;
    const type = ((tag.match(/\btype=["']([^"']+)["']/i) || [])[1] || '').toLowerCase();
    if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(tag)) continue;
    const value = (tag.match(/\bvalue=["']([^"']*)["']/i) || [])[1] || '';
    values[name] = decodeEntity(value);
  }

  const selectRe = /<select\b[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/select>/gi;
  while ((hit = selectRe.exec(text))) {
    const inner = hit[2];
    const picked = inner.match(/<option\b[^>]*selected[^>]*value=["']([^"']*)["']/i)
      || inner.match(/<option\b[^>]*value=["']([^"']*)["'][^>]*selected/i)
      || inner.match(/<option\b[^>]*value=["']([^"']*)["']/i);
    values[hit[1]] = picked ? decodeEntity(picked[1]) : '';
  }

  return values;
}

/** 从 JSON 或 HTML 表格里取教室列表 */
function parseRooms(body) {
  const text = String(body || '').trim();

  if (text.charAt(0) === '{' || text.charAt(0) === '[') {
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = null;
    }
    if (data) {
      const items = data.items || data.rows || data.records || data.data || (Array.isArray(data) ? data : []);
      if (Array.isArray(items)) {
        const rooms = items.map((item) => ({
          room: String(item.cdmc || item.cd_mc || item.name || '').trim(),
          building: String(item.jxl || item.lh || item.lhmc || '').trim(),
          campus: String(item.xqmc || item.xqh || '').trim(),
          capacity: String(item.zws || item.cd_zws || '').trim(),
          type: String(item.cdlbmc || item.cdlx || '').trim()
        })).filter((room) => room.room);
        return {
          rooms,
          total: Number(data.totalResult || data.total || rooms.length) || rooms.length,
          channel: 'json',
          sample: items.length ? Object.keys(items[0]).slice(0, 14) : []
        };
      }
    }
  }

  // HTML 兜底：从结果表格的行里抠教室名
  const rooms = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let hit;
  while ((hit = rowRe.exec(text))) {
    const cells = [];
    const cellRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let cell;
    while ((cell = cellRe.exec(hit[1]))) {
      cells.push(decodeEntity(cell[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim());
    }
    if (cells.length >= 2 && cells[0] && !/教室|名称/.test(cells[0])) {
      rooms.push({
        room: cells[0],
        building: cells[1] || '',
        campus: cells[2] || '',
        capacity: cells[3] || '',
        type: cells[4] || ''
      });
    }
  }

  return {
    rooms,
    total: rooms.length,
    channel: rooms.length ? 'html' : '',
    sample: rooms.length ? Object.keys(rooms[0]) : []
  };
}

/**
 * @param {object} options
 * @param {object} options.session 已登录会话
 * @param {string} options.root    教务根地址（含 /jwglxt）
 * @param {string} [options.xnm]   学年
 * @param {string} [options.xqm]   学期码
 * @param {number[]} [options.weeks]    周次，如 [9]
 * @param {number[]} [options.weekdays] 星期，如 [2]
 * @param {number[]} [options.periods]  节次，如 [1,2]
 */
async function fetchFreeRooms(options) {
  const { session, root } = options;
  const steps = options.steps || [];

  const weeks = Array.isArray(options.weeks) && options.weeks.length ? options.weeks : [];
  const weekdays = Array.isArray(options.weekdays) && options.weekdays.length
    ? options.weekdays : [1, 2, 3, 4, 5, 6, 7];
  const periods = Array.isArray(options.periods) && options.periods.length
    ? options.periods : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

  let page;
  try {
    page = await session.get(root + PAGE_PATH);
  } catch (error) {
    steps.push({ step: '5-room-page', detail: '打开页面失败 ' + (error.code || error.message) });
    return { ok: false, kind: 'NETWORK_RETRYABLE', error: '打开空闲教室页面时网络中断，请稍后重试。', rooms: [], steps };
  }

  const pageHtml = String(page.body || '');

  if (/name=["']yhm["']/i.test(pageHtml)) {
    // 和考试同样的毛病：登录会话没保住时这里会拿回登录页，等一拍再确认
    await new Promise((resolve) => setTimeout(resolve, 700));
    try {
      const again = await session.get(root + PAGE_PATH);
      if (/name=["']yhm["']/i.test(String(again.body || ''))) {
        steps.push({ step: '5-room-page', detail: '两次都返回登录页（HTTP ' + again.status + '）' });
        return {
          ok: false,
          kind: 'SESSION_EXPIRED',
          error: '打开空闲教室时被退回了登录页，这次登录的会话没有保住。稍等一会儿再试一次。',
          rooms: [],
          steps
        };
      }
    } catch (error) {
      steps.push({ step: '5-room-page', detail: '复测失败 ' + (error.code || error.message) });
      return { ok: false, kind: 'NETWORK_RETRYABLE', error: '打开空闲教室页面时网络中断，请稍后重试。', rooms: [], steps };
    }
  }

  const base = formValues(pageHtml);
  const zcd = bitmask(weeks, 64);
  const jcd = bitmask(periods, 32);

  // 把实际取到的字段名和值摊开：哪些为空、哪些取值可疑，一眼能看出来
  const fieldDigest = Object.keys(base)
    .map((key) => {
      const value = String(base[key] === undefined || base[key] === null ? '' : base[key]);
      return key + '=' + (value === '' ? '空' : value.slice(0, 14));
    })
    .slice(0, 60)
    .join(' ');

  steps.push({
    step: '5-room-form',
    detail: '页面 HTTP ' + page.status + ' ' + page.bytes + 'B 字段 ' + Object.keys(base).length +
      ' 计算值 zcd=' + zcd + ' xqj=' + weekdays.join(',') + ' jcd=' + jcd
  });
  steps.push({ step: '5-room-fields', detail: fieldDigest });

  /*
   * 参数白名单：完全照浏览器真实请求来，**不多传一个字段**。
   *
   * 之前是把页面表单的 48 个字段原样带上、再补一个 zd_fzdm（BetterBUCT 的做法），
   * 结果教务直接回「出错啦！系统运行异常」—— 浏览器自己只发 21 个字段，
   * 多出来的字段会让后端解析异常，而不是忽略。
   */
  const form = {
    xqh_id: base.xqh_id || base.cx_xqh_id || '2',
    xnm: String(options.xnm || ''),
    xqm: String(options.xqm || ''),
    cdlb_id: base.cdlb_id || '',
    cdejlb_id: base.cdejlb_id || '',
    qszws: base.qszws || '',
    jszws: base.jszws || '',
    cdmc: base.cdmc || '',
    lh: base.lh || '',
    jyfs: base.jyfs || '0',
    cdjylx: base.cdjylx || '',
    sfbhkc: base.sfbhkc || '',
    zcd: String(zcd),
    xqj: weekdays.join(','),
    jcd: String(jcd),
    _search: 'false',
    nd: String(Date.now()),
    'queryModel.showCount': '15',
    'queryModel.currentPage': '1',
    'queryModel.sortName': 'cdbh',
    'queryModel.sortOrder': 'asc',
    time: '0'
  };

  const plainOf = (body) => String(body || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const withoutCondition = Object.assign({}, form);
  delete withoutCondition.zcd;
  delete withoutCondition.jcd;
  delete withoutCondition.xqj;

  const variants = [
    { label: '标准', url: root + DATA_PATH, form },
    { label: '去掉模块号', url: root + '/cdjy/cdjy_cxKxcdlb.html?doType=query', form },
    { label: '不带条件', url: root + DATA_PATH, form: withoutCondition }
  ];

  let res = null;
  let parsed = null;

  for (const variant of variants) {
    let attempt = null;
    try {
      attempt = await session.request(variant.url, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Accept: 'application/json, text/javascript, */*; q=0.01',
          Referer: root + PAGE_PATH,
          Origin: root
        },
        form: variant.form
      });
    } catch (error) {
      steps.push({ step: '5-room-query-' + variant.label, detail: '请求失败 ' + (error.code || error.message) });
      continue;
    }

    const tryParse = parseRooms(attempt.body);
    const text = String(attempt.body || '').trim();
    const isJson = text.charAt(0) === '{' || text.charAt(0) === '[';

    steps.push({
      step: '5-room-query-' + variant.label,
      detail: 'HTTP ' + attempt.status + ' ' + attempt.bytes + 'B ' +
        (tryParse.rooms.length ? '解析出 ' + tryParse.rooms.length + ' 间' : (isJson ? 'JSON 但无教室' : '非 JSON')) +
        (plainOf(attempt.body) ? ' · ' + plainOf(attempt.body).slice(0, 160) : '')
    });

    if (attempt.status === 200 && tryParse.rooms.length) {
      res = attempt;
      parsed = tryParse;
      break;
    }

    // 记下最后一次的返回，用于兜底报错
    res = attempt;
  }

  if (!parsed) {
    parsed = parseRooms(res && res.body);
  }

  if (!parsed.rooms.length) {
    return {
      ok: false,
      kind: 'NO_ROOMS',
      error: '这次没有返回空闲教室：可能所选时段所有教室都有课，或参数还没对上（看诊断里的 5-room-query）。',
      rooms: [],
      steps,
      sample: parsed.sample
    };
  }

  steps.push({ step: '5-room-ok', detail: '返回 ' + parsed.rooms.length + ' 间教室（' + parsed.channel + '）' });

  return {
    ok: true,
    rooms: parsed.rooms,
    total: parsed.total,
    channel: parsed.channel,
    weeks,
    weekdays,
    periods,
    steps
  };
}

module.exports = { fetchFreeRooms, bitmask, formValues, parseRooms };
