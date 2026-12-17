/**
 * 존재 이유: 하루 기록을 받아 "오늘의 회복 예산(0~100), 신호등, 경고"를 계산한다.
 * 개별 숫자를 나열하는 대신 여러 부하가 겹친 총 부하와 남은 여유분을 한 번에 보여 주기 위한 것.
 * 점수·문턱·문구는 rules.js에서 읽고, 여기에는 계산 순서만 둔다.
 * 화면(app.js)과 독립이라 브라우저와 Node 테스트 양쪽에서 같은 결과가 나온다.
 *
 * 계산 순서: 진단 상태 → 오늘 사실(facts) → 회복(+) → 부하(-, 전날 이월 포함) → 위험 조합(-)
 *          → 수치 기준 예산(objective) → 체감 반영 → 괴리 상한 → 진단 상한 → 신호등
 *          → 오늘의 권장 한도 → 입력 정확도
 */
(function (g) {
  'use strict';

  const NS = (g.BodySignal = g.BodySignal || {});

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const num = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
  const round1 = (v) => Math.round(v * 10) / 10;

  // 날짜는 'YYYY-MM-DD' 문자열. 시간대 영향을 받지 않게 UTC로만 계산한다.
  const toUTC = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const addDays = (s, n) => new Date(toUTC(s) + n * 864e5).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((toUTC(a) - toUTC(b)) / 864e5);

  /* ---------- 규칙 조건 평가 ---------- */

  // 값이 없는(null) fact는 어떤 조건도 만족하지 못한다. 입력 없음을 위험으로 읽지 않기 위해서.
  function test(cond, facts) {
    if (cond.all) return cond.all.every((c) => test(c, facts));
    if (cond.any) return cond.any.some((c) => test(c, facts));
    const v = facts[cond.f];
    if (v == null) return false;
    switch (cond.op) {
      case 'eq': return v === cond.v;
      case 'gte': return v >= cond.v;
      case 'lte': return v <= cond.v;
      case 'gt': return v > cond.v;
      case 'lt': return v < cond.v;
      default: return false;
    }
  }

  const fill = (text, vars) =>
    text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? m : typeof vars[k] === 'number' ? round1(vars[k]) : vars[k]));

  /* ---------- 기준선 ---------- */

  // 기준 안정시 심박을 직접 안 넣었을 때, 직전 14일 중앙값을 쓴다(5일 이상 있을 때만).
  // skip(날짜, 기록)이 참인 날(아픈 날 등)은 빼서, 아픈 동안 기준이 같이 올라가지 않게 한다.
  function autoBaseline(records, date, skip) {
    const vals = [];
    for (let i = 1; i <= 14; i++) {
      const d = addDays(date, -i);
      const rec = records[d];
      if (skip && rec && skip(d, rec)) continue;
      const v = num(rec?.auto?.rhr);
      if (v != null) vals.push(v);
    }
    if (vals.length < 5) return null;
    vals.sort((a, b) => a - b);
    const mid = vals.length >> 1;
    return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  }

  /* ---------- 진단 상태 ---------- */

  const hasViral = (rec, rules) => (rec?.feel?.tags || []).some((id) => rules.tags.find((t) => t.id === id)?.viral);

  // 급성 진단 기간~완충 기간에 든 날인지. 이런 날의 심박은 평소 기준 계산에서 뺀다.
  function inAcuteWindow(d, diagnoses, rules) {
    return (diagnoses || []).some((x) => {
      if (x.type === 'chronic' || !x.startDate || d < x.startDate) return false;
      const end = addDays(x.startDate, Math.max(1, +x.durationDays || 1) - 1 + Math.max(1, +(x.returnBufferDays ?? rules.diagnosis.defaultReturnBufferDays)));
      return d <= end;
    });
  }

  function isRecovered(rec, cond, baseline) {
    if (!rec) return false;
    const feel = num(rec.feel?.score);
    const rhr = num(rec.auto?.rhr);
    if (feel == null || feel < cond.feelMin) return false;
    if (baseline != null && (rhr == null || rhr - baseline > cond.rhrDeltaMax)) return false; // 기준이 있으면 심박 확인까지 해야 회복
    return true;
  }

  /**
   * 존재 이유: 병원 진단 이력이 오늘 얼마나 엄격하게 적용되는지 정한다.
   * 급성은 기간 중 엄격 → 기간이 끝났는데 체감·심박이 안 돌아왔으면 완충 기간(점점 느슨) → 정상.
   * 만성은 직접 종료할 때까지 일정한 엄격도로 추적 관리.
   * 반환 strictness는 0~1이며 예산 상한·감점 배수·신호등 문턱에 곱해진다.
   */
  function diagnosisPhase(diag, date, records, profile, rules) {
    const R = rules.diagnosis;
    const none = { phase: 'none', strictness: 0 };
    if (!diag.startDate || date < diag.startDate) return none;
    if (diag.resolvedOn && date >= diag.resolvedOn) return { phase: 'resolved', strictness: 0, reason: 'manual' };

    if (diag.type === 'chronic') {
      return { phase: 'tracking', strictness: R.chronicStrictness };
    }

    const days = Math.max(1, +diag.durationDays || 1);
    const end = addDays(diag.startDate, days - 1);
    if (date <= end) return { phase: 'active', strictness: 1, daysLeft: diffDays(end, date) + 1 };

    const cond = { ...R.defaultReturnCondition, ...(diag.returnCondition || {}) };
    const buffer = Math.max(1, +(diag.returnBufferDays ?? R.defaultReturnBufferDays));
    // 회복 비교 기준은 진단 시작 전 14일로 고정한다(아픈 동안의 심박이 기준에 섞이지 않게)
    const base = num(profile.baselineRhr) ?? autoBaseline(records, diag.startDate, (d, rec) => hasViral(rec, rules));
    const lastCheck = addDays(end, buffer);
    for (let d = addDays(end, 1); d <= date && d <= lastCheck; d = addDays(d, 1)) {
      if (isRecovered(records[d], cond, base)) return { phase: 'resolved', strictness: 0, reason: 'recovered' };
    }

    const after = diffDays(date, end); // 기간 종료 다음 날 = 1
    if (after > buffer) return { phase: 'resolved', strictness: 0, reason: 'buffer_end' };
    const s = R.returnBufferStart * (1 - (after - 1) / buffer);
    return { phase: 'returning', strictness: s, daysLeft: buffer - after + 1 };
  }

  /* ---------- 오늘 사실(facts) ---------- */

  function buildFacts(date, records, profile, rules, th, diagnoses) {
    const rec = records[date] || {};
    const a = rec.auto || {};
    const q = rec.quick || {};
    const f = rec.feel || {};
    const levelOf = (group, id) => rules.options[group].find((o) => o.id === id)?.level ?? null;

    const sleepHours = num(a.sleepHours);
    const sleepScore = num(a.sleepScore);
    const rhr = num(a.rhr);
    const baseline = num(profile.baselineRhr) ?? autoBaseline(records, date, (d, r) => hasViral(r, rules) || inAcuteWindow(d, diagnoses, rules));
    const rhrDelta = rhr != null && baseline != null ? rhr - baseline : null;
    const stress = num(q.stress);
    const tags = Array.isArray(f.tags) ? f.tags : [];
    const exerciseLevel = levelOf('exercise', q.exercise);

    const sleepKnown = sleepHours != null || sleepScore != null;
    const sleepPoor = sleepKnown ? (sleepHours != null && sleepHours < th.sleepPoorHours) || (sleepScore != null && sleepScore < th.sleepPoorScore) : null;

    const F = rules.fatigue;
    let debt = 0;
    for (let i = 0; i < F.windowDays; i++) {
      const h = num(records[addDays(date, -i)]?.auto?.sleepHours);
      if (h != null) debt += Math.max(0, F.targetSleepHours - h);
    }

    const prevQ = records[addDays(date, -1)]?.quick || {};
    const prevHard = levelOf('exercise', prevQ.exercise) === 3;

    const facts = {
      date,
      sleepHours, sleepScore, rhr, baseline, rhrDelta,
      steps: num(a.steps),
      wakeRefreshed: num(q.wakeRefreshed),
      exerciseLevel,
      exerciseMinutes: num(q.exerciseMinutes),
      caffeineLevel: levelOf('caffeine', q.caffeine),
      alcoholLevel: levelOf('alcohol', q.alcohol),
      stress,
      stressHigh: stress == null ? null : stress >= th.stressHigh,
      rhrWarn: rhrDelta == null ? null : rhrDelta >= th.rhrWarnDelta,
      sleepPoor,
      sleepKnown,
      sleepDebt: debt,
      fatigue: debt >= F.debtLimitHours || tags.includes(F.tagId),
      hardStreak: exerciseLevel === 3 && prevHard,
      prevAlcoholLevel: levelOf('alcohol', prevQ.alcohol),
      feel: num(f.score),
      tags,
      tagCount: tags.length,
      hasViralTag: tags.some((id) => rules.tags.find((t) => t.id === id)?.viral),
    };
    for (const t of rules.tags) facts['tag_' + t.id] = tags.includes(t.id);
    return facts;
  }

  /* ---------- 원시 부하 ---------- */

  // 진단 배수를 곱하기 전 운동·카페인·음주·스트레스 점수. 오늘 계산과 전날 이월 계산이 같이 쓴다.
  function rawLoads(q, rules) {
    const L = rules.loads;
    const exBase = L.exercise.points[q.exercise] || 0;
    const mins = num(q.exerciseMinutes);
    const exFactor = exBase > 0 && mins != null ? clamp(mins / L.exercise.minutes.ref, L.exercise.minutes.min, L.exercise.minutes.max) : 1;
    const stress = num(q.stress);
    return {
      exercise: exBase * exFactor,
      caffeine: L.caffeine[q.caffeine] || 0,
      alcohol: L.alcohol[q.alcohol] || 0,
      stress: stress != null ? (stress - 1) * L.stress.perLevel : 0,
    };
  }

  /* ---------- 하루 계산 ---------- */

  /**
   * 존재 이유: 하루치 회복 예산과 신호등을 만든다(이 파일의 입구).
   * state = { records: {날짜: 기록}, profile: {baselineRhr}, diagnoses: [...] }
   */
  function computeDay(date, state, rules = NS.rules) {
    const records = state.records || {};
    const profile = state.profile || {};
    const rec = records[date] || {};

    // 1) 진단 상태와 그에 따른 엄격화
    const dx = (state.diagnoses || [])
      .map((diag) => ({ diag, ...diagnosisPhase(diag, date, records, profile, rules) }))
      .filter((x) => x.phase !== 'none');
    const live = dx.filter((x) => x.strictness > 0);
    const cat = (x) => rules.diagnosis.categories[x.diag.category] || { capDrop: 0, multipliers: {}, thresholds: {}, watch: [] };
    const strict = live.reduce((m, x) => Math.max(m, x.strictness), 0);
    const mult = (key) => live.reduce((m, x) => Math.max(m, 1 + ((cat(x).multipliers[key] || 1) - 1) * x.strictness), 1);
    const capDrop = live.reduce((m, x) => Math.max(m, cat(x).capDrop * x.strictness), 0);
    const cap = 100 - capDrop;

    const th = { ...rules.thresholds };
    for (const x of live) {
      const t = cat(x).thresholds || {};
      if (t.rhrWarnDelta != null) th.rhrWarnDelta = Math.min(th.rhrWarnDelta, t.rhrWarnDelta);
      if (t.sleepPoorHours != null) th.sleepPoorHours = Math.max(th.sleepPoorHours, t.sleepPoorHours);
      if (t.stressHigh != null) th.stressHigh = Math.min(th.stressHigh, t.stressHigh);
    }

    // 2) 오늘 사실
    const facts = buildFacts(date, records, profile, rules, th, state.diagnoses);
    const breakdown = [];
    const warnings = [];
    const add = (key, label, points, group, note) => {
      const p = round1(points);
      if (p !== 0) breakdown.push({ key, label, points: p, group, note });
    };

    // 3) 회복(+): 수면·휴식·안정시 심박
    const R = rules.recovery;
    const S = R.sleep;
    const part = (val, max, ratio) => (val == null ? max * S.neutralRatio : max * clamp(ratio, 0, 1));
    const sleepMax = S.hoursMax + S.scoreMax + S.refreshedMax;
    const sleepRaw =
      part(facts.sleepHours, S.hoursMax, (facts.sleepHours - S.hoursZero) / (S.hoursFull - S.hoursZero)) +
      part(facts.sleepScore, S.scoreMax, facts.sleepScore / 100) +
      part(facts.wakeRefreshed, S.refreshedMax, (facts.wakeRefreshed - 1) / 4);
    const sleepMult = mult('sleep');
    const sleepPts = clamp(sleepMax - (sleepMax - sleepRaw) * sleepMult, 0, sleepMax);
    add('sleep', '수면', sleepPts, 'recovery', sleepMult > 1 ? '진단 관리 중이라 수면 부족 감점이 커짐' : undefined);

    add('rest', '휴식', R.rest[rec.quick?.exercise] || 0, 'recovery');

    if (facts.rhrDelta != null) {
      const r = R.rhr;
      const d = facts.rhrDelta;
      if (d <= r.goodAtOrBelow) add('rhr', '안정시 심박', r.goodPoints, 'recovery');
      else if (d <= r.okAtOrBelow) add('rhr', '안정시 심박', r.okPoints, 'recovery');
      else if (d > r.penaltyFromDelta) {
        const m = mult('rhr');
        add('rhr', '안정시 심박 상승', -Math.min(r.penaltyMax, (d - r.penaltyFromDelta) * r.penaltyPerBpm) * m, 'recovery', m > 1 ? '진단 관리 중이라 감점이 커짐' : undefined);
      }
      if (facts.rhrWarn) {
        warnings.push({ id: 'rhr_warn', kind: 'data', level: 'warn', title: '안정시 심박 상승', message: fill('안정시 심박이 평소보다 {rhrDelta}bpm 높습니다. 회복이 덜 됐거나 몸에 부담이 있다는 신호일 수 있습니다.', facts) });
      }
    }
    const recoverySum = rules.recovery.base + breakdown.reduce((s, b) => s + b.points, 0);

    // 4) 부하(-): 운동·카페인·음주·스트레스·걸음 수
    const L = rules.loads;
    const q = rec.quick || {};
    let loadSum = 0;
    const load = (key, label, points, mkey) => {
      const m = mult(mkey);
      const p = points * m;
      loadSum += p;
      add(key, label, -p, 'load', m > 1 && p > 0 ? '진단 관리 중이라 감점이 커짐' : undefined);
    };
    const raw = rawLoads(q, rules);
    load('exercise', '운동', raw.exercise, 'exercise');
    load('caffeine', '카페인', raw.caffeine, 'caffeine');
    load('alcohol', '음주', raw.alcohol, 'alcohol');
    load('stress', '스트레스', raw.stress, 'stress');
    const stepTier = facts.steps == null ? 0 : L.steps.filter((t) => facts.steps >= t.from).reduce((m, t) => Math.max(m, t.points), 0);
    load('steps', '많은 걸음 수', stepTier, 'steps');

    const prevRec = records[addDays(date, -1)];
    if (prevRec?.quick) {
      const CO = rules.carryover;
      const prev = rawLoads(prevRec.quick, rules);
      const sum = Object.keys(CO.ratio).reduce((s, k) => s + (prev[k] || 0) * CO.ratio[k] * mult(k), 0);
      const carry = Math.min(CO.max, sum);
      loadSum += carry;
      add('carryover', CO.label, -carry, 'load', CO.note);
    }

    // 5) 위험 조합(-)
    const comboMult = mult('combo');
    let comboSum = 0;
    for (const c of rules.combos) {
      if (!test(c.when, facts)) continue;
      const base = typeof c.points === 'number' ? c.points : c.points.map[facts[c.points.by]] || 0;
      const p = base * comboMult;
      comboSum += p;
      add(c.id, c.title, -p, 'combo');
      warnings.push({ id: c.id, kind: 'combo', level: 'warn', title: c.title, message: c.message });
    }
    const st = rules.stack;
    const hit = st.factors.filter((x) => test(x.when, facts));
    if (hit.length >= st.startAt) {
      const p = (hit.length - st.startAt + 1) * st.perExtra * comboMult;
      comboSum += p;
      add(st.id, st.title, -p, 'combo');
      warnings.push({ id: st.id, kind: 'combo', level: 'warn', title: st.title, message: fill(st.message, { stackCount: hit.length, stackList: hit.map((x) => x.label).join(', ') }) });
    }

    // 6) 수치 기준 예산 → 체감 반영 → 괴리 상한
    const objective = clamp(recoverySum - loadSum - comboSum, 0, 100);
    const gfacts = { ...facts, objective };
    const gapLimits = [];

    const F = rules.feel;
    let feelPts = 0;
    if (facts.feel != null) feelPts += F.scorePoints[facts.feel] || 0;
    const tagPts = facts.tags.reduce((s, id) => s + (rules.tags.find((t) => t.id === id)?.viral ? F.viralTagPoints : F.tagPoints), 0);
    feelPts += Math.max(F.tagFloor, tagPts);
    add('feel', '체감 컨디션', feelPts, 'feel');

    let capGap = 100;
    let gap = null;
    let hiddenDone = false;
    for (const r of rules.gap.rules) {
      if (r.kind === 'hidden_risk' && hiddenDone) continue;
      if (!test(r.when, gfacts)) continue;
      if (r.kind === 'hidden_risk') hiddenDone = true;
      if (r.cap != null) capGap = Math.min(capGap, r.cap);
      if (r.limits) gapLimits.push({ limits: r.limits, reason: r.title });
      gap = gap || { id: r.id, kind: r.kind };
      warnings.push({ id: r.id, kind: 'gap', level: r.level, title: r.title, message: r.message });
    }

    const rawTotal = recoverySum - loadSum - comboSum + feelPts;
    let budget = clamp(objective + feelPts, 0, 100);
    if (budget > capGap) {
      add('gap_cap', '괴리 경고 상한', capGap - budget, 'cap');
      budget = capGap;
    }
    if (budget > cap) {
      add('diag_cap', '진단 관리 상한', cap - budget, 'cap');
      budget = cap;
    }
    budget = Math.round(clamp(budget, 0, 100));

    // 7) 진단 경고(강화된 임계치로 판정)
    for (const x of live) {
      const c = cat(x);
      c.watch.forEach((w, i) => {
        if (!test(w.when, gfacts)) return;
        warnings.push({ id: `dx_${x.diag.id}_${i}`, kind: 'diagnosis', level: w.level, title: x.diag.name || c.label, message: fill(w.message, facts) });
      });
    }

    // 8) 신호등
    const S2 = rules.signal;
    const greenMin = Math.round(S2.greenMin + S2.strictShift.green * strict);
    const yellowMin = Math.round(S2.yellowMin + S2.strictShift.yellow * strict);
    let signal = budget >= greenMin ? 'green' : budget >= yellowMin ? 'yellow' : 'red';

    // 9) 입력 정확도(낮으면 초록불 보류)
    const C = rules.confidence;
    const have = {
      sleep: facts.sleepHours != null || facts.sleepScore != null,
      rhr: facts.rhrDelta != null,
      exercise: !!q.exercise, caffeine: !!q.caffeine, alcohol: !!q.alcohol,
      stress: facts.stress != null,
      feel: facts.feel != null,
    };
    const score = Object.entries(C.weights).reduce((s, [k, w]) => s + (have[k] ? w : 0), 0);
    const confLevel = score >= C.high ? 'high' : score >= C.medium ? 'medium' : 'low';
    const missingForGreen = C.greenRequires.filter((k) => !have[k]);
    const greenBlocked = signal === 'green' && ((confLevel === 'low' && C.lowBlocksGreen) || missingForGreen.length > 0);
    if (greenBlocked) signal = 'yellow';
    const level = greenBlocked ? C.blocked : S2.levels[signal];

    // 10) 오늘의 권장 한도: 신호등 기본값에 괴리·진단 한도를 겹쳐 가장 엄격한 쪽을 쓴다
    const LM = rules.limits;
    const sources = [{ limits: LM.bySignal[signal], reason: `신호등 ${level.label}` }, ...gapLimits];
    for (const x of live) {
      if (x.strictness >= LM.diagnosisMinStrictness && cat(x).limits) sources.push({ limits: cat(x).limits, reason: x.diag.name || cat(x).label });
    }
    const limits = LM.keys.map(({ key, label }) => {
      const opts = rules.options[key];
      const lv = (id) => opts.find((o) => o.id === id)?.level;
      let max = null;
      let reason = null;
      for (const src of sources) {
        const id = src.limits[key];
        if (id == null) continue;
        if (max == null || lv(id) < lv(max)) { max = id; reason = src.reason; }
      }
      const actual = q[key] ?? null;
      return {
        key, label, max,
        maxLabel: opts.find((o) => o.id === max)?.label,
        maxText: max == null ? null : LM.text[max] ?? `${opts.find((o) => o.id === max)?.label}${LM.text.suffix}`,
        actual,
        actualLabel: opts.find((o) => o.id === actual)?.label ?? null,
        over: actual != null && max != null && lv(actual) > lv(max),
        reason,
      };
    });

    const missing = [];
    if (facts.sleepHours == null) missing.push('수면 시간');
    if (facts.rhr == null) missing.push('안정시 심박');
    if (!q.exercise) missing.push('운동');
    if (!q.caffeine) missing.push('카페인');
    if (!q.alcohol) missing.push('음주');
    if (facts.stress == null) missing.push('스트레스');
    if (facts.feel == null) missing.push('체감 점수');

    return {
      date,
      budget,
      objective: Math.round(objective),
      cap: cap < 100 ? Math.round(cap) : null,
      signal,
      signalLabel: level.label,
      guide: level.guide,
      thresholds: { green: greenMin, yellow: yellowMin },
      breakdown,
      warnings,
      gap,
      diagnoses: dx.map((x) => ({
        id: x.diag.id,
        name: x.diag.name,
        category: x.diag.category,
        categoryLabel: rules.diagnosis.categories[x.diag.category]?.label,
        phase: x.phase,
        phaseLabel: rules.diagnosis.phaseLabels[x.phase],
        strictness: round1(x.strictness),
        daysLeft: x.daysLeft,
        reason: x.reason,
      })),
      limits,
      overdraft: budget === 0 && rawTotal < 0 ? Math.round(-rawTotal) : 0, // 0점일 때만: 0점끼리 얼마나 넘쳤는지 구분
      confidence: { level: confLevel, label: C.labels[confLevel], score, greenBlocked },
      missing,
      hasRecord: Object.keys(rec).length > 0,
      facts,
    };
  }

  /* ---------- 추이 ---------- */

  /**
   * 존재 이유: 날짜별·주간별로 어떤 날이 무겁고 어떤 조합이 반복되는지 패턴을 보여 준다.
   * 기록이 없는 날은 계산하지 않고 빈 칸으로 둔다.
   */
  function buildTrend(endDate, days, state, rules = NS.rules) {
    const list = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = addDays(endDate, -i);
      const rec = state.records?.[date];
      list.push(rec && Object.keys(rec).length ? computeDay(date, state, rules) : { date, empty: true });
    }
    const filled = list.filter((d) => !d.empty);
    const counts = { green: 0, yellow: 0, red: 0 };
    const recur = {};
    for (const d of filled) {
      counts[d.signal]++;
      for (const w of d.warnings) {
        if (w.kind === 'diagnosis') continue;
        const e = (recur[w.id] = recur[w.id] || { id: w.id, title: w.title, count: 0 });
        e.count++;
      }
    }
    return {
      days: list,
      counts,
      average: filled.length ? Math.round(filled.reduce((s, d) => s + d.budget, 0) / filled.length) : null,
      recurring: Object.values(recur).sort((a, b) => b.count - a.count),
    };
  }

  Object.assign(NS, { computeDay, buildTrend, diagnosisPhase, autoBaseline, addDays, diffDays });
})(typeof globalThis !== 'undefined' ? globalThis : this);
