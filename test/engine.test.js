// 엔진이 "겹침 경고·체감 괴리·진단 엄격화·완충 기간"을 약속대로 계산하는지 확인한다.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/rules.js');
require('../src/engine.js');
require('../src/model.js');
require('../src/samples.js');
const B = globalThis.BodySignal;

const TODAY = '2026-12-17';
const day = (rec, extra = {}) => ({
  records: { [TODAY]: rec },
  profile: { baselineRhr: 57 },
  diagnoses: [],
  ...extra,
});
const calm = {
  auto: { sleepHours: 7.8, sleepScore: 85, rhr: 57, steps: 8000 },
  quick: { exercise: 'light', exerciseMinutes: 30, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 },
  feel: { score: 4 },
};
const ids = (r) => r.warnings.map((w) => w.id);

test('여유 있는 날은 초록불이고 경고가 없다', () => {
  const r = B.computeDay(TODAY, day(calm));
  assert.equal(r.signal, 'green');
  assert.ok(r.budget >= 65 && r.budget <= 100);
  assert.deepEqual(ids(r), []);
});

test('입력이 하나도 없어도 죽지 않고 빠진 항목을 알려 준다', () => {
  const r = B.computeDay(TODAY, { records: {}, profile: {}, diagnoses: [] });
  assert.ok(r.budget >= 0 && r.budget <= 100);
  assert.equal(r.hasRecord, false);
  assert.ok(r.missing.includes('수면 시간'));
});

test('단일 요인보다 겹친 날이 합보다 더 많이 깎인다', () => {
  const alone = (patch) => B.computeDay(TODAY, day({ ...calm, quick: { ...calm.quick, ...patch } })).budget;
  const base = B.computeDay(TODAY, day(calm)).budget;
  const sum = base - alone({ alcohol: 'light' }) + (base - alone({ exercise: 'hard', exerciseMinutes: 45 })) + (base - alone({ stress: 4 }));
  const together = base - alone({ alcohol: 'light', exercise: 'hard', exerciseMinutes: 45, stress: 4 });
  assert.ok(together > sum, `겹침 ${together} > 단순합 ${sum}`);
});

test('음주 + 수면 부족 조합 경고', () => {
  const r = B.computeDay(TODAY, day({ ...calm, auto: { ...calm.auto, sleepHours: 5, sleepScore: 50 }, quick: { ...calm.quick, alcohol: 'heavy' } }));
  assert.ok(ids(r).includes('alcohol_short_sleep'));
});

test('고강도 운동 + 높은 스트레스 조합 경고', () => {
  const r = B.computeDay(TODAY, day({ ...calm, quick: { ...calm.quick, exercise: 'hard', stress: 5 } }));
  assert.ok(ids(r).includes('hard_exercise_high_stress'));
});

test('늦은 카페인 + 피로 누적 조합 경고(최근 수면 빚)', () => {
  const state = {
    records: {
      '2026-12-15': { auto: { sleepHours: 5 } },
      '2026-12-16': { auto: { sleepHours: 5 } },
      [TODAY]: { ...calm, quick: { ...calm.quick, caffeine: 'late' } },
    },
    profile: { baselineRhr: 57 },
    diagnoses: [],
  };
  const r = B.computeDay(TODAY, state);
  assert.ok(ids(r).includes('late_caffeine_fatigue'));
});

test('이틀 연속 고강도 경고', () => {
  const state = {
    records: { '2026-12-16': { quick: { exercise: 'hard' } }, [TODAY]: { ...calm, quick: { ...calm.quick, exercise: 'hard' } } },
    profile: { baselineRhr: 57 },
    diagnoses: [],
  };
  assert.ok(ids(B.computeDay(TODAY, state)).includes('consecutive_hard'));
});

test('요인이 3개 이상 겹치면 중첩 경고가 추가된다', () => {
  const s = B.SCENARIOS.find((x) => x.id === 'stack').record;
  const r = B.computeDay(TODAY, day(s));
  assert.ok(ids(r).includes('load_stack'));
  assert.notEqual(r.signal, 'green');
});

test('수치 양호 + 바이러스 태그 → 강제 휴식(빨간불, 상한 39)', () => {
  const s = B.SCENARIOS.find((x) => x.id === 'hidden').record;
  const r = B.computeDay(TODAY, day(s));
  assert.ok(r.objective >= 65, `수치 기준 예산이 좋아야 한다: ${r.objective}`);
  assert.equal(r.gap.id, 'hidden_viral');
  assert.ok(r.budget <= 39);
  assert.equal(r.signal, 'red');
});

test('수치 양호 + 체감 저하(태그 없음) → 노란불 이하로 제한', () => {
  const r = B.computeDay(TODAY, day({ ...calm, feel: { score: 2 } }));
  assert.equal(r.gap.id, 'hidden_feel');
  assert.ok(r.budget <= 59);
  assert.notEqual(r.signal, 'green');
});

test('수치 양호 + 태그 1개(체감 보통) → 경고만, 예산 상한은 없음', () => {
  const r = B.computeDay(TODAY, day({ ...calm, feel: { score: 4, tags: ['muscle_ache'] } }));
  assert.equal(r.gap.id, 'hidden_tag');
  assert.ok(!r.breakdown.some((b) => b.key === 'gap_cap'), '상한이 걸리면 안 된다');
  assert.ok(r.budget > 59);
});

test('수치 불량 + 체감 양호 → 버티는 상태 경고', () => {
  const s = B.SCENARIOS.find((x) => x.id === 'masked').record;
  const r = B.computeDay(TODAY, day({ ...s, quick: { ...s.quick, stress: 5, exercise: 'moderate', caffeine: 'afternoon' } }));
  assert.equal(r.gap?.id, 'masked');
});

test('진단 중에는 같은 날 점수가 낮아지고 상한이 생긴다', () => {
  const normal = B.computeDay(TODAY, day(calm));
  const dx = [{ id: 'a', name: '감기', category: 'infection', type: 'acute', startDate: TODAY, durationDays: 5 }];
  const strict = B.computeDay(TODAY, day(calm, { diagnoses: dx }));
  assert.equal(strict.cap, 55);
  assert.ok(strict.budget <= 55);
  assert.ok(strict.budget < normal.budget);
  assert.equal(strict.diagnoses[0].phase, 'active');
});

test('진단 중에는 신호등 문턱이 올라간다', () => {
  const dx = [{ id: 'a', category: 'infection', type: 'acute', startDate: TODAY, durationDays: 5 }];
  const r = B.computeDay(TODAY, day(calm, { diagnoses: dx }));
  assert.equal(r.thresholds.green, 75);
  assert.equal(r.thresholds.yellow, 50);
});

test('진단 중 보통 운동은 카테고리별 강화 경고가 붙는다', () => {
  const dx = [{ id: 'a', category: 'infection', type: 'acute', startDate: TODAY, durationDays: 5 }];
  const r = B.computeDay(TODAY, day({ ...calm, quick: { ...calm.quick, exercise: 'moderate' } }, { diagnoses: dx }));
  assert.ok(r.warnings.some((w) => w.kind === 'diagnosis'));
});

test('감염 진단은 심박 경고 문턱이 +3으로 낮아진다', () => {
  const rec = { ...calm, auto: { ...calm.auto, rhr: 61 } };
  const plain = B.computeDay(TODAY, day(rec));
  assert.ok(!ids(plain).includes('rhr_warn'));
  const dx = [{ id: 'a', category: 'infection', type: 'acute', startDate: TODAY, durationDays: 5 }];
  assert.ok(ids(B.computeDay(TODAY, day(rec, { diagnoses: dx }))).includes('rhr_warn'));
});

test('소화기 진단은 음주 감점이 2배가 된다', () => {
  const rec = { ...calm, quick: { ...calm.quick, alcohol: 'light' } };
  const dx = [{ id: 'a', category: 'digestive', type: 'acute', startDate: TODAY, durationDays: 5 }];
  const plain = B.computeDay(TODAY, day(rec)).breakdown.find((b) => b.key === 'alcohol').points;
  const strict = B.computeDay(TODAY, day(rec, { diagnoses: dx })).breakdown.find((b) => b.key === 'alcohol').points;
  assert.equal(strict, plain * 2);
});

test('만성 진단은 종료 전까지 일정한 엄격도로 이어진다', () => {
  const dx = { id: 'c', category: 'cardio_autonomic', type: 'chronic', startDate: '2026-01-01', durationDays: 30 };
  const p = B.diagnosisPhase(dx, TODAY, {}, {}, B.rules);
  assert.equal(p.phase, 'tracking');
  assert.equal(p.strictness, 0.6);
  const done = B.diagnosisPhase({ ...dx, resolvedOn: '2026-12-10' }, TODAY, {}, {}, B.rules);
  assert.equal(done.phase, 'resolved');
});

test('급성: 기간 종료 후 회복 확인 전엔 완충 기간, 확인되면 정상', () => {
  const dx = { id: 'a', category: 'infection', type: 'acute', startDate: '2026-12-10', durationDays: 3, returnBufferDays: 3 };
  const profile = { baselineRhr: 57 };
  const recs = {
    '2026-12-13': { auto: { rhr: 62 }, feel: { score: 2 } },
    '2026-12-14': { auto: { rhr: 60 }, feel: { score: 3 } },
  };
  const ph = (d) => B.diagnosisPhase(dx, d, recs, profile, B.rules);
  assert.equal(ph('2026-12-12').phase, 'active');
  const d1 = ph('2026-12-13');
  assert.equal(d1.phase, 'returning');
  assert.equal(d1.strictness, 0.5);
  const d2 = ph('2026-12-14');
  assert.equal(d2.phase, 'returning');
  assert.ok(d2.strictness < d1.strictness);
  // 체감 4 + 심박 평소 수준이면 그날 정상 복귀
  recs['2026-12-15'] = { auto: { rhr: 58 }, feel: { score: 4 } };
  assert.equal(ph('2026-12-15').phase, 'resolved');
  assert.equal(ph('2026-12-16').phase, 'resolved');
});

test('급성: 완충 기간이 끝나면 회복 확인이 없어도 정상 모드로 간다', () => {
  const dx = { id: 'a', category: 'infection', type: 'acute', startDate: '2026-12-10', durationDays: 3, returnBufferDays: 3 };
  assert.equal(B.diagnosisPhase(dx, '2026-12-15', {}, {}, B.rules).phase, 'returning');
  const after = B.diagnosisPhase(dx, '2026-12-16', {}, {}, B.rules);
  assert.equal(after.phase, 'resolved');
  assert.equal(after.reason, 'buffer_end');
});

test('기준 심박을 안 넣으면 직전 14일 중앙값을 쓴다(5일 미만이면 안 씀)', () => {
  const recs = {};
  for (let i = 1; i <= 4; i++) recs[B.addDays(TODAY, -i)] = { auto: { rhr: 60 } };
  assert.equal(B.autoBaseline(recs, TODAY), null);
  recs[B.addDays(TODAY, -5)] = { auto: { rhr: 70 } };
  assert.equal(B.autoBaseline(recs, TODAY), 60);
});

test('추이: 기록 없는 날은 빈 칸, 반복 경고를 센다', () => {
  const st = B.makeSampleState(TODAY);
  const t = B.buildTrend(TODAY, 14, st);
  assert.equal(t.days.length, 14);
  assert.equal(t.days.filter((d) => !d.empty).length, 14);
  assert.ok(t.counts.green + t.counts.yellow + t.counts.red === 14);
  const sparse = B.buildTrend(TODAY, 7, { records: { [TODAY]: calm }, profile: {}, diagnoses: [] });
  assert.equal(sparse.days.filter((d) => d.empty).length, 6);
});

test('샘플 14일은 초록·노랑·빨강이 모두 나오는 이야기를 가진다', () => {
  const t = B.buildTrend(TODAY, 14, B.makeSampleState(TODAY));
  assert.ok(t.counts.green > 0 && t.counts.yellow > 0 && t.counts.red > 0, JSON.stringify(t.counts));
});

test('모델: 범위 밖 값을 잘라내고 알 수 없는 값은 버린다', () => {
  const rec = B.normalizeRecord({ auto: { sleepHours: 99, rhr: 'abc' }, quick: { exercise: 'extreme', stress: 9 }, feel: { score: 0, tags: ['headache', 'nope'] } });
  assert.equal(rec.auto.sleepHours, 24);
  assert.equal(rec.auto.rhr, undefined);
  assert.equal(rec.quick.exercise, undefined);
  assert.equal(rec.quick.stress, 5);
  assert.equal(rec.feel.score, 1);
  assert.deepEqual(rec.feel.tags, ['headache']);
});

test('CSV 가져오기: 자동 수집 계층만 채우고 잘못된 줄은 건너뛴다', () => {
  const r = B.parseAutoCsv('date,sleepHours,sleepScore,rhr,steps\n2026-12-16,7.2,80,58,9000\nbad,1,2,3,4\n2026-12-17,6,,60,');
  assert.deepEqual(Object.keys(r.records), ['2026-12-16', '2026-12-17']);
  assert.equal(r.records['2026-12-17'].auto.rhr, 60);
  assert.equal(r.records['2026-12-17'].auto.sleepScore, undefined);
  assert.equal(r.skipped, 1);
  assert.ok(B.parseAutoCsv('a,b\n1,2').error);
});

test('모델: 기록 병합은 들어온 계층 필드만 덮어쓴다', () => {
  const m = B.mergeRecord({ auto: { rhr: 58, steps: 1 }, quick: { stress: 2 } }, { auto: { rhr: 60 } });
  assert.deepEqual(m, { auto: { rhr: 60, steps: 1 }, quick: { stress: 2 } });
});

test('전날 부하가 오늘로 일부 이월된다(과음 다음 날)', () => {
  const plain = B.computeDay(TODAY, day(calm));
  const state = day(calm);
  state.records['2026-12-16'] = { quick: { alcohol: 'heavy', exercise: 'hard' } };
  const r = B.computeDay(TODAY, state);
  const carry = r.breakdown.find((b) => b.key === 'carryover');
  assert.ok(carry && carry.points < 0);
  assert.ok(r.budget < plain.budget);
});

test('전날 과음 + 오늘 고강도 운동 조합 경고', () => {
  const state = day({ ...calm, quick: { ...calm.quick, exercise: 'hard' } });
  state.records['2026-12-16'] = { quick: { alcohol: 'heavy' } };
  assert.ok(ids(B.computeDay(TODAY, state)).includes('hangover_hard_exercise'));
});

test('권장 한도: 빨간불이면 운동 가벼움·음주 금지, 입력이 넘으면 초과 표시', () => {
  const s = B.SCENARIOS.find((x) => x.id === 'stack').record;
  const r = B.computeDay(TODAY, day(s));
  const lim = Object.fromEntries(r.limits.map((l) => [l.key, l]));
  assert.equal(r.signal, 'red');
  assert.equal(lim.exercise.max, 'light');
  assert.equal(lim.alcohol.max, 'none');
  assert.ok(lim.exercise.over && lim.alcohol.over && lim.caffeine.over);
});

test('권장 한도: 감염 의심 태그는 운동을 쉬기로, 소화기 진단은 카페인 금지로 조인다', () => {
  const viral = B.computeDay(TODAY, day(B.SCENARIOS.find((x) => x.id === 'hidden').record));
  assert.equal(viral.limits.find((l) => l.key === 'exercise').max, 'rest');
  const dx = [{ id: 'a', category: 'digestive', type: 'acute', startDate: TODAY, durationDays: 5 }];
  const r = B.computeDay(TODAY, day(calm, { diagnoses: dx }));
  const caf = r.limits.find((l) => l.key === 'caffeine');
  assert.equal(caf.max, 'none');
  assert.ok(caf.over);
});

test('입력이 적으면 정확도 낮음, 초록불을 주지 않는다', () => {
  const r = B.computeDay(TODAY, { records: { [TODAY]: { feel: { score: 4 } } }, profile: {}, diagnoses: [] });
  assert.equal(r.confidence.level, 'low');
  assert.notEqual(r.signal, 'green');
  assert.equal(r.signalLabel, '판단 보류');
  assert.ok(r.confidence.greenBlocked);
  assert.equal(B.computeDay(TODAY, day(calm)).confidence.level, 'high');
});

test('0점 아래로 내려간 만큼 예산 초과분으로 알려 준다', () => {
  const r = B.computeDay(TODAY, day(B.SCENARIOS.find((x) => x.id === 'stack').record));
  assert.equal(r.budget, 0);
  assert.ok(r.overdraft > 0);
  assert.equal(B.computeDay(TODAY, day(calm)).overdraft, 0);
});

/* ---------- 검토 반영(보안·이중 계산·괴리 판정·기준 심박) ---------- */

test('모델: 진단 id는 안전한 글자만, 중복이면 새로 발급', () => {
  const bad = B.normalizeState({ diagnoses: [
    { id: 'x"><img src=x onerror=alert(1)>', category: 'infection', startDate: '2026-12-10' },
    { id: 'same', category: 'infection', startDate: '2026-12-10' },
    { id: 'same', category: 'digestive', startDate: '2026-12-10' },
  ] });
  assert.match(bad.diagnoses[0].id, /^[\w-]+$/);
  assert.notEqual(bad.diagnoses[1].id, bad.diagnoses[2].id);
});

test('모델: 진단 기간·완충 기간에 상한, 없는 날짜·범위 밖 날짜는 버린다', () => {
  const d = B.normalizeDiagnosis({ category: 'infection', startDate: '2026-12-10', durationDays: 1e12, returnBufferDays: 1e9 });
  assert.equal(d.durationDays, 3650);
  assert.equal(d.returnBufferDays, 3650);
  assert.equal(B.normalizeDiagnosis({ category: 'infection', startDate: '2026-13-45' }), null);
  assert.equal(B.normalizeDiagnosis({ category: 'infection', startDate: '0000-01-01' }), null);
  // 상한 값으로도 계산이 멈추지 않는다
  assert.doesNotThrow(() => B.computeDay(TODAY, day(calm, { diagnoses: [d] })));
});

test('이중 계산 없음: 어제 고강도+과음은 이월로만 깎고, 조합은 경고만(이월 상한 12)', () => {
  const state = day({ ...calm, quick: { ...calm.quick, exercise: 'hard', exerciseMinutes: 45 } });
  state.records['2026-12-16'] = { quick: { exercise: 'hard', exerciseMinutes: 45, alcohol: 'heavy', stress: 4 } };
  const r = B.computeDay(TODAY, state);
  assert.ok(ids(r).includes('consecutive_hard') && ids(r).includes('hangover_hard_exercise'));
  assert.ok(!r.breakdown.some((b) => b.key === 'consecutive_hard' || b.key === 'hangover_hard_exercise'));
  assert.equal(r.breakdown.find((b) => b.key === 'carryover').points, -12);
});

test('전날 이월에도 오늘의 진단 배수가 붙는다(소화기 진단 중 어제 음주)', () => {
  const mk = (diagnoses) => {
    const st = day(calm, { diagnoses });
    st.records['2026-12-16'] = { quick: { alcohol: 'light' } };
    return B.computeDay(TODAY, st).breakdown.find((b) => b.key === 'carryover').points;
  };
  const dx = [{ id: 'a', category: 'digestive', type: 'acute', startDate: TODAY, durationDays: 5 }];
  assert.equal(mk(dx), mk([]) * 2);
});

test('수면 입력 없으면 "수치 양호" 괴리 판정을 하지 않는다', () => {
  const st = (feel) => ({ records: { [TODAY]: { feel } }, profile: {}, diagnoses: [] });
  assert.equal(B.computeDay(TODAY, st({ score: 2 })).gap, null);
  const v = B.computeDay(TODAY, st({ score: 3, tags: ['throat_nose'] }));
  assert.equal(v.gap.id, 'viral_notice');
  assert.equal(v.limits.find((l) => l.key === 'exercise').max, 'rest');
});

test('수면 입력 없으면 다른 값이 다 있어도 초록불을 주지 않는다', () => {
  const rec = { quick: { exercise: 'light', caffeine: 'morning', alcohol: 'none', stress: 1 }, feel: { score: 5 } };
  const r = B.computeDay(TODAY, { records: { [TODAY]: rec }, profile: {}, diagnoses: [] });
  assert.notEqual(r.signal, 'green');
  assert.equal(r.signalLabel, '판단 보류');
});

test('"몸은 안 좋음" 괴리면 운동 가벼움·카페인 오전까지로 조인다', () => {
  const r = B.computeDay(TODAY, day({ ...calm, feel: { score: 2 } }));
  assert.equal(r.gap.id, 'hidden_feel');
  const lim = Object.fromEntries(r.limits.map((l) => [l.key, l.max]));
  assert.equal(lim.exercise, 'light');
  assert.equal(lim.caffeine, 'morning');
});

test('자동 기준 심박에 아픈 날이 섞이지 않아 가짜 회복 판정이 나지 않는다', () => {
  const records = {};
  for (let i = 7; i <= 12; i++) records[B.addDays(TODAY, -i)] = { auto: { rhr: 57 } }; // 진단 전 평소
  for (let i = 1; i <= 6; i++) records[B.addDays(TODAY, -i)] = { auto: { rhr: 66 }, feel: { score: 3 } }; // 아픈 동안
  records[TODAY] = { ...calm, auto: { ...calm.auto, rhr: 66 }, feel: { score: 4 } };
  const dx = [{ id: 'a', category: 'infection', type: 'acute', startDate: B.addDays(TODAY, -6), durationDays: 3, returnBufferDays: 5 }];
  const r = B.computeDay(TODAY, { records, profile: {}, diagnoses: dx });
  assert.equal(r.diagnoses[0].phase, 'returning');
  assert.equal(r.facts.baseline, 57);
  assert.equal(r.facts.rhrDelta, 9);
});

test('기준 심박이 있으면 심박 입력 없는 날은 회복으로 인정하지 않는다', () => {
  const dx = { id: 'a', category: 'infection', type: 'acute', startDate: '2026-12-10', durationDays: 3, returnBufferDays: 3 };
  const profile = { baselineRhr: 57 };
  assert.equal(B.diagnosisPhase(dx, '2026-12-13', { '2026-12-13': { feel: { score: 5 } } }, profile, B.rules).phase, 'returning');
  assert.equal(B.diagnosisPhase(dx, '2026-12-13', { '2026-12-13': { feel: { score: 5 }, auto: { rhr: 58 } } }, profile, B.rules).phase, 'resolved');
});
