/**
 * 学业情况查询（绩点汇总，教务模块号 N105515）。
 *
 * 页面：/xsxy/xsxyqk_cxXsxyqkIndex.html?echarts=1&gnmkdm=N105515&layout=default
 *
 * 这一页是「学校已经算好的」汇总，所以不做任何二次计算：把页面上显示的
 * 指标（平均绩点、已获学分…）和表格原样取回来交给界面渲染。
 *
 * 解析策略是宽松的，因为这一页的 DOM 结构没有脱敏样本可参考：
 *   1. 先剥掉 script/style，从可见文本里抓「标签：数字」这样的键值对；
 *   2. 再把所有 <table> 解析成表头 + 行；
 *   3. 同时把内联脚本里的 echarts 数据片段留在诊断里，结构对不上时据此调整。
 * 这样即使第一次没抓到全部字段，也能从 diagnostics 里看到页面到底长什么样。
 */

const PAGE_PATH = '/xsxy/xsxyqk_cxXsxyqkIndex.html?echarts=1&gnmkdm=N105515&layout=default';

const MAX_BODY = 400 * 1024;

function decodeEntity(value) {
  return String(value || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html) {
  return decodeEntity(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

/**
 * 从可见文本里抓「指标：数值」。
 * 指标名限 2-14 字中文（或含字母），数值允许小数与百分号。
 */
function findPairs(text) {
  const pairs = [];
  const seen = new Set();
  const re = /([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z（）()·\s]{1,13}?)\s*[:：]\s*(-?\d+(?:\.\d+)?%?)/g;
  let hit;
  while ((hit = re.exec(String(text || '')))) {
    const label = hit[1].replace(/\s+/g, '');
    if (label.length < 2 || seen.has(label)) continue;
    seen.add(label);
    pairs.push({ label, value: hit[2] });
    if (pairs.length >= 60) break;
  }
  return pairs;
}

/** 解析所有表格 */
function parseTables(html) {
  const tables = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableHit;
  while ((tableHit = tableRe.exec(String(html || '')))) {
    const rows = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowHit;
    while ((rowHit = rowRe.exec(tableHit[1]))) {
      const cells = [];
      const cellRe = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;
      let cellHit;
      while ((cellHit = cellRe.exec(rowHit[1]))) {
        cells.push(stripTags(cellHit[2]));
      }
      if (cells.some((cell) => cell)) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables.slice(0, 12);
}

/** 从内联脚本里找 echarts 数据（仅用于诊断，便于看清结构） */
function scriptHints(html) {
  const text = String(html || '');
  const hints = [];
  const patterns = [
    /(?:series|xAxis|yAxis|dataset)\s*:\s*\[/g,
    /(?:term|semester|gpa|xq|xn)\w*\s*:\s*['"][^'"]{0,40}['"]/gi
  ];
  patterns.forEach((re) => {
    let hit;
    let count = 0;
    while ((hit = re.exec(text)) && count < 3) {
      const start = Math.max(0, hit.index - 20);
      hints.push(text.slice(start, Math.min(text.length, hit.index + 120)).replace(/\s+/g, ' '));
      count += 1;
    }
  });
  return hints.slice(0, 6);
}

async function fetchGrades(options) {
  const { session, root } = options;
  const steps = options.steps || [];

  let page;
  try {
    page = await session.get(root + PAGE_PATH);
  } catch (error) {
    steps.push({ step: '5-grade-page', detail: '打开页面失败 ' + (error.code || error.message) });
    return { ok: false, kind: 'NETWORK_RETRYABLE', error: '打开学业情况页面时网络中断，请稍后重试。', pairs: [], tables: [], steps };
  }

  const html = String(page.body || '').slice(0, MAX_BODY);

  if (/name=["']yhm["']/i.test(html)) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    try {
      const again = await session.get(root + PAGE_PATH);
      if (/name=["']yhm["']/i.test(String(again.body || ''))) {
        steps.push({ step: '5-grade-page', detail: '两次都返回登录页（HTTP ' + again.status + '）' });
        return {
          ok: false,
          kind: 'SESSION_EXPIRED',
          error: '打开学业情况时被退回了登录页，这次登录的会话没有保住。稍等一会儿再试一次。',
          pairs: [],
          tables: [],
          steps
        };
      }
    } catch (error) {
      steps.push({ step: '5-grade-page', detail: '复测失败 ' + (error.code || error.message) });
      return { ok: false, kind: 'NETWORK_RETRYABLE', error: '打开学业情况页面时网络中断，请稍后重试。', pairs: [], tables: [], steps };
    }
  }

  const text = stripTags(html);
  const pairs = findPairs(text);
  const tables = parseTables(html);
  const hints = scriptHints(html);

  steps.push({
    step: '5-grade-page',
    detail: 'HTTP ' + page.status + ' ' + page.bytes + 'B 可见文本 ' + text.length + ' 字 ' +
      '键值对 ' + pairs.length + ' 表格 ' + tables.length
  });

  if (!pairs.length && !tables.length) {
    steps.push({ step: '5-grade-empty', detail: '可见文本开头：' + text.slice(0, 120) });
    if (!/[\u4e00-\u9fa5]/.test(text)) {
      return {
        ok: false,
        kind: 'NO_DATA',
        error: '页面里没有取到可见文本，可能这一页需要先在教务里选择学期再查询，或结构已经变了。',
        pairs: [],
        tables: [],
        steps
      };
    }
  }

  if (hints.length) steps.push({ step: '5-grade-script', detail: hints.join(' | ').slice(0, 300) });

  return {
    ok: true,
    pairs,
    tables,
    textLength: text.length,
    steps
  };
}

module.exports = { fetchGrades, findPairs, parseTables, stripTags };
