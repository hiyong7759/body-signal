/**
 * 존재 이유: 앱이 저장하는 데이터의 모양을 한곳에 정하고, 파일·붙여넣기로 들어오는 데이터를 안전하게 맞춘다.
 * 지금은 손으로 넣거나 CSV/JSON으로 가져오지만, 나중에 Health Connect·HealthKit 값도
 * 같은 모양(auto 계층)으로 채워 넣으면 되게 하려는 것.
 *
 * 저장 모양(state):
 *   profile:   { baselineRhr }                     평소 안정시 심박(비우면 직전 14일 중앙값)
 *   records:   { 'YYYY-MM-DD': 기록 }
 *   diagnoses: [ 진단 ]
 *
 * 기록(record) — 계층별로 나눠 둔다.
 *   auto:  { sleepHours, sleepScore, rhr, steps }                       계층1 기기·수동 수치
 *   quick: { exercise, exerciseMinutes, caffeine, alcohol, stress, wakeRefreshed }   계층2 초간편 입력
 *   feel:  { score(1~5), tags[] }                                       계층3 체감 컨디션
 *
 * 진단(diagnosis) — 계층4
 *   { id, name, category, type('acute'|'chronic'), startDate, durationDays,
 *     returnBufferDays, returnCondition{feelMin, rhrDeltaMax}, resolvedOn }
 */
(function (g) {
  'use strict';

  const NS = (g.BodySignal = g.BodySignal || {});
  const STORAGE_KEY = 'bodysignal.v1';

  // 실제로 있는 날짜이고 2000~2100년 사이일 때만 받는다(엉뚱한 날짜가 계산을 멈추거나 느리게 하지 않게)
  const isDate = (s) => {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const y = +s.slice(0, 4);
    if (y < 2000 || y > 2100) return false;
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  };
  const MAX_DAYS = 3650; // 진단 기간·완충 기간 상한(10년). 근거 없음 — 날짜 계산이 깨지지 않는 범위
  const ID_RE = /^[\w-]{1,40}$/; // 진단 id는 화면 속성에 들어가므로 영문·숫자·_- 만 허용
  const newId = () => 'dx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const num = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
  const clampInt = (v, lo, hi) => {
    const n = num(v);
    return n == null ? null : Math.min(hi, Math.max(lo, Math.round(n)));
  };

  function emptyState() {
    return { profile: { baselineRhr: null }, records: {}, diagnoses: [] };
  }

  // 외부에서 온 기록 한 건을 허용된 필드만 남기고 범위를 맞춘다. 비어 있으면 null.
  function normalizeRecord(raw, rules = NS.rules) {
    if (!raw || typeof raw !== 'object') return null;
    const opt = (group, id) => (rules.options[group].some((o) => o.id === id) ? id : undefined);
    const auto = {};
    const a = raw.auto || {};
    const sh = num(a.sleepHours); if (sh != null) auto.sleepHours = Math.min(24, Math.max(0, sh));
    const ss = num(a.sleepScore); if (ss != null) auto.sleepScore = Math.min(100, Math.max(0, ss));
    const rh = num(a.rhr); if (rh != null) auto.rhr = Math.min(220, Math.max(20, rh));
    const sp = num(a.steps); if (sp != null) auto.steps = Math.max(0, Math.round(sp));

    const quick = {};
    const q = raw.quick || {};
    if (opt('exercise', q.exercise)) quick.exercise = q.exercise;
    const em = num(q.exerciseMinutes); if (em != null) quick.exerciseMinutes = Math.min(600, Math.max(0, Math.round(em)));
    if (opt('caffeine', q.caffeine)) quick.caffeine = q.caffeine;
    if (opt('alcohol', q.alcohol)) quick.alcohol = q.alcohol;
    const st = clampInt(q.stress, 1, 5); if (st != null) quick.stress = st;
    const wr = clampInt(q.wakeRefreshed, 1, 5); if (wr != null) quick.wakeRefreshed = wr;

    const feel = {};
    const f = raw.feel || {};
    const fs = clampInt(f.score, 1, 5); if (fs != null) feel.score = fs;
    const tagIds = rules.tags.map((t) => t.id);
    const tags = Array.isArray(f.tags) ? f.tags.filter((t) => tagIds.includes(t)) : [];
    if (tags.length) feel.tags = [...new Set(tags)];

    const out = {};
    if (Object.keys(auto).length) out.auto = auto;
    if (Object.keys(quick).length) out.quick = quick;
    if (Object.keys(feel).length) out.feel = feel;
    return Object.keys(out).length ? out : null;
  }

  function normalizeDiagnosis(raw, rules = NS.rules) {
    if (!raw || !isDate(raw.startDate) || !rules.diagnosis.categories[raw.category]) return null;
    const d = {
      id: ID_RE.test(String(raw.id ?? '')) ? String(raw.id) : newId(),
      name: String(raw.name || rules.diagnosis.categories[raw.category].label).slice(0, 60),
      category: raw.category,
      type: raw.type === 'chronic' ? 'chronic' : 'acute',
      startDate: raw.startDate,
      durationDays: Math.min(MAX_DAYS, Math.max(1, Math.round(num(raw.durationDays) || 7))),
    };
    const buf = num(raw.returnBufferDays);
    if (buf != null) d.returnBufferDays = Math.min(MAX_DAYS, Math.max(1, Math.round(buf)));
    if (raw.returnCondition) {
      const fm = clampInt(raw.returnCondition.feelMin, 1, 5);
      const rd = num(raw.returnCondition.rhrDeltaMax);
      d.returnCondition = {};
      if (fm != null) d.returnCondition.feelMin = fm;
      if (rd != null) d.returnCondition.rhrDeltaMax = rd;
    }
    if (isDate(raw.resolvedOn)) d.resolvedOn = raw.resolvedOn;
    return d;
  }

  // JSON 가져오기·localStorage 복원 공용. 이상한 값은 버린다.
  function normalizeState(raw, rules = NS.rules) {
    const s = emptyState();
    if (!raw || typeof raw !== 'object') return s;
    s.profile.baselineRhr = num(raw.profile?.baselineRhr);
    for (const [date, r] of Object.entries(raw.records || {})) {
      if (!isDate(date)) continue;
      const rec = normalizeRecord(r, rules);
      if (rec) s.records[date] = rec;
    }
    const seen = new Set();
    s.diagnoses = (Array.isArray(raw.diagnoses) ? raw.diagnoses : [])
      .map((d) => normalizeDiagnosis(d, rules))
      .filter(Boolean)
      .map((d) => {
        if (seen.has(d.id)) d.id = newId(); // 같은 id가 둘이면 삭제·종료 버튼이 엉뚱한 진단을 건드린다
        seen.add(d.id);
        return d;
      });
    return s;
  }

  // 기록 한 건을 계층별로 덮어쓴다(들어온 필드만 바뀐다).
  function mergeRecord(base, incoming) {
    const out = { ...(base || {}) };
    for (const layer of ['auto', 'quick', 'feel']) {
      if (incoming?.[layer]) out[layer] = { ...(out[layer] || {}), ...incoming[layer] };
    }
    return out;
  }

  const CSV_COLUMNS = { date: 'date', sleephours: 'sleepHours', sleepscore: 'sleepScore', rhr: 'rhr', steps: 'steps' };

  /**
   * 존재 이유: 워치·헬스 앱에서 내보낸 수치를 붙여 넣어 자동 수집 계층(auto)만 채우게 한다.
   * 헤더: date,sleepHours,sleepScore,rhr,steps (순서 자유, 없는 열은 생략 가능)
   */
  function parseAutoCsv(text) {
    const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return { records: {}, skipped: lines.length ? 1 : 0, error: '헤더와 데이터 한 줄 이상이 필요합니다.' };
    const head = lines[0].split(',').map((h) => CSV_COLUMNS[h.trim().toLowerCase()] || null);
    if (!head.includes('date')) return { records: {}, skipped: 0, error: '헤더에 date 열이 없습니다.' };
    const records = {};
    let skipped = 0;
    for (const line of lines.slice(1)) {
      const cells = line.split(',');
      const row = {};
      head.forEach((k, i) => { if (k) row[k] = cells[i]?.trim(); });
      const rec = isDate(row.date) ? normalizeRecord({ auto: row }) : null;
      if (rec?.auto) records[row.date] = rec;
      else skipped++;
    }
    return { records, skipped };
  }

  function load(storage) {
    try {
      return normalizeState(JSON.parse(storage.getItem(STORAGE_KEY)));
    } catch (e) {
      return emptyState();
    }
  }
  const save = (storage, state) => storage.setItem(STORAGE_KEY, JSON.stringify(state));

  Object.assign(NS, { emptyState, normalizeRecord, normalizeDiagnosis, normalizeState, mergeRecord, parseAutoCsv, load, save, STORAGE_KEY });
})(typeof globalThis !== 'undefined' ? globalThis : this);
