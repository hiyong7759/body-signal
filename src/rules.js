/**
 * 존재 이유: 회복 예산을 어떻게 깎고 경고할지의 "규칙"을 코드 밖 한곳에 모아 둔다.
 * 숫자와 문구를 고치려는 사람이 엔진 코드를 열지 않고 이 파일만 고치게 하려는 것.
 * 엔진(engine.js)은 이 파일을 읽어 계산만 한다.
 *
 * 숫자 근거: 아래 점수·문턱은 모두 "근거 없음 — 프로토타입 초기값"이다.
 * 사용 기록을 보며 조정한다. 의학적 기준이 아니며 진단·치료를 대신하지 않는다.
 */
(function (g) {
  'use strict';

  const RULES = {
    version: 1,

    // 입력 선택지를 계산용 단계(0부터)로 바꾸는 표. 화면 버튼 라벨도 여기서 읽는다.
    options: {
      exercise: [
        { id: 'rest', label: '휴식', level: 0 },
        { id: 'light', label: '가벼움', level: 1 },
        { id: 'moderate', label: '보통', level: 2 },
        { id: 'hard', label: '고강도', level: 3 },
      ],
      caffeine: [
        { id: 'none', label: '없음', level: 0 },
        { id: 'morning', label: '오전', level: 1 },
        { id: 'afternoon', label: '오후 이른 시간', level: 2 },
        { id: 'late', label: '늦은 오후·저녁', level: 3 },
      ],
      alcohol: [
        { id: 'none', label: '무음주', level: 0 },
        { id: 'light', label: '가벼움', level: 1 },
        { id: 'heavy', label: '과음', level: 2 },
      ],
    },

    // 이상 신호 태그. viral=true는 초기 감염 의심으로 가장 무겁게 다룬다.
    tags: [
      { id: 'throat_nose', label: '목·코 불편감(바이러스 의심)', viral: true },
      { id: 'muscle_ache', label: '근육통' },
      { id: 'joint_stiff', label: '관절 뻐근함' },
      { id: 'headache', label: '두통/멍함' },
      { id: 'digestive', label: '소화 불량' },
      { id: 'fatigue', label: '전신 피로/무기력' },
    ],

    // 경고 판정 문턱. 진단이 있으면 아래 diagnosis.categories[].thresholds가 더 엄격하게 덮어쓴다.
    thresholds: {
      sleepPoorHours: 6, // 이 시간보다 적게 자면 "수면 부족"
      sleepPoorScore: 60, // 수면 점수가 이보다 낮아도 "수면 부족"
      stressHigh: 4, // 스트레스 1~5 중 이 값 이상이면 "높음"
      rhrWarnDelta: 5, // 평소 안정시 심박보다 이만큼(bpm) 이상 높으면 경고
    },

    // 회복 쪽(+) 점수. 기본 + 수면 + 휴식 + 안정시 심박.
    recovery: {
      base: 50,
      sleep: {
        hoursMax: 20,
        hoursFull: 7.5, // 이 이상 자면 시간 점수 만점
        hoursZero: 4, // 이 이하면 0점
        scoreMax: 10, // 기기 수면 점수(0~100)를 0~10점으로
        refreshedMax: 5, // 기상 개운함 1~5를 0~5점으로
        neutralRatio: 0.5, // 입력 없는 항목은 만점의 절반으로 둔다(없다고 벌주지 않음)
      },
      rest: { rest: 5, light: 3, moderate: 0, hard: 0 },
      rhr: {
        goodAtOrBelow: 0, // 평소 이하
        goodPoints: 5,
        okAtOrBelow: 2,
        okPoints: 2,
        penaltyFromDelta: 2, // 이보다 높으면 감점 시작
        penaltyPerBpm: 1.5,
        penaltyMax: 15,
      },
    },

    // 부하(-) 점수.
    loads: {
      exercise: {
        points: { light: 3, moderate: 8, hard: 16 },
        minutes: { ref: 45, min: 0.6, max: 1.6 }, // 시간 입력 시 점수 × (분/45), 0.6~1.6배
      },
      caffeine: { morning: 1, afternoon: 4, late: 8 },
      alcohol: { light: 8, heavy: 22 },
      stress: { perLevel: 3.5 }, // (단계-1) × 3.5
      steps: [
        { from: 12000, points: 2 },
        { from: 18000, points: 5 },
      ],
    },

    // 전날 부하 이월: 어제의 운동·음주·스트레스 점수 중 이 비율이 오늘 부하로 넘어온다.
    // 수면으로 다 풀리지 않는 근육 피로·숙취·긴장 잔여분을 반영하려는 것.
    // 진단 배수는 오늘 기준으로 곱한다(소화기 진단 중이면 어제 음주 잔여분도 더 무겁게).
    carryover: {
      ratio: { exercise: 0.4, alcohol: 0.5, stress: 0.2 }, // 근거 없음
      max: 12, // 이월 합계 상한. 근거 없음 — 하루 전 원인 하나로 오늘이 통째로 무너지지 않게
      label: '전날 부하 이월',
      note: '어제 운동·음주·스트레스의 남은 영향',
    },

    // 피로 누적 판정(늦은 카페인 + 피로 누적 같은 조합에 쓴다).
    fatigue: {
      targetSleepHours: 7,
      windowDays: 3,
      debtLimitHours: 3, // 최근 3일 부족한 수면 합이 이 이상이면 누적
      tagId: 'fatigue',
    },

    // 위험 조합. 단일 요인은 버텨도 겹치면 추가로 깎는다.
    // when은 엔진이 만드는 fact(오늘 상태 요약)를 조건으로 쓴다.
    // points는 숫자이거나 { by: fact이름, map: { 값: 점수 } }.
    combos: [
      {
        id: 'alcohol_short_sleep',
        title: '음주 + 수면 부족',
        when: { all: [{ f: 'alcoholLevel', op: 'gte', v: 1 }, { f: 'sleepPoor', op: 'eq', v: true }] },
        points: { by: 'alcoholLevel', map: { 1: 6, 2: 14 } },
        message: '잠이 부족한 날의 음주는 회복을 더 크게 깎습니다. 오늘은 술을 피하고 일찍 쉬세요.',
      },
      {
        id: 'hard_exercise_high_stress',
        title: '고강도 운동 + 높은 스트레스',
        when: { all: [{ f: 'exerciseLevel', op: 'gte', v: 3 }, { f: 'stressHigh', op: 'eq', v: true }] },
        points: 10,
        message: '운동 부하와 정신적 긴장이 겹쳤습니다. 운동 강도를 낮추거나 내일로 미루세요.',
      },
      {
        id: 'late_caffeine_fatigue',
        title: '늦은 카페인 + 피로 누적',
        when: { all: [{ f: 'caffeineLevel', op: 'gte', v: 3 }, { f: 'fatigue', op: 'eq', v: true }] },
        points: 8,
        message: '피로가 쌓인 상태에서 늦은 카페인은 오늘 밤 수면을 망쳐 내일 회복까지 깎습니다.',
      },
      {
        id: 'alcohol_hard_exercise',
        title: '음주 + 고강도 운동',
        when: { all: [{ f: 'alcoholLevel', op: 'gte', v: 1 }, { f: 'exerciseLevel', op: 'gte', v: 3 }] },
        points: { by: 'alcoholLevel', map: { 1: 6, 2: 12 } },
        message: '술과 고강도 운동이 같은 날 겹치면 회복이 크게 늦어집니다. 하나만 하세요.',
      },
      {
        id: 'consecutive_hard',
        title: '이틀 연속 고강도 운동',
        when: { f: 'hardStreak', op: 'eq', v: true },
        points: 0, // 어제 운동 잔여분은 전날 부하 이월이 이미 깎는다. 여기서는 경고만

        message: '고강도 운동이 이틀 이어졌습니다. 오늘은 강도를 낮추거나 쉬세요.',
      },
      {
        id: 'hangover_hard_exercise',
        title: '전날 과음 + 고강도 운동',
        when: { all: [{ f: 'prevAlcoholLevel', op: 'gte', v: 2 }, { f: 'exerciseLevel', op: 'gte', v: 3 }] },
        points: 0, // 어제 음주 잔여분은 전날 부하 이월이 이미 깎는다. 여기서는 경고만
        message: '어제 과음의 영향이 남아 있는 날입니다. 고강도 운동은 하루 미루세요.',
      },
      {
        id: 'afternoon_caffeine_poor_sleep',
        title: '오후 카페인 + 수면 부족',
        when: { all: [{ f: 'caffeineLevel', op: 'gte', v: 2 }, { f: 'sleepPoor', op: 'eq', v: true }] },
        points: 5,
        message: '수면이 부족한 날 오후 카페인은 다음 밤 잠을 더 얕게 만듭니다.',
      },
    ],

    // 겹침 자체에 대한 추가 차감: 아래 요인 중 startAt개 이상이면 초과분마다 perExtra.
    stack: {
      id: 'load_stack',
      title: '부하 요인 중첩',
      startAt: 3,
      perExtra: 5, // 근거 없음 — 쌍 조합 감점과 겹쳐 세지는 몫을 고려해 낮게
      factors: [
        { id: 'exercise', label: '보통 이상 운동', when: { f: 'exerciseLevel', op: 'gte', v: 2 } },
        { id: 'caffeine', label: '오후 이후 카페인', when: { f: 'caffeineLevel', op: 'gte', v: 2 } },
        { id: 'alcohol', label: '음주', when: { f: 'alcoholLevel', op: 'gte', v: 1 } },
        { id: 'stress', label: '높은 스트레스', when: { f: 'stressHigh', op: 'eq', v: true } },
        { id: 'sleep', label: '수면 부족', when: { f: 'sleepPoor', op: 'eq', v: true } },
      ],
      message: '부하 요인이 {stackCount}개 겹쳤습니다({stackList}). 요인 하나씩은 버틸 만해도 합치면 몸이 받는 짐이 훨씬 큽니다.',
    },

    // 체감 컨디션(최종 필터). 점수와 이상 신호 태그가 예산을 직접 깎는다.
    feel: {
      scorePoints: { 1: -16, 2: -8, 3: 0, 4: 0, 5: 3 },
      tagPoints: -3,
      viralTagPoints: -8,
      tagFloor: -12, // 태그로 깎이는 합계의 하한
    },

    // 수치(객관)와 체감(주관)의 어긋남. objective는 체감을 반영하기 전 예산.
    // hidden_risk는 먼저 맞는 하나만 적용한다. cap은 예산 상한.
    gap: {
      rules: [
        {
          id: 'hidden_viral',
          kind: 'hidden_risk',
          level: 'alert',
          when: { all: [{ f: 'sleepKnown', op: 'eq', v: true }, { f: 'objective', op: 'gte', v: 65 }, { f: 'hasViralTag', op: 'eq', v: true }] },
          cap: 39,
          limits: { exercise: 'rest' },
          title: '수치는 좋은데 감염 신호',
          message: '워치 수치가 놓친 초기 바이러스 가능성이 있습니다. 오늘은 운동을 쉬고 부하를 줄이는 것이 맞습니다.',
        },
        {
          id: 'hidden_feel',
          kind: 'hidden_risk',
          level: 'alert',
          when: {
            all: [
              { f: 'sleepKnown', op: 'eq', v: true },
              { f: 'objective', op: 'gte', v: 65 },
              { any: [{ f: 'feel', op: 'lte', v: 2 }, { f: 'tagCount', op: 'gte', v: 2 }] },
            ],
          },
          cap: 59,
          limits: { exercise: 'light', caffeine: 'morning' },
          title: '수치는 좋은데 몸은 안 좋음',
          message: '수치가 놓친 숨은 피로나 초기 이상 가능성이 있습니다. 부하를 줄이고 쉬는 쪽으로 가세요.',
        },
        {
          id: 'hidden_tag',
          kind: 'hidden_risk',
          level: 'warn',
          when: { all: [{ f: 'sleepKnown', op: 'eq', v: true }, { f: 'objective', op: 'gte', v: 65 }, { f: 'tagCount', op: 'gte', v: 1 }] },
          cap: null,
          title: '수치는 좋지만 이상 신호 체크됨',
          message: '선택한 이상 신호가 오늘 무리하면 커질 수 있습니다. 강도를 한 단계 낮춰 보세요.',
        },
        {
          id: 'viral_notice',
          kind: 'notice',
          level: 'warn',
          // 수치가 좋지 않거나 수면 입력이 없어 위 hidden_viral이 판정되지 않은 경우
          when: { all: [{ f: 'hasViralTag', op: 'eq', v: true }, { any: [{ f: 'objective', op: 'lt', v: 65 }, { f: 'sleepKnown', op: 'eq', v: false }] }] },
          cap: null,
          limits: { exercise: 'rest' },
          title: '감염 초기 신호 의심',
          message: '목·코 불편감이 있습니다. 운동을 쉬고 수면과 수분을 우선하세요.',
        },
        {
          id: 'masked',
          kind: 'masked',
          level: 'warn',
          when: { all: [{ f: 'sleepKnown', op: 'eq', v: true }, { f: 'objective', op: 'lte', v: 45 }, { f: 'feel', op: 'gte', v: 4 }] },
          cap: null,
          limits: { exercise: 'moderate', caffeine: 'morning' }, // 오후 방전·부하 중첩을 막는 쪽
          title: '수치는 나쁜데 컨디션은 좋음',
          message: '일시적으로 각성돼 버티는 상태일 수 있습니다. 오후에 급격히 방전될 수 있으니 부하를 겹쳐 쌓지 마세요.',
        },
      ],
    },

    // 신호등. 진단이 있으면 green·yellow 문턱이 strictShift × 엄격도만큼 올라간다.
    signal: {
      greenMin: 65,
      yellowMin: 40,
      strictShift: { green: 10, yellow: 10 },
      levels: {
        green: { label: '여유 있음', guide: '평소 루틴을 유지해도 됩니다.' },
        yellow: { label: '부하 누적 주의', guide: '운동 강도를 낮추고 수면·휴식 같은 회복 요소를 먼저 확보하세요.' },
        red: { label: '회복 우선', guide: '고강도 운동·카페인·음주를 제한하고 쉬세요.' },
      },
    },

    // 오늘의 권장 한도. 신호등별 기본 한도에 괴리 규칙·진단의 limits가 더 엄격하게 겹친다.
    // 값은 options의 id이며 "이 단계까지 허용"을 뜻한다. 오늘 입력이 한도를 넘으면 화면에 초과로 표시한다.
    limits: {
      keys: [
        { key: 'exercise', label: '운동' },
        { key: 'caffeine', label: '카페인' },
        { key: 'alcohol', label: '음주' },
      ],
      bySignal: {
        green: { exercise: 'hard', caffeine: 'afternoon', alcohol: 'light' },
        yellow: { exercise: 'moderate', caffeine: 'morning', alcohol: 'none' },
        red: { exercise: 'light', caffeine: 'morning', alcohol: 'none' },
      },
      diagnosisMinStrictness: 0.5, // 진단 엄격도가 이 이상일 때만 진단 한도를 적용. 근거 없음 — 완충 기간 첫날(0.5)까지만
      text: { none: '하지 않기', rest: '쉬기', suffix: '까지' }, // 화면 문구. 없는 id는 "라벨+까지"
    },

    // 입력 정확도. 없는 값은 중간값으로 계산하므로, 입력이 적으면 점수가 실제와 다를 수 있음을 알린다.
    confidence: {
      weights: { sleep: 3, rhr: 1, exercise: 1, caffeine: 1, alcohol: 1, stress: 1, feel: 2 }, // 근거 없음 — 수면·체감을 핵심으로
      high: 8, // 근거 없음
      medium: 5, // 근거 없음
      labels: { high: '높음', medium: '보통', low: '낮음' },
      lowBlocksGreen: true, // 정확도 낮음이면 초록불을 주지 않는다(모르면 보수적으로)
      greenRequires: ['sleep'], // 이 값이 없으면 정확도와 상관없이 초록불을 주지 않는다(수면이 회복의 바탕)
      blocked: {
        label: '판단 보류',
        guide: '핵심 입력(수면 등)이 부족해 초록불 판단을 보류합니다. 수면과 체감을 입력하면 다시 계산됩니다.',
      },
    },

    // 임상 오버라이드. 진단 중에는 예산 상한을 낮추고 관련 항목 감점을 키운다.
    // multipliers: 해당 항목 점수에 곱하는 배수(엄격도 1.0일 때). combo는 위험 조합 전체.
    // capDrop: 엄격도 1.0일 때 예산 상한이 100에서 내려가는 폭.
    diagnosis: {
      chronicStrictness: 0.6, // 만성/추적 관리는 늘 이 정도의 엄격도
      defaultReturnBufferDays: 3,
      returnBufferStart: 0.5, // 완충 기간 첫날 엄격도. 마지막 날을 향해 0으로 줄어든다
      defaultReturnCondition: { feelMin: 4, rhrDeltaMax: 3 },
      phaseLabels: {
        active: '관리 중(엄격)',
        tracking: '만성 추적 관리',
        returning: '단계적 복귀(완충 기간)',
        resolved: '정상 복귀',
      },
      categories: {
        infection: {
          label: '급성 바이러스/감기·독감',
          capDrop: 45,
          multipliers: { exercise: 2.0, rhr: 2.0, stress: 1.3, combo: 1.3 },
          thresholds: { rhrWarnDelta: 3 }, // 심박 경고는 공통 경고(rhr_warn)가 이 낮아진 문턱으로 낸다
          limits: { exercise: 'light', alcohol: 'none' },
          watch: [
            { when: { f: 'exerciseLevel', op: 'gte', v: 2 }, level: 'warn', message: '감염 회복 중 보통 이상 운동은 회복을 늦춥니다. 휴식이나 가벼운 활동만 하세요.' },
          ],
        },
        musculoskeletal: {
          label: '근골격계 부상/통증',
          capDrop: 30,
          multipliers: { exercise: 1.8, steps: 2.0, combo: 1.3 },
          thresholds: {},
          limits: { exercise: 'light' },
          watch: [
            { when: { f: 'exerciseLevel', op: 'gte', v: 3 }, level: 'warn', message: '부상·통증 관리 중 고강도 운동은 피하세요.' },
            { when: { f: 'steps', op: 'gte', v: 12000 }, level: 'warn', message: '걸음 수가 많아 통증 부위에 부담이 갈 수 있습니다.' },
            { when: { f: 'tag_joint_stiff', op: 'eq', v: true }, level: 'warn', message: '관절 뻐근함이 있습니다. 해당 부위 부하를 줄이세요.' },
          ],
        },
        digestive: {
          label: '소화기 질환',
          capDrop: 30,
          multipliers: { caffeine: 2.0, alcohol: 2.0, stress: 1.6, combo: 1.3 },
          thresholds: {},
          limits: { caffeine: 'none', alcohol: 'none' },
          watch: [
            { when: { f: 'alcoholLevel', op: 'gte', v: 1 }, level: 'warn', message: '소화기 질환 관리 중 음주는 피하세요.' },
            { when: { f: 'caffeineLevel', op: 'gte', v: 1 }, level: 'warn', message: '카페인은 소화기에 자극이 될 수 있습니다.' },
            { when: { f: 'tag_digestive', op: 'eq', v: true }, level: 'warn', message: '소화 불량 신호가 있습니다. 식사·카페인·스트레스를 줄이세요.' },
          ],
        },
        cardio_autonomic: {
          label: '혈압·자율신경·피로 누적',
          capDrop: 35,
          multipliers: { caffeine: 2.0, sleep: 1.5, stress: 1.8, combo: 1.3 },
          thresholds: { rhrWarnDelta: 3, sleepPoorHours: 7 },
          limits: { caffeine: 'morning', alcohol: 'none' },
          watch: [
            { when: { f: 'caffeineLevel', op: 'gte', v: 2 }, level: 'warn', message: '혈압·자율신경 관리 중 오후 이후 카페인은 피하세요.' },
            { when: { f: 'sleepPoor', op: 'eq', v: true }, level: 'warn', message: '수면 부족은 자율신경 회복을 방해합니다.' },
            { when: { f: 'stressHigh', op: 'eq', v: true }, level: 'warn', message: '높은 스트레스는 혈압·심박에 바로 영향을 줍니다.' },
          ],
        },
      },
    },
  };

  g.BodySignal = g.BodySignal || {};
  g.BodySignal.rules = RULES;
})(typeof globalThis !== 'undefined' ? globalThis : this);
