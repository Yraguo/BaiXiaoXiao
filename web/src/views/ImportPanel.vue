<script setup lang="ts">
import { computed, ref } from 'vue';
import { useDb } from '../stores/db.ts';
import { COURSE_COLORS, courseColorIndex } from '../catalog/periods.ts';
import { JwWebView, isNativeWebView } from '../services/jwwebview.ts';
import { parseJwglxtTimetable } from '../services/parser/jwglxtBuct.ts';
import {
  PDF_ERROR_HINTS,
  PdfImportError,
  formatWeeks,
  parsePdfToUnimateResult,
  requestBuctJwDirect,
  rowsToParseResult,
  type BuctJwExamItem,
  type PdfErrorKind
} from '../services/pdfTimetable/index.ts';
import ParserRulesBar from '../components/ParserRulesBar.vue';
import AppleIcon from '../components/AppleIcon.vue';
import { uuid, nowStamp } from '../services/id.ts';
import { writeText } from '../services/io.ts';
import type { Course, ParseResult } from '../types.ts';

const emit = defineEmits<{ (e: 'close'): void }>();
const db = useDb();

type ImportChannel = 'pdf' | 'jwdirect' | 'html';
const channel = ref<ImportChannel>('pdf');
const step = ref<'intro' | 'working' | 'preview' | 'error'>('intro');
const workingMsg = ref('正在解析课表…');
const result = ref<ParseResult | null>(null);
const pendingMaxWeek = ref(18);
const pendingExams = ref<BuctJwExamItem[]>([]);
const syncExams = ref(true);
const sourceBadge = ref('课表 PDF 本机解析');

const errMsg = ref('');
const errHints = ref<string[]>([]);
const mode = ref<'overwrite' | 'merge'>('merge');
const dragActive = ref(false);

const pdfInput = ref<HTMLInputElement | null>(null);
const htmlInput = ref<HTMLInputElement | null>(null);

// 百小鸮正方直连表单（仅在当前内存中使用，绝不落盘）
const curYear = new Date().getMonth() >= 7 ? new Date().getFullYear() : new Date().getFullYear() - 1;
const jwUsername = ref('');
const jwPassword = ref('');
const jwXnm = ref(String(curYear));
const jwSemester = ref<number>(new Date().getMonth() >= 1 && new Date().getMonth() <= 6 ? 2 : 1);

const yearOptions = [curYear - 1, curYear, curYear + 1].map(String);
const DAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const isNative = isNativeWebView();

/** 导入目标 = 当前使用中的那份课表（没有就新建一份） */
const targetName = computed(() => (db.activeTimetable ? db.activeTimetable.name : '新建一份课表'));
const existingCount = computed(() => {
  const id = db.activeTimetable?.id;
  return id ? db.courses.filter((c) => c.timetableId === id).length : 0;
});

function overwriteLabel(): string {
  return existingCount.value ? '覆盖本课表（替换 ' + existingCount.value + ' 条）' : '覆盖本课表';
}

function yearOptionLabel(y: string): string {
  return y + '-' + (Number(y) + 1) + ' 学年';
}

function switchChannel(next: ImportChannel): void {
  channel.value = next;
  if (step.value === 'error') {
    step.value = 'intro';
    errMsg.value = '';
    errHints.value = [];
  }
}

function showFail(msg: string, hints: string[] = []): void {
  errMsg.value = msg;
  errHints.value = hints;
  step.value = 'error';
}

function triggerPdfSelect(): void {
  pdfInput.value?.click();
}

function triggerHtmlSelect(): void {
  htmlInput.value?.click();
}

async function handlePdfFile(file: File | null | undefined): Promise<void> {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    showFail('请选择 .pdf 格式的教务课表文件。', PDF_ERROR_HINTS.NOT_PDF);
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    showFail('文件超过 10 MB，课表 PDF 通常只有几十 KB，请确认没有选错文件。', PDF_ERROR_HINTS.FILE_TOO_LARGE);
    return;
  }
  workingMsg.value = '正在用百小鸮引擎本机解析 PDF…';
  step.value = 'working';
  try {
    const buf = await file.arrayBuffer();
    const fallbackTerm = db.activeTimetable?.semesterLabel || db.profile?.academic.semesterLabel || '';
    const { parsed, maxWeek } = parsePdfToUnimateResult(buf, fallbackTerm);
    pendingMaxWeek.value = Math.max(18, maxWeek);
    pendingExams.value = [];
    sourceBadge.value = '百小鸮 PDF 引擎 · ' + file.name;
    result.value = parsed;
    step.value = 'preview';
  } catch (err: unknown) {
    if (err instanceof PdfImportError) {
      const kind: PdfErrorKind = err.kind || 'DEFAULT';
      showFail(err.message, PDF_ERROR_HINTS[kind] || PDF_ERROR_HINTS.DEFAULT);
    } else {
      const text = err instanceof Error ? err.message : String(err);
      showFail('解析 PDF 失败：' + text, PDF_ERROR_HINTS.DEFAULT);
    }
  }
}

function onPdfPicked(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  void handlePdfFile(file);
}

function onDropFile(ev: DragEvent): void {
  dragActive.value = false;
  const file = ev.dataTransfer?.files?.[0];
  if (!file) return;
  if (/\.html?$/i.test(file.name)) {
    channel.value = 'html';
    void handleHtmlFile(file);
    return;
  }
  channel.value = 'pdf';
  void handlePdfFile(file);
}

async function runJwDirect(): Promise<void> {
  const u = jwUsername.value.trim();
  const p = jwPassword.value;
  if (!u) { db.notify('请填写北化学号'); return; }
  if (!p) { db.notify('请填写教务系统密码'); return; }

  workingMsg.value = '正在通过正方单连接通道登录并抓取课表与考试…';
  step.value = 'working';

  const res = await requestBuctJwDirect({
    username: u,
    password: p,
    xnm: jwXnm.value,
    semester: jwSemester.value,
    action: 'timetable'
  });
  // 用完即清空输入框里的密码，避免留在界面状态里
  jwPassword.value = '';

  if (!res.ok || !res.courses || !res.courses.length) {
    const hints = res.kind === 'NO_LOCAL_PROXY'
      ? ['直接切到「PDF 课表导入」，在教务导出 PDF 后拖入即可纯浏览器秒解']
      : ['若不在校园网环境，请先连接北化 WebVPN / 校园 VPN，或改用零联网的「PDF 课表导入」'];
    showFail(res.error || '教务直连未返回课程数据', hints);
    return;
  }

  const label = res.term?.label || (jwXnm.value + '-' + (Number(jwXnm.value) + 1) + '学年第' + jwSemester.value + '学期');
  const parsed = rowsToParseResult(res.courses, {
    semesterLabel: label,
    studentName: db.session?.displayName || '北化同学',
    studentId: u,
    totalWeeks: db.settings.totalWeeks || 18
  });
  const maxW = res.courses.reduce((m, r) => Math.max(m, ...(r.weeks || [0])), 18);
  pendingMaxWeek.value = Math.max(18, maxW);
  pendingExams.value = Array.isArray(res.exams) ? res.exams : [];
  syncExams.value = pendingExams.value.length > 0;
  sourceBadge.value = '百小鸮正方直连 · jwglxt.buct.edu.cn';
  result.value = parsed;
  step.value = 'preview';
}

async function handleHtmlFile(file: File | null | undefined): Promise<void> {
  if (!file) return;
  workingMsg.value = '正在解析教务网页 HTML…';
  step.value = 'working';
  try {
    const html = await file.text();
    await runHtmlParse(html, 'file:' + file.name);
  } catch (err: unknown) {
    showFail('读取 HTML 文件失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

function onHtmlPicked(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  void handleHtmlFile(file);
}

async function openJwglxt(): Promise<void> {
  const p = db.profile;
  if (!p) {
    showFail('当前未加载高校档案，请先使用 PDF 课表导入。');
    return;
  }
  workingMsg.value = '正在打开教务系统…';
  step.value = 'working';
  if (!isNativeWebView()) {
    window.open(p.systems.jwglxtUrl, '_blank', 'noopener,noreferrer');
    step.value = 'intro';
    db.notify('已在新标签页打开北化教务，导出 PDF 后拖回本面板即可导入');
    return;
  }
  const r = await JwWebView.open({
    url: p.systems.jwglxtUrl,
    startUrl: p.systems.jwglxtUrl,
    title: '教务系统',
    scrapeSelector: '#kbgrid_table_0'
  });
  if (!r.ok) {
    if (r.reason === 'cancelled') { step.value = 'intro'; return; }
    showFail(r.reason === 'web-unsupported' ? 'WebView 不可用' : (r.reason || '已取消导入'));
    return;
  }
  await runHtmlParse(r.html || '', r.url || '');
}

async function useSample(): Promise<void> {
  workingMsg.value = '正在加载北化脱敏课表样本…';
  step.value = 'working';
  try {
    const html = await fetch('sample-timetable.html').then((x) => x.text());
    await runHtmlParse(html, 'sample');
  } catch (err: unknown) {
    showFail('加载内置样本失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

async function runHtmlParse(html: string, url: string): Promise<void> {
  const parsed = parseJwglxtTimetable(html);
  if (!parsed.courses.length) {
    showFail(
      parsed.diagnostics[0]?.message || '没有在 HTML 中解析到课程表格（#kbgrid_table_0）。',
      ['建议在教务系统「学生课表查询」页点击右上角「输出 PDF」，再用「PDF 课表导入」秒解']
    );
    return;
  }
  if (url !== 'sample' && db.profile?.schoolId && db.session?.accountId) {
    try {
      const b = 'schools/' + db.profile.schoolId + '/users/' + db.session.accountId;
      await writeText(b + '/timetable/imports/raw-' + Date.now() + '.html', html);
    } catch { /* 顺手留档失败不影响导入主流程 */ }
  }
  const maxW = parsed.courses.reduce((m, c) => Math.max(m, ...(c.weeks || [0])), 18);
  pendingMaxWeek.value = Math.max(18, maxW);
  pendingExams.value = [];
  sourceBadge.value = url === 'sample' ? '内置北化脱敏真实样本' : '教务 HTML 表格解析';
  result.value = parsed;
  step.value = 'preview';
}

const warns = computed(() => (result.value?.diagnostics || []).filter((d) => d.kind !== 'ok'));

const previewCourses = computed(() => {
  const list = result.value?.courses || [];
  return list
    .slice()
    .sort((a, b) => (a.day - b.day) || (a.startPeriod - b.startPeriod))
    .slice(0, 50);
});

function courseMetaText(c: Course): string {
  const d = DAY_LABELS[(c.day || 1) - 1] || '周一';
  const wk = c.weeksRaw || formatWeeks(c.weeks || []);
  const loc = [c.campus, c.room].filter(Boolean).join(' ');
  const parts = [d + ' 第' + c.startPeriod + '-' + c.endPeriod + '节', wk];
  if (loc) parts.push(loc);
  if (c.teacher) parts.push(c.teacher);
  return parts.join(' · ');
}

function swatchBg(c: Course): string {
  const palette = COURSE_COLORS[c.colorIndex % COURSE_COLORS.length];
  return palette ? palette.bg : '#2C6FE0';
}

function parseExamRemindTime(rawTime: string): string {
  const m = /(\d{4}-\d{2}-\d{2})\s*\(?(\d{1,2}:\d{2})/.exec(String(rawTime || ''));
  if (!m) return '';
  const hhmm = m[2].length === 4 ? '0' + m[2] : m[2];
  return m[1] + ' ' + hhmm;
}

async function confirmImport(): Promise<void> {
  const r = result.value;
  if (!r) return;
  const tt = db.activeTimetable || db.newTimetable(r.semesterLabel || '我的课表');

  if (mode.value === 'overwrite' && existingCount.value > 0) {
    const ok = await db.confirm({
      title: '确认覆盖「' + tt.name + '」？',
      body: '这份课表现有 ' + existingCount.value + ' 条上课安排，将被本次导入的 ' + r.courses.length + ' 条替换。',
      detail: '覆盖后，你手动改过的教室、颜色、周次会被重置为本次导入值（课程资料按课程名保留，不受影响）。只想补充新课程请点「取消」并改选"合并"。',
      confirmText: '确定覆盖'
    });
    if (!ok) return;
  }

  if (r.semesterLabel) tt.semesterLabel = r.semesterLabel;
  if (pendingMaxWeek.value > tt.totalWeeks) {
    tt.totalWeeks = pendingMaxWeek.value;
    db.settings.totalWeeks = pendingMaxWeek.value;
  }
  tt.source = 'jwglxt';
  tt.updatedAt = nowStamp();

  const mapped: Course[] = r.courses.map((c) => ({
    ...c,
    id: uuid(),
    timetableId: tt.id,
    colorIndex: courseColorIndex(c.name),
    editedFields: [],
    source: 'jwglxt'
  }));

  if (mode.value === 'overwrite') {
    db.courses = db.courses.filter((c) => c.timetableId !== tt.id).concat(mapped);
  } else {
    db.courses = db.courses
      .filter((c) => !(c.timetableId === tt.id && mapped.some((m) => m.name === c.name && m.day === c.day && m.startPeriod === c.startPeriod)))
      .concat(mapped);
  }

  let addedExams = 0;
  if (syncExams.value && pendingExams.value.length > 0) {
    for (const ex of pendingExams.value) {
      if (!ex.name) continue;
      const title = '【期末考试】' + ex.name;
      const exists = db.notes.some((n) => !n.deletedAt && n.title === title && n.content.includes(ex.time || ''));
      if (exists) continue;
      const detailParts = [ex.time, ex.campus, ex.room, ex.seat ? '座位 ' + ex.seat : ''].filter(Boolean);
      db.addNote({
        title,
        content: detailParts.join(' · ') || '教务系统同步考试安排',
        remindAt: parseExamRemindTime(ex.time),
        alarms: [30, 1440]
      });
      addedExams += 1;
    }
  }

  db.settings.lastActiveTimetableId = tt.id;
  await db.saveData();
  const examSuffix = addedExams > 0 ? '，并同步 ' + addedExams + ' 场考试待办' : '';
  db.notify('导入完成：' + mapped.length + ' 条上课安排' + examSuffix);
  emit('close');
}
</script>

<template>
  <div class="mask bximp-mask" @click.self="emit('close')">
    <div class="sheet bximp-dialog">
      <div class="bximp-head row">
        <div class="grow">
          <div class="title">导入北化课表</div>
          <div class="small muted">融合百小鸮零依赖 PDF 引擎与正方直连协议</div>
        </div>
        <button type="button" class="btn sm ghost" @click="emit('close')">关闭</button>
      </div>

      <div class="bximp-body">
        <div v-if="step === 'intro' || step === 'error'" class="bximp-tabs" role="tablist">
          <button type="button" class="bximp-tab" :class="{ on: channel === 'pdf' }" @click="switchChannel('pdf')">
            <AppleIcon name="document" :size="16" />
            <span>PDF 课表导入</span>
          </button>
          <button type="button" class="bximp-tab" :class="{ on: channel === 'jwdirect' }" @click="switchChannel('jwdirect')">
            <AppleIcon name="school" :size="16" />
            <span>教务账号直连</span>
          </button>
          <button type="button" class="bximp-tab" :class="{ on: channel === 'html' }" @click="switchChannel('html')">
            <AppleIcon name="link" :size="16" />
            <span>HTML / 样本</span>
          </button>
        </div>

        <template v-if="step === 'intro'">
          <!-- 通道 1：百小鸮本机 PDF 解析（网页端首选，零联网零密码） -->
          <div v-if="channel === 'pdf'" class="bximp-pane">
            <div
              class="bximp-dropzone"
              :class="{ active: dragActive }"
              @dragover.prevent="dragActive = true"
              @dragleave.prevent="dragActive = false"
              @drop.prevent="onDropFile"
              @click="triggerPdfSelect"
            >
              <div class="bximp-drop-icon"><AppleIcon name="document" :size="28" /></div>
              <div class="bximp-drop-title">点击选择或将课表 PDF 拖入此处</div>
              <div class="small muted">支持北化教务「学生课表查询 → 输出 PDF」表格式与列表式双模板</div>
              <div class="bximp-badges">
                <span class="pill live">纯浏览器本机解析</span>
                <span class="pill brand">无需密码 · 不上传文件</span>
              </div>
              <input ref="pdfInput" type="file" accept=".pdf,application/pdf" hidden @change="onPdfPicked" />
            </div>

            <div class="bximp-steps">
              <div class="small bold">如何导出北化课表 PDF（30 秒搞定）：</div>
              <div class="small muted">1. 打开北化教务系统 jwglxt.buct.edu.cn →「信息查询 → 学生课表查询」</div>
              <div class="small muted">2. 选好学年学期后点右上角「输出 PDF」，保存后直接拖进上方区域即可</div>
            </div>

            <div class="row" style="margin-top: 12px">
              <button type="button" class="btn grow" @click="triggerPdfSelect">选择课表 PDF 文件</button>
              <button type="button" class="btn grey" @click="openJwglxt">打开北化教务</button>
            </div>
            <button type="button" class="btn block ghost sm" style="margin-top: 10px" @click="useSample">
              手头没 PDF？一键加载北化脱敏真实样本体验
            </button>
          </div>

          <!-- 通道 2：百小鸮正方直连导入（单连接会话 + RSA + 顺手抓考试） -->
          <div v-else-if="channel === 'jwdirect'" class="bximp-pane">
            <div class="bximp-tip">
              采用百小鸮同源正方协议层（单 TCP 会话防节点漂移 + RSA 加密），导入课表时同会话自动同步期末考试安排。密码仅在单次请求内存中使用，绝不落盘。
            </div>
            <div class="field" style="margin-top: 12px">
              <label>北化学号</label>
              <input v-model.trim="jwUsername" autocomplete="off" placeholder="例如 2025040999" />
            </div>
            <div class="field">
              <label>教务系统密码（默认与信息门户一致或初始规则）</label>
              <input v-model="jwPassword" type="password" autocomplete="off" placeholder="仅本次导入使用，不保存" @keyup.enter="runJwDirect" />
            </div>
            <div class="grid2">
              <div class="field">
                <label>学年</label>
                <select v-model="jwXnm">
                  <option v-for="y in yearOptions" :key="y" :value="y">{{ yearOptionLabel(y) }}</option>
                </select>
              </div>
              <div class="field">
                <label>学期</label>
                <select v-model.number="jwSemester">
                  <option :value="1">第 1 学期（秋）</option>
                  <option :value="2">第 2 学期（春）</option>
                  <option :value="3">第 3 学期（小学期）</option>
                </select>
              </div>
            </div>
            <button type="button" class="btn block" @click="runJwDirect">连接北化教务并导入课表</button>
          </div>

          <!-- 通道 3：教务 HTML 文件 / 内置脱敏样本 / 原生 WebView -->
          <div v-else class="bximp-pane">
            <div class="bximp-steps">
              <div class="small bold">多环境兼容导入：</div>
              <div class="small muted">· 网页端：可将教务课表查询页 Ctrl+S / Cmd+S 另存为 .html 后在此导入，或一键体验内置北化脱敏样本。</div>
              <div class="small muted">· Android 客户端：支持内嵌教务 WebView 登录后一键抓取 #kbgrid_table_0。</div>
            </div>
            <input ref="htmlInput" type="file" accept=".html,.htm,text/html" hidden @change="onHtmlPicked" />
            <button type="button" class="btn block" style="margin-top: 12px" @click="useSample">
              用内置北化脱敏样本演示导入（立即可用）
            </button>
            <div class="row" style="margin-top: 10px">
              <button type="button" class="btn grey grow" @click="triggerHtmlSelect">上传教务课表 .html</button>
              <button v-if="isNative" type="button" class="btn ghost grow" @click="openJwglxt">App 内打开教务抓取</button>
              <button v-else type="button" class="btn ghost grow" @click="openJwglxt">新标签页打开教务</button>
            </div>
            <ParserRulesBar adapter-id="jwglxt-buct" />
          </div>
        </template>

        <div v-else-if="step === 'working'" class="empty">
          <div class="big">⏳</div>
          <div>{{ workingMsg }}</div>
        </div>

        <div v-else-if="step === 'error'" class="bximp-error">
          <div class="pill danger">导入未完成</div>
          <p class="bximp-errmsg">{{ errMsg }}</p>
          <div v-if="errHints.length" class="bximp-hints">
            <div v-for="(h, idx) in errHints" :key="idx" class="small muted">· {{ h }}</div>
          </div>
          <div class="row" style="margin-top: 14px">
            <button type="button" class="btn grow" @click="step = 'intro'">返回重试</button>
            <button type="button" class="btn grey grow" @click="useSample">改用北化样本体验</button>
          </div>
        </div>

        <template v-else-if="step === 'preview' && result">
          <div class="bximp-summary">
            <div class="bximp-kv"><span>数据来源</span><b>{{ sourceBadge }}</b></div>
            <div class="bximp-kv"><span>学期</span><b>{{ result.semesterLabel || '当前学期' }}</b></div>
            <div class="bximp-kv"><span>识别结果</span><b>{{ result.distinctCourseNames }} 门课程 / {{ result.courses.length }} 个上课时间段</b></div>
            <div class="bximp-kv"><span>导入目标</span><b>{{ targetName }}<template v-if="existingCount">（现有 {{ existingCount }} 条）</template></b></div>
          </div>

          <label v-if="pendingExams.length > 0" class="bximp-exam-sync row small">
            <input v-model="syncExams" type="checkbox" />
            <span>同会话识别到 <b>{{ pendingExams.length }}</b> 场期末考试，顺手写入待办并开启考前提醒</span>
          </label>

          <div v-if="warns.length" class="bximp-warns">
            <div v-for="(d, i) in warns" :key="i" class="bximp-warn-item">{{ d.message }}</div>
          </div>

          <div class="bximp-preview-title small muted">课程明细预览（共 {{ result.courses.length }} 条安排）：</div>
          <div class="bximp-course-list">
            <div v-for="(c, idx) in previewCourses" :key="idx" class="bximp-course-row">
              <i class="bximp-dot" :style="{ background: swatchBg(c) }"></i>
              <div class="grow">
                <div class="bold small">{{ c.name }}</div>
                <div class="bximp-cmeta muted">{{ courseMetaText(c) }}</div>
              </div>
            </div>
          </div>

          <div class="field" style="margin-top: 12px">
            <label>重复导入策略（默认合并，不会误伤手动修改）</label>
            <div class="chips">
              <button type="button" class="chip" :class="{ on: mode === 'merge' }" @click="mode = 'merge'">追加合并（保留手动修正）</button>
              <button type="button" class="chip" :class="{ on: mode === 'overwrite' }" @click="mode = 'overwrite'">{{ overwriteLabel() }}</button>
            </div>
          </div>
        </template>
      </div>

      <div v-if="step === 'preview' && result" class="bximp-foot row">
        <button type="button" class="btn grow" @click="confirmImport">确认导入课表</button>
        <button type="button" class="btn ghost" @click="step = 'intro'">重新选择</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bximp-mask {
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 14px;
}
.bximp-dialog {
  width: min(560px, 100%);
  max-height: calc(100vh - 28px - var(--safe-b));
  max-height: calc(100dvh - 28px - var(--safe-b));
  border-radius: 18px;
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.bximp-head {
  flex: none;
  padding: 15px 18px 12px;
  border-bottom: 0.5px solid var(--line);
}
.bximp-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 18px;
}
.bximp-foot {
  flex: none;
  padding: 12px 18px calc(12px + var(--safe-b));
  border-top: 0.5px solid var(--line);
  background: var(--card);
}
.bximp-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  padding: 4px;
  border-radius: 11px;
  background: var(--soft);
  margin-bottom: 14px;
}
.bximp-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 36px;
  padding: 6px 8px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
}
.bximp-tab.on {
  background: var(--card);
  color: var(--brand);
  font-weight: 600;
  box-shadow: var(--shadow);
}
.bximp-dropzone {
  border: 1.5px dashed var(--line);
  border-radius: 14px;
  padding: 24px 16px;
  text-align: center;
  background: var(--soft);
  cursor: pointer;
  transition: border-color .18s ease, background .18s ease;
}
.bximp-dropzone:hover,
.bximp-dropzone.active {
  border-color: var(--brand);
  background: var(--tint);
}
.bximp-drop-icon {
  width: 50px;
  height: 50px;
  margin: 0 auto 8px;
  border-radius: 14px;
  background: var(--tint);
  color: var(--brand);
  display: flex;
  align-items: center;
  justify-content: center;
}
.bximp-drop-title {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 4px;
}
.bximp-badges {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.bximp-steps {
  margin-top: 12px;
  padding: 11px 13px;
  border-radius: 11px;
  background: var(--soft);
  line-height: 1.7;
}
.bximp-tip {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tint);
  color: var(--brand);
  font-size: 12.5px;
  line-height: 1.6;
}
.bximp-errmsg {
  margin: 10px 0 8px;
  line-height: 1.6;
}
.bximp-hints {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--soft);
  line-height: 1.7;
}
.bximp-summary {
  border-radius: 12px;
  background: var(--soft);
  padding: 6px 12px;
}
.bximp-kv {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  font-size: 13px;
  border-bottom: 0.5px solid var(--line);
}
.bximp-kv:last-child {
  border-bottom: 0;
}
.bximp-kv span {
  color: var(--muted);
  flex: none;
}
.bximp-kv b {
  text-align: right;
  word-break: break-all;
}
.bximp-exam-sync {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tint);
  color: var(--brand);
}
.bximp-warns {
  margin-top: 10px;
  max-height: 110px;
  overflow-y: auto;
}
.bximp-warn-item {
  background: var(--soft-2);
  color: var(--warn);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 12px;
  margin-bottom: 6px;
}
.bximp-preview-title {
  margin: 12px 0 6px;
}
.bximp-course-list {
  max-height: 210px;
  overflow-y: auto;
  border: 0.5px solid var(--line);
  border-radius: 11px;
  background: var(--soft);
  padding: 4px 10px;
}
.bximp-course-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 0.5px solid var(--line);
}
.bximp-course-row:last-child {
  border-bottom: 0;
}
.bximp-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
}
.bximp-cmeta {
  font-size: 11.5px;
  line-height: 1.45;
}
</style>
