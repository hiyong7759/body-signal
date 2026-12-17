/**
 * 존재 이유: 화면과 저장소를 엔진에 이어 준다.
 * 사용자가 버튼을 누르면 그 자리에서 저장하고 곧바로 회복 예산·신호등·경고를 다시 보여 주는 것이 목적이다.
 * 계산 규칙은 엔진(engine.js)과 규칙 파일(rules.js)에만 있고, 여기에는 입력 연결과 그리기만 둔다.
 */
(function () {
  'use strict';
  const B = globalThis.BodySignal;
  const R = B.rules;

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const md = (s) => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
  const longDate = (s) => `${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일 (${WD[new Date(s + 'T00:00:00Z').getUTCDay()]})`;
  const EMOJI = { green: '🟢', yellow: '🟡', red: '🔴' };

  let today = localToday();
  let state = B.load(localStorage);
  let date = today;
  let view = 'today';

  const persist = () => B.save(localStorage, state);

  /* ---------- 입력 ---------- */

  function setField(layer, key, value) {
    const rec = (state.records[date] = state.records[date] || {});
    rec[layer] = rec[layer] || {};
    if (value == null || value === '' || Number.isNaN(value)) delete rec[layer][key];
    else rec[layer][key] = value;
    // 저장 전에 모델 규칙(범위·허용값)을 거친다. 새로고침 전후 점수가 달라지지 않게
    const clean = B.normalizeRecord(rec);
    if (clean) state.records[date] = clean;
    else delete state.records[date];
    persist();
    renderAll();
  }

  function buildPickers() {
    for (const el of $$('[data-pick]')) {
      const group = el.dataset.options;
      const opts = group
        ? R.options[group].map((o) => ({ v: o.id, t: o.label }))
        : Array.from({ length: +el.dataset.scale }, (_, i) => ({ v: i + 1, t: String(i + 1) }));
      el.innerHTML = opts.map((o) => `<button type="button" data-v="${o.v}" aria-pressed="false">${esc(o.t)}</button>`).join('');
      if (el.dataset.low) {
        el.insertAdjacentHTML('afterend', `<div class="scaleHints"><span>${esc(el.dataset.low)}</span><span>${esc(el.dataset.high)}</span></div>`);
      }
    }
    $('#tags').innerHTML = R.tags.map((t) => `<button type="button" data-tag="${t.id}" aria-pressed="false">${esc(t.label)}</button>`).join('');
    $('#scenarioBtns').innerHTML = B.SCENARIOS.map((s) => `<button type="button" data-scn="${s.id}">${esc(s.label)}<small>${esc(s.note)}</small></button>`).join('');
    $('#dxCategory').innerHTML = Object.entries(R.diagnosis.categories).map(([id, c]) => `<option value="${id}">${esc(c.label)}</option>`).join('');
  }

  function syncForm() {
    const rec = state.records[date] || {};
    for (const el of $$('input[data-layer]')) el.value = rec[el.dataset.layer]?.[el.dataset.key] ?? '';
    for (const el of $$('[data-pick]')) {
      const cur = rec[el.dataset.layer]?.[el.dataset.key];
      for (const b of $$('button', el)) b.setAttribute('aria-pressed', String(cur != null && String(cur) === b.dataset.v));
    }
    const tags = rec.feel?.tags || [];
    for (const b of $$('#tags button')) b.setAttribute('aria-pressed', String(tags.includes(b.dataset.tag)));
  }

  function bindForm() {
    $('#form').addEventListener('input', (e) => {
      const el = e.target;
      if (el.tagName !== 'INPUT' || !el.dataset.layer) return;
      setField(el.dataset.layer, el.dataset.key, el.value === '' ? null : +el.value);
    });
    $('#form').addEventListener('change', (e) => {
      if (e.target.tagName === 'INPUT' && e.target.dataset.layer) syncForm(); // 범위 밖 값은 저장된(잘린) 값으로 보여 준다
    });
    $('#form').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const pick = b.closest('[data-pick]');
      if (pick) {
        const on = b.getAttribute('aria-pressed') === 'true';
        const raw = b.dataset.v;
        const value = pick.dataset.options ? raw : +raw;
        setField(pick.dataset.layer, pick.dataset.key, on ? null : value);
        syncForm();
      } else if (b.dataset.tag) {
        const rec = state.records[date] || {};
        const set = new Set(rec.feel?.tags || []);
        set.has(b.dataset.tag) ? set.delete(b.dataset.tag) : set.add(b.dataset.tag);
        setField('feel', 'tags', set.size ? [...set] : null);
        syncForm();
      } else if (b.dataset.scn) {
        const s = B.SCENARIOS.find((x) => x.id === b.dataset.scn);
        state.records[date] = B.normalizeRecord(JSON.parse(JSON.stringify(s.record)));
        persist();
        syncForm();
        renderAll();
      }
    });
  }

  /* ---------- 대시보드 ---------- */

  function gaugeSvg(r) {
    const at = (v, r1, r2) => {
      const a = Math.PI * (1 - v / 100);
      return `x1="${(100 + r1 * Math.cos(a)).toFixed(1)}" y1="${(100 - r1 * Math.sin(a)).toFixed(1)}" x2="${(100 + r2 * Math.cos(a)).toFixed(1)}" y2="${(100 - r2 * Math.sin(a)).toFixed(1)}"`;
    };
    const ticks = [r.thresholds.yellow, r.thresholds.green].map((v) => `<line class="tick" ${at(v, 74, 96)}/>`).join('');
    const cap = r.cap != null ? `<line class="capTick" ${at(r.cap, 70, 100)}/>` : '';
    return `<svg class="gauge" viewBox="0 0 200 120" role="img" aria-label="회복 예산 ${r.budget}점, ${r.signalLabel}">
      <path class="track" d="M 15 100 A 85 85 0 0 1 185 100" pathLength="100"/>
      <path class="fill" d="M 15 100 A 85 85 0 0 1 185 100" pathLength="100" stroke="var(--${r.signal})" stroke-dasharray="${r.budget} 100"/>
      ${ticks}${cap}
      <text class="num" x="100" y="90">${r.budget}</text>
      <text class="of" x="100" y="112">회복 예산 / 100</text>
    </svg>`;
  }

  function breakdownHtml(r) {
    const order = ['recovery', 'load', 'combo', 'feel', 'cap'];
    const names = { recovery: '회복', load: '부하', combo: '겹침', feel: '체감', cap: '상한' };
    const rows = [`<tr><td>기본 회복</td><td class="n pos">+${R.recovery.base}</td></tr>`];
    for (const g of order) {
      for (const b of r.breakdown.filter((x) => x.group === g)) {
        const sign = b.points > 0 ? '+' : '';
        rows.push(`<tr><td>${names[g]} · ${esc(b.label)}${b.note ? `<span class="note">${esc(b.note)}</span>` : ''}</td><td class="n ${b.points < 0 ? 'neg' : 'pos'}">${sign}${b.points}</td></tr>`);
      }
    }
    rows.push(`<tr><td><b>회복 예산</b></td><td class="n"><b>${r.budget}</b></td></tr>`);
    return `<details class="break"><summary>점수가 이렇게 나왔어요</summary><table>${rows.join('')}</table></details>`;
  }

  function renderDash() {
    const el = $('#dash');
    const r = B.computeDay(date, state);
    const head = `<div class="hint">${longDate(date)}${date === today ? ' · 오늘' : ''}</div>`;
    if (!r.hasRecord) {
      el.innerHTML = `${head}<p class="guide">이 날은 기록이 없습니다. 아래에서 입력하면 바로 계산됩니다.</p>${dxBadges(r)}`;
      return;
    }
    const order = { alert: 0, warn: 1, info: 2 };
    const sorted = [...r.warnings].sort((a, b) => order[a.level] - order[b.level]);
    const SHOW = 3; // 근거 없음 — 휴대폰 한 화면에 게이지와 함께 들어오는 개수
    const first = sorted.filter((w, i) => w.level === 'alert' || i < SHOW);
    const rest = sorted.slice(first.length);
    const li = (w) => `<li class="${w.level}"><b>${esc(w.title)}</b>${esc(w.message)}</li>`;
    const warnHtml = !sorted.length ? '' : `<ul class="warns">${first.map(li).join('')}</ul>${rest.length ? `<details class="more"><summary>경고 ${rest.length}개 더 보기</summary><ul class="warns">${rest.map(li).join('')}</ul></details>` : ''}`;
    el.innerHTML = `${head}
      ${gaugeSvg(r)}
      ${r.overdraft ? `<div class="overdraft">예산 초과 <b>${r.overdraft}</b>점 — 회복보다 부하가 이만큼 더 큽니다</div>` : ''}
      <div class="pill ${r.signal}">${EMOJI[r.signal]} ${esc(r.signalLabel)}</div>
      <p class="guide">${esc(r.guide)}</p>
      ${limitsHtml(r)}
      <div class="hint">신호등 기준: 🟢 ${r.thresholds.green}점 이상 · 🟡 ${r.thresholds.yellow}점 이상${r.cap != null ? ` · 진단 관리 상한 ${r.cap}점` : ''}${r.confidence.greenBlocked ? ' · 입력 부족으로 🟢 보류' : ''}</div>
      ${dxBadges(r)}
      ${warnHtml}
      ${r.missing.length ? `<div class="missing">입력 안 됨: ${r.missing.join(', ')} (없는 값은 중간값으로 계산)</div>` : ''}
      ${breakdownHtml(r)}`;
  }

  function limitsHtml(r) {
    const cells = r.limits
      .filter((l) => l.max)
      .map((l) => `<div class="lim${l.over ? ' over' : ''}" title="기준: ${esc(l.reason)}">
        <span class="k">${esc(l.label)}</span>
        <span class="v">${esc(l.maxText)}</span>
        <span class="a">${l.actual ? `지금 ${esc(l.actualLabel)}` : '&nbsp;'}</span>${l.over ? '<span class="o">⚠ 초과</span>' : ''}</div>`);
    return `<div class="limits" aria-label="오늘의 권장 한도">${cells.join('')}</div>`;
  }

  function dxBadges(r) {
    const items = r.diagnoses
      .filter((d) => d.phase !== 'resolved')
      .map((d) => `<span class="badge dx">🩺 ${esc(d.name || d.categoryLabel)} · ${esc(d.phaseLabel)}${d.daysLeft ? ` · ${d.daysLeft}일 남음` : ''}</span>`);
    if (r.hasRecord && r.confidence.level !== 'high') {
      items.push(`<span class="badge">입력 정확도 ${esc(r.confidence.label)}</span>`);
    }
    return items.length ? `<div class="badges">${items.join('')}</div>` : '';
  }

  /* ---------- 추이 ---------- */

  function renderTrend() {
    const n = +$('#range').value;
    const t = B.buildTrend(today, n, state);
    $('#trendBars').innerHTML = t.days
      .map((d) => {
        const sel = d.date === date ? ' sel' : '';
        if (d.empty) return `<button class="bar empty${sel}" data-date="${d.date}" aria-label="${md(d.date)} 기록 없음"><div class="col"></div><div class="m"></div><div class="d">${md(d.date)}</div></button>`;
        const dx = d.diagnoses.some((x) => x.phase !== 'resolved') ? '🩺' : '';
        return `<button class="bar ${d.signal}${sel}" data-date="${d.date}" aria-label="${md(d.date)} ${d.budget}점 ${esc(d.signalLabel)}">
          ${n <= 14 ? `<div class="v">${d.budget}</div>` : ''}<div class="col" style="height:${d.budget * 1.2}px"></div><div class="m">${dx}</div><div class="d">${md(d.date)}</div></button>`;
      })
      .join('');
    const recur = t.recurring.slice(0, 5).map((x) => `<li><span>${esc(x.title)}</span><b>${x.count}일</b></li>`).join('');
    $('#trendSummary').innerHTML = t.average == null
      ? '<p class="hint">기록이 없습니다.</p>'
      : `<div class="sumRow"><span>평균 <b>${t.average}</b>점</span><span>🟢 ${t.counts.green}일</span><span>🟡 ${t.counts.yellow}일</span><span>🔴 ${t.counts.red}일</span></div>
         <div class="hint">🩺 = 진단 관리 중 · 막대를 누르면 그 날짜로 이동</div>
         ${recur ? `<h2 style="margin-top:12px">자주 겹친 경고</h2><ul class="recur">${recur}</ul>` : '<p class="hint">이 기간에 겹침·괴리 경고는 없었습니다.</p>'}`;

    let weeks = '';
    for (let w = 0; w < 4; w++) {
      const end = B.addDays(today, -7 * w);
      const wt = B.buildTrend(end, 7, state);
      weeks += `<div class="week"><span>${md(B.addDays(end, -6))}~${md(end)}</span>
        <span class="meter" title="평균 ${wt.average ?? '-'}"><i style="width:${wt.average ?? 0}%"></i></span>
        <span>${wt.average == null ? '기록 없음' : `평균 ${wt.average} · 🟢${wt.counts.green} 🟡${wt.counts.yellow} 🔴${wt.counts.red}`}</span></div>`;
    }
    $('#weeks').innerHTML = weeks;
  }

  /* ---------- 진단 ---------- */

  function renderDiag() {
    const list = state.diagnoses;
    $('#diagList').innerHTML = list.length
      ? list
          .map((d) => {
            const p = B.diagnosisPhase(d, date, state.records, state.profile, R);
            const cat = R.diagnosis.categories[d.category];
            const label = p.phase === 'none' ? '시작 전' : R.diagnosis.phaseLabels[p.phase];
            const span = d.type === 'chronic' ? '만성 추적' : `${d.durationDays}일 + 완충 ${d.returnBufferDays ?? R.diagnosis.defaultReturnBufferDays}일`;
            return `<div class="dx-item"><div class="t">${esc(d.name)}</div>
              <div class="hint">${esc(cat.label)} · ${d.startDate} 시작 · ${span}</div>
              <div>${label}${p.strictness ? ` · 엄격도 ${p.strictness.toFixed(1)}` : ''}${p.reason === 'recovered' ? ' (회복 확인)' : p.reason === 'buffer_end' ? ' (완충 기간 종료)' : p.reason === 'manual' ? ' (직접 종료)' : ''}</div>
              <div class="row">${d.resolvedOn ? `<button data-dx-reopen="${esc(d.id)}">종료 취소(${esc(d.resolvedOn)} 종료됨)</button>` : `<button data-dx-end="${esc(d.id)}">${date} 종료 처리</button>`}<button class="danger" data-dx-del="${esc(d.id)}">삭제</button></div></div>`;
          })
          .join('')
      : '<p class="hint">등록된 진단이 없습니다.</p>';
  }

  function bindDiag() {
    $('#dxAdd').addEventListener('click', () => {
      const cat = $('#dxCategory').value;
      const d = B.normalizeDiagnosis({
        id: 'dx_' + Date.now().toString(36),
        name: $('#dxName').value.trim(),
        category: cat,
        type: $('#dxType').value,
        startDate: $('#dxStart').value,
        durationDays: $('#dxDays').value,
        returnBufferDays: $('#dxBuffer').value,
        returnCondition: { feelMin: $('#dxFeel').value, rhrDeltaMax: $('#dxRhr').value },
      });
      if (!d) return alert('시작일을 입력해 주세요.');
      state.diagnoses.push(d);
      $('#dxName').value = '';
      persist();
      renderAll();
    });
    $('#diagList').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.dxDel && confirm('이 진단 기록을 삭제할까요?')) state.diagnoses = state.diagnoses.filter((d) => d.id !== b.dataset.dxDel);
      else if (b.dataset.dxEnd) state.diagnoses.find((d) => d.id === b.dataset.dxEnd).resolvedOn = date;
      else if (b.dataset.dxReopen) delete state.diagnoses.find((d) => d.id === b.dataset.dxReopen).resolvedOn;
      else return;
      persist();
      renderAll();
    });
  }

  /* ---------- 데이터 ---------- */

  function renderData() {
    const auto = B.autoBaseline(state.records, today);
    $('#baseline').value = state.profile.baselineRhr ?? '';
    $('#baselineHint').textContent = state.profile.baselineRhr != null
      ? '직접 입력한 값을 씁니다. 비우면 직전 14일 중앙값을 씁니다.'
      : auto != null ? `비워 두면 직전 14일 중앙값(현재 ${auto}bpm)을 씁니다.` : '비워 두면 기록 5일 이상일 때 직전 14일 중앙값을 씁니다. 그 전에는 심박 변화를 보지 않습니다.';
  }

  function replaceState(next) {
    state = next;
    persist();
    syncForm();
    renderAll();
  }

  function bindData() {
    $('#baseline').addEventListener('input', (e) => {
      state.profile.baselineRhr = e.target.value === '' ? null : +e.target.value;
      persist();
      renderDash();
    });
    $('#csvImport').addEventListener('click', () => {
      const res = B.parseAutoCsv($('#csv').value);
      const n = Object.keys(res.records).length;
      if (res.error) { $('#csvMsg').textContent = res.error; return; }
      for (const [d, rec] of Object.entries(res.records)) state.records[d] = B.mergeRecord(state.records[d], rec);
      persist(); syncForm(); renderAll();
      $('#csvMsg').textContent = `${n}일 가져옴${res.skipped ? `, ${res.skipped}줄 건너뜀` : ''}`;
    });
    $('#exportJson').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
      a.download = `bodysignal-${today}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('#importJson').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const next = B.normalizeState(JSON.parse(await file.text()));
        if (!confirm(`현재 데이터를 지우고 기록 ${Object.keys(next.records).length}일, 진단 ${next.diagnoses.length}건으로 교체할까요?`)) return;
        replaceState(next);
        $('#jsonMsg').textContent = '불러왔습니다.';
      } catch (err) {
        $('#jsonMsg').textContent = '파일을 읽을 수 없습니다.';
      } finally {
        e.target.value = '';
      }
    });
    const loadSample = () => {
      if (Object.keys(state.records).length && !confirm('현재 기록을 지우고 샘플 14일로 교체할까요?')) return;
      replaceState(B.makeSampleState(today));
      date = today;
      $('#date').value = date;
    };
    $('#loadSample').addEventListener('click', loadSample);
    $('#loadSample2').addEventListener('click', loadSample);
    $('#resetAll').addEventListener('click', () => {
      if (confirm('모든 기록과 진단을 삭제할까요? 되돌릴 수 없습니다.')) replaceState(B.emptyState());
    });
  }

  /* ---------- 공통 ---------- */

  // 저장된 데이터가 손상돼 계산이 실패해도 앱이 빈 화면으로 멈추지 않고, 백업·초기화할 길을 남긴다
  function renderAll() {
    $('#welcome').hidden = Object.keys(state.records).length > 0 || state.diagnoses.length > 0;
    try {
      renderDash();
      if (view === 'trend') renderTrend();
      if (view === 'diag') renderDiag();
    } catch (err) {
      console.error(err);
      $('#dash').innerHTML = `<p class="guide">저장된 데이터로 계산하지 못했습니다. 데이터 탭에서 백업(내보내기)한 뒤 진단 기록을 지우거나 전체 삭제해 주세요.</p><p class="hint">${esc(err.message)}</p>`;
    }
    if (view === 'data') renderData();
  }

  function setDate(d) {
    if (!d || d > today) return;
    date = d;
    $('#date').value = d;
    syncForm();
    renderAll();
  }

  function showView(v) {
    view = v;
    for (const s of $$('main > section')) s.hidden = s.dataset.view !== v;
    for (const t of $$('.tabs button')) t.setAttribute('aria-selected', String(t.dataset.view === v));
    if (v === 'diag' && !$('#dxStart').value) $('#dxStart').value = date;
    renderAll();
  }

  function init() {
    buildPickers();
    bindForm();
    bindDiag();
    bindData();
    const input = $('#date');
    input.max = today;
    input.value = date;
    input.addEventListener('change', () => setDate(input.value));
    $('#prev').addEventListener('click', () => setDate(B.addDays(date, -1)));
    $('#next').addEventListener('click', () => setDate(B.addDays(date, 1)));
    $('#todayBtn').addEventListener('click', () => setDate(today));
    $('.tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showView(b.dataset.view); });
    $('#range').addEventListener('change', renderTrend);
    $('#trendBars').addEventListener('click', (e) => {
      const b = e.target.closest('.bar');
      if (b) { setDate(b.dataset.date); showView('today'); }
    });
    // 앱을 켜 둔 채 날짜가 바뀌거나 다른 탭에서 저장하면 화면을 맞춘다
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const now = localToday();
      if (now !== today) {
        const wasToday = date === today;
        today = now;
        input.max = today;
        if (wasToday) setDate(today);
      }
    });
    window.addEventListener('storage', (e) => {
      if (e.key !== B.STORAGE_KEY) return;
      state = B.load(localStorage);
      syncForm();
      renderAll();
    });
    syncForm();
    renderAll();
  }

  init();
})();
