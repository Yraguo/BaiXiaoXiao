<script setup lang="ts">
import { computed, ref } from 'vue';
import QRCode from 'qrcode-generator';
import { useDb } from '../stores/db.ts';
import { COURSE_COLORS } from '../catalog/periods.ts';
import { SECOND_CLASS_BLOCKS, TOTAL_FULL_SCORE } from '../catalog/secondClass.ts';
import {
  BUCT_PORTAL_LINKS,
  CAMPUS_RUN_PLATFORMS,
  parseCampusRunShareText,
  requestBuctEcardSync,
  requestCampusRunOcr,
  type ParsedCampusRunOcr
} from '../services/buctHub.ts';
import { JwWebView, isNativeWebView } from '../services/jwwebview.ts';
import { animateThemeChange } from '../services/theme.ts';
import { HttpAIProvider } from '../services/aiProvider.ts';
import { guard } from '../services/guard.ts';
import ImportPanel from './ImportPanel.vue';
import ExamPanel from './ExamPanel.vue';
import GradePanel from './GradePanel.vue';
import CampusToolsView from './CampusToolsView.vue';
import AppleIcon from '../components/AppleIcon.vue';
import type {
  BuctOnlineTask,
  CampusCardBill,
  CampusRunLog,
  CampusRunPlatform,
  Course,
  NoteItem
} from '../types.ts';

const db = useDb();

const DAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const todayDay = computed(() => ((new Date().getDay() + 6) % 7) + 1);
const selectedDay = ref<number>(((new Date().getDay() + 6) % 7) + 1);

// 弹窗面板开关
const showImport = ref(false);
const showExam = ref(false);
const showGrade = ref(false);
const showTools = ref(false);
const showCardModal = ref(false);
const showWeComGuideModal = ref(false);
const showRunModal = ref(false);
const showOnlineModal = ref(false);

// 快速新增待办
const quickTodoTitle = ref('');

// 校园卡记账 / 校准 / ecard.buct.edu.cn 免微信直连表单
const cardForm = ref<{
  mode: 'ecard' | 'expense' | 'recharge' | 'calibrate';
  studentId: string;
  password: string;
  syncBills: boolean;
  title: string;
  place: string;
  amount: string;
  cardNo: string;
}>({
  mode: 'ecard',
  studentId: '',
  password: '',
  syncBills: true,
  title: '',
  place: '北区紫竹餐厅',
  amount: '',
  cardNo: ''
});
const ecardBusy = ref(false);
const ecardHint = ref('');

// 校园跑快捷打卡（手动放第一，只需次数）/ 截图识图 / 文本导入 / 累计进度校准表单
const runModalTab = ref<'manual' | 'ocr' | 'paste' | 'calibrate'>('manual');
const runCountInput = ref<number>(1);
const runShowDetail = ref(false);
const runOcrBusy = ref(false);
const runOcrError = ref('');
const runOcrPreview = ref('');
const runOcrParsed = ref<ParsedCampusRunOcr | null>(null);
const runShareText = ref('');
const runForm = ref<{ distanceKm: string; durationMin: string; campus: string; note: string; source: CampusRunPlatform }>({
  distanceKm: '3.0',
  durationMin: '16',
  campus: '昌平北区田径场',
  note: '',
  source: 'shandong'
});
const runCalibrateForm = ref<{ baseCount: string; baseKm: string; targetCount: string; targetKm: string }>({
  baseCount: '0',
  baseKm: '0',
  targetCount: '40',
  targetKm: '80'
});

// 北化在线新增作业/测验表单
const onlineForm = ref<{ courseName: string; title: string; deadline: string; kind: 'homework' | 'quiz' | 'notice'; syncNote: boolean }>({
  courseName: '',
  title: '',
  deadline: '',
  kind: 'homework',
  syncNote: true
});

// 一屏 AI 智能简报与快问
const aiQuestion = ref('');
const aiBusy = ref(false);
const aiReply = ref('');
const aiSource = ref<'local' | 'online'>('local');
const isDarkTheme = computed(() => db.settings.theme === 'dark');

// ---------------- 1. 课表与下一节课计算 ----------------
const activeTtId = computed(() => db.activeTimetable?.id || '');
const totalCourseCount = computed(() => db.courses.filter((c) => c.timetableId === activeTtId.value).length);

function periodStartText(p: number): string {
  const hit = db.settings.periodTimes.find((x) => x.period === p);
  return hit ? hit.start : '';
}
function periodEndText(p: number): string {
  const hit = db.settings.periodTimes.find((x) => x.period === p);
  return hit ? hit.end : '';
}
function periodRangeText(c: Course): string {
  const s = periodStartText(c.startPeriod);
  const e = periodEndText(c.endPeriod);
  return s && e ? s + '–' + e : '第' + c.startPeriod + '-' + c.endPeriod + '节';
}

const dayCourses = computed<Course[]>(() => {
  const id = activeTtId.value;
  if (!id) return [];
  const wk = db.currentWeek;
  const list = db.courses
    .filter((c) => c.timetableId === id && c.day === selectedDay.value && c.weeks.includes(wk))
    .sort((a, b) => a.startPeriod - b.startPeriod || a.name.localeCompare(b.name, 'zh'));
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = c.name + '|' + c.startPeriod + '|' + c.endPeriod;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
});

const todayCoursesCount = computed(() => {
  const id = activeTtId.value;
  if (!id) return 0;
  const wk = db.currentWeek;
  const set = new Set<string>();
  for (const c of db.courses) {
    if (c.timetableId === id && c.day === todayDay.value && c.weeks.includes(wk)) {
      set.add(c.name + '|' + c.startPeriod + '|' + c.endPeriod);
    }
  }
  return set.size;
});

const nextCourseInfo = computed<{ label: string; course: Course; sub: string } | null>(() => {
  const id = activeTtId.value;
  if (!id) return null;
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const baseWeek = db.currentWeek;
  const maxW = db.activeTimetable?.totalWeeks || 18;

  for (let offset = 0; offset < 7; offset += 1) {
    const d = ((todayDay.value - 1 + offset) % 7) + 1;
    const wk = baseWeek + Math.floor((todayDay.value - 1 + offset) / 7);
    if (wk > maxW) break;
    const list = db.courses
      .filter((c) => c.timetableId === id && c.day === d && c.weeks.includes(wk))
      .sort((a, b) => a.startPeriod - b.startPeriod);
    for (const c of list) {
      const st = periodStartText(c.startPeriod) || '08:00';
      const ed = periodEndText(c.endPeriod) || '09:35';
      const [sh, sm] = st.split(':').map(Number);
      const [eh, em] = ed.split(':').map(Number);
      const startM = sh * 60 + sm;
      const endM = eh * 60 + em;
      if (offset === 0) {
        if (nowMins >= startM && nowMins <= endM) {
          return { label: '正在上课', course: c, sub: (c.room || '教室待定') + ' · ' + ed + ' 下课' };
        }
        if (startM > nowMins) {
          const diff = startM - nowMins;
          const waitText = diff >= 60 ? Math.floor(diff / 60) + ' 小时' + (diff % 60 ? (diff % 60) + ' 分' : '') + '后' : diff + ' 分钟后';
          return { label: '下一节 · ' + waitText, course: c, sub: st + ' · ' + (c.room || '教室待定') };
        }
      } else {
        const dayWord = offset === 1 ? '明天' : DAY_NAMES[d - 1];
        return { label: '下一节 · ' + dayWord, course: c, sub: st + ' · ' + (c.room || '教室待定') };
      }
    }
  }
  return null;
});

function courseColor(c: Course): string {
  const item = COURSE_COLORS[c.colorIndex % COURSE_COLORS.length];
  return item ? item.bg : '#0071E3';
}

function courseRoomTeacher(c: Course): string {
  const parts = [c.campus, c.room, c.teacher].filter(Boolean);
  return parts.length ? parts.join(' · ') : '第 ' + c.startPeriod + '-' + c.endPeriod + ' 节';
}

// ---------------- 2. 待办与记事 ----------------
const openNotes = computed(() =>
  db.notes
    .filter((n) => !n.deletedAt && !n.done)
    .sort((a, b) => {
      if (a.remindAt && b.remindAt) return a.remindAt.localeCompare(b.remindAt);
      if (a.remindAt) return -1;
      if (b.remindAt) return 1;
      return b.createdAt.localeCompare(a.createdAt);
    })
);

async function addQuickTodo(): Promise<void> {
  const title = quickTodoTitle.value.trim();
  if (!title) { db.notify('先写一句待办内容'); return; }
  db.addNote({ title, content: '从一屏超级入口快速添加' });
  quickTodoTitle.value = '';
  await db.saveData();
  db.notify('已加入待办清单');
}

async function toggleTodoDone(n: NoteItem): Promise<void> {
  n.done = !n.done;
  n.doneAt = n.done ? new Date().toISOString().slice(0, 16).replace('T', ' ') : null;
  await db.saveData();
}

async function removeTodoItem(n: NoteItem): Promise<void> {
  const ok = await db.confirm({
    title: '删除这条待办？',
    body: '将删除「' + n.title + '」（共 1 条）。',
    detail: '删除后关联的到期提醒也会一并取消，不可恢复。',
    confirmText: '确定删除'
  });
  if (!ok) return;
  n.deletedAt = new Date().toISOString();
  await db.saveData();
  db.notify('已删除待办');
}

// ---------------- 3. 北化在线（作业 DDL + 平台直达） ----------------
const pendingOnlineTasks = computed(() => db.campusHub.onlineTasks.filter((t) => !t.done));
const sortedOnlineTasks = computed(() =>
  db.campusHub.onlineTasks.slice().sort((a, b) => Number(a.done) - Number(b.done) || a.deadline.localeCompare(b.deadline))
);

function onlineKindText(k: BuctOnlineTask['kind']): string {
  if (k === 'quiz') return '测验';
  if (k === 'notice') return '讨论';
  return '作业';
}

function openOnlineAdd(): void {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10) + ' 23:59';
  onlineForm.value = {
    courseName: dayCourses.value[0]?.name || '',
    title: '',
    deadline: tomorrow,
    kind: 'homework',
    syncNote: true
  };
  showOnlineModal.value = true;
}

async function submitOnlineTask(): Promise<void> {
  const title = onlineForm.value.title.trim();
  if (!title) { db.notify('请填写作业或测验标题'); return; }
  const created = db.addOnlineTask({
    courseName: onlineForm.value.courseName,
    title,
    deadline: onlineForm.value.deadline,
    kind: onlineForm.value.kind,
    url: BUCT_PORTAL_LINKS.buctOnlineCourse
  });
  if (onlineForm.value.syncNote) {
    db.addNote({
      title: '[北化在线] ' + created.courseName + '：' + created.title,
      content: '截止时间：' + created.deadline,
      remindAt: /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(created.deadline) ? created.deadline : ''
    });
  }
  await db.saveData();
  showOnlineModal.value = false;
  db.notify('已记录北化在线待办');
}

async function toggleOnline(t: BuctOnlineTask): Promise<void> {
  db.toggleOnlineTask(t.id);
  await db.saveData();
}

async function deleteOnline(t: BuctOnlineTask): Promise<void> {
  const ok = await db.confirm({
    title: '删除北化在线任务？',
    body: '将移除「' + t.courseName + ' · ' + t.title + '」（1 条），不可恢复。',
    confirmText: '确定删除'
  });
  if (!ok) return;
  db.removeOnlineTask(t.id);
  await db.saveData();
}

// ---------------- 4. 第二课堂 600 分汇总 ----------------
const erkeBlocks = computed(() =>
  SECOND_CLASS_BLOCKS.map((b) => {
    const raw = db.blockScore(b.key);
    const capped = Math.min(raw, b.fullScore);
    const pct = Math.min(100, Math.round((capped / b.fullScore) * 100));
    return { key: b.key, name: b.name, capped, raw, full: b.fullScore, pct };
  })
);

const erkeCappedTotal = computed(() => erkeBlocks.value.reduce((s, b) => s + b.capped, 0));
const erkePct = computed(() => Math.min(100, Math.round((erkeCappedTotal.value / TOTAL_FULL_SCORE) * 100)));
const volunteerHours = computed(() => {
  const fromLedger = db.hourTotal('volunteer');
  const fromRecords = Math.round(db.records.filter((r) => !r.deletedAt).reduce((a, r) => a + (r.hours || 0), 0) * 10) / 10;
  return Math.round((fromLedger + fromRecords) * 10) / 10;
});
const laborHours = computed(() => db.hourTotal('labor'));

// ---------------- 5. 北化校园卡（ecard Web 直连 + 记账校准 + mcard 企微说明） ----------------
const cardState = computed(() => db.campusHub.card);
const cardLow = computed(() => cardState.value.balance < 25);
const todayExpense = computed(() => {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const sum = cardState.value.bills
    .filter((b) => b.kind === 'expense' && b.createdAt.startsWith(todayPrefix))
    .reduce((acc, b) => acc + b.amount, 0);
  return sum.toFixed(2);
});
const cardSourceLabel = computed(() => {
  if (cardState.value.syncSource === 'ecard') return 'ecard 实时同步';
  if (cardState.value.syncSource === 'demo') return '演示账本';
  return '本机校准';
});

function buildQrDataUrl(text: string): string {
  const qr = QRCode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createDataURL(4, 2);
}
const ecardQrUrl = computed(() => buildQrDataUrl(BUCT_PORTAL_LINKS.ecardWeb));

function openCardModal(initialMode: 'ecard' | 'expense' | 'recharge' | 'calibrate' = 'ecard'): void {
  const defaultStu = db.campusHub.card.cardNo && db.campusHub.card.cardNo !== '未绑定卡号'
    ? db.campusHub.card.cardNo
    : '';
  ecardHint.value = '';
  cardForm.value = {
    mode: initialMode,
    studentId: defaultStu,
    password: '',
    syncBills: true,
    title: initialMode === 'recharge' ? '一卡通充值' : '',
    place: initialMode === 'recharge' ? '企业微信一卡通' : '北区食堂',
    amount: '',
    cardNo: defaultStu
  };
  showCardModal.value = true;
}

async function submitCardAction(): Promise<void> {
  if (cardForm.value.mode === 'ecard') {
    const stu = cardForm.value.studentId.trim();
    const pwd = cardForm.value.password;
    if (!stu || !pwd) {
      ecardHint.value = '请输入学号与校园卡 6 位查询密码（初始通常为身份证后 6 位）';
      return;
    }
    ecardBusy.value = true;
    ecardHint.value = '';
    try {
      const res = await requestBuctEcardSync(stu, pwd);
      cardForm.value.password = '';
      if (!res.ok || typeof res.balance !== 'number') {
        ecardHint.value = res.error || '同步失败，可直接点击下方「网页大厅 ecard.buct」查询';
        return;
      }
      let nextBills = res.bills;
      if (cardForm.value.syncBills && cardState.value.bills.length > 0 && Array.isArray(res.bills) && res.bills.length > 0) {
        const replaceOk = await db.confirm({
          title: '用一卡通官网流水替换现有账单？',
          body: '已拉取到当前余额 ¥' + res.balance.toFixed(2) + ' 及 ' + res.bills.length + ' 条官网近期流水；确定后将替换当前 ' + cardState.value.bills.length + ' 条本机流水。',
          detail: '若取消，仅更新实时余额，保留现有手工账单。',
          confirmText: '替换流水',
          cancelText: '仅更新余额',
          danger: false
        });
        if (!replaceOk) nextBills = undefined;
      }
      db.applyEcardSync({
        cardNo: res.cardNo || stu,
        balance: res.balance,
        status: res.status,
        bills: cardForm.value.syncBills ? nextBills : undefined
      });
      await db.saveData();
      showCardModal.value = false;
      db.notify(res.note || ('北化一卡通已同步 · 当前余额 ¥' + res.balance.toFixed(2)));
    } finally {
      ecardBusy.value = false;
    }
    return;
  }

  if (cardForm.value.mode === 'calibrate') {
    const bal = Number(cardForm.value.amount);
    if (!Number.isFinite(bal) || bal < 0) { db.notify('请输入有效的校园卡余额'); return; }
    db.setCardBalance(bal, cardForm.value.cardNo);
    await db.saveData();
    showCardModal.value = false;
    db.notify('校园卡余额已更新');
    return;
  }

  const amt = Number(cardForm.value.amount);
  if (!Number.isFinite(amt) || amt <= 0) { db.notify('请输入大于 0 的金额'); return; }
  db.addCardBill({
    kind: cardForm.value.mode,
    title: cardForm.value.title || (cardForm.value.mode === 'recharge' ? '一卡通充值' : '食堂就餐'),
    place: cardForm.value.place,
    amount: amt
  });
  await db.saveData();
  showCardModal.value = false;
  db.notify(cardForm.value.mode === 'recharge' ? '已记录充值并更新余额' : '已记录消费并扣减余额');
}

async function deleteBill(b: CampusCardBill): Promise<void> {
  const ok = await db.confirm({
    title: '删除这条校园卡流水？',
    body: '删除「' + b.title + '（¥' + b.amount.toFixed(2) + '）」后，卡片余额将自动回滚，不可恢复。',
    confirmText: '确定删除'
  });
  if (!ok) return;
  db.removeCardBill(b.id);
  await db.saveData();
}

// ---------------- 6. 校园跑（闪动校园 / 红蜻蜓 / 自由跑 & 体测健康云） ----------------
const runState = computed(() => db.campusHub.run);
const activeRunPlatform = computed<CampusRunPlatform>(() => runState.value.platform || 'shandong');
const activePlatformMeta = computed(() => CAMPUS_RUN_PLATFORMS[activeRunPlatform.value]);
const validRunCount = computed(() => (runState.value.baseCount || 0) + runState.value.logs.filter((x) => x.valid).length);
const totalRunKm = computed(() => {
  const logsKm = runState.value.logs.reduce((a, x) => a + x.distanceKm, 0);
  return Math.round(((runState.value.baseKm || 0) + logsKm) * 10) / 10;
});
const runCountPct = computed(() => Math.min(100, Math.round((validRunCount.value / Math.max(1, runState.value.targetCount)) * 100)));
const runKmPct = computed(() => Math.min(100, Math.round((totalRunKm.value / Math.max(1, runState.value.targetKm)) * 100)));

function paceOf(log: CampusRunLog): string {
  if (!log.distanceKm || log.distanceKm <= 0) return '--';
  const pace = log.durationMin / log.distanceKm;
  const mins = Math.floor(pace);
  const secs = Math.round((pace - mins) * 60);
  return mins + '\'' + String(secs).padStart(2, '0') + '"';
}

function runSourceText(log: CampusRunLog): string {
  if (log.source === 'hongqingting') return '红蜻蜓';
  if (log.source === 'free') return '自由跑';
  return '闪动校园';
}

async function switchRunPlatform(p: CampusRunPlatform): Promise<void> {
  db.setRunPlatform(p);
  await db.saveData();
}

function openRunModal(tab: 'manual' | 'ocr' | 'paste' | 'calibrate' = 'manual'): void {
  runModalTab.value = tab;
  runCountInput.value = 1;
  runShowDetail.value = false;
  runOcrError.value = '';
  runOcrPreview.value = '';
  runOcrParsed.value = null;
  runShareText.value = '';
  runForm.value = {
    distanceKm: '2.0',
    durationMin: '12',
    campus: '昌平北区田径场',
    note: '',
    source: activeRunPlatform.value
  };
  runCalibrateForm.value = {
    baseCount: String(runState.value.baseCount || 0),
    baseKm: String(runState.value.baseKm || 0),
    targetCount: String(runState.value.targetCount || 40),
    targetKm: String(runState.value.targetKm || 80)
  };
  showRunModal.value = true;
}

async function onRunScreenshotChange(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  runOcrError.value = '';
  runOcrParsed.value = null;

  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) {
      runOcrError.value = '读取截图失败，请重试';
      return;
    }
    runOcrPreview.value = dataUrl;
    runOcrBusy.value = true;
    try {
      const res = await requestCampusRunOcr(dataUrl, activeRunPlatform.value);
      if (!res.ok) {
        runOcrError.value = res.message || '截图识别失败';
        return;
      }
      if (!res.parsed) {
        runOcrError.value = '未从截图中识别到次数或有效里程，请上传闪动校园「北京化工大学阳光跑」进度页截图';
        return;
      }
      runOcrParsed.value = res.parsed;
    } finally {
      runOcrBusy.value = false;
    }
  };
  reader.onerror = () => {
    runOcrError.value = '读取图片文件失败';
  };
  reader.readAsDataURL(file);
}

async function submitRunAction(): Promise<void> {
  if (runModalTab.value === 'ocr') {
    if (!runOcrParsed.value) {
      db.notify('请先上传闪动校园或红蜻蜓截图并等待识图完成');
      return;
    }
    db.applyRunOcrSync(runOcrParsed.value);
    await db.saveData();
    showRunModal.value = false;
    db.notify('已根据截图同步校园跑进度');
    return;
  }

  if (runModalTab.value === 'paste') {
    const parsed = parseCampusRunShareText(runShareText.value, activeRunPlatform.value);
    if (!parsed) {
      db.notify('未识别到公里数，请粘贴包含距离（如 3.2 km / 3.2 公里）的结算文案');
      return;
    }
    const entry = db.addRunLog({
      distanceKm: parsed.distanceKm,
      durationMin: parsed.durationMin,
      date: parsed.date,
      source: parsed.source,
      campus: runForm.value.campus,
      note: parsed.note
    });
    await db.saveData();
    showRunModal.value = false;
    db.notify('已从「' + runSourceText(entry) + '」导入 ' + entry.distanceKm + ' km');
    return;
  }

  if (runModalTab.value === 'calibrate') {
    const bc = Number(runCalibrateForm.value.baseCount);
    const bk = Number(runCalibrateForm.value.baseKm);
    const tc = Number(runCalibrateForm.value.targetCount);
    const tk = Number(runCalibrateForm.value.targetKm);
    if (!Number.isFinite(bc) || bc < 0 || !Number.isFinite(bk) || bk < 0) {
      db.notify('请输入正确的 App 累计次数与公里数');
      return;
    }
    db.calibrateRunProgress(bc, bk, tc, tk);
    await db.saveData();
    showRunModal.value = false;
    db.notify('已对齐「' + activePlatformMeta.value.label + '」累计基线');
    return;
  }

  if (!runShowDetail.value) {
    const cnt = Math.max(1, Math.round(Number(runCountInput.value) || 0));
    if (!Number.isFinite(cnt) || cnt < 1) { db.notify('请填写至少 1 次打卡'); return; }
    db.addQuickRunCount(cnt, runForm.value.source);
    await db.saveData();
    showRunModal.value = false;
    db.notify('校园跑已打卡 +' + cnt + ' 次');
    return;
  }

  const km = Number(runForm.value.distanceKm);
  const mins = Number(runForm.value.durationMin);
  if (!Number.isFinite(km) || km <= 0) { db.notify('请填写有效跑步里程（公里）'); return; }
  if (!Number.isFinite(mins) || mins <= 0) { db.notify('请填写跑步用时（分钟）'); return; }
  const entry = db.addRunLog({
    distanceKm: km,
    durationMin: mins,
    campus: runForm.value.campus,
    note: runForm.value.note,
    source: runForm.value.source
  });
  await db.saveData();
  showRunModal.value = false;
  runForm.value.note = '';
  db.notify(entry.valid ? '校园跑打卡成功（计有效 1 次）' : '已记录跑步（未满 2.0 km 或配速超限不计有效次）');
}

async function deleteRunLogItem(log: CampusRunLog): Promise<void> {
  const ok = await db.confirm({
    title: '删除这条校园跑记录？',
    body: '将移除 ' + log.date + ' 的 ' + log.distanceKm + ' km 跑步记录（1 条），不可恢复。',
    confirmText: '确定删除'
  });
  if (!ok) return;
  db.removeRunLog(log.id);
  await db.saveData();
}

// ---------------- 7. 外部北化系统直达与 AI 一屏简报 ----------------
async function openExternal(url: string, title: string): Promise<void> {
  if (!isNativeWebView()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    db.notify('已在新标签页打开「' + title + '」');
    return;
  }
  await JwWebView.open({ url, title, allowExternal: true });
}

const localBriefing = computed(() => {
  const parts: string[] = [];
  if (todayCoursesCount.value > 0) {
    const nextTxt = nextCourseInfo.value ? '（' + nextCourseInfo.value.label + '：' + nextCourseInfo.value.course.name + '）' : '';
    parts.push('今日 ' + todayCoursesCount.value + ' 节课' + nextTxt);
  } else {
    parts.push('今日无排课');
  }
  const ddlCount = openNotes.value.length + pendingOnlineTasks.value.length;
  parts.push(ddlCount > 0 ? '待办与北化在线共 ' + ddlCount + ' 项待完成' : '暂无紧迫待办');
  parts.push('校园卡 ¥' + cardState.value.balance.toFixed(2) + (cardLow.value ? '（建议充值）' : ''));
  parts.push(activePlatformMeta.value.label + ' ' + validRunCount.value + '/' + runState.value.targetCount + ' 次');
  return parts.join(' · ');
});

function answerLocalQuick(q: string): string | null {
  const s = q.trim();
  if (/校园卡|余额|一卡通|饭卡|mcard|ecard/.test(s)) {
    return '当前校园卡余额 ¥' + cardState.value.balance.toFixed(2)
      + '（' + cardSourceLabel.value + '），今日已消费 ¥' + todayExpense.value
      + '。如需刷新真实余额，可直接用网页一卡通直连或打开 ecard.buct.edu.cn。';
  }
  if (/校园跑|跑步|闪动|红蜻蜓|奔跑|体测/.test(s)) {
    const remain = Math.max(0, runState.value.targetCount - validRunCount.value);
    return '当前关注平台：' + activePlatformMeta.value.label + '，已完成有效打卡 ' + validRunCount.value + '/' + runState.value.targetCount
      + ' 次，累计 ' + totalRunKm.value + ' km。' + (remain ? '距离拿满二课体育 30 分还差 ' + remain + ' 次有效打卡。' : '已达成学期目标！');
  }
  if (/北化在线|作业|测验|网课/.test(s)) {
    if (!pendingOnlineTasks.value.length) return '北化在线目前没有未完成的作业或测验。';
    return '北化在线还有 ' + pendingOnlineTasks.value.length + ' 项待完成：'
      + pendingOnlineTasks.value.map((t) => t.courseName + '《' + t.title + '》（截止 ' + t.deadline + '）').join('；');
  }
  if (/二课|第二课堂|学分|板块/.test(s)) {
    return '第二课堂当前有效累计 ' + erkeCappedTotal.value + ' / ' + TOTAL_FULL_SCORE + ' 分（'
      + erkeBlocks.value.map((b) => b.name + ' ' + b.capped + '/' + b.full).join('、')
      + '），志愿时长 ' + volunteerHours.value + ' h，劳育时长 ' + laborHours.value + ' h。';
  }
  if (/今天.*课|几节课|下一节/.test(s)) {
    const todayList = db.courses
      .filter((c) => c.timetableId === activeTtId.value && c.day === todayDay.value && c.weeks.includes(db.currentWeek))
      .sort((a, b) => a.startPeriod - b.startPeriod);
    if (!todayList.length) return '今天（第 ' + db.currentWeek + ' 周 ' + DAY_NAMES[todayDay.value - 1] + '）没有排课，适合自习或操场打卡！';
    return '今天共有 ' + todayCoursesCount.value + ' 门课：'
      + todayList.map((c) => c.name + '（第' + c.startPeriod + '-' + c.endPeriod + '节 ' + (c.room || '') + '）').join('、');
  }
  return null;
}

async function askOneScreenAi(presetPrompt?: string): Promise<void> {
  if (aiBusy.value) return;
  const q = (presetPrompt ?? aiQuestion.value).trim();
  if (!q) {
    db.notify('输入想问的问题，或点「AI 今日规划」');
    return;
  }
  if (!presetPrompt) aiQuestion.value = '';

  const localHit = presetPrompt ? null : answerLocalQuick(q);
  if (localHit) {
    aiSource.value = 'local';
    aiReply.value = localHit;
    return;
  }

  aiBusy.value = true;
  try {
    // 严格遵守隐私红线：在线请求不上传个人姓名/学号/教师，仅发送脱敏后的统计数字供 AI 给出时间管理建议
    const promptText = presetPrompt
      ? ('我是北京化工大学本科生，今天有 ' + todayCoursesCount.value + ' 节课，未完成待办 ' + openNotes.value.length
        + ' 项，北化在线待交作业 ' + pendingOnlineTasks.value.length + ' 项，校园跑（' + activePlatformMeta.value.label + '）进度 ' + validRunCount.value + '/' + runState.value.targetCount
        + ' 次，第二课堂累计 ' + erkeCappedTotal.value + '/600 分。请用 3 条简洁要点给我一份今日校园学习与运动建议。')
      : q;
    const provider = new HttpAIProvider();
    const res = await guard('一屏 AI 规划', provider.plan({
      messages: [{ role: 'user', content: promptText }],
      tools: []
    }), 9000, null);
    if (res && res.type === 'message' && res.content) {
      aiSource.value = 'online';
      aiReply.value = res.content;
    } else {
      aiSource.value = 'local';
      aiReply.value = '【本机智能简报】' + localBriefing.value + '。建议优先完成最近截止的北化在线任务，傍晚安排一次 ≥ 2.0 km 校园跑。';
    }
  } catch {
    aiSource.value = 'local';
    aiReply.value = '【本机智能简报】' + localBriefing.value + '。建议先推进临期作业，再抽 15 分钟完成一次校园跑打卡。';
  } finally {
    aiBusy.value = false;
  }
}

function flipTheme(ev: MouseEvent): void {
  const curDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const next = curDark ? 'light' : 'dark';
  db.settings.theme = next;
  void animateThemeChange(next, { x: ev.clientX, y: ev.clientY });
  void db.saveData();
}
</script>

<template>
  <div class="scroll osh-wrap">
    <!-- 顶部 Apple Editorial 标题区 -->
    <header class="osh-header">
      <div class="osh-header-main">
        <div class="osh-eyebrow">
          <span class="osh-live-dot" aria-hidden="true"></span>
          <span>北京化工大学 · 第 {{ db.currentWeek }} 周 · {{ DAY_NAMES[todayDay - 1] }}</span>
          <span class="osh-eyebrow-sep" aria-hidden="true">·</span>
          <span class="osh-hide-sm">{{ db.activeTimetable?.semesterLabel || '2026-2027学年' }}</span>
        </div>
        <h2 class="osh-title">北化一屏通</h2>
      </div>
      <div class="osh-header-actions">
        <button type="button" class="osh-pill-btn primary" @click="showImport = true">
          <AppleIcon name="document" :size="15" />
          <span>导入课表</span>
        </button>
        <button type="button" class="osh-icon-btn" :title="isDarkTheme ? '切换浅色外观' : '切换深色外观'" @click="flipTheme($event)">
          <AppleIcon :name="isDarkTheme ? 'sun' : 'moon'" :size="17" />
        </button>
      </div>
    </header>

    <!-- 统一白面板四格状态条（Unified Surface + Hairlines + tabular-nums） -->
    <section class="osh-panel osh-metrics" aria-label="校园今日核心指标">
      <button type="button" class="osh-metric-cell" @click="db.activeSheet = 'sheet1'">
        <span class="osh-metric-k">今日课程</span>
        <strong class="osh-metric-v">{{ todayCoursesCount }}<span> 节</span></strong>
        <span class="osh-metric-sub">{{ nextCourseInfo ? nextCourseInfo.course.name : '今日无后续课程' }}</span>
      </button>
      <button type="button" class="osh-metric-cell" @click="db.activeSheet = 'sheet2'">
        <span class="osh-metric-k">待办与作业</span>
        <strong class="osh-metric-v">{{ openNotes.length + pendingOnlineTasks.length }}<span> 项</span></strong>
        <span class="osh-metric-sub">北化在线 {{ pendingOnlineTasks.length }} · 记事 {{ openNotes.length }}</span>
      </button>
      <button type="button" class="osh-metric-cell" @click="openCardModal('ecard')">
        <span class="osh-metric-k">校园卡余额</span>
        <strong class="osh-metric-v" :class="{ warn: cardLow }">¥ {{ cardState.balance.toFixed(2) }}</strong>
        <span class="osh-metric-sub">{{ cardSourceLabel }} · 今日 ¥{{ todayExpense }}</span>
      </button>
      <button type="button" class="osh-metric-cell" @click="openRunModal('manual')">
        <span class="osh-metric-k">{{ activePlatformMeta.label }}</span>
        <strong class="osh-metric-v">{{ validRunCount }}<span>/{{ runState.targetCount }} 次</span></strong>
        <span class="osh-metric-sub">累计 {{ totalRunKm }} / {{ runState.targetKm }} km</span>
      </button>
    </section>

    <!-- 百小鸮一屏智能简报与 Spotlight 提问栏 -->
    <section class="osh-panel osh-ai-panel">
      <div class="osh-ai-top">
        <span class="osh-ai-badge"><img src="/brand/owl-hello.png" alt="百小鸮" class="osh-owl-badge" /> 小鸮简报</span>
        <p class="osh-ai-summary">{{ localBriefing }}</p>
        <button type="button" class="osh-pill-btn subtle" :disabled="aiBusy" @click="askOneScreenAi('generate')">
          {{ aiBusy ? '思考中…' : 'AI 今日规划' }}
        </button>
      </div>
      <form class="osh-ai-form" @submit.prevent="askOneScreenAi()">
        <input
          v-model="aiQuestion"
          class="osh-ai-input"
          placeholder="一屏快问百小鸮：校园卡余额 / 今天几节课 / 闪动校园还差几次 / 北化在线作业…"
        />
        <button type="submit" class="osh-pill-btn primary" :disabled="aiBusy">提问</button>
        <button type="button" class="osh-pill-btn ghost osh-hide-sm" @click="db.activeTab = 2">完整对话</button>
      </form>
      <div v-if="aiReply" class="osh-ai-reply">
        <div class="osh-ai-reply-head">
          <span class="osh-tag accent">{{ aiSource === 'online' ? '百小鸮在线大模型' : '小鸮本机速答' }}</span>
          <button type="button" class="osh-text-link" @click="aiReply = ''">收起</button>
        </div>
        <div class="osh-ai-reply-body">{{ aiReply }}</div>
      </div>
    </section>

    <!-- 12 栅格 Apple Bento 主区（非对称黄金比例 + 统一表面内缩细线） -->
    <div class="osh-bento">
      <!-- [7列] 课表速览 -->
      <section class="osh-panel osh-span-7">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="calendar" :size="17" /></span>
            <div>
              <h3>课表速览</h3>
              <p>共 {{ totalCourseCount }} 条排课 · 支持 PDF / 教务直连导入</p>
            </div>
          </div>
          <div class="osh-panel-actions">
            <button type="button" class="osh-mini-pill" @click="showImport = true">PDF / 直连</button>
            <button type="button" class="osh-mini-pill ghost" @click="db.activeSheet = 'sheet1'">完整周表</button>
          </div>
        </div>

        <div v-if="nextCourseInfo" class="osh-focus-row">
          <span class="osh-tag accent">{{ nextCourseInfo.label }}</span>
          <strong class="osh-focus-title">{{ nextCourseInfo.course.name }}</strong>
          <span class="osh-focus-sub">{{ nextCourseInfo.sub }}</span>
        </div>

        <div class="osh-seg" role="tablist" aria-label="按星期查看课程">
          <button
            v-for="(label, idx) in DAY_NAMES"
            :key="label"
            type="button"
            class="osh-seg-btn"
            :class="{ on: selectedDay === idx + 1, today: todayDay === idx + 1 }"
            @click="selectedDay = idx + 1"
          >
            {{ idx + 1 === todayDay ? '今' : label.slice(1) }}
          </button>
        </div>

        <div v-if="!totalCourseCount" class="osh-empty">
          <p>尚未导入本学期课表</p>
          <button type="button" class="osh-pill-btn subtle" @click="showImport = true">导入北化课表（PDF 秒解）</button>
        </div>
        <div v-else-if="!dayCourses.length" class="osh-empty">
          <p>{{ DAY_NAMES[selectedDay - 1] }}（第 {{ db.currentWeek }} 周）暂无排课</p>
        </div>
        <div v-else class="osh-list">
          <div v-for="c in dayCourses" :key="c.id" class="osh-list-row">
            <i class="osh-course-dot" :style="{ background: courseColor(c) }"></i>
            <span class="osh-course-time">{{ periodRangeText(c) }}</span>
            <div class="osh-list-main">
              <div class="osh-list-title">{{ c.name }}</div>
              <div class="osh-list-sub">{{ courseRoomTeacher(c) }}</div>
            </div>
          </div>
        </div>
      </section>

      <!-- [5列] 北化校园卡（ecard 免微信直连 + Web大厅 + mcard企微说明） -->
      <section class="osh-panel osh-span-5">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="creditCard" :size="17" /></span>
            <div>
              <h3>北化校园卡</h3>
              <p>卡号 {{ cardState.cardNo }} · {{ cardSourceLabel }}</p>
            </div>
          </div>
          <div class="osh-panel-actions">
            <button type="button" class="osh-mini-pill" @click="openCardModal('ecard')">
              <AppleIcon name="refresh" :size="12" />
              <span>直连同步</span>
            </button>
            <button type="button" class="osh-mini-pill ghost" @click="openCardModal('expense')">记账</button>
          </div>
        </div>

        <div class="osh-wallet-row" :class="{ warn: cardLow }">
          <div>
            <span class="osh-wallet-label">一卡通余额 {{ cardLow ? '· 余额偏低' : '' }}</span>
            <div class="osh-wallet-num">¥ {{ cardState.balance.toFixed(2) }}</div>
            <span class="osh-wallet-meta">今日已消费 ¥ {{ todayExpense }} · 更新于 {{ cardState.updatedAt.slice(5, 16) }}</span>
          </div>
          <div class="osh-wallet-side">
            <button type="button" class="osh-mini-pill" @click="openExternal(BUCT_PORTAL_LINKS.ecardWeb, '北化一卡通 Web 查询大厅')">
              网页大厅 ecard
            </button>
            <button type="button" class="osh-mini-pill ghost" @click="showWeComGuideModal = true">
              <AppleIcon name="qrcode" :size="12" />
              <span>mcard 说明</span>
            </button>
          </div>
        </div>

        <div v-if="!cardState.bills.length" class="osh-empty">
          <p>暂无消费流水，可点「直连同步」免微信拉取 ecard 账单</p>
        </div>
        <div v-else class="osh-list">
          <div v-for="b in cardState.bills.slice(0, 3)" :key="b.id" class="osh-list-row">
            <div class="osh-list-main">
              <div class="osh-list-title">{{ b.title }}</div>
              <div class="osh-list-sub">{{ b.place }} · {{ b.createdAt.slice(5, 16) }}</div>
            </div>
            <span class="osh-amount" :class="{ plus: b.kind === 'recharge' }">
              {{ b.kind === 'recharge' ? '+' : '-' }}¥{{ b.amount.toFixed(2) }}
            </span>
            <button type="button" class="osh-del-x" aria-label="删除账单" @click="deleteBill(b)">×</button>
          </div>
        </div>
      </section>

      <!-- [4列] 北化在线 -->
      <section class="osh-panel osh-span-4">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="book" :size="17" /></span>
            <div>
              <h3>北化在线</h3>
              <p>待交 {{ pendingOnlineTasks.length }} 项 · 课程与测验 DDL</p>
            </div>
          </div>
          <button type="button" class="osh-mini-pill" @click="openOnlineAdd">+ 记作业</button>
        </div>

        <div class="osh-link-pair">
          <button type="button" class="osh-link-chip" @click="openExternal(BUCT_PORTAL_LINKS.buctOnlineCourse, '北化在线课程平台')">
            <AppleIcon name="book" :size="14" />
            <span>course.buct</span>
          </button>
          <button type="button" class="osh-link-chip" @click="openExternal(BUCT_PORTAL_LINKS.buctOnlineStudy, '北化在线教学平台')">
            <AppleIcon name="link" :size="14" />
            <span>online.buct</span>
          </button>
        </div>

        <div v-if="!sortedOnlineTasks.length" class="osh-empty">
          <p>暂无北化在线作业或测验记录</p>
        </div>
        <div v-else class="osh-list">
          <div v-for="t in sortedOnlineTasks.slice(0, 4)" :key="t.id" class="osh-list-row clickable" :class="{ done: t.done }">
            <button type="button" class="osh-check" :aria-pressed="t.done" @click="toggleOnline(t)">
              {{ t.done ? '✓' : '' }}
            </button>
            <div class="osh-list-main" @click="openExternal(t.url, '北化在线')">
              <div class="osh-list-title">
                <span class="osh-tag">{{ onlineKindText(t.kind) }}</span>
                <span>{{ t.courseName }} · {{ t.title }}</span>
              </div>
              <div class="osh-list-sub">截止 {{ t.deadline }}</div>
            </div>
            <button type="button" class="osh-del-x" aria-label="删除任务" @click="deleteOnline(t)">×</button>
          </div>
        </div>
      </section>

      <!-- [4列] 待办与考试提醒 -->
      <section class="osh-panel osh-span-4">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="bell" :size="17" /></span>
            <div>
              <h3>待办与考试提醒</h3>
              <p>未办 {{ openNotes.length }} 条 · 一屏秒记</p>
            </div>
          </div>
          <div class="osh-panel-actions">
            <button type="button" class="osh-mini-pill ghost" @click="showExam = true">查考试</button>
            <button type="button" class="osh-mini-pill ghost" @click="db.activeSheet = 'sheet2'">全部</button>
          </div>
        </div>

        <form class="osh-quick-add" @submit.prevent="addQuickTodo">
          <input v-model="quickTodoTitle" placeholder="快速记一笔待办（如：周五交实验报告）…" />
          <button type="submit" class="osh-mini-pill">添加</button>
        </form>

        <div v-if="!openNotes.length" class="osh-empty">
          <p>待办清单已全部完成</p>
        </div>
        <div v-else class="osh-list">
          <div v-for="n in openNotes.slice(0, 4)" :key="n.id" class="osh-list-row clickable">
            <button type="button" class="osh-check" :aria-pressed="n.done" @click="toggleTodoDone(n)"></button>
            <div class="osh-list-main" @click="db.activeSheet = 'sheet2'">
              <div class="osh-list-title">{{ n.title }}</div>
              <div class="osh-list-sub">{{ n.remindAt ? '提醒 ' + n.remindAt.slice(5, 16) : (n.content || '未设提醒') }}</div>
            </div>
            <button type="button" class="osh-del-x" aria-label="删除待办" @click="removeTodoItem(n)">×</button>
          </div>
        </div>
      </section>

      <!-- [4列] 校园跑 · 闪动校园 / 红蜻蜓 / 奔跑在北化 -->
      <section class="osh-panel osh-span-4">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="heartPulse" :size="17" /></span>
            <div>
              <h3>校园跑 · 奔跑在北化</h3>
              <p>{{ activePlatformMeta.label }} · 满额记二课体育 30 分</p>
            </div>
          </div>
          <div class="osh-panel-actions">
            <button type="button" class="osh-mini-pill" @click="openRunModal('manual')">打卡 / 识图</button>
            <button type="button" class="osh-mini-pill ghost" @click="openExternal(BUCT_PORTAL_LINKS.healthCloud, '北化健康云体测系统')">健康云</button>
          </div>
        </div>

        <!-- 闪动校园 / 红蜻蜓 / 自由跑平台切换 -->
        <div class="osh-seg osh-seg-3" role="tablist" aria-label="选择校园跑平台">
          <button
            v-for="pKey in (['shandong', 'hongqingting', 'free'] as const)"
            :key="pKey"
            type="button"
            class="osh-seg-btn"
            :class="{ on: activeRunPlatform === pKey }"
            @click="switchRunPlatform(pKey)"
          >
            {{ CAMPUS_RUN_PLATFORMS[pKey].label }}
          </button>
        </div>

        <div class="osh-run-stats">
          <div class="osh-run-stat">
            <div class="osh-run-top">
              <span>有效打卡</span>
              <strong>{{ validRunCount }} / {{ runState.targetCount }} 次</strong>
            </div>
            <div class="osh-track"><i :style="{ width: runCountPct + '%' }"></i></div>
          </div>
          <div class="osh-run-stat">
            <div class="osh-run-top">
              <span>累计里程</span>
              <strong>{{ totalRunKm }} / {{ runState.targetKm }} km</strong>
            </div>
            <div class="osh-track"><i :style="{ width: runKmPct + '%' }"></i></div>
          </div>
        </div>

        <div v-if="!runState.logs.length" class="osh-empty">
          <p>点「同步 / 打卡」粘贴闪动校园或红蜻蜓结算文本，或校准累计进度</p>
        </div>
        <div v-else class="osh-list">
          <div v-for="log in runState.logs.slice(0, 3)" :key="log.id" class="osh-list-row">
            <div class="osh-list-main">
              <div class="osh-list-title">
                <span class="osh-tag">{{ runSourceText(log) }}</span>
                <span>{{ log.distanceKm }} km · {{ log.durationMin }} 分钟（{{ paceOf(log) }}）</span>
              </div>
              <div class="osh-list-sub">{{ log.date }} · {{ log.campus }}</div>
            </div>
            <span class="osh-tag" :class="log.valid ? 'ok' : 'warn'">{{ log.valid ? '有效' : '待达标' }}</span>
            <button type="button" class="osh-del-x" aria-label="删除打卡" @click="deleteRunLogItem(log)">×</button>
          </div>
        </div>
      </section>

      <!-- [7列] 第二课堂自评账本 -->
      <section class="osh-panel osh-span-7">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="award" :size="17" /></span>
            <div>
              <h3>第二课堂自评账本</h3>
              <p>有效总分 {{ erkeCappedTotal }} / {{ TOTAL_FULL_SCORE }} 分（达成 {{ erkePct }}%）</p>
            </div>
          </div>
          <div class="osh-panel-actions">
            <span class="osh-tag accent">志愿 {{ volunteerHours }} h</span>
            <span class="osh-tag">劳育 {{ laborHours }} h</span>
            <button type="button" class="osh-mini-pill ghost" @click="db.activeTab = 1">填报 / 导出</button>
          </div>
        </div>

        <div class="osh-track osh-track-lg"><i :style="{ width: erkePct + '%' }"></i></div>

        <div class="osh-erke-strip">
          <button v-for="b in erkeBlocks" :key="b.key" type="button" class="osh-erke-item" @click="db.activeTab = 1">
            <span class="osh-erke-k">{{ b.name }}</span>
            <strong class="osh-erke-v">{{ b.capped }}<span>/{{ b.full }}</span></strong>
            <div class="osh-track"><i :style="{ width: b.pct + '%' }"></i></div>
          </button>
        </div>
      </section>

      <!-- [5列] 高频系统直达坞 -->
      <section class="osh-panel osh-span-5">
        <div class="osh-panel-head">
          <div class="osh-panel-title">
            <span class="osh-panel-ic"><AppleIcon name="compass" :size="17" /></span>
            <div>
              <h3>北化高频系统</h3>
              <p>教务 · 成绩 · 考试 · 校园网一键直开</p>
            </div>
          </div>
          <button type="button" class="osh-text-link" @click="db.activeTab = 3">全部入口 →</button>
        </div>

        <div class="osh-dock-grid">
          <button type="button" class="osh-dock-cell" @click="openExternal(BUCT_PORTAL_LINKS.jwglxt, '北化教务系统')">
            <AppleIcon name="school" :size="19" />
            <span>教务系统</span>
          </button>
          <button type="button" class="osh-dock-cell" @click="showGrade = true">
            <AppleIcon name="chart" :size="19" />
            <span>成绩查询</span>
          </button>
          <button type="button" class="osh-dock-cell" @click="showExam = true">
            <AppleIcon name="document" :size="19" />
            <span>考试识别</span>
          </button>
          <button type="button" class="osh-dock-cell" @click="showTools = true">
            <AppleIcon name="compass" :size="19" />
            <span>空教室/体测</span>
          </button>
          <button type="button" class="osh-dock-cell" @click="openExternal(BUCT_PORTAL_LINKS.library, '北化图书馆')">
            <AppleIcon name="book" :size="19" />
            <span>图书馆</span>
          </button>
          <button type="button" class="osh-dock-cell" @click="openExternal(BUCT_PORTAL_LINKS.campusNet, '北化校园网自助')">
            <AppleIcon name="key" :size="19" />
            <span>校园网认证</span>
          </button>
        </div>
      </section>
    </div>

    <!-- 弹窗：百小鸮多通道导入课表 -->
    <ImportPanel v-if="showImport" @close="showImport = false" />
    <!-- 弹窗：考试识别 -->
    <ExamPanel v-if="showExam" url="https://jwglxt.buct.edu.cn/jwglxt/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105&layout=default" @close="showExam = false" />
    <!-- 弹窗：成绩查询 -->
    <GradePanel v-if="showGrade" url="https://jwglxt.buct.edu.cn/jwglxt/cjcx/cxXscjIndex.html?gnmkdm=N305005&layout=default" @close="showGrade = false" />
    <!-- 弹窗：北化校园工具（地图/MOTION场馆/体测评分/空闲教室/选课） -->
    <CampusToolsView v-if="showTools" @close="showTools = false" />

    <!-- 弹窗：北化校园卡 ecard.buct.edu.cn 免微信直连 / 记账 / 校准 -->
    <div v-if="showCardModal" class="mask osh-modal-mask" @click.self="showCardModal = false">
      <div class="sheet osh-modal" role="dialog" aria-modal="true" aria-label="北化校园卡管理">
        <div class="osh-modal-head">
          <div>
            <b>北化校园卡 · 一卡通服务</b>
            <div class="osh-modal-sub">免微信直连 ecard.buct.edu.cn 或本机记账校准</div>
          </div>
          <button type="button" class="osh-mini-pill ghost" @click="showCardModal = false">关闭</button>
        </div>
        <div class="osh-modal-body">
          <div class="osh-seg osh-seg-4" style="margin-bottom: 14px">
            <button type="button" class="osh-seg-btn" :class="{ on: cardForm.mode === 'ecard' }" @click="cardForm.mode = 'ecard'">直连同步</button>
            <button type="button" class="osh-seg-btn" :class="{ on: cardForm.mode === 'expense' }" @click="cardForm.mode = 'expense'">记消费</button>
            <button type="button" class="osh-seg-btn" :class="{ on: cardForm.mode === 'recharge' }" @click="cardForm.mode = 'recharge'">记充值</button>
            <button type="button" class="osh-seg-btn" :class="{ on: cardForm.mode === 'calibrate' }" @click="cardForm.mode = 'calibrate'">校余额</button>
          </div>

          <template v-if="cardForm.mode === 'ecard'">
            <div class="osh-note-box">
              <strong>为什么选 ecard.buct.edu.cn？</strong>
              <p>企业微信版 <code>mcard.buct.edu.cn</code> 依赖企业微信注入 <code>openid</code>，普通浏览器打开会跳报错页；信息中心官方 Web 端 <code>ecard.buct.edu.cn</code> 无需微信即可拉取真实余额与消费明细（密码仅本机单次内存转发，不落盘、不回传姓名）。</p>
            </div>
            <div class="field"><label>学号 / 一卡通号</label><input v-model.trim="cardForm.studentId" placeholder="例如 2025040999" /></div>
            <div class="field"><label>一卡通查询密码（通常为 6 位数字）</label><input v-model="cardForm.password" type="password" placeholder="输入 ecard.buct.edu.cn 登录密码" /></div>
            <label class="osh-check-line">
              <input v-model="cardForm.syncBills" type="checkbox" />
              <span>同时拉取近 30 天官方消费 / 充值明细</span>
            </label>
            <div v-if="ecardHint" class="osh-inline-err">{{ ecardHint }}</div>
            <div class="osh-modal-tip-links">
              <button type="button" class="osh-text-link" @click="openExternal(BUCT_PORTAL_LINKS.ecardWeb, '北化一卡通 Web 查询平台')">
                直接打开 ecard.buct.edu.cn 登录查询 →
              </button>
            </div>
          </template>
          <template v-else-if="cardForm.mode === 'calibrate'">
            <div class="field"><label>学号 / 校园卡号</label><input v-model.trim="cardForm.cardNo" placeholder="例如 2025040999" /></div>
            <div class="field"><label>当前实际余额（元）</label><input v-model="cardForm.amount" type="number" step="0.01" placeholder="输入一卡通实际余额" /></div>
          </template>
          <template v-else>
            <div class="field"><label>项目说明</label><input v-model="cardForm.title" :placeholder="cardForm.mode === 'recharge' ? '例如：一卡通充值' : '例如：紫竹餐厅午餐'" /></div>
            <div class="field"><label>地点 / 渠道</label><input v-model="cardForm.place" placeholder="例如：北区食堂 / 物美超市" /></div>
            <div class="field"><label>金额（元）</label><input v-model="cardForm.amount" type="number" step="0.01" placeholder="0.00" /></div>
          </template>
        </div>
        <div class="osh-modal-foot">
          <button type="button" class="btn grow" :disabled="ecardBusy" @click="submitCardAction">
            {{ cardForm.mode === 'ecard' ? (ecardBusy ? '正在直连 ecard.buct.edu.cn…' : '立即同步真实余额与流水') : '保存更新' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 弹窗：mcard.buct.edu.cn 非微信打开报错说明与扫码引导 -->
    <div v-if="showWeComGuideModal" class="mask osh-modal-mask" @click.self="showWeComGuideModal = false">
      <div class="sheet osh-modal" role="dialog" aria-modal="true" aria-label="mcard 访问说明">
        <div class="osh-modal-head">
          <div>
            <b>为什么 mcard.buct.edu.cn 会显示“页面错误”？</b>
            <div class="osh-modal-sub">校园卡两套官方入口的技术差异说明</div>
          </div>
          <button type="button" class="osh-mini-pill ghost" @click="showWeComGuideModal = false">关闭</button>
        </div>
        <div class="osh-modal-body">
          <div class="osh-note-box">
            <strong>1. mcard.buct.edu.cn（企业微信专属入口）</strong>
            <p>该系统基于微哨 H5 与企业微信免登鉴权，每次打开都要求企业微信工作台在 URL / 会话里注入专属 <code>openid</code>。因此在电脑/手机浏览器里直接访问会被服务端 302 跳转至 <code>/errorPage</code>，属于学校鉴权设计，并非本页面故障。</p>
          </div>
          <div class="osh-note-box">
            <strong>2. 浏览器推荐路径：ecard.buct.edu.cn</strong>
            <p>这是北京化工大学网络与信息化中心官方「一卡通查询平台」网页版，无需微信即可查余额、流水、挂失。手机可扫码打开 Web 大厅，或直接用本页「直连同步」一屏拉取。</p>
          </div>
          <div class="osh-qr-box">
            <img :src="ecardQrUrl" alt="北化官方 Web 一卡通 ecard.buct.edu.cn 二维码" />
            <div class="osh-qr-cap">手机扫码打开 ecard.buct.edu.cn/index</div>
          </div>
        </div>
        <div class="osh-modal-foot">
          <button type="button" class="btn grow" @click="showWeComGuideModal = false; openCardModal('ecard')">去使用 Web 直连同步</button>
        </div>
      </div>
    </div>

    <!-- 弹窗：校园跑（闪动校园 / 红蜻蜓 / 手动打卡） -->
    <div v-if="showRunModal" class="mask osh-modal-mask" @click.self="showRunModal = false">
      <div class="sheet osh-modal" role="dialog" aria-modal="true" aria-label="校园跑同步与打卡">
        <div class="osh-modal-head">
          <div>
            <b>校园跑 · {{ activePlatformMeta.label }}</b>
            <div class="osh-modal-sub">支持结算文本粘贴解析、App 累计进度对齐与快捷打卡</div>
          </div>
          <button type="button" class="osh-mini-pill ghost" @click="showRunModal = false">关闭</button>
        </div>
        <div class="osh-modal-body">
          <div class="osh-seg osh-seg-4" style="margin-bottom: 12px">
            <button type="button" class="osh-seg-btn" :class="{ on: runModalTab === 'manual' }" @click="runModalTab = 'manual'">手动打卡</button>
            <button type="button" class="osh-seg-btn" :class="{ on: runModalTab === 'ocr' }" @click="runModalTab = 'ocr'">截图识图</button>
            <button type="button" class="osh-seg-btn" :class="{ on: runModalTab === 'paste' }" @click="runModalTab = 'paste'">文本导入</button>
            <button type="button" class="osh-seg-btn" :class="{ on: runModalTab === 'calibrate' }" @click="runModalTab = 'calibrate'">校准基线</button>
          </div>

          <template v-if="runModalTab === 'manual'">
            <div class="field">
              <label>本次打卡次数（一般只需点选次数即可）</label>
              <div class="osh-count-pills">
                <button
                  v-for="c in [1, 2, 3, 5]"
                  :key="c"
                  type="button"
                  class="osh-pill-btn"
                  :class="runCountInput === c ? 'primary' : 'subtle'"
                  @click="runCountInput = c"
                >
                  +{{ c }} 次
                </button>
              </div>
              <input v-model.number="runCountInput" type="number" min="1" max="40" step="1" placeholder="输入打卡次数，默认 1" />
            </div>
            <div class="field">
              <label>所属平台</label>
              <select v-model="runForm.source">
                <option value="shandong">闪动校园</option>
                <option value="hongqingting">红蜻蜓</option>
                <option value="free">自由跑</option>
              </select>
            </div>
            <div class="osh-inline-check">
              <button type="button" class="osh-text-link" @click="runShowDetail = !runShowDetail">
                {{ runShowDetail ? '收起里程/配速细节' : '补充单次里程与用时（可选）' }}
              </button>
            </div>
            <template v-if="runShowDetail">
              <div class="grid2" style="margin-top: 8px">
                <div class="field"><label>跑步里程（km，≥ 2.0 有效）</label><input v-model="runForm.distanceKm" type="number" step="0.1" /></div>
                <div class="field"><label>用时（分钟）</label><input v-model="runForm.durationMin" type="number" step="1" /></div>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>运动场地</label>
                  <select v-model="runForm.campus">
                    <option value="昌平北区田径场">昌平北区田径场</option>
                    <option value="东区操场">东区操场</option>
                    <option value="校园环路">校园环路</option>
                  </select>
                </div>
                <div class="field"><label>备注（可选）</label><input v-model="runForm.note" placeholder="例如：晚课后慢跑" /></div>
              </div>
            </template>
          </template>

          <template v-else-if="runModalTab === 'ocr'">
            <div class="osh-note-box">
              <strong>闪动校园 / 红蜻蜓截图识图同步</strong>
              <p>上传「北京化工大学阳光跑」进度页截图，本机离线识别已完成次数、目标次数、有效里程与最近跑步记录。</p>
            </div>
            <label class="osh-ocr-drop">
              <input type="file" accept="image/*" style="display: none" @change="onRunScreenshotChange" />
              <span>{{ runOcrBusy ? '正在离线识图解析…' : (runOcrPreview ? '重新上传跑步截图' : '选择 / 上传闪动校园或红蜻蜓截图') }}</span>
            </label>
            <div v-if="runOcrError" class="osh-note-box" style="margin-top: 10px">
              <p>{{ runOcrError }}</p>
            </div>
            <div v-if="runOcrParsed" class="osh-ocr-card">
              <div class="osh-ocr-row">
                <span>识别平台</span>
                <strong>{{ CAMPUS_RUN_PLATFORMS[runOcrParsed.platform].label }}</strong>
              </div>
              <div class="osh-ocr-row">
                <span>打卡进度</span>
                <strong>{{ runOcrParsed.doneCount ?? '--' }} / {{ runOcrParsed.targetCount ?? '--' }} 次</strong>
              </div>
              <div class="osh-ocr-row">
                <span>有效里程</span>
                <strong>{{ runOcrParsed.totalKm !== null ? runOcrParsed.totalKm + ' km' : '--' }}</strong>
              </div>
              <div class="osh-ocr-row">
                <span>最近记录</span>
                <strong>{{ runOcrParsed.records.length }} 条</strong>
              </div>
            </div>
          </template>

          <template v-else-if="runModalTab === 'paste'">
            <div class="field">
              <label>粘贴运动结算文本（自动提取平台、日期、公里数与用时）</label>
              <textarea
                v-model="runShareText"
                rows="3"
                placeholder="示例：闪动校园 2026-12-07 跑步 3.28 公里 用时 00:18:12 配速 5'33&quot;&#10;或：红蜻蜓课外锻炼 2.5km 14分钟"
              ></textarea>
            </div>
            <div class="field">
              <label>运动场地</label>
              <select v-model="runForm.campus">
                <option value="昌平北区田径场">昌平北区田径场</option>
                <option value="东区操场">东区操场</option>
                <option value="校园环路">校园环路</option>
              </select>
            </div>
          </template>

          <template v-else>
            <div class="grid2">
              <div class="field"><label>App 已完成历史有效次数</label><input v-model="runCalibrateForm.baseCount" type="number" min="0" step="1" /></div>
              <div class="field"><label>App 历史累计公里（km）</label><input v-model="runCalibrateForm.baseKm" type="number" min="0" step="0.1" /></div>
            </div>
            <div class="grid2">
              <div class="field"><label>学期目标次数</label><input v-model="runCalibrateForm.targetCount" type="number" min="1" step="1" /></div>
              <div class="field"><label>学期目标公里（km）</label><input v-model="runCalibrateForm.targetKm" type="number" min="1" step="1" /></div>
            </div>
          </template>
        </div>
        <div class="osh-modal-foot">
          <button type="button" class="btn grow" :disabled="runOcrBusy" @click="submitRunAction">
            {{
              runModalTab === 'manual'
                ? '确认打卡'
                : runModalTab === 'ocr'
                  ? '同步识图结果到一屏'
                  : runModalTab === 'paste'
                    ? '解析并写入一屏'
                    : '保存累计进度'
            }}
          </button>
        </div>
      </div>
    </div>

    <!-- 弹窗：新增北化在线作业 / 测验 -->
    <div v-if="showOnlineModal" class="mask osh-modal-mask" @click.self="showOnlineModal = false">
      <div class="sheet osh-modal" role="dialog" aria-modal="true" aria-label="新增北化在线任务">
        <div class="osh-modal-head">
          <div>
            <b>记录北化在线作业 / 测验 DDL</b>
            <div class="osh-modal-sub">支持同步生成带截止提醒的待办条目</div>
          </div>
          <button type="button" class="osh-mini-pill ghost" @click="showOnlineModal = false">关闭</button>
        </div>
        <div class="osh-modal-body">
          <div class="field"><label>课程名称</label><input v-model="onlineForm.courseName" placeholder="例如：化工原理 / 高等数学" /></div>
          <div class="field"><label>作业或测验标题</label><input v-model="onlineForm.title" placeholder="例如：第 4 章课后在线测验" /></div>
          <div class="grid2">
            <div class="field">
              <label>类型</label>
              <select v-model="onlineForm.kind">
                <option value="homework">在线作业</option>
                <option value="quiz">在线测验</option>
                <option value="notice">讨论/通知</option>
              </select>
            </div>
            <div class="field"><label>截止时间</label><input v-model="onlineForm.deadline" placeholder="YYYY-MM-DD HH:mm" /></div>
          </div>
          <label class="osh-check-line">
            <input v-model="onlineForm.syncNote" type="checkbox" />
            <span>同步写入待办记事本并开启到期提醒</span>
          </label>
        </div>
        <div class="osh-modal-foot">
          <button type="button" class="btn grow" @click="submitOnlineTask">保存任务</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Apple Liquid Glass 视觉系统令牌映射（声明在宿主 .osh-wrap 内，兼顾浅色与深色，且零未定义 CSS 变量） */
.osh-wrap {
  --osh-surface-shadow: 0 1px 2px rgba(0, 0, 0, .04), 0 8px 24px rgba(0, 0, 0, .045);
  --osh-surface-lift: 0 10px 28px rgba(0, 0, 0, .08);
  --osh-hairline: rgba(0, 0, 0, .07);
  --osh-track: #E8E8ED;
  --osh-spring: cubic-bezier(0.32, 0.72, 0, 1);
  --osh-ease: cubic-bezier(0.25, 1, 0.5, 1);
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
  padding: 14px 16px calc(92px + var(--safe-b));
  font-variant-numeric: tabular-nums;
}
:root[data-theme='dark'] .osh-wrap {
  --osh-surface-shadow: 0 1px 3px rgba(0, 0, 0, .28), 0 10px 26px rgba(0, 0, 0, .22);
  --osh-surface-lift: 0 12px 30px rgba(0, 0, 0, .38);
  --osh-hairline: rgba(255, 255, 255, .10);
  --osh-track: #2C2C2E;
}

/* 顶部 Editorial Header */
.osh-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 2px 14px;
}
.osh-header-main {
  min-width: 0;
}
.osh-eyebrow {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  margin-bottom: 3px;
}
.osh-eyebrow-sep {
  opacity: .5;
}
.osh-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px rgba(52, 199, 89, .18);
  flex: none;
}
.osh-title {
  margin: 0;
  font-size: clamp(22px, 3.2vw, 28px);
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.025em;
  color: var(--strong);
}
.osh-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 统一白面板基础 */
.osh-panel {
  background: var(--card);
  border-radius: 20px;
  box-shadow: var(--osh-surface-shadow);
  padding: 16px 18px;
  transition: transform .22s var(--osh-ease), box-shadow .22s var(--osh-ease);
}

/* 顶部四格统一状态条 */
.osh-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 4px;
  margin-bottom: 12px;
}
@media (min-width: 720px) {
  .osh-metrics {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
.osh-metric-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 11px 14px;
  text-align: left;
  border-radius: 15px;
  position: relative;
  transition: background .16s var(--osh-ease);
}
.osh-metric-cell:hover {
  background: var(--soft);
}
.osh-metric-k {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--muted);
}
.osh-metric-v {
  font-size: clamp(19px, 2.2vw, 22px);
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--strong);
  font-variant-numeric: tabular-nums;
}
.osh-metric-v span {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
}
.osh-metric-v.warn {
  color: var(--warn);
}
.osh-metric-sub {
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* Uni 智能简报条 */
.osh-ai-panel {
  margin-bottom: 14px;
  padding: 13px 16px;
}
.osh-ai-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.osh-ai-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--tint);
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
  flex: none;
}
.osh-ai-summary {
  margin: 0;
  flex: 1;
  min-width: 220px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
}
.osh-ai-form {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}
.osh-ai-input {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  padding: 0 15px;
  border-radius: 999px;
  border: 0.5px solid var(--osh-hairline);
  background: var(--field);
  color: var(--text);
  font-size: 13.5px;
  outline: none;
  transition: border-color .16s var(--osh-ease), background .16s var(--osh-ease);
}
.osh-ai-input:focus {
  border-color: var(--brand);
  background: var(--card);
}
.osh-ai-reply {
  margin-top: 10px;
  padding: 11px 14px;
  border-radius: 14px;
  background: var(--soft);
  border: 0.5px solid var(--osh-hairline);
}
.osh-ai-reply-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 5px;
}
.osh-ai-reply-body {
  font-size: 13px;
  line-height: 1.68;
  white-space: pre-wrap;
  color: var(--text);
}

/* Apple 胶囊按钮体系 */
.osh-pill-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 15px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  transition: transform .15s var(--osh-ease), opacity .15s var(--osh-ease), background .15s var(--osh-ease);
}
.osh-pill-btn:active,
.osh-icon-btn:active,
.osh-mini-pill:active {
  transform: scale(0.97);
}
.osh-pill-btn.primary {
  background: var(--brand);
  color: #fff;
}
.osh-pill-btn.subtle {
  background: var(--tint);
  color: var(--brand);
}
.osh-pill-btn.ghost {
  background: var(--soft);
  color: var(--text);
}
.osh-icon-btn {
  width: 38px;
  height: 38px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--card);
  color: var(--text);
  box-shadow: var(--osh-surface-shadow);
}
.osh-mini-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--tint);
  color: var(--brand);
}
.osh-mini-pill.ghost {
  background: var(--soft);
  color: var(--text);
}
.osh-text-link {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand);
}

/* 12 栅格非对称 Bento 布局 */
.osh-bento {
  display: grid;
  grid-template-columns: 1fr;
  gap: 14px;
  align-content: start;
}
@media (min-width: 720px) {
  .osh-bento {
    grid-template-columns: repeat(12, minmax(0, 1fr));
  }
  .osh-span-7,
  .osh-span-5,
  .osh-span-4 {
    grid-column: span 6;
  }
}
@media (min-width: 1060px) {
  .osh-span-7 { grid-column: span 7; }
  .osh-span-5 { grid-column: span 5; }
  .osh-span-4 { grid-column: span 4; }
}

/* 面板头部：灰度克制，单色线性图标 */
.osh-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.osh-panel-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.osh-panel-title h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--strong);
}
.osh-panel-title p {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--muted);
}
.osh-panel-ic {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--soft);
  color: var(--brand);
  flex: none;
}
.osh-panel-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* Apple 分段控制器 */
.osh-seg {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: var(--soft);
  margin-bottom: 10px;
}
.osh-seg-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.osh-seg-4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.osh-seg-btn {
  min-height: 29px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  transition: all .2s var(--osh-ease);
  white-space: nowrap;
}
.osh-seg-btn.today {
  color: var(--brand);
  font-weight: 700;
}
.osh-seg-btn.on {
  background: var(--card);
  color: var(--strong);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .12);
}

/* 统一面板内缩细线列表（拒绝碎卡片） */
.osh-list {
  display: flex;
  flex-direction: column;
  border-top: 0.5px solid var(--osh-hairline);
}
.osh-list-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 4px;
  transition: background .15s var(--osh-ease);
}
.osh-list-row + .osh-list-row {
  border-top: 0.5px solid var(--osh-hairline);
}
.osh-list-row.clickable {
  cursor: pointer;
}
.osh-list-row.done {
  opacity: .55;
}
.osh-list-row.done .osh-list-title {
  text-decoration: line-through;
}
.osh-list-main {
  flex: 1;
  min-width: 0;
}
.osh-list-title {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.38;
  color: var(--text);
}
.osh-list-sub {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 1px;
}

/* 课程明细行 */
.osh-focus-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  padding: 8px 11px;
  border-radius: 12px;
  background: var(--soft);
  margin-bottom: 10px;
  font-size: 12.5px;
}
.osh-focus-title {
  color: var(--strong);
}
.osh-focus-sub {
  color: var(--muted);
  font-size: 12px;
}
.osh-course-dot {
  width: 4px;
  height: 26px;
  border-radius: 2px;
  flex: none;
}
.osh-course-time {
  width: 82px;
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

/* 校园卡汇总块 */
.osh-wallet-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--soft);
  margin-bottom: 10px;
}
.osh-wallet-row.warn {
  border: 1px solid var(--warn);
}
.osh-wallet-label {
  display: block;
  font-size: 11.5px;
  color: var(--muted);
}
.osh-wallet-num {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.2;
  color: var(--strong);
  margin: 2px 0;
  font-variant-numeric: tabular-nums;
}
.osh-wallet-meta {
  font-size: 11.5px;
  color: var(--muted);
}
.osh-wallet-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
}
.osh-amount {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--strong);
  flex: none;
  font-variant-numeric: tabular-nums;
}
.osh-amount.plus {
  color: var(--ok);
}

/* 标签胶囊 */
.osh-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--soft-2);
  color: var(--text);
  margin-right: 4px;
}
.osh-tag.accent {
  background: var(--tint);
  color: var(--brand);
}
.osh-tag.ok {
  background: rgba(52, 199, 89, .14);
  color: var(--ok);
}
.osh-tag.warn {
  background: rgba(255, 149, 0, .15);
  color: var(--warn);
}

/* 北化在线双链与快速输入框 */
.osh-link-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
  margin-bottom: 10px;
}
.osh-link-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 11px;
  background: var(--soft);
  color: var(--brand);
  font-size: 12.5px;
  font-weight: 600;
}
.osh-quick-add {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}
.osh-quick-add input {
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: 0.5px solid var(--osh-hairline);
  background: var(--field);
  font-size: 12.5px;
  outline: none;
}
.osh-check {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1.5px solid var(--brand);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: var(--brand);
  flex: none;
}
.osh-del-x {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 16px;
  flex: none;
}

/* 校园跑进度轨道 */
.osh-run-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 10px;
}
.osh-run-stat {
  padding: 10px 11px;
  border-radius: 12px;
  background: var(--soft);
}
.osh-run-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 6px;
}
.osh-run-top strong {
  color: var(--strong);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.osh-track {
  height: 5px;
  border-radius: 999px;
  background: var(--osh-track);
  overflow: hidden;
}
.osh-track > i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--brand);
}
.osh-track-lg {
  height: 6px;
  margin-bottom: 10px;
}

/* 第二课堂 5 板块同面板网格 */
.osh-erke-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border-radius: 14px;
  background: var(--soft);
  overflow: hidden;
}
.osh-erke-item {
  padding: 10px 7px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.osh-erke-item + .osh-erke-item {
  border-left: 0.5px solid var(--osh-hairline);
}
.osh-erke-k {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.osh-erke-v {
  font-size: 13px;
  font-weight: 700;
  color: var(--brand);
  font-variant-numeric: tabular-nums;
}
.osh-erke-v span {
  font-size: 10.5px;
  font-weight: 400;
  color: var(--muted);
}

/* 高频系统九宫格 */
.osh-dock-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.osh-dock-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 66px;
  padding: 8px 6px;
  border-radius: 13px;
  background: var(--soft);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  transition: background .16s var(--osh-ease);
}
.osh-dock-cell:hover {
  background: var(--soft-2);
}

.osh-empty {
  padding: 18px 12px;
  border-radius: 12px;
  background: var(--soft);
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}
.osh-empty p {
  margin: 0 0 8px;
}
.osh-empty p:last-child {
  margin-bottom: 0;
}

/* 三段式限高模态框（Liquid Glass 仅作用于浮层，严格遵循 AGENTS.md v2.74） */
.osh-modal-mask {
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 14px;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.osh-modal {
  width: min(480px, 100%);
  max-height: calc(100vh - 28px - var(--safe-b));
  max-height: calc(100dvh - 28px - var(--safe-b));
  border-radius: 22px;
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 2px 10px rgba(0, 0, 0, .10), 0 24px 64px rgba(0, 0, 0, .24);
}
.osh-modal-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 15px 18px 12px;
  border-bottom: 0.5px solid var(--osh-hairline);
}
.osh-modal-head b {
  font-size: 16px;
  letter-spacing: -0.015em;
}
.osh-modal-sub {
  font-size: 12px;
  color: var(--muted);
  margin-top: 2px;
}
.osh-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px;
}
.osh-modal-foot {
  flex: none;
  display: flex;
  gap: 10px;
  padding: 12px 18px calc(12px + var(--safe-b));
  border-top: 0.5px solid var(--osh-hairline);
  background: var(--card);
}

.osh-note-box {
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--soft);
  margin-bottom: 12px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--muted);
}
.osh-note-box strong {
  display: block;
  color: var(--strong);
  margin-bottom: 3px;
  font-size: 12.5px;
}
.osh-note-box p {
  margin: 0;
}
.osh-note-box code {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 11.5px;
  color: var(--brand);
}
.osh-check-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text);
  margin: 4px 0 8px;
}
.osh-inline-err {
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(255, 59, 48, .12);
  color: var(--danger);
  font-size: 12.5px;
  line-height: 1.45;
  margin-top: 8px;
}
.osh-modal-tip-links {
  margin-top: 10px;
  text-align: center;
}
.osh-qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px;
  border-radius: 14px;
  background: var(--soft);
}
.osh-qr-box img {
  width: 148px;
  height: 148px;
  border-radius: 10px;
  background: #fff;
  padding: 6px;
}
.osh-qr-cap {
  font-size: 12px;
  color: var(--muted);
}
.osh-owl-badge {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: cover;
}
.osh-seg-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.osh-count-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.osh-inline-check {
  margin-top: 6px;
}
.osh-ocr-drop {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 78px;
  padding: 14px;
  border-radius: 12px;
  border: 1.5px dashed var(--line);
  background: var(--soft);
  color: var(--brand);
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
}
.osh-ocr-card {
  margin-top: 12px;
  border-radius: 12px;
  background: var(--soft);
  border: 0.5px solid var(--osh-hairline);
  padding: 6px 12px;
}
.osh-ocr-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 0;
  font-size: 13px;
  border-bottom: 0.5px solid var(--osh-hairline);
}
.osh-ocr-row:last-child {
  border-bottom: none;
}
.osh-ocr-row span {
  color: var(--muted);
}

@media (max-width: 680px) {
  .osh-hide-sm {
    display: none;
  }
  .osh-wrap {
    padding: 10px 12px calc(88px + var(--safe-b));
  }
  .osh-erke-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .osh-panel,
  .osh-metric-cell,
  .osh-pill-btn,
  .osh-icon-btn,
  .osh-mini-pill,
  .osh-seg-btn,
  .osh-list-row,
  .osh-dock-cell {
    transition: none;
  }
}
</style>
