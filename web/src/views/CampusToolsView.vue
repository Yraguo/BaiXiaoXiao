<script setup lang="ts">
import { computed, ref } from 'vue';
import { useDb } from '../stores/db.ts';
import { guard } from '../services/guard.ts';
import { campusCapabilities, type FreeClassroom } from '../services/campusData.ts';
import { requestBuctJwDirect, type BuctJwExamItem, type BuctJwPair } from '../services/pdfTimetable/index.ts';
import { BUCT_CAMPUS_LANDMARKS, resolveCampusLandmark, searchCampusLandmarks, type CampusLandmark } from '../services/campusMap.ts';
import { calculateFitness, type FitnessGender, type FitnessGrade } from '../services/fitnessScore.ts';
import { discoverMotionVenues, queryMotionVenue, type MotionVenue, type VenueStatus } from '../services/motionVenue.ts';

const emit = defineEmits<{ close: [] }>();
const db = useDb();
const panel = ref<'home' | 'map' | 'venues' | 'fitness' | 'rooms' | 'grades' | 'exams'>('home');
const capabilities = computed(() => campusCapabilities(db.profile?.schoolId));
const status = ref('');

const tools = [
  { key: 'map', icon: '🗺️', name: '校园地图', desc: '离线示意图' },
  { key: 'venues', icon: '🏟️', name: '场馆状态', desc: 'MOTION 公开状态' },
  { key: 'fitness', icon: '🏃', name: '体测评分', desc: '本机估算' },
  { key: 'exams', icon: '📝', name: '考试安排', desc: '需登录教务' },
  { key: 'grades', icon: '📊', name: '学业情况', desc: '绩点与学分' },
  { key: 'rooms', icon: '🏫', name: '空闲教室', desc: '需登录教务' }
] as const;

function available(key: typeof tools[number]['key']): boolean {
  return key === 'rooms' || key === 'grades' || key === 'exams'
    ? capabilities.value.freeClassrooms
    : !!capabilities.value[key];
}
function openTool(key: typeof tools[number]['key']): void {
  if (!available(key)) { db.notify('该高校暂未适配此功能'); return; }
  panel.value = key;
  status.value = '';
}
function goBack(): void { if (panel.value === 'home') emit('close'); else panel.value = 'home'; }
function compactParts(parts: Array<string | undefined>): string { return parts.filter(Boolean).join(' · '); }
function localIsoDate(date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

// ---------------- 地图 ----------------
const mapQuery = ref('');
const selectedLandmark = ref<CampusLandmark | null>(null);
const mapMarks = computed(() => searchCampusLandmarks(mapQuery.value));
function selectLandmark(mark: CampusLandmark): void { selectedLandmark.value = mark; mapQuery.value = mark.name; }
function locateRoom(): void {
  const mark = resolveCampusLandmark(mapQuery.value);
  if (!mark) { db.notify('暂时无法从这个教室名称判断建筑'); return; }
  selectLandmark(mark);
}

// ---------------- 场馆 ----------------
const venueBusy = ref(false);
const venues = ref<MotionVenue[]>([]);
const venueCapturedAt = ref('');
const venueQuality = ref('');
const chosenVenue = ref<MotionVenue | null>(null);
const venueDate = ref(localIsoDate());
const venueStatus = ref<VenueStatus | null>(null);
async function loadVenues(): Promise<void> {
  venueBusy.value = true; status.value = '正在读取 MOTION 公开场馆目录…';
  try {
    const result = await discoverMotionVenues();
    venues.value = result.data; venueCapturedAt.value = result.capturedAt; venueQuality.value = result.quality;
    chosenVenue.value = chosenVenue.value || result.data[0] || null;
    status.value = result.message || '已读取 ' + result.data.length + ' 个场馆入口。';
  } catch (e: any) { status.value = '读取失败：' + String(e?.message || e); }
  finally { venueBusy.value = false; }
}
async function loadVenueStatus(): Promise<void> {
  if (!chosenVenue.value) { db.notify('请先选择场馆'); return; }
  venueBusy.value = true; status.value = '正在读取公开状态…'; venueStatus.value = null;
  try {
    const result = await queryMotionVenue(chosenVenue.value, venueDate.value);
    venueStatus.value = result.data; status.value = result.message || '状态已更新。';
  } catch (e: any) { status.value = '读取失败：' + String(e?.message || e); }
  finally { venueBusy.value = false; }
}
function venueStateLabel(state: string): string { return ({ available: '可用', occupied: '占用', closed: '关闭', expired: '已过期', unknown: '未知' } as Record<string, string>)[state] || '未知'; }

// ---------------- 体测 ----------------
const fitness = ref({ gender: 'male' as FitnessGender, grade: '12' as FitnessGrade, heightCm: '', weightKg: '', vitality: '', run50: '', flex: '', jump: '', strength: '', enduranceMin: '', enduranceSec: '' });
const fitnessResult = computed(() => {
  const value = fitness.value;
  if ([value.heightCm, value.weightKg, value.vitality, value.run50, value.flex, value.jump, value.strength, value.enduranceMin, value.enduranceSec]
    .some((item) => String(item).trim() === '')) return null;
  return calculateFitness({
    gender: value.gender, grade: value.grade,
    heightCm: Number(value.heightCm), weightKg: Number(value.weightKg),
    vitality: Number(value.vitality), run50: Number(value.run50), flex: Number(value.flex),
    jump: Number(value.jump), strength: Number(value.strength),
    enduranceSeconds: Number(value.enduranceMin) * 60 + Number(value.enduranceSec)
  });
});
const fitnessRows = computed(() => {
  const r = fitnessResult.value;
  if (!r) return [];
  return [
    ['BMI', r.bmi, '15%'], ['肺活量', r.vitality, '15%'], ['50 米跑', r.run50, '20%'],
    ['坐位体前屈', r.flex, '10%'], ['立定跳远', r.jump, '10%'],
    [fitness.value.gender === 'male' ? '引体向上' : '仰卧起坐', r.strength, '10%'],
    [fitness.value.gender === 'male' ? '1000 米跑' : '800 米跑', r.endurance, '20%']
  ];
});

// ---------------- 教务账号（只存在内存里，刷新页面即消失） ----------------
const jwUsername = ref('');
const jwPassword = ref('');
const jwSemester = ref(1);
const jwBusy = ref(false);
const jwError = ref('');
/** 服务端返回的排查步骤，出错时直接展示，免得来回问 */
const jwSteps = ref<string[]>([]);

function readSteps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const rec = (item || {}) as Record<string, unknown>;
    const name = String(rec.step || '');
    const detail = String(rec.detail || rec.error || '');
    if (detail) return name + '  ' + detail;
    const rest = Object.entries(rec).filter(([k]) => k !== 'step').map(([k, v]) => k + '=' + String(v));
    return name + '  ' + rest.join(' ');
  }).filter(Boolean);
}
const jwReady = computed(() => jwUsername.value.trim() !== '' && jwPassword.value !== '');

/** 当前周：按学期起始周一推算，夹在 1..总周数 */
const weekNow = computed(() => {
  const start = db.profile?.semesterStartMonday;
  const total = Number(db.profile?.totalWeeks) || 18;
  if (!start) return 1;
  const startAt = new Date(String(start) + 'T00:00:00').getTime();
  if (!Number.isFinite(startAt)) return 1;
  const raw = Math.floor((Date.now() - startAt) / 604800000) + 1;
  return Math.min(Math.max(raw, 1), total);
});

/** 学年起始年：学期从 9 月起算 */
const xnmNow = computed(() => {
  const start = db.profile?.semesterStartMonday;
  const year = start ? Number(String(start).slice(0, 4)) : new Date().getFullYear();
  return String(year);
});

function jwPayloadBase() {
  return {
    username: jwUsername.value.trim(),
    password: jwPassword.value,
    xnm: xnmNow.value,
    semester: jwSemester.value
  };
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const PERIOD_PRESETS = [
  { label: '第 1–2 节', periods: [1, 2] },
  { label: '第 3–4 节', periods: [3, 4] },
  { label: '第 5–6 节', periods: [5, 6] },
  { label: '第 7–8 节', periods: [7, 8] },
  { label: '第 9–10 节', periods: [9, 10] },
  { label: '上午 1–4 节', periods: [1, 2, 3, 4] },
  { label: '下午 5–8 节', periods: [5, 6, 7, 8] },
  { label: '晚上 9–11 节', periods: [9, 10, 11] },
  { label: '全天 1–11 节', periods: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }
];
const weekOptions = computed(() => {
  const total = Number(db.profile?.totalWeeks) || 18;
  return Array.from({ length: Math.max(total, 18) }, (_, i) => '第 ' + (i + 1) + ' 周');
});
const roomWeek = ref(weekNow.value);
const roomWeekday = ref(((new Date().getDay() + 6) % 7) + 1);
const roomPeriod = ref(0);

// ---------------- 考试安排 ----------------
const examBusy = ref(false);
const exams = ref<BuctJwExamItem[]>([]);

async function queryExams(): Promise<void> {
  if (!jwReady.value) { jwError.value = '先填学号和教务系统密码'; return; }
  examBusy.value = true; jwError.value = ''; jwSteps.value = []; exams.value = [];
  status.value = '正在登录教务系统并查询考试安排…';
  const res = await guard('查询考试安排', requestBuctJwDirect({ ...jwPayloadBase(), action: 'exam' }), 90000,
    { ok: false, kind: 'TIMEOUT', error: '查询超时，教务系统可能较慢，请稍后重试。' });
  examBusy.value = false;
  jwSteps.value = readSteps(res.steps);
  if (!res.ok) { jwError.value = res.error || '查询失败'; status.value = ''; return; }
  exams.value = res.exams || [];
  status.value = exams.value.length ? '共 ' + exams.value.length + ' 场考试' : '这个学期还没有排考，或学期选错了。';
}

// ---------------- 空闲教室 ----------------
const rooms = ref<FreeClassroom[]>([]);
const roomKeyword = ref('');
const roomBusy = ref(false);
const filteredRooms = computed(() => {
  const q = roomKeyword.value.trim().toLowerCase();
  return rooms.value.filter((item) => !q || [item.room, item.campus, item.building, item.type].some((x) => x.toLowerCase().includes(q)));
});

async function queryFreeClassrooms(): Promise<void> {
  if (!jwReady.value) { jwError.value = '先填学号和教务系统密码'; return; }
  const preset = PERIOD_PRESETS[roomPeriod.value] || PERIOD_PRESETS[0];
  roomBusy.value = true; jwError.value = ''; jwSteps.value = []; rooms.value = [];
  status.value = '正在登录教务系统并查询空闲教室…';
  const res = await guard('查询空闲教室', requestBuctJwDirect({
    ...jwPayloadBase(),
    action: 'freeroom',
    weeks: [Number(roomWeek.value)],
    weekdays: [Number(roomWeekday.value)],
    periods: preset.periods
  }), 90000, { ok: false, kind: 'TIMEOUT', error: '查询超时，教务系统可能较慢，请稍后重试。' });
  roomBusy.value = false;
  jwSteps.value = readSteps(res.steps);
  if (!res.ok) { jwError.value = res.error || '查询失败'; status.value = ''; return; }
  rooms.value = (res.rooms || []).map((item, index) => ({
    id: 'room-' + index,
    room: item.room,
    campus: item.campus,
    building: item.building,
    type: item.type,
    capacity: item.capacity
  }));
  status.value = rooms.value.length
    ? '第 ' + roomWeek.value + ' 周 ' + WEEKDAY_LABELS[roomWeekday.value - 1] + ' ' + preset.label + '：' + rooms.value.length + ' 间空闲教室'
    : '这个时段没有查到空闲教室，换个节次或星期再试。';
}

// ---------------- 学业情况（绩点） ----------------
const gradeBusy = ref(false);
const gradePairs = ref<BuctJwPair[]>([]);
const gradeTables = ref<string[][][]>([]);

async function queryGrades(): Promise<void> {
  if (!jwReady.value) { jwError.value = '先填学号和教务系统密码'; return; }
  gradeBusy.value = true; jwError.value = ''; jwSteps.value = []; gradePairs.value = []; gradeTables.value = [];
  status.value = '正在登录教务系统读取学业情况…';
  const res = await guard('查询学业情况', requestBuctJwDirect({ ...jwPayloadBase(), action: 'grades' }), 90000,
    { ok: false, kind: 'TIMEOUT', error: '查询超时，教务系统可能较慢，请稍后重试。' });
  gradeBusy.value = false;
  jwSteps.value = readSteps(res.steps);
  if (!res.ok) { jwError.value = res.error || '查询失败'; status.value = ''; return; }
  gradePairs.value = res.pairs || [];
  gradeTables.value = res.tables || [];
  status.value = gradePairs.value.length || gradeTables.value.length
    ? '已读取学业情况（下方数值来自学校页面，未做二次计算）'
    : '页面打开成功，但没有取到指标或表格——把诊断信息发给开发者。';
}

</script>

<template>
  <div class="ct-shell">
    <header class="ct-head">
      <button class="ct-back" @click="goBack">‹</button>
      <div class="grow"><div class="ct-title">{{ panel === 'home' ? '校园工具' : tools.find((x) => x.key === panel)?.name }}</div><div class="ct-sub">{{ db.profile?.name || '当前高校' }} · 本机优先</div></div>
      <button class="btn sm ghost" @click="emit('close')">关闭</button>
    </header>

    <main class="ct-body">
      <template v-if="panel === 'home'">
        <div class="ct-hero"><b>校园学习与生活工具</b><span>离线可用；联网数据只在你主动读取时更新。</span></div>
        <div class="ct-grid">
          <button v-for="tool in tools" :key="tool.key" class="ct-tile" :class="{ disabled: !available(tool.key) }" @click="openTool(tool.key)">
            <span class="ct-icon">{{ tool.icon }}</span><b>{{ tool.name }}</b><small>{{ available(tool.key) ? tool.desc : '该高校暂未适配' }}</small>
          </button>
        </div>
      </template>

      <template v-else-if="panel === 'map'">
        <div class="ct-search"><input v-model="mapQuery" placeholder="输入建筑或教室，如：二教 D-302" /><button class="btn sm" @click="locateRoom">定位</button></div>
        <div class="ct-map" aria-label="北京化工大学昌平校区离线示意图">
          <div class="ct-road ct-road-a"></div><div class="ct-road ct-road-b"></div>
          <button v-for="mark in BUCT_CAMPUS_LANDMARKS" :key="mark.key" class="ct-mark" :class="['kind-' + mark.kind, { active: selectedLandmark?.key === mark.key, dim: mapQuery && !mapMarks.some((x) => x.key === mark.key) }]" :style="{ left: mark.x + '%', top: mark.y + '%' }" @click="selectLandmark(mark)"><span></span>{{ mark.shortName }}</button>
          <div class="ct-north">N ↑</div>
        </div>
        <div v-if="selectedLandmark" class="card ct-map-detail"><b>{{ selectedLandmark.name }}</b><span>已在离线示意图中定位。路线与位置仅供校园内找方向参考。</span></div>
        <div class="small muted">本页不调用第三方地图、不上传位置。当前为建筑示意图，不是测绘导航。</div>
      </template>

      <template v-else-if="panel === 'venues'">
        <button class="btn block" :disabled="venueBusy" @click="loadVenues">{{ venueBusy ? '读取中…' : (venues.length ? '刷新公开场馆目录' : '读取公开场馆目录') }}</button>
        <div v-if="venues.length" class="ct-form-grid">
          <label><span>场馆/项目</span><select v-model="chosenVenue"><option v-for="venue in venues" :key="venue.id" :value="venue">{{ venue.campus }} · {{ venue.label }}</option></select></label>
          <label><span>日期</span><input v-model="venueDate" type="date" /></label>
        </div>
        <button v-if="venues.length" class="btn block ghost" :disabled="venueBusy || !chosenVenue" @click="loadVenueStatus">查询状态</button>
        <div v-if="venueCapturedAt" class="small muted">目录来源：MOTION 公开页面 · {{ venueQuality === 'cached' ? '缓存/可能过期' : '实时' }} · {{ new Date(venueCapturedAt).toLocaleString() }}</div>
        <div v-if="venueStatus" class="ct-status-table">
          <div class="ct-status-head"><b>{{ venueStatus.venue.label }}</b><span>{{ venueStatus.date }} · {{ venueStatus.place }}</span></div>
          <div v-for="slot in venueStatus.slots" :key="slot.time" class="ct-slot"><b>{{ slot.time }}</b><div><span v-for="cell in slot.courts" :key="cell.court" class="ct-state" :class="'state-' + cell.state">{{ cell.court }} · {{ venueStateLabel(cell.state) }}</span></div></div>
          <div v-if="!venueStatus.slots.length" class="empty small">没有识别到状态表，请以场馆原页面为准。</div>
        </div>
      </template>

      <template v-else-if="panel === 'fitness'">
        <div class="ct-chips"><button class="chip" :class="{ on: fitness.gender === 'male' }" @click="fitness.gender = 'male'">男</button><button class="chip" :class="{ on: fitness.gender === 'female' }" @click="fitness.gender = 'female'">女</button><button class="chip" :class="{ on: fitness.grade === '12' }" @click="fitness.grade = '12'">大一/大二</button><button class="chip" :class="{ on: fitness.grade === '34' }" @click="fitness.grade = '34'">大三/大四</button></div>
        <div class="ct-form-grid ct-fitness-grid">
          <label><span>身高 cm</span><input v-model="fitness.heightCm" type="number" placeholder="170" /></label><label><span>体重 kg</span><input v-model="fitness.weightKg" type="number" placeholder="65" /></label>
          <label><span>肺活量 mL</span><input v-model="fitness.vitality" type="number" placeholder="4500" /></label><label><span>50 米 秒</span><input v-model="fitness.run50" type="number" step="0.1" placeholder="7.5" /></label>
          <label><span>坐位体前屈 cm</span><input v-model="fitness.flex" type="number" step="0.1" placeholder="15" /></label><label><span>立定跳远 cm</span><input v-model="fitness.jump" type="number" placeholder="240" /></label>
          <label><span>{{ fitness.gender === 'male' ? '引体向上 次' : '仰卧起坐 次' }}</span><input v-model="fitness.strength" type="number" placeholder="12" /></label>
          <label><span>{{ fitness.gender === 'male' ? '1000 米' : '800 米' }}</span><div class="ct-time"><input v-model="fitness.enduranceMin" type="number" placeholder="4" /><i>分</i><input v-model="fitness.enduranceSec" type="number" placeholder="30" /><i>秒</i></div></label>
        </div>
        <div v-if="fitnessResult" class="card ct-fitness-result"><div class="ct-total"><strong>{{ fitnessResult.total.toFixed(1) }}</strong><b>{{ fitnessResult.level }}</b></div><div class="small muted">标准分 {{ fitnessResult.standard.toFixed(1) }} + 附加分 {{ fitnessResult.bonus }} · BMI {{ fitnessResult.bmiValue.toFixed(1) }}</div><div class="ct-score-rows"><div v-for="row in fitnessRows" :key="String(row[0])"><span>{{ row[0] }} <small>{{ row[2] }}</small></span><b>{{ row[1] }}</b></div></div></div>
        <div v-else class="ct-note">填写全部项目后自动计算。结果是本机辅助估算，不是学校或国家平台的正式认定。</div>
      </template>

      <template v-else-if="panel === 'exams'">
        <div class="ct-note">直接向教务查询考试安排，不用自己点菜单。学期按下面选的来。</div>
        <div class="ct-form-grid">
          <label><span>学号</span><input v-model="jwUsername" placeholder="教务系统学号" /></label>
          <label><span>教务密码</span><input v-model="jwPassword" type="password" placeholder="仅本次查询使用" /></label>
          <label><span>学期</span><select v-model.number="jwSemester"><option :value="1">第一学期</option><option :value="2">第二学期</option><option :value="3">小学期</option></select></label>
        </div>
        <button class="btn block" :disabled="examBusy" @click="queryExams">{{ examBusy ? '查询中…' : '查询考试安排' }}</button>
        <div v-if="exams.length" class="ct-list">
          <div v-for="(exam, i) in exams" :key="i" class="ct-row">
            <div class="grow">
              <b>{{ exam.name }}</b>
              <span>{{ compactParts([exam.type, exam.time, exam.campus, exam.room]) }}</span>
              <small>{{ compactParts([exam.seat ? '座位 ' + exam.seat : '', exam.form, exam.remark]) }}</small>
            </div>
          </div>
        </div>
        <div v-else class="empty small">尚未查询。填好账号后点查询。</div>
        <div class="small muted">密码只随本次请求发给本机服务端，不入库、不写日志；关闭页面即清除。</div>
      </template>

      <template v-else-if="panel === 'grades'">
        <div class="ct-note">数值来自教务「学业情况查询」页面，包含全部学期，学校已经算好，这里只做展示，不重新计算。</div>
        <div class="ct-form-grid">
          <label><span>学号</span><input v-model="jwUsername" placeholder="教务系统学号" /></label>
          <label><span>教务密码</span><input v-model="jwPassword" type="password" placeholder="仅本次查询使用" /></label>
        </div>
        <button class="btn block" :disabled="gradeBusy" @click="queryGrades">{{ gradeBusy ? '读取中…' : '读取学业情况' }}</button>
        <div v-if="gradePairs.length" class="ct-pairs">
          <div v-for="pair in gradePairs" :key="pair.label" class="ct-pair"><span>{{ pair.label }}</span><b>{{ pair.value }}</b></div>
        </div>
        <div v-for="(table, ti) in gradeTables" :key="ti" class="ct-table-wrap">
          <table class="ct-table"><tr v-for="(row, ri) in table" :key="ri"><td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td></tr></table>
        </div>
        <div v-if="!gradePairs.length && !gradeTables.length" class="empty small">尚未读取。填好学号和密码后点上面的按钮。</div>
        <div class="small muted">密码只随本次请求发给本机服务端，不入库、不写日志；关闭页面即清除。</div>
      </template>

      <template v-else-if="panel === 'rooms'">
        <div class="ct-note">选好周次、星期和节次，直接向教务查询，不用再自己点菜单。</div>
        <div class="ct-form-grid">
          <label><span>学号</span><input v-model="jwUsername" placeholder="教务系统学号" /></label>
          <label><span>教务密码</span><input v-model="jwPassword" type="password" placeholder="仅本次查询使用" /></label>
          <label><span>学期</span><select v-model.number="jwSemester"><option :value="1">第一学期</option><option :value="2">第二学期</option><option :value="3">小学期</option></select></label>
        </div>
        <div class="ct-form-grid">
          <label><span>周次</span><select v-model.number="roomWeek"><option v-for="(w, i) in weekOptions" :key="i" :value="i + 1">{{ w }}</option></select></label>
          <label><span>星期</span><select v-model.number="roomWeekday"><option v-for="(d, i) in WEEKDAY_LABELS" :key="i" :value="i + 1">{{ d }}</option></select></label>
          <label><span>节次</span><select v-model.number="roomPeriod"><option v-for="(p, i) in PERIOD_PRESETS" :key="i" :value="i">{{ p.label }}</option></select></label>
        </div>
        <button class="btn block" :disabled="roomBusy" @click="queryFreeClassrooms">{{ roomBusy ? '查询中…' : '查询空闲教室' }}</button>
        <div class="ct-form-grid"><label><span>在结果里筛选</span><input v-model="roomKeyword" placeholder="教学楼 / 教室 / 类型" /></label></div>
        <div v-if="rooms.length" class="ct-list"><div v-for="room in filteredRooms" :key="room.id" class="ct-row"><div class="grow"><b>{{ room.room }}</b><span>{{ compactParts([room.campus, room.building, room.type]) }}</span></div><em>{{ room.capacity ? room.capacity + ' 座' : '容量未知' }}</em></div></div>
        <div v-else class="empty small">尚未查询。填好账号后选条件点查询。</div>
        <div class="small muted">密码只随本次请求发给本机服务端，不入库、不写日志；关闭页面即清除。</div>
      </template>

      <div v-if="jwError" class="card ct-message ct-error">{{ jwError }}</div>
      <div v-if="jwSteps.length" class="card ct-diag">
        <div class="ct-diag-title">诊断信息</div>
        <div v-for="(line, i) in jwSteps" :key="i" class="ct-diag-line">{{ line }}</div>
      </div>
      <div v-if="status" class="card ct-message">{{ status }}</div>
    </main>
  </div>
</template>

<style scoped>
.ct-shell { position: fixed; inset: 0; z-index: 180; background: var(--bg); color: var(--ink); display: flex; flex-direction: column; }
.ct-head { flex: none; display: flex; align-items: center; gap: 10px; padding: calc(10px + var(--safe-t)) 12px 10px; background: var(--card); border-bottom: 1px solid var(--line); }
.ct-back { width: 34px; height: 34px; border-radius: 11px; background: var(--soft-2); color: var(--ink); font-size: 26px; line-height: 1; }
.ct-title { font-size: 18px; font-weight: 800; }.ct-sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
.ct-body { flex: 1; overflow: auto; padding: 14px 14px calc(24px + var(--safe-b)); }
.ct-hero { background: linear-gradient(140deg, var(--brand), #7257c8); color: #fff; padding: 18px; border-radius: 18px; display: flex; flex-direction: column; gap: 5px; }.ct-hero b { font-size: 19px; }.ct-hero span { font-size: 12px; opacity: .86; line-height: 1.6; }
.ct-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-top: 12px; }.ct-tile { text-align: left; padding: 14px; border-radius: 15px; background: var(--card); box-shadow: var(--shadow); color: var(--ink); display: flex; flex-direction: column; gap: 5px; }.ct-tile:last-child { grid-column: 1 / -1; }.ct-tile.disabled { opacity: .48; box-shadow: none; }.ct-icon { font-size: 25px; }.ct-tile b { font-size: 14px; }.ct-tile small { color: var(--muted); line-height: 1.4; }
.ct-pairs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 12px; }
.ct-pair { padding: 10px 12px; border-radius: 12px; background: var(--card); box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 4px; }
.ct-pair span { font-size: 11px; color: var(--muted); line-height: 1.3; }
.ct-pair b { font-size: 17px; color: var(--brand); }
.ct-table-wrap { margin-top: 12px; overflow-x: auto; border-radius: 12px; background: var(--card); box-shadow: var(--shadow); }
.ct-table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
.ct-table td { padding: 8px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.ct-table tr:last-child td { border-bottom: none; }
.ct-table tr:first-child td { font-weight: 700; color: var(--ink); background: var(--soft); }
.ct-note { margin-top: 12px; padding: 11px 12px; border-radius: 12px; background: var(--soft); color: var(--muted); font-size: 12px; line-height: 1.65; }
.ct-search { display: flex; gap: 8px; margin-bottom: 10px; }.ct-search input { flex: 1; min-width: 0; }
.ct-map { position: relative; height: 58vh; min-height: 410px; border-radius: 18px; overflow: hidden; background: linear-gradient(135deg,#e8f2e1,#f5ead4); border: 1px solid var(--line); }.ct-road { position: absolute; background: rgba(255,255,255,.72); border: 1px solid rgba(140,130,100,.18); }.ct-road-a { width: 12%; height: 120%; left: 52%; top: -10%; transform: rotate(-8deg); }.ct-road-b { width: 110%; height: 8%; left: -5%; top: 56%; transform: rotate(3deg); }.ct-mark { position: absolute; transform: translate(-50%,-50%); z-index: 2; max-width: 72px; padding: 4px 6px; border-radius: 8px; background: rgba(255,255,255,.94); color: #263238; font-size: 9px; box-shadow: 0 2px 7px rgba(20,30,40,.18); white-space: nowrap; }.ct-mark span { display: block; width: 8px; height: 8px; margin: 0 auto 2px; border-radius: 3px; background: #4e7bd6; }.ct-mark.kind-dorm span { background:#8b79c8; }.ct-mark.kind-dining span { background:#db8c35; }.ct-mark.kind-sports span { background:#2b9a74; }.ct-mark.active { outline: 3px solid var(--brand); z-index: 5; font-weight: 800; }.ct-mark.dim { opacity: .23; }.ct-north { position:absolute; right:10px; top:10px; padding:5px 8px; border-radius:9px; background:rgba(255,255,255,.86); font-size:11px; font-weight:800; }.ct-map-detail { margin-top: 10px; display: flex; flex-direction: column; gap: 4px; }.ct-map-detail span { color: var(--muted); font-size: 12px; }
.ct-form-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 9px; margin: 12px 0; }.ct-form-grid label { display: flex; flex-direction: column; gap: 5px; font-size: 11px; color: var(--muted); }.ct-form-grid label:only-child { grid-column: 1 / -1; }.ct-form-grid input,.ct-form-grid select,.ct-search input { width:100%; padding:10px; border:1px solid var(--line); border-radius:10px; background:var(--field); color:var(--ink); }.ct-chips { display:flex; gap:7px; flex-wrap:wrap; margin-bottom:10px; }.ct-time { display:grid; grid-template-columns:1fr auto 1fr auto; gap:4px; align-items:center; }.ct-time i { font-style:normal; }
.ct-fitness-result { margin-top: 12px; }.ct-total { display:flex; justify-content:space-between; align-items:center; }.ct-total strong { font-size:38px; color:var(--brand); }.ct-total b { padding:5px 10px; border-radius:999px; background:var(--tint); color:var(--brand); }.ct-score-rows { margin-top:10px; }.ct-score-rows div { display:flex; justify-content:space-between; padding:7px 0; border-top:1px solid var(--line); font-size:12px; }.ct-score-rows small { color:var(--muted); }
.ct-list,.ct-targets,.ct-status-table { margin-top: 12px; }.ct-row { display:flex; gap:9px; align-items:center; padding:10px 0; border-bottom:1px solid var(--line); }.ct-row .grow { min-width:0; display:flex; flex-direction:column; gap:3px; }.ct-row b { font-size:13px; }.ct-row span,.ct-row small { font-size:11px; color:var(--muted); line-height:1.45; }.ct-row em { font-size:11px; color:var(--brand); font-style:normal; white-space:nowrap; }
.ct-warning { padding:12px; border-radius:13px; background:#fff3dc; color:#704d16; display:flex; flex-direction:column; gap:4px; }.ct-warning span { font-size:11.5px; line-height:1.6; }.ct-message { margin-top:12px; font-size:12px; line-height:1.6; }.ct-error { color:#a33a32; background:#fde9e7; border:1px solid #f3cfcb; }
.ct-diag { margin-top:10px; font-size:11px; line-height:1.7; color:var(--muted); word-break:break-all; }
.ct-diag-title { font-weight:700; color:var(--ink); margin-bottom:4px; }
.ct-diag-line { padding:2px 0; border-top:1px dashed var(--line); }.ct-status-head { display:flex; justify-content:space-between; gap:8px; padding:10px 0; }.ct-status-head span { color:var(--muted); font-size:11px; }.ct-slot { padding:9px 0; border-top:1px solid var(--line); }.ct-slot>b { font-size:12px; }.ct-slot>div { display:flex; flex-wrap:wrap; gap:5px; margin-top:6px; }.ct-state { padding:4px 7px; border-radius:8px; font-size:10px; background:var(--soft); }.state-available { color:#167447; background:#e4f6eb; }.state-occupied,.state-closed { color:#a33a32; background:#fde9e7; }
@media (max-width: 360px) { .ct-form-grid { grid-template-columns:1fr; }.ct-map { min-height:360px; } }
</style>
