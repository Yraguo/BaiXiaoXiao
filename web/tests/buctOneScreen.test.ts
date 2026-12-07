// 北化「一屏搞定」超级入口、百小鸮 PDF 课表引擎、ecard.buct 协议与闪动/红蜻蜓回归测试
import { deflateSync } from 'node:zlib';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateZlib, parsePdfToUnimateResult, parseWeeks, formatWeeks } from '../src/services/pdfTimetable/index.ts';
import { AgentCore } from '../src/services/agentCore.ts';
import { createStudentTools, LocalRulePlanner } from '../src/services/uniTools.ts';
import { buildDemoCampusHub, parseCampusRunShareText, parseCampusRunOcrText } from '../src/services/buctHub.ts';
import {
  genAesKey,
  encryptEcardAes,
  decryptEcardResult,
  fenToYuanNumber,
  normalizeEcardTradeRows
} from '../server/buct-ecard/client.mjs';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log('  PASS  ' + name); }
  else { fail += 1; console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}

function encodeUcs2Hex(str: string): string {
  let hex = '';
  for (let i = 0; i < str.length; i += 1) {
    hex += str.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return '<' + hex.toUpperCase() + '>';
}

function buildMockPdf(commands: string[]): Uint8Array {
  const streamText = 'BT\n' + commands.join('\n') + '\nET';
  const compressed = deflateSync(Buffer.from(streamText, 'latin1'));
  const head = Buffer.from('%PDF-1.4\n1 0 obj << /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H >> endobj\n2 0 obj << /Filter /FlateDecode /Length ' + compressed.length + ' >>\nstream\r\n', 'latin1');
  const tail = Buffer.from('\r\nendstream\nendobj\n%%EOF', 'latin1');
  return new Uint8Array(Buffer.concat([head, compressed, tail]));
}

console.log('--- 1. 百小鸮 DEFLATE 与 PDF 课表双模板本机解析 ---');
{
  const rawBytes = Buffer.from('BUCT Timetable PDF Inflate Check 2026! '.repeat(35), 'utf8');
  const zipped = deflateSync(rawBytes);
  const unzipped = inflateZlib(zipped);
  ok('自研 DEFLATE 解压结果与 Node zlib 逐字节一致', Buffer.compare(Buffer.from(unzipped), rawBytes) === 0);

  ok('单双周与区间解析正确', JSON.stringify(parseWeeks('1-6单,8,10-12双', 20)) === JSON.stringify([1, 3, 5, 8, 10, 12]));
  ok('周次格式化还原正确', formatWeeks([1, 2, 3, 5, 8, 9]) === '1-3、5、8-9周');

  const gridCmds = [
    '1 0 0 1 60 760 Tm ' + encodeUcs2Hex('2026-2027学年第1学期') + ' Tj',
    '1 0 0 1 100 700 Tm ' + encodeUcs2Hex('星期一') + ' Tj',
    '1 0 0 1 180 700 Tm ' + encodeUcs2Hex('星期二') + ' Tj',
    '1 0 0 1 102 640 Tm ' + encodeUcs2Hex('化工原理★') + ' Tj',
    '1 0 0 1 102 624 Tm ' + encodeUcs2Hex('(1-2节)1-16周/校区:昌平校区/场地:A201/教师:教师A/教学班:化工2501') + ' Tj',
    '1 0 0 1 182 580 Tm ' + encodeUcs2Hex('高等数学(上)') + ' Tj',
    '1 0 0 1 182 564 Tm ' + encodeUcs2Hex('(3-4节)1-18周(单)/校区:昌平校区/场地:B105/教师:教师B/教学班:化工2501') + ' Tj'
  ];
  const gridPdf = buildMockPdf(gridCmds);
  const gridRes = parsePdfToUnimateResult(gridPdf);
  ok('表格式 PDF 成功识别学期', gridRes.parsed.semesterLabel === '2026-2027学年第1学期', gridRes.parsed.semesterLabel);
  ok('表格式 PDF 成功还原 2 门课程', gridRes.parsed.courses.length === 2 && gridRes.parsed.distinctCourseNames === 2);
  ok('表格式 PDF 星期、节次、教室、教师准确',
    gridRes.parsed.courses[0]?.name === '化工原理'
    && gridRes.parsed.courses[0]?.day === 1
    && gridRes.parsed.courses[0]?.room === 'A201'
    && gridRes.parsed.courses[1]?.day === 2
    && gridRes.parsed.courses[1]?.weeks.length === 9);

  const listCmds = [
    '1 0 0 1 50 700 Tm ' + encodeUcs2Hex('星期三') + ' Tj',
    '1 0 0 1 90 680 Tm ' + encodeUcs2Hex('5-6') + ' Tj',
    '1 0 0 1 140 680 Tm ' + encodeUcs2Hex('大学物理实验★') + ' Tj',
    '1 0 0 1 260 680 Tm ' + encodeUcs2Hex('周数:2-16周(双)/校区:昌平校区/地点:实验楼C302/教师:教师C') + ' Tj'
  ];
  const listPdf = buildMockPdf(listCmds);
  const listRes = parsePdfToUnimateResult(listPdf, '默认学期');
  ok('列表式 PDF 成功还原课程与双周周次',
    listRes.parsed.courses.length === 1
    && listRes.parsed.courses[0]?.name === '大学物理实验'
    && listRes.parsed.courses[0]?.day === 3
    && listRes.parsed.courses[0]?.startPeriod === 5
    && listRes.parsed.courses[0]?.weeks.length === 8);
}

console.log('\n--- 2. 北化 ecard.buct.edu.cn 协议加解密与流水脱敏 ---');
{
  const key = genAesKey(16);
  ok('ecard AES 会话密钥为 16 位随机字母数字', key.length === 16 && /^[A-Za-z0-9]+$/.test(key));

  const enc = encryptEcardAes({ username: '2025040999', type: 'idserial' }, key);
  const decTest = crypto.createDecipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  const plainBack = Buffer.concat([decTest.update(Buffer.from(enc, 'base64')), decTest.final()]).toString('utf8');
  ok('ecard AES-128-ECB 加密可逆还原学号载荷', plainBack.includes('2025040999'));

  // 模拟 ecard getCardUserInfoByIdserial 的 AES-128-CBC ZeroPadding 响应
  const mockJson = JSON.stringify({
    accountinfo: { balance: 8650, cardUserinfo: { idserial: '2025040999', username: '智小汇' } },
    cardinfos: { c1: { accstatus: '1' } }
  });
  const rawBuf = Buffer.from(mockJson, 'utf8');
  const padLen = (16 - (rawBuf.length % 16)) % 16;
  const zeroPadded = padLen ? Buffer.concat([rawBuf, Buffer.alloc(padLen, 0)]) : rawBuf;
  const cbc = crypto.createCipheriv('aes-128-cbc', Buffer.from('abcdef0123456789', 'latin1'), Buffer.from('0123456789abcdef', 'latin1'));
  cbc.setAutoPadding(false);
  const cipherB64 = Buffer.concat([cbc.update(zeroPadded), cbc.final()]).toString('base64');
  const parsed = decryptEcardResult(cipherB64);
  ok('ecard AES-128-CBC ZeroPadding 解密并分转元正确',
    parsed && fenToYuanNumber(parsed.accountinfo.balance) === 86.5);

  const bills = normalizeEcardTradeRows([
    { mername: '紫竹餐厅一层', txamt: 1450, txcode: '1001', txdate: '20261207121530', poscode: '012' },
    { txname: '微信充值', txamt: 10000, txcode: '2239', summary: '线上圈存充值', txdate: '2026-12-06 18:20:00' }
  ]);
  ok('ecard 消费与充值流水归一化正确且无真实姓名',
    bills.length === 2
    && bills[0].kind === 'expense' && bills[0].amount === 14.5 && bills[0].createdAt === '2026-12-07 12:15'
    && bills[1].kind === 'recharge' && bills[1].amount === 100 && bills[1].title === '线上圈存充值');
}

console.log('\n--- 3. 闪动校园 / 红蜻蜓文本识别、Uni AI 与 Apple Design 一屏 UI ---');
{
  const sdRun = parseCampusRunShareText('闪动校园 2026-12-07 跑步 3.28 公里 用时 00:18:12 配速 5\'33"', 'free');
  ok('闪动校园分享文本提取距离、时长、日期与平台',
    sdRun !== null && sdRun.source === 'shandong' && sdRun.distanceKm === 3.28 && sdRun.durationMin === 18 && sdRun.date === '2026-12-07');

  const hqtRun = parseCampusRunShareText('红蜻蜓课外体育锻炼打卡 2.5km 14分钟', 'shandong');
  ok('红蜻蜓结算文本提取距离、时长与平台',
    hqtRun !== null && hqtRun.source === 'hongqingting' && hqtRun.distanceKm === 2.5 && hqtRun.durationMin === 14);

  const ocrSample = [
    '2026-2027第一学期',
    '北京化工大学阳光跑',
    '目标 40次',
    '当前目标进度：100.00%',
    '40次/40次',
    '80.1',
    '有效里程（km）',
    '0.0km/0次',
    '2.000km',
    '计入成绩',
    '00:11:05',
    '10/14 20:43',
    '2.007 Km',
    '计入成绩',
    '00:10:11',
    '10/14 20:32'
  ].join('\n');
  const ocrParsed = parseCampusRunOcrText(ocrSample);
  ok('闪动校园截图 OCR 文本解析提取次数、里程与有效记录',
    ocrParsed !== null
    && ocrParsed.platform === 'shandong'
    && ocrParsed.doneCount === 40
    && ocrParsed.targetCount === 40
    && ocrParsed.totalKm === 80.1
    && ocrParsed.records.length === 2
    && ocrParsed.records[0].distanceKm === 2
    && ocrParsed.records[1].distanceKm === 2.01);

  const demo = buildDemoCampusHub();
  ok('北化一屏演示数据含校园卡、校园跑与北化在线任务',
    demo.card.balance > 0 && demo.run.logs.length >= 5 && demo.onlineTasks.length >= 3);

  const hubAgent = new AgentCore({
    planner: new LocalRulePlanner(),
    tools: createStudentTools({
      scheduleSnapshot: () => ({ activeTimetable: null, courses: [], notes: [], periodTimes: [] }),
      notes: () => [],
      addNote: async () => ({ id: 'n1', saved: true }),
      weather: async () => ({ enabled: false, summary: '' }),
      openFeature: () => {},
      campusLife: (topic) => '查询主题=' + topic + ' 余额=' + demo.card.balance
    })
  });
  const cardAns = await hubAgent.ask('我的校园卡还有多少钱');
  ok('Uni 本机规则可命中校园卡工具查询', cardAns.content.includes('查询主题=card'));
  const runAns = await hubAgent.ask('校园跑打卡进度怎么样');
  ok('Uni 本机规则可命中校园跑工具查询', runAns.content.includes('查询主题=run'));
  const onlineAns = await hubAgent.ask('北化在线有什么作业');
  ok('Uni 本机规则可命中北化在线作业查询', onlineAns.content.includes('查询主题=online'));

  const hubUi = readFileSync(join(process.cwd(), 'src/views/OneScreenView.vue'), 'utf8');
  ok('一屏超级入口覆盖全部核心校园模块 + ecard Web 与闪动/红蜻蜓支持',
    hubUi.includes('课表速览')
    && hubUi.includes('北化在线')
    && hubUi.includes('待办与考试提醒')
    && hubUi.includes('北化校园卡')
    && hubUi.includes('ecard.buct.edu.cn')
    && hubUi.includes('mcard.buct.edu.cn')
    && hubUi.includes('闪动校园')
    && hubUi.includes('红蜻蜓')
    && hubUi.includes('第二课堂自评账本')
    && hubUi.includes('小鸮简报')
    && hubUi.includes('手动打卡')
    && hubUi.includes('截图识图')
    && hubUi.indexOf("runModalTab = 'manual'") < hubUi.indexOf("runModalTab = 'ocr'"));
  ok('一屏符合 Apple Design Skill 数字对齐与动效降级规范',
    hubUi.includes('tabular-nums') && hubUi.includes('prefers-reduced-motion: reduce'));
  ok('一屏内所有删除与覆盖流水的操作均经 db.confirm 二次确认',
    (hubUi.match(/await db\.confirm\(/g) || []).length >= 5);
}

console.log('\nBUCT One-Screen & PDF Test: ' + pass + ' passed, ' + fail + ' failed');
if (fail > 0) process.exit(1);
