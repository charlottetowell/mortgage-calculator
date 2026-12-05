/* Mortgage Planner — UI, state and rendering. Depends on Engine, Charts, Store. */
(function () {
  'use strict';

  // ------------------------------------------------------------------ state
  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  const DEFAULTS = {
    version: 1,
    purchase: { price: 800000, stampDuty: 0, otherCosts: 3000, lmi: 0, useOverride: false, loanOverride: 660000 },
    people: [
      { name: 'Person 1', cash: 71500, offsetInitial: 5000, offsetAmount: 100, offsetFreq: 'weekly' },
      { name: 'Person 2', cash: 71500, offsetInitial: 5000, offsetAmount: 100, offsetFreq: 'weekly' },
    ],
    joint: { offsetInitial: 10000, offsetAmount: 400, offsetFreq: 'weekly' },
    split: 50,
    loan: { rate: 5.49, termYears: 30, freq: 'weekly', method: 'standard', start: '' },
    rates: { changes: [], onChange: 'recalc' },
    strategy: 'keep',
    savingsRate: 0,
    horizonYears: 30,
    invest: {
      enabled: false,
      redirectAfterPayoff: true,
      people: [
        { initial: 0, amount: 500, freq: 'monthly', startYears: 2, returnRate: 7 },
        { initial: 0, amount: 500, freq: 'monthly', startYears: 2, returnRate: 7 },
      ],
    },
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  function merge(base, over) {
    if (Array.isArray(base)) {
      if (!Array.isArray(over)) return clone(base);
      // arrays of objects with a template (people) merge element-wise; others take `over`
      if (base.length && typeof base[0] === 'object') return base.map((b, i) => merge(b, over[i]));
      return clone(over);
    }
    if (base && typeof base === 'object') {
      const out = {};
      for (const k of Object.keys(base)) out[k] = over && k in over ? merge(base[k], over[k]) : clone(base[k]);
      return out;
    }
    return over === undefined || over === null || typeof over !== typeof base ? base : over;
  }
  function normalise(s) {
    // Models saved before investing was per-person: split the household plan in half.
    if (s && s.invest && !Array.isArray(s.invest.people) && 'amount' in s.invest) {
      const o = s.invest;
      const half = { initial: (+o.initial || 0) / 2, amount: (+o.amount || 0) / 2, freq: o.freq || 'monthly', startYears: +o.startYears || 0, returnRate: +o.returnRate || 0 };
      s = { ...s, invest: { enabled: !!o.enabled, redirectAfterPayoff: o.redirectAfterPayoff !== false, people: [{ ...half }, { ...half }] } };
    }
    const st = merge(DEFAULTS, s || {});
    st.rates.changes = (s && s.rates && Array.isArray(s.rates.changes) ? s.rates.changes : [])
      .map(c => ({ years: +c.years || 0, rate: +c.rate || 0 }));
    if (!st.loan.start) st.loan.start = todayISO();
    return st;
  }

  function getPath(obj, path) {
    return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  }
  function setPath(obj, path, val) {
    const keys = path.split('.');
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
    o[keys[keys.length - 1]] = val;
  }

  let state = normalise(null);
  let current = { id: null, name: 'Untitled model' };
  let view = 'setup';
  let R = null; // latest results

  // ------------------------------------------------------------------ formatting
  const AUD = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 });
  const NUM = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 });
  const money = (v) => AUD.format(Math.round(v || 0)).replace('-$', '−$');
  const signed = (v) => (v >= 0 ? '+' : '−') + AUD.format(Math.abs(Math.round(v)));
  const pct = (v) => `${(+v).toFixed(2)}%`;
  const FREQ_WORD = { weekly: 'week', fortnightly: 'fortnight', monthly: 'month' };
  const FREQ_SHORT = { weekly: 'wk', fortnightly: 'fn', monthly: 'mth' };
  const yrs = (day) => `${(day / Engine.YEAR_DAYS).toFixed(1)} yrs`;
  let startDate = Engine.parseDate(state.loan.start);
  const dateAtDay = (day) => Engine.addDays(startDate, Math.round(day));
  const monthYear = (d) => d.toLocaleDateString('en-AU', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const whenDay = (day) => monthYear(dateAtDay(day));
  const xLabel = (t) => `Year ${t.toFixed(1)} · ${monthYear(Engine.addMonths(startDate, Math.round(t * 12)))}`;
  const parseMoney = (s) => {
    const n = parseFloat(String(s).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }

  // ------------------------------------------------------------------ model
  function purchase(st) {
    const p = st.purchase;
    const cash = st.people.map(x => Math.max(0, x.cash || 0));
    const cashTotal = cash[0] + cash[1];
    const costs = (p.stampDuty || 0) + (p.otherCosts || 0) + (p.lmi || 0);
    const totalCost = (p.price || 0) + costs;
    const calcLoan = Math.max(0, totalCost - cashTotal);
    const loan = p.useOverride ? Math.max(0, p.loanOverride || 0) : calcLoan;
    const deposit = Math.max(0, (p.price || 0) - loan);
    const lvr = p.price > 0 ? loan / p.price : 0;
    const shortfall = p.useOverride ? totalCost - cashTotal - loan : 0; // >0 means cash doesn't cover it
    return { cash, cashTotal, costs, totalCost, loan, calcLoan, deposit, lvr, shortfall };
  }

  function compute(st) {
    startDate = Engine.parseDate(st.loan.start);
    const pur = purchase(st);
    const rate = Math.min(30, Math.max(0, st.loan.rate || 0)) / 100;
    const termYears = Math.min(40, Math.max(1, Math.round(st.loan.termYears || 30)));
    const horizonYears = Math.min(Engine.MAX_YEARS, Math.max(1, Math.round(st.horizonYears || 30)));
    const base = {
      principal: pur.loan, rate, termYears, freq: st.loan.freq, method: st.loan.method, start: startDate,
      rateChanges: Engine.rateSchedule(st.rates.changes), onRateChange: st.rates.onChange,
      savingsRate: (st.savingsRate || 0) / 100, horizonYears,
    };
    const offsets = [
      { initial: st.joint.offsetInitial, amount: st.joint.offsetAmount, freq: st.joint.offsetFreq },
      { initial: st.people[0].offsetInitial, amount: st.people[0].offsetAmount, freq: st.people[0].offsetFreq },
      { initial: st.people[1].offsetInitial, amount: st.people[1].offsetAmount, freq: st.people[1].offsetFreq },
    ];
    const iv = st.invest;
    const sp = Math.min(100, Math.max(0, st.split || 0)) / 100;
    const ownPause = (p) => Math.max(0, p.startYears || 0);
    const investCfg = (startFn) => ({
      people: iv.people.map((p, i) => ({
        initial: p.initial || 0, amount: p.amount || 0, freq: p.freq, startYears: startFn(p),
        returnRate: (p.returnRate || 0) / 100, pauseOffset: i + 1,   // paused money -> own offset
      })),
      offsetOwner: [null, 0, 1],
      split: [sp, 1 - sp],
      redirectAfterPayoff: !!iv.redirectAfterPayoff,
    });
    const planInvest = iv.enabled ? investCfg(ownPause) : { people: [] };

    const sim = (over) => Engine.simulate({ ...base, offsets, strategy: st.strategy, invest: planInvest, ...over });
    const plan = sim({});
    const noOffset = sim({ offsets: [], invest: undefined, strategy: 'keep', horizonYears: 0 });
    const keep = st.strategy === 'keep' ? plan : sim({ strategy: 'keep' });
    const payoff = st.strategy === 'payoff' ? plan : sim({ strategy: 'payoff' });

    // Investing comparison always uses the Invest inputs, whether or not they're in the plan.
    const invScen = {
      offsetFirst: sim({ invest: investCfg(() => Infinity) }),
      paused: sim({ invest: investCfg(ownPause) }),
      fromStart: sim({ invest: investCfg(() => 0) }),
    };

    const stress = [0, 1, 2, 3].map(d => ({
      delta: d,
      rate: rate + d / 100,
      res: sim({ rate: rate + d / 100, rateChanges: [] }),
    }));

    return { pur, base, rate, termYears, horizonYears, plan, noOffset, keep, payoff, invScen, stress };
  }

  // Resample a result onto month indices 0..months (holds the final value after it ends).
  function byMonth(res) {
    if (res._bm) return res._bm;
    const arr = [];
    for (const s of res.snaps) arr[s.m] = s;
    for (let i = 1; i < arr.length; i++) if (!arr[i]) arr[i] = arr[i - 1];
    res._bm = arr;
    return arr;
  }
  function series(res, months, fn) {
    const bm = byMonth(res);
    const out = new Array(months + 1);
    for (let m = 0; m <= months; m++) out[m] = { x: m / 12, y: fn(bm[Math.min(m, bm.length - 1)], m >= bm.length) };
    return out;
  }
  const monthsOf = (res) => (res.payoffDay != null ? Math.ceil(res.payoffDay / Engine.YEAR_DAYS * 12) : Engine.MAX_YEARS * 12);

  // ------------------------------------------------------------------ binding
  function fmtInput(type, v) {
    if (type === 'money') return v ? NUM.format(Math.round(v * 100) / 100) : '0';
    if (type === 'number') return v === '' || v == null ? '' : String(v);
    return v == null ? '' : v;
  }
  function populate(force) {
    $$('[data-bind]').forEach((node) => {
      const path = node.dataset.bind;
      const v = getPath(state, path);
      if (node.classList.contains('seg')) {
        $$('button', node).forEach(b => {
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', String(b.dataset.value === v));
        });
        return;
      }
      if (!force && node === document.activeElement) return;
      const type = node.dataset.type;
      if (type === 'bool') node.checked = !!v;
      else node.value = fmtInput(type, v);
    });
    $$('[data-show-if]').forEach(n => { n.hidden = !getPath(state, n.dataset.showIf); });
    $$('[data-hide-if]').forEach(n => {
      const [p, val] = n.dataset.hideIf.split('=');
      n.hidden = String(getPath(state, p)) === val;
    });
  }
  function readInput(node) {
    const type = node.dataset.type;
    if (type === 'bool') return node.checked;
    if (type === 'money') return parseMoney(node.value);
    if (type === 'number') { const n = parseFloat(node.value); return isFinite(n) ? n : 0; }
    return node.value;
  }

  let pending = 0;
  function changed(opts = {}) {
    if (opts.populate) populate();
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      recompute();
      saveDraftSoon();
      updateDirty();
    });
  }

  function bindEvents() {
    const onInput = (e) => {
      const node = e.target.closest && e.target.closest('[data-bind]');
      if (!node || node.classList.contains('seg')) return;
      setPath(state, node.dataset.bind, readInput(node));
      if (node.dataset.bind.startsWith('rates.changes')) renderRateRows(false);
      changed();
      populateConditionals();
    };
    document.addEventListener('input', onInput);
    document.addEventListener('change', onInput);
    document.addEventListener('focusout', (e) => {
      const node = e.target;
      if (node && node.dataset && node.dataset.type === 'money') node.value = fmtInput('money', getPath(state, node.dataset.bind));
    });
    document.addEventListener('focusin', (e) => {
      const node = e.target;
      if (node && node.dataset && (node.dataset.type === 'money' || node.dataset.type === 'number') && node.select) {
        setTimeout(() => { try { node.select(); } catch (_) { /* date inputs */ } }, 0);
      }
    });
    document.addEventListener('click', (e) => {
      const b = e.target.closest('.seg[data-bind] button');
      if (!b) return;
      const seg = b.closest('.seg');
      setPath(state, seg.dataset.bind, b.dataset.value);
      populate();
      changed();
    });

    $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));

    $('#splitByDeposit').addEventListener('click', () => {
      const c = state.people.map(p => p.cash || 0);
      const tot = c[0] + c[1];
      state.split = tot > 0 ? Math.round(c[0] / tot * 100) : 50;
      changed({ populate: true });
    });

    $('#addRate').addEventListener('click', () => {
      const last = state.rates.changes[state.rates.changes.length - 1];
      state.rates.changes.push(last ? { years: +(last.years + 1).toFixed(2), rate: last.rate } : { years: 1, rate: +(state.loan.rate + 0.25).toFixed(2) });
      renderRateRows(true);
      changed();
    });

    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => renderView());
    let rt = 0;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { setHeaderHeight(); }, 100); });
  }
  function populateConditionals() {
    $$('[data-show-if]').forEach(n => { n.hidden = !getPath(state, n.dataset.showIf); });
  }

  // ------------------------------------------------------------------ views
  const isDesktop = () => matchMedia('(min-width: 1024px)').matches;
  function setView(v) {
    if (isDesktop() && v === 'setup') v = 'overview';
    view = v;
    document.body.dataset.view = v;
    $$('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === v)));
    try { localStorage.setItem('mortgage-planner:view', v); } catch (_) { /* ignore */ }
    renderView();
    if (!isDesktop()) window.scrollTo({ top: 0 });
  }
  function setHeaderHeight() {
    document.documentElement.style.setProperty('--header-h', `${$('.topbar').offsetHeight}px`);
    if (isDesktop() && view === 'setup') setView('overview');
  }

  // ------------------------------------------------------------------ render
  function out(key, text) {
    $$(`[data-out="${key}"]`).forEach(n => { n.textContent = text; });
  }
  function recompute() {
    R = compute(state);
    renderCommon();
    renderView();
  }
  function renderView() {
    if (!R) return;
    if (view === 'setup' || isDesktop()) renderSetup();
    if (view === 'overview') renderOverview();
    if (view === 'payoff') renderPayoff();
    if (view === 'rates') renderRates();
    if (view === 'invest') renderInvest();
  }

  const freqWord = () => FREQ_WORD[state.loan.freq];
  const perFreq = (v) => `${money(v)}/${FREQ_SHORT[state.loan.freq]}`;
  const names = () => state.people.map((p, i) => (p.name || '').trim() || `Person ${i + 1}`);

  function renderCommon() {
    const { pur, plan, noOffset } = R;
    const n = names();
    out('p1Name', n[0]); out('p2Name', n[1]);
    out('p1CashLabel', n[0]); out('p2CashLabel', n[1]);
    out('kpiRepayment', perFreq(plan.initialRepayment));
    out('kpiInterestFree', plan.interestFreeDay != null ? whenDay(plan.interestFreeDay) : 'Not reached');
    out('kpiDebtFree', plan.payoffDay != null ? whenDay(plan.payoffDay) : '50+ yrs');
    out('kpiSaved', money(noOffset.interestPaid - plan.interestPaid));
    out('loanAmountShort', `${money(pur.loan)} loan`);
    out('loanMeta', `${pct(state.loan.rate)} · ${R.termYears} yrs`);
    const offStart = state.joint.offsetInitial + state.people[0].offsetInitial + state.people[1].offsetInitial;
    out('offsetMeta', `${money(offStart)} to start`);
    out('baseRate', pct(state.loan.rate));
    out('offsetReturn', `${pct(state.loan.rate)} p.a.`);
    out('splitLabel', `${state.split} / ${100 - state.split}`);
  }

  // ---------- Setup
  function renderSetup() {
    const { pur, plan } = R;
    const n = names();
    out('totalCost', money(pur.totalCost));
    out('deposit', `${money(pur.deposit)} (${((1 - pur.lvr) * 100).toFixed(1)}%)`);
    out('loanAmount', money(pur.loan));
    out('lvr', `${(pur.lvr * 100).toFixed(1)}%`);
    const badge = $('[data-out="lvrBadge"]');
    badge.hidden = false;
    if (pur.lvr > 0.8) { badge.className = 'badge warn'; badge.textContent = 'LMI likely'; }
    else { badge.className = 'badge ok'; badge.textContent = 'No LMI'; }
    out('minRepayment', `${money(plan.initialRepayment)} / ${freqWord()}`);

    // Funding bar: who pays for the total cost.
    const parts = [
      { label: n[0], v: pur.cash[0], c: '--s-p1', dark: true },
      { label: n[1], v: pur.cash[1], c: '--s-p2' },
      { label: 'Loan', v: pur.loan, c: '--s-loan' },
    ];
    const tot = parts.reduce((a, p) => a + p.v, 0) || 1;
    const bar = $('#fundingBar');
    bar.replaceChildren(...parts.filter(p => p.v > 0).map(p => {
      const share = p.v / tot;
      const d = el('div', { class: p.dark ? 'dark-label' : '', title: `${p.label}: ${money(p.v)} (${(share * 100).toFixed(1)}%)` });
      d.style.flex = `${p.v} 1 0`;
      d.style.background = `var(${p.c})`;
      if (share > 0.09) d.textContent = `${Math.round(share * 100)}%`;
      return d;
    }));
    const legend = $('#fundingLegend');
    legend.replaceChildren(...parts.map(p => {
      const k = el('span', { class: 'key-box' }); k.style.setProperty('--c', `var(${p.c})`);
      return el('li', null, k, `${p.label} ${money(p.v)}`);
    }));
    if (pur.shortfall > 1) {
      legend.append(el('li', null, `⚠ Cash + loan is ${money(pur.shortfall)} short of the total cost`));
    }

    renderCashflow();
    renderRateRows(false);
  }

  function renderCashflow() {
    const n = names();
    const sp = (state.split || 0) / 100;
    const shares = [sp, 1 - sp];
    const repayM = Engine.perMonth(R.plan.initialRepayment, state.loan.freq);
    const jointM = Engine.perMonth(state.joint.offsetAmount, state.joint.offsetFreq);
    const ownM = state.people.map(p => Engine.perMonth(p.offsetAmount, p.offsetFreq));
    const iv = state.invest;
    const invM = iv.enabled ? iv.people.map(p => Engine.perMonth(p.amount, p.freq)) : [0, 0];
    const rows = [
      ['Loan repayment', repayM * shares[0], repayM * shares[1]],
      ['Joint offset', jointM * shares[0], jointM * shares[1]],
      ['Own offset', ownM[0], ownM[1]],
    ];
    if (invM[0] || invM[1]) rows.push([iv.people.some(p => p.startYears > 0) ? 'Own investing (to own offset while paused)' : 'Own investing', invM[0], invM[1]]);
    const t = $('#cashflowTable');
    const head = el('tr', null, el('th', null, ''), el('th', { class: 'num' }, n[0]), el('th', { class: 'num' }, n[1]), el('th', { class: 'num' }, 'Total'));
    const body = rows.map(r => el('tr', null, el('td', null, r[0]), el('td', { class: 'num' }, money(r[1])), el('td', { class: 'num' }, money(r[2])), el('td', { class: 'num' }, money(r[1] + r[2]))));
    const tot = rows.reduce((a, r) => [a[0] + r[1], a[1] + r[2]], [0, 0]);
    const total = el('tr', { class: 'total' }, el('td', null, 'Per month'), el('td', { class: 'num' }, money(tot[0])), el('td', { class: 'num' }, money(tot[1])), el('td', { class: 'num' }, money(tot[0] + tot[1])));
    t.replaceChildren(el('thead', null, head), el('tbody', null, body, total));
  }

  // ---------- Overview
  function renderOverview() {
    const { pur, plan, noOffset } = R;
    const st = state;
    const n = names();
    const ratePath = st.rates.changes.length ? `${st.rates.changes.length} rate change${st.rates.changes.length > 1 ? 's' : ''}` : 'flat rate';
    const strat = st.strategy === 'payoff' ? 'pay off from offset at the interest-free point' : 'keep offset & pay minimum';
    const inv = st.invest.enabled ? `investing ${st.invest.people.map((p, i) => `${n[i]} ${money(Engine.perMonth(p.amount, p.freq))}/mth${p.startYears > 0 ? ` from yr ${NUM.format(p.startYears)}` : ''}`).join(', ')}` : 'no investing';
    out('overviewSub', `Plan: ${strat} · ${ratePath} · ${inv}.`);

    out('statLoan', money(pur.loan));
    out('statLvr', `LVR ${(pur.lvr * 100).toFixed(1)}%`);
    out('statRepayment', perFreq(plan.initialRepayment));
    out('statRepaymentNote', plan.peakRepayment > plan.initialRepayment + 0.5 ? `Peaks at ${perFreq(plan.peakRepayment)}` : `${money(Engine.perMonth(plan.initialRepayment, st.loan.freq))} a month`);
    out('statIF', plan.interestFreeDay != null ? whenDay(plan.interestFreeDay) : 'Not reached');
    out('statIFNote', plan.interestFreeDay != null ? `in ${yrs(plan.interestFreeDay)}` : 'offsets never catch the loan');
    out('statPayoff', plan.payoffDay != null ? whenDay(plan.payoffDay) : '50+ yrs');
    const saveYrs = noOffset.payoffDay != null && plan.payoffDay != null ? (noOffset.payoffDay - plan.payoffDay) / Engine.YEAR_DAYS : 0;
    out('statPayoffNote', plan.payoffDay != null ? `${yrs(plan.payoffDay)} · ${saveYrs.toFixed(1)} yrs early` : '');
    out('statInterest', money(plan.interestPaid));
    out('statInterestNote', `vs ${money(noOffset.interestPaid)} with no offset`);
    out('statSaved', money(noOffset.interestPaid - plan.interestPaid));
    out('statSavedNote', `${(((noOffset.interestPaid - plan.interestPaid) / (noOffset.interestPaid || 1)) * 100).toFixed(0)}% less interest`);

    const months = Math.max(monthsOf(plan), monthsOf(noOffset), 12);
    const xMax = Math.ceil(months / 12);
    const markers = [];
    if (plan.interestFreeDay != null) markers.push({ x: plan.interestFreeDay / Engine.YEAR_DAYS, label: `Interest-free ${whenDay(plan.interestFreeDay)}`, color: '--ink-2' });
    if (plan.payoffDay != null && (plan.interestFreeDay == null || plan.payoffDay - plan.interestFreeDay > 200)) {
      markers.push({ x: plan.payoffDay / Engine.YEAR_DAYS, label: `Loan closed ${whenDay(plan.payoffDay)}`, color: '--ink-3' });
    }
    Charts.line('chart-loanOffset', {
      xMax, xLabel, markers, legendId: 'legend-loanOffset',
      series: [
        { label: 'Loan, no offset', data: series(noOffset, months, s => s.balance), color: '--s-base', width: 1.5, dash: [5, 4] },
        { label: 'Loan balance', data: series(plan, months, s => s.balance), color: '--s-loan', fill: 'origin', fillAlpha: 0.08 },
        { label: 'Total offset', data: series(plan, months, s => s.offset), color: '--s-joint', fill: 'origin', fillAlpha: 0.12 },
      ],
    });

    Charts.line('chart-offsets', {
      xMax, xLabel, stacked: true, legendId: 'legend-offsets',
      series: [
        // 2px surface-coloured edge separates the stacked bands
        { label: 'Joint', data: series(plan, months, s => s.offsets[0]), color: '--s-joint', edgeColor: '--surface', fill: 'origin', fillAlpha: 0.85, stack: 'o', box: true },
        { label: n[0], data: series(plan, months, s => s.offsets[1]), color: '--s-p1', edgeColor: '--surface', fill: '-1', fillAlpha: 0.85, stack: 'o', box: true },
        { label: n[1], data: series(plan, months, s => s.offsets[2]), color: '--s-p2', edgeColor: '--surface', fill: '-1', fillAlpha: 0.85, stack: 'o', box: true },
        { label: 'Total', data: series(plan, months, s => s.offset), color: '--ink-3', width: 0, stack: 'total', legend: false },
      ],
    });

    const yr = Engine.yearly(plan).filter(r => r.interest > 0.5 || r.principal > 0.5);
    // Keep the one-off pay-out from the offset out of the bars so regular years stay readable.
    let lumpYear = null;
    if (plan.lumpSum > 0 && plan.payoffDay != null) {
      const row = yr.find(r => r.year === Math.ceil(plan.payoffDay / Engine.YEAR_DAYS));
      if (row) { row.principal = Math.max(0, row.principal - plan.lumpSum); lumpYear = row.year; }
    }
    out('splitSub', lumpYear
      ? `Interest vs principal per loan year, plus ${money(plan.lumpSum)} paid out from the offset in year ${lumpYear}.`
      : 'Interest vs principal per loan year.');
    Charts.bars('chart-split', {
      labels: yr.map(r => r.year),
      xLabel: (l) => `Loan year ${l}`,
      stacked: true,
      legendId: 'legend-split',
      series: [
        { label: 'Principal', data: yr.map(r => r.principal), color: '--s-joint' },
        { label: 'Interest', data: yr.map(r => r.interest), color: '--s-loan' },
      ],
    });

    renderYearTable();
  }

  function renderYearTable() {
    const rows = Engine.yearly(R.plan).slice(0, R.horizonYears);
    const inv = state.invest.enabled;
    const t = $('#yearTable');
    const hdr = ['Year', 'Rate', `Repay/${FREQ_SHORT[state.loan.freq]}`, 'Interest', 'Principal', 'Loan', 'Offset'];
    if (inv) hdr.push('Invested');
    hdr.push('Net');
    const ifYear = R.plan.interestFreeDay != null ? Math.ceil(R.plan.interestFreeDay / Engine.YEAR_DAYS) : null;
    t.replaceChildren(
      el('thead', null, el('tr', null, hdr.map(h => el('th', null, h)))),
      el('tbody', null, rows.map(r => {
        const cells = [r.year, pct(r.rate * 100), r.repayment ? money(r.repayment) : '–', money(r.interest), money(r.principal), money(r.balance), money(r.offset + r.cash)];
        if (inv) cells.push(money(r.invest));
        cells.push(money(r.net));
        return el('tr', { class: r.year === ifYear ? 'hl' : '' }, cells.map(c => el('td', null, c)));
      })),
    );
  }

  // ---------- Payoff
  function renderPayoff() {
    const { keep, payoff, noOffset, horizonYears } = R;
    const H = horizonYears;
    const atH = (res) => Engine.at(res.snaps, H);
    const k = atH(keep), p = atH(payoff);
    const box = $('#payoffCompare');
    const reached = keep.interestFreeDay != null;

    const card = (key, title, res, extra, colorVar) => {
      const s = atH(res);
      const line = el('span', { class: 'key-line' }); line.style.setProperty('--c', `var(${colorVar})`);
      return el('div', { class: `option${state.strategy === key ? ' selected' : ''}` },
        el('div', { class: 'option-head' }, line, title, state.strategy === key ? el('span', { class: 'tag' }, 'In plan') : null),
        el('dl', null,
          el('dt', null, 'Interest-free'), el('dd', null, res.interestFreeDay != null ? whenDay(res.interestFreeDay) : '–'),
          el('dt', null, 'Loan closed'), el('dd', null, res.payoffDay != null ? `${whenDay(res.payoffDay)} (${yrs(res.payoffDay)})` : '–'),
          el('dt', null, 'Total interest'), el('dd', null, money(res.interestPaid)),
          extra,
          el('dt', null, `Cash (offset + savings), yr ${H}`), el('dd', null, money(s.offset + s.cash)),
          el('dt', null, `Net position, yr ${H}`), el('dd', null, money(s.net)),
        ));
    };
    const insight = el('div', { class: 'insight' });
    if (!reached) {
      insight.append('Your offsets never catch up with the loan before the minimum repayments clear it, so both strategies are the same. Increase the regular offset deposits to bring the interest-free point forward.');
    } else {
      const earlier = (keep.payoffDay - payoff.payoffDay) / Engine.YEAR_DAYS;
      const diff = p.net - k.net;
      insight.append(
        'From ', el('strong', null, whenDay(keep.interestFreeDay)), ' your offsets cover the loan, so you pay no more interest either way. ',
        `Paying it out uses ${money(payoff.lumpSum)} of offset cash and closes the loan ${earlier.toFixed(1)} years sooner; keeping it leaves that cash available and the minimum repayments finish the job in ${whenDay(keep.payoffDay)}. `,
        Math.abs(diff) < 100
          ? 'Your net position ends up the same, so the choice is about flexibility (cash on hand) versus being officially debt-free.'
          : `By year ${H} paying out leaves you ${money(Math.abs(diff))} ${diff > 0 ? 'better' : 'worse'} off: after the payout, the money that would keep going into an already fully-offset loan ${state.invest.enabled && state.invest.redirectAfterPayoff ? 'is invested' : `earns ${pct(state.savingsRate)} in savings`} instead.`,
      );
    }
    box.replaceChildren(
      card('keep', 'Keep offset, pay minimum', keep, [], '--s-joint'),
      card('payoff', 'Pay off from offset', payoff, [el('dt', null, 'Paid out from offset'), el('dd', null, payoff.lumpSum ? money(payoff.lumpSum) : '–')], '--s-alt'),
      insight,
    );

    const months = Math.max(H * 12, monthsOf(keep));
    const xMax = Math.ceil(months / 12);
    const markers = reached ? [{ x: keep.interestFreeDay / Engine.YEAR_DAYS, label: `Interest-free ${whenDay(keep.interestFreeDay)}`, color: '--ink-2' }] : [];
    if (keep.payoffDay != null && reached) markers.push({ x: keep.payoffDay / Engine.YEAR_DAYS, label: 'Min. repayments finish', color: '--ink-3' });
    Charts.line('chart-payoffLoan', {
      xMax, xLabel, markers, legendId: 'legend-payoffLoan',
      series: [
        { label: 'No offset', data: series(noOffset, months, s => s.balance), color: '--s-base', width: 1.5, dash: [5, 4] },
        { label: 'Keep offset', data: series(keep, months, s => s.balance), color: '--s-joint' },
        { label: 'Pay off from offset', data: series(payoff, months, s => s.balance), color: '--s-alt' },
      ],
    });
    Charts.line('chart-payoffCash', {
      xMax, xLabel, markers: markers.slice(0, 1), legendId: 'legend-payoffCash',
      series: [
        { label: 'Keep offset', data: series(keep, months, s => s.offset + s.cash), color: '--s-joint' },
        { label: 'Pay off from offset', data: series(payoff, months, s => s.offset + s.cash), color: '--s-alt' },
      ],
    });
  }

  // ---------- Rates
  const r2 = (v) => Math.round(v * 100) / 100;
  const PRESETS = [
    { label: 'Flat', f: () => [] },
    { label: '+0.25% × 4 this year', f: b => [0.25, 0.5, 0.75, 1].map((y, i) => ({ years: y, rate: r2(b + 0.25 * (i + 1)) })) },
    { label: '+1% in 6 months', f: b => [{ years: 0.5, rate: r2(b + 1) }] },
    { label: '+2% over 2 years', f: b => [0.5, 1, 1.5, 2].map((y, i) => ({ years: y, rate: r2(b + 0.5 * (i + 1)) })) },
    { label: 'Up 1.5%, back by yr 5', f: b => [{ years: 0.5, rate: r2(b + 0.75) }, { years: 1, rate: r2(b + 1.5) }, { years: 3, rate: r2(b + 1) }, { years: 4, rate: r2(b + 0.5) }, { years: 5, rate: r2(b) }] },
    { label: '−1% over a year', f: b => [0.25, 0.5, 0.75, 1].map((y, i) => ({ years: y, rate: r2(Math.max(0, b - 0.25 * (i + 1))) })) },
  ];
  function renderPresets() {
    $('#ratePresets').replaceChildren(...PRESETS.map(p => el('button', {
      type: 'button', class: 'chip',
      onclick: () => { state.rates.changes = p.f(+state.loan.rate || 0); renderRateRows(true); changed(); },
    }, p.label)));
  }
  let rateRowsKey = '';
  function renderRateRows(force) {
    const key = String(state.rates.changes.length);
    if (!force && key === rateRowsKey) return;
    rateRowsKey = key;
    const wrap = $('#rateRows');
    if (!state.rates.changes.length) {
      wrap.replaceChildren(el('div', { class: 'rate-empty' }, `No changes: ${pct(state.loan.rate)} for the whole loan.`));
      return;
    }
    wrap.replaceChildren(...state.rates.changes.map((c, i) => el('div', { class: 'rate-row' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'After'),
        el('span', { class: 'input-wrap' }, el('input', { 'data-bind': `rates.changes.${i}.years`, 'data-type': 'number', inputmode: 'decimal', step: '0.25' }), el('span', { class: 'affix' }, 'yrs'))),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Rate becomes'),
        el('span', { class: 'input-wrap' }, el('input', { 'data-bind': `rates.changes.${i}.rate`, 'data-type': 'number', inputmode: 'decimal', step: '0.05' }), el('span', { class: 'affix' }, '%'))),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': `Remove change ${i + 1}`,
        onclick: () => { state.rates.changes.splice(i, 1); renderRateRows(true); changed(); },
      }, trashIcon()),
    )));
    populate(true);
  }
  function trashIcon() {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
    return s;
  }

  function renderRates() {
    const { plan, stress, rate } = R;
    renderRateRows(false);
    const lastChange = state.rates.changes.reduce((m, c) => Math.max(m, +c.years || 0), 0);
    const xMax = Math.max(5, Math.min(Math.ceil(lastChange + 3), Math.ceil(monthsOf(plan) / 12)));
    const months = xMax * 12;
    const markers = Engine.rateSchedule(state.rates.changes).map(c => ({ x: c.day / Engine.YEAR_DAYS, color: '--axis' }));
    const rates = series(plan, months, s => s.rate * 100);
    const minR = Math.min(...rates.map(p => p.y)), maxR = Math.max(...rates.map(p => p.y));
    Charts.line('chart-rate', {
      xMax, xLabel, markers, yMin: Math.max(0, Math.floor(minR - 1)), ySuggestedMax: Math.ceil(maxR + 0.5),
      yFormat: v => `${(+v).toFixed(1)}%`, tipFormat: v => pct(v),
      series: [{ label: 'Interest rate', data: rates, color: '--s-loan', stepped: true }],
    });
    Charts.line('chart-repayment', {
      xMax, xLabel, markers,
      tipFormat: v => money(v),
      series: [{ label: `Minimum repayment per ${freqWord()}`, data: series(plan, months, s => s.repayment), color: '--s-loan', stepped: true, fill: 'origin', fillAlpha: 0.08 }],
    });
    const peak = plan.peakRepayment, init = plan.initialRepayment;
    out('repaymentSub', peak > init + 0.5
      ? `Peaks at ${perFreq(peak)}, ${signed(Engine.perMonth(peak - init, state.loan.freq))} a month more than today.`
      : `Stays at or below ${perFreq(init)} on this path.`);

    // Stress table
    const rows = stress.map(s => ({
      label: s.delta ? `${pct((rate + s.delta / 100) * 100)} (+${s.delta}%)` : `${pct(rate * 100)} (today)`,
      res: s.res,
    }));
    if (state.rates.changes.length) rows.push({ label: 'Your rate path', res: plan, path: true });
    const t = $('#stressTable');
    t.replaceChildren(
      el('thead', null, el('tr', null, ['Rate', `Repay/${FREQ_SHORT[state.loan.freq]}`, 'Extra/mth', 'Interest-free', 'Loan closed', 'Interest'].map(h => el('th', null, h)))),
      el('tbody', null, rows.map(r => el('tr', { class: r.path ? 'hl' : '' },
        el('td', null, r.label),
        el('td', null, money(r.path ? r.res.peakRepayment : r.res.initialRepayment)),
        el('td', null, signed(Engine.perMonth((r.path ? r.res.peakRepayment : r.res.initialRepayment) - stress[0].res.initialRepayment, state.loan.freq))),
        el('td', null, r.res.interestFreeDay != null ? whenDay(r.res.interestFreeDay) : '–'),
        el('td', null, r.res.payoffDay != null ? whenDay(r.res.payoffDay) : '50+ yrs'),
        el('td', null, money(r.res.interestPaid)),
      ))),
    );
    const sm = Math.max(...stress.map(s => monthsOf(s.res)), 12);
    const seq = ['--seq-1', '--seq-2', '--seq-3', '--seq-4'];
    Charts.line('chart-stress', {
      xMax: Math.ceil(sm / 12), xLabel, legendId: 'legend-stress',
      series: stress.map((s, i) => ({ label: s.delta ? `+${s.delta}% (${pct((rate + s.delta / 100) * 100)})` : `Today (${pct(rate * 100)})`, data: series(s.res, sm, x => x.balance), color: seq[i] })),
    });
  }

  // ---------- Invest
  function renderInvest() {
    const { invScen, horizonYears: H } = R;
    const iv = state.invest;
    const n = names();
    const pauses = iv.people.map(p => Math.max(0, +p.startYears || 0));
    const pausedSame = pauses.every(p => p === 0);
    const pauseTitle = pauses[0] === pauses[1]
      ? `Pause ${NUM.format(pauses[0])} yrs, then invest`
      : `Your pauses (${n[0]} ${NUM.format(pauses[0])} yrs, ${n[1]} ${NUM.format(pauses[1])} yrs)`;
    const defs = [
      { key: 'offsetFirst', title: 'Offset first, invest after', color: '--s-joint', res: invScen.offsetFirst },
      { key: 'paused', title: pauseTitle, color: '--s-alt', res: invScen.paused },
      { key: 'fromStart', title: 'Invest from day one', color: '--s-p1', res: invScen.fromStart },
    ].filter(d => !(pausedSame && d.key === 'paused'));
    const inPlan = iv.enabled ? (pausedSame ? 'fromStart' : 'paused') : 'offsetFirst';
    const atH = (res) => Engine.at(res.snaps, H);

    const best = defs.reduce((b, d) => (atH(d.res).net > atH(b.res).net ? d : b), defs[0]);
    const box = $('#investCompare');
    box.replaceChildren(...defs.map(d => {
      const s = atH(d.res);
      const line = el('span', { class: 'key-line' }); line.style.setProperty('--c', `var(${d.color})`);
      const diff = s.net - atH(invScen.offsetFirst).net;
      return el('div', { class: `option${d.key === inPlan ? ' selected' : ''}` },
        el('div', { class: 'option-head' }, line, d.title, d.key === inPlan ? el('span', { class: 'tag' }, 'In plan') : null),
        el('dl', null,
          el('dt', null, `Net position, yr ${H}`), el('dd', null, money(s.net)),
          el('dt', null, 'vs offset first'), el('dd', { class: diff > 1 ? 'delta-good' : diff < -1 ? 'delta-bad' : '' }, d.key === 'offsetFirst' ? '–' : signed(diff)),
          el('dt', null, `Investments, yr ${H}`), el('dd', null, money(s.invest)),
          el('dt', null, `  ${n[0]} / ${n[1]}`), el('dd', null, `${money(s.invests[0] || 0)} / ${money(s.invests[1] || 0)}`),
          el('dt', null, 'Loan closed'), el('dd', null, d.res.payoffDay != null ? whenDay(d.res.payoffDay) : '–'),
          el('dt', null, 'Total interest'), el('dd', null, money(d.res.interestPaid)),
        ));
    }), (() => {
      const ins = el('div', { class: 'insight' });
      const lr = +state.loan.rate || 0;
      const rets = iv.people.map(p => +p.returnRate || 0);
      const cmp = (x) => (x > lr ? 'above' : x < lr ? 'below' : 'equal to');
      ins.append(
        rets[0] === rets[1]
          ? `Your expected return (${pct(rets[0])}) is ${cmp(rets[0])} the loan rate (${pct(lr)}). `
          : `Expected returns: ${n[0]} ${pct(rets[0])} (${cmp(rets[0])} the loan rate), ${n[1]} ${pct(rets[1])} (${cmp(rets[1])}); loan rate ${pct(lr)}. `,
        'Over ', el('strong', null, `${H} years`), ` the best result here is “${best.title.toLowerCase()}”. `,
      );
      if (!pausedSame) {
        const cost = atH(invScen.fromStart).net - atH(invScen.paused).net;
        ins.append(`Your pauses ${cost >= 0 ? 'cost' : 'gain'} about ${money(Math.abs(cost))} by year ${H} compared with you both investing from day one. `);
      }
      ins.append('Returns aren’t guaranteed; the offset’s are.');
      return ins;
    })());

    const months = H * 12;
    const markers = pauses[0] === pauses[1]
      ? (pauses[0] > 0 ? [{ x: pauses[0], label: 'Investing resumes', color: '--ink-3' }] : [])
      : pauses.map((p, i) => (p > 0 ? { x: p, label: `${n[i]} resumes`, color: '--ink-3' } : null)).filter(Boolean);
    Charts.line('chart-invest', {
      xMax: H, xLabel, markers, legendId: 'legend-invest', yMin: null,
      series: defs.map(d => ({ label: d.title, data: series(d.res, months, s => s.net), color: d.color })),
    });
    const mixRes = invScen[inPlan];
    Charts.line('chart-investMix', {
      xMax: H, xLabel, legendId: 'legend-investMix',
      series: [
        { label: 'Loan', data: series(mixRes, months, s => s.balance), color: '--s-loan' },
        { label: 'Offset & cash', data: series(mixRes, months, s => s.offset + s.cash), color: '--s-joint' },
        { label: 'Investments', data: series(mixRes, months, s => s.invest), color: '--s-invest', fill: 'origin', fillAlpha: 0.1 },
      ],
    });

    const pr = invScen[inPlan === 'offsetFirst' ? 'paused' : inPlan];
    out('investByPersonSub', `${inPlan === 'offsetFirst' ? 'If you used your pause plan' : 'Your plan'}: each person's own investing, plus their share of redirected money.`);
    Charts.line('chart-investPeople', {
      xMax: H, xLabel, markers, stacked: true, legendId: 'legend-investPeople',
      series: [
        { label: n[0], data: series(pr, months, s => s.invests[0] || 0), color: '--s-p1', edgeColor: '--surface', fill: 'origin', fillAlpha: 0.85, stack: 'i', box: true },
        { label: n[1], data: series(pr, months, s => s.invests[1] || 0), color: '--s-p2', edgeColor: '--surface', fill: '-1', fillAlpha: 0.85, stack: 'i', box: true },
        { label: 'Total', data: series(pr, months, s => s.invest), color: '--ink-3', width: 0, stack: 'total', legend: false },
      ],
    });

    const years = [1, 2, 3, 5, 10, 15, 20, 25, 30, 35, 40].filter(y => y <= H);
    if (!years.includes(H)) years.push(H);
    $('#investTable').replaceChildren(
      el('thead', null, el('tr', null, el('th', null, 'Year'), defs.map(d => el('th', null, d.title)))),
      el('tbody', null, years.map(y => el('tr', null, el('td', null, y), defs.map(d => el('td', null, money(Engine.at(d.res.snaps, y).net)))))),
    );
  }

  // ------------------------------------------------------------------ models
  let draftTimer = 0;
  function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => Store.saveDraft({ state, modelId: current.id, name: current.name }), 300);
  }
  function isDirty() {
    if (!current.id) return true;
    const m = Store.getModel(current.id);
    return !m || JSON.stringify(normalise(m.state)) !== JSON.stringify(state);
  }
  function updateDirty() {
    $('#dirtyDot').hidden = !isDirty();
    $('#modelName').textContent = current.name;
  }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2200);
  }
  function loadState(s, meta) {
    state = normalise(s);
    current = { id: meta.id || null, name: meta.name || 'Untitled model' };
    populate(true);
    renderRateRows(true);
    changed();
  }

  function saveCurrent(asNew) {
    const name = ($('#modelNameInput').value || current.name || 'Untitled model').trim();
    try {
      const m = Store.saveModel({ id: asNew ? null : current.id, name, state });
      current = { id: m.id, name: m.name };
      saveDraftSoon();
      updateDirty();
      renderModelList();
      toast(asNew ? `Saved “${m.name}” as a new model` : `Saved “${m.name}”`);
    } catch (e) {
      toast(e.message);
    }
  }

  function renderModelList() {
    const list = Store.listModels();
    const ul = $('#modelList');
    $('#modelNameInput').value = current.name;
    if (!list.length) {
      ul.replaceChildren(el('li', { class: 'model-empty' }, 'No saved models yet. Name this one and press Save.'));
      return;
    }
    const icon = (d) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('viewBox', '0 0 24 24');
      s.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
      return s;
    };
    ul.replaceChildren(...list.map(m => el('li', { class: `model-item${m.id === current.id ? ' current' : ''}` },
      el('button', {
        type: 'button', class: 'model-item-main',
        onclick: () => {
          if (m.id !== current.id && isDirty() && !confirm('Discard unsaved changes to the current model?')) return;
          loadState(m.state, m);
          renderModelList();
          $('#modelsDialog').close();
          toast(`Loaded “${m.name}”`);
        },
      },
      el('span', { class: 'model-item-name' }, m.name),
      el('span', { class: 'model-item-meta' }, `Updated ${new Date(m.updatedAt).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}`)),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': `Rename ${m.name}`,
        onclick: () => {
          const name = prompt('Rename model', m.name);
          if (!name || !name.trim()) return;
          Store.renameModel(m.id, name.trim().slice(0, 60));
          if (m.id === current.id) current.name = name.trim().slice(0, 60);
          updateDirty(); renderModelList(); saveDraftSoon();
        },
      }, icon('M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4')),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': `Delete ${m.name}`,
        onclick: () => {
          if (!confirm(`Delete “${m.name}”? This can’t be undone.`)) return;
          Store.deleteModel(m.id);
          if (m.id === current.id) current.id = null;
          updateDirty(); renderModelList(); saveDraftSoon();
        },
      }, icon('M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3')),
    )));
  }

  function bindModels() {
    const dlg = $('#modelsDialog');
    const open = () => { renderModelList(); dlg.showModal(); };
    $('#modelChip').addEventListener('click', open);
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    $('#saveBtn').addEventListener('click', () => {
      if (current.id) saveCurrent(false);
      else { open(); const i = $('#modelNameInput'); i.focus(); i.select(); }
    });
    $('#modelNameInput').addEventListener('input', (e) => {
      current.name = e.target.value.trim() || 'Untitled model';
      updateDirty();
      saveDraftSoon();
    });
    $('#mSave').addEventListener('click', () => saveCurrent(false));
    $('#mSaveAs').addEventListener('click', () => saveCurrent(true));
    $('#mNew').addEventListener('click', () => {
      if (isDirty() && !confirm('Start a new model? Unsaved changes to the current one will be lost.')) return;
      loadState(null, { name: 'Untitled model' });
      renderModelList();
      dlg.close();
      setView(isDesktop() ? 'overview' : 'setup');
    });
    $('#mShare').addEventListener('click', async () => {
      const url = `${location.origin}${location.pathname}#m=${Store.encode({ name: current.name, state })}`;
      try { await navigator.clipboard.writeText(url); toast('Share link copied'); }
      catch (_) { prompt('Copy this link', url); }
    });
    $('#mExport').addEventListener('click', () => {
      const models = Store.listModels();
      if (!models.length) { toast('Nothing saved yet'); return; }
      const blob = new Blob([JSON.stringify({ app: 'mortgage-planner', version: 1, exportedAt: new Date().toISOString(), models }, null, 2)], { type: 'application/json' });
      const a = el('a', { href: URL.createObjectURL(blob), download: `mortgage-models-${todayISO()}.json` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#mImport').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        const list = Array.isArray(data.models) ? data.models : data.state ? [data] : [];
        const n = Store.importModels(list.map(m => ({ name: m.name, state: normalise(m.state) })));
        renderModelList();
        toast(n ? `Imported ${n} model${n > 1 ? 's' : ''}` : 'No models found in that file');
      } catch (_) {
        toast('That file isn’t a valid models export');
      }
      e.target.value = '';
    });
  }

  // ------------------------------------------------------------------ boot
  function boot() {
    const hv = /[#&]view=(setup|overview|payoff|rates|invest)/.exec(location.hash);
    const m = /#m=([A-Za-z0-9_-]+)/.exec(location.hash);
    let loaded = false;
    if (m) {
      try {
        const data = Store.decode(m[1]);
        state = normalise(data.state);
        current = { id: null, name: `${data.name || 'Shared model'} (shared)` };
        loaded = true;
        history.replaceState(null, '', location.pathname + location.search);
      } catch (_) { /* bad link: fall through */ }
    }
    if (!loaded) {
      const d = Store.loadDraft();
      if (d && d.state) {
        state = normalise(d.state);
        current = { id: d.modelId && Store.getModel(d.modelId) ? d.modelId : null, name: d.name || 'Untitled model' };
      }
    }
    renderPresets();
    bindEvents();
    bindModels();
    populate(true);
    renderRateRows(true);
    setHeaderHeight();
    let v = 'setup';
    try { v = localStorage.getItem('mortgage-planner:view') || (loaded ? 'overview' : 'setup'); } catch (_) { /* ignore */ }
    if (hv) v = hv[1];
    R = compute(state);
    setView(v);
    renderCommon();
    updateDirty();
  }

  function start() {
    if (window.Chart) {
      Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
      boot();
    } else {
      // Chart.js failed to load (offline): run without charts.
      window.Chart = null;
      boot();
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
