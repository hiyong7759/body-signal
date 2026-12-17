/**
 * 존재 이유: 기기 연동 없이도 앱이 어떻게 반응하는지 바로 눈으로 보게 하는 샘플 모음.
 * 하루 시나리오 4개(핵심 경고 유형별)와, 오늘까지 14일치 이야기 있는 기록을 만든다.
 * 값은 모두 시연용 가짜 데이터다.
 */
(function (g) {
  'use strict';

  const NS = (g.BodySignal = g.BodySignal || {});

  // 하루 시나리오: 선택한 날의 입력 전체를 이 값으로 채운다.
  const SCENARIOS = [
    {
      id: 'calm',
      label: '여유 있는 날',
      note: '잘 자고 가볍게 움직인 날',
      record: {
        auto: { sleepHours: 7.8, sleepScore: 85, rhr: 57, steps: 8000 },
        quick: { exercise: 'light', exerciseMinutes: 30, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 },
        feel: { score: 4 },
      },
    },
    {
      id: 'stack',
      label: '부하가 겹친 날',
      note: '수면 부족 + 고강도 운동 + 늦은 카페인 + 음주 + 스트레스',
      record: {
        auto: { sleepHours: 5.3, sleepScore: 52, rhr: 62, steps: 11000 },
        quick: { exercise: 'hard', exerciseMinutes: 60, caffeine: 'late', alcohol: 'light', stress: 4, wakeRefreshed: 2 },
        feel: { score: 3 },
      },
    },
    {
      id: 'hidden',
      label: '수치 좋음·몸 이상',
      note: '워치 수치는 좋은데 목·코가 불편하고 체감이 나쁜 날',
      record: {
        auto: { sleepHours: 8, sleepScore: 88, rhr: 57, steps: 6000 },
        quick: { exercise: 'rest', caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 },
        feel: { score: 2, tags: ['throat_nose', 'fatigue'] },
      },
    },
    {
      id: 'masked',
      label: '수치 나쁨·체감 좋음',
      note: '잠은 모자란데 기분은 말짱한 날(버티는 상태)',
      record: {
        auto: { sleepHours: 4.8, sleepScore: 45, rhr: 64, steps: 7000 },
        quick: { exercise: 'light', caffeine: 'morning', alcohol: 'none', stress: 3, wakeRefreshed: 2 },
        feel: { score: 5 },
      },
    },
  ];

  /**
   * 오늘 포함 14일. 평소 → 회식·과음 → 감기 기운 → 진단 → 회복 순서의 이야기.
   * 진단(급성 감기 3일 + 완충 3일)도 넣었다. 엄격 관리는 4~2일 전, 완충 기간은 어제, 오늘은 회복 확인으로 정상 복귀.
   */
  function makeSampleState(today) {
    const add = NS.addDays;
    const r = (back, auto, quick, feel) => [add(today, -back), { auto, quick, feel }];
    const rows = [
      r(13, { sleepHours: 7.4, sleepScore: 82, rhr: 57, steps: 9000 }, { exercise: 'moderate', exerciseMinutes: 40, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 4 }),
      r(12, { sleepHours: 7.6, sleepScore: 84, rhr: 57, steps: 7000 }, { exercise: 'rest', caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 4 }),
      r(11, { sleepHours: 7.2, sleepScore: 80, rhr: 58, steps: 10000 }, { exercise: 'hard', exerciseMinutes: 55, caffeine: 'morning', alcohol: 'none', stress: 3, wakeRefreshed: 3 }, { score: 4 }),
      r(10, { sleepHours: 6.8, sleepScore: 72, rhr: 58, steps: 8000 }, { exercise: 'hard', exerciseMinutes: 50, caffeine: 'afternoon', alcohol: 'none', stress: 3, wakeRefreshed: 3 }, { score: 3 }),
      r(9, { sleepHours: 7.5, sleepScore: 83, rhr: 57, steps: 6000 }, { exercise: 'rest', caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 4 }),
      r(8, { sleepHours: 6.2, sleepScore: 66, rhr: 59, steps: 9000 }, { exercise: 'light', exerciseMinutes: 30, caffeine: 'afternoon', alcohol: 'none', stress: 4, wakeRefreshed: 3 }, { score: 3 }),
      r(7, { sleepHours: 5.4, sleepScore: 54, rhr: 62, steps: 11000 }, { exercise: 'moderate', exerciseMinutes: 45, caffeine: 'late', alcohol: 'heavy', stress: 4, wakeRefreshed: 2 }, { score: 2, tags: ['headache'] }),
      r(6, { sleepHours: 8.0, sleepScore: 86, rhr: 58, steps: 5000 }, { exercise: 'rest', caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 3 }),
      r(5, { sleepHours: 7.9, sleepScore: 87, rhr: 57, steps: 6500 }, { exercise: 'light', exerciseMinutes: 30, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 2, tags: ['throat_nose'] }),
      r(4, { sleepHours: 6.6, sleepScore: 70, rhr: 63, steps: 4000 }, { exercise: 'rest', caffeine: 'none', alcohol: 'none', stress: 3, wakeRefreshed: 2 }, { score: 2, tags: ['throat_nose', 'muscle_ache', 'fatigue'] }),
      r(3, { sleepHours: 8.2, sleepScore: 80, rhr: 62, steps: 2500 }, { exercise: 'rest', caffeine: 'none', alcohol: 'none', stress: 2, wakeRefreshed: 3 }, { score: 2, tags: ['throat_nose'] }),
      r(2, { sleepHours: 8.0, sleepScore: 82, rhr: 60, steps: 3000 }, { exercise: 'rest', caffeine: 'none', alcohol: 'none', stress: 2, wakeRefreshed: 3 }, { score: 3 }),
      r(1, { sleepHours: 7.8, sleepScore: 84, rhr: 59, steps: 4500 }, { exercise: 'light', exerciseMinutes: 20, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 3 }),
      r(0, { sleepHours: 7.6, sleepScore: 83, rhr: 58, steps: 7000 }, { exercise: 'moderate', exerciseMinutes: 40, caffeine: 'morning', alcohol: 'none', stress: 2, wakeRefreshed: 4 }, { score: 4 }),
    ];
    return NS.normalizeState({
      profile: { baselineRhr: 57 },
      records: Object.fromEntries(rows),
      diagnoses: [
        { id: 'dx_sample', name: '감기(병원 진단)', category: 'infection', type: 'acute', startDate: add(today, -4), durationDays: 3, returnBufferDays: 3 },
      ],
    });
  }

  NS.SCENARIOS = SCENARIOS;
  NS.makeSampleState = makeSampleState;
})(typeof globalThis !== 'undefined' ? globalThis : this);
