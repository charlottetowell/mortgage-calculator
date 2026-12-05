/*
 * Mortgage planner simulation engine.
 * Pure functions, no DOM: loaded as a classic script in the browser (window.Engine)
 * and with require() in Node for tests.
 *
 * Model (matches how Australian lenders run variable-rate offset loans):
 *  - Interest accrues DAILY on (loan balance - total offset balance), at annualRate / 365.
 *  - Accrued interest is CHARGED (added to the balance) monthly, on the settlement-day anniversary.
 *  - The minimum repayment is the standard monthly P&I amount for the remaining term:
 *      weekly = monthly x 12 / 52, fortnightly = monthly x 12 / 26 ("standard"),
 *      or monthly / 4 and monthly / 2 ("accelerated", which some lenders quote).
 *  - Offsets never change the minimum repayment; they reduce interest, so more of each
 *    repayment goes to principal and the loan finishes early.
 *  - On a rate change the lender recalculates the repayment on the current balance over
 *    the remaining term (optionally never letting it fall).
 */
(function (root) {
  'use strict';

  const MAX_YEARS = 50;
  const DAY_MS = 86400000;
  const YEAR_DAYS = 365.25;

  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }

  function addMonths(date, n) {
    const y = date.getUTCFullYear();
    const mo = date.getUTCMonth() + n;
    const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, mo, Math.min(date.getUTCDate(), dim)));
  }

  function addDays(date, n) {
    return new Date(date.getTime() + n * DAY_MS);
  }

  const flagCache = new Map();
  /** Uint8Array where [day] === 1 on each monthly anniversary of `start`. */
  function monthlyFlags(start) {
    const key = start.getTime();
    if (flagCache.has(key)) return flagCache.get(key);
    const maxDays = Math.ceil(MAX_YEARS * YEAR_DAYS) + 40;
    const flags = new Uint8Array(maxDays + 1);
    for (let k = 1; ; k++) {
      const d = Math.round((addMonths(start, k) - start) / DAY_MS);
      if (d > maxDays) break;
      flags[d] = 1;
    }
    flagCache.set(key, flags);
    return flags;
  }

  function isDue(freq, day, monthly) {
    if (freq === 'weekly') return day % 7 === 0;
    if (freq === 'fortnightly') return day % 14 === 0;
    return monthly[day] === 1;
  }

  const PER_YEAR = { weekly: 52, fortnightly: 26, monthly: 12 };
  function perMonth(amount, freq) {
    return (amount || 0) * PER_YEAR[freq] / 12;
  }
  function fromMonthly(amountPerMonth, freq) {
    return amountPerMonth * 12 / PER_YEAR[freq];
  }

  /** Standard amortising monthly repayment. */
  function pmt(principal, annualRate, months) {
    if (principal <= 0) return 0;
    if (months <= 0) return principal;
    const r = annualRate / 12;
    if (r === 0) return principal / months;
    return principal * r / (1 - Math.pow(1 + r, -months));
  }

  function periodicFromMonthly(monthly, freq, method) {
    if (freq === 'monthly') return monthly;
    if (method === 'accelerated') return freq === 'weekly' ? monthly / 4 : monthly / 2;
    return fromMonthly(monthly, freq);
  }

  /**
   * Turn [{years, rate(%)}] into sorted [{day, rate(decimal)}].
   */
  function rateSchedule(changes) {
    return (changes || [])
      .filter(c => isFinite(c.years) && isFinite(c.rate) && c.years > 0)
      .map(c => ({ day: Math.max(1, Math.round(c.years * YEAR_DAYS)), rate: c.rate / 100 }))
      .sort((a, b) => a.day - b.day);
  }

  /**
   * Run one scenario.
   * cfg = {
   *   principal, rate (decimal), termYears, freq, method ('standard'|'accelerated'), start (Date),
   *   rateChanges: [{day, rate}], onRateChange: 'recalc'|'keepHigher',
   *   offsets: [{initial, amount, freq}]  (any length; index 0 = joint, receives paused investing),
   *   strategy: 'keep'|'payoff',          (what happens when offsets reach the loan balance)
   *   savingsRate (decimal),               (earned by cash once the loan is gone)
   *   invest: {
   *     people: [{initial, amount, freq, startYears, returnRate (decimal), pauseOffset}],
   *              (one entry per investor; while paused, their contribution goes to offsets[pauseOffset])
   *     offsetOwner: [investorIndex|null per offset]  (whose investments a redirected offset deposit
   *              goes to; null = shared by `split`),
   *     split: [share per investor] (for shared money: joint deposits and freed-up repayments),
   *     redirectAfterPayoff,
   *   },
   *   horizonYears
   * }
   */
  function simulate(cfg) {
    const start = cfg.start;
    const monthly = monthlyFlags(start);
    const maxDays = Math.round(MAX_YEARS * YEAR_DAYS);
    const horizonDays = Math.round(Math.min(MAX_YEARS, Math.max(0, cfg.horizonYears || 0)) * YEAR_DAYS);
    const termMonths = Math.max(1, Math.round(cfg.termYears * 12));
    const inv = cfg.invest || {};
    const investors = inv.people || [];
    const nInv = investors.length;
    const startDays = investors.map(p => (isFinite(p.startYears) ? Math.round(Math.max(0, p.startYears) * YEAR_DAYS) : Infinity));
    const invDaily = investors.map(p => Math.pow(1 + (p.returnRate || 0), 1 / 365) - 1);
    const split = investors.map((_, i) => (inv.split && isFinite(inv.split[i]) ? inv.split[i] : 1 / Math.max(1, nInv)));
    const owner = inv.offsetOwner || [];
    const canRedirect = !!inv.redirectAfterPayoff && nInv > 0;
    const savDaily = Math.pow(1 + (cfg.savingsRate || 0), 1 / 365) - 1;
    const changes = cfg.rateChanges || [];
    const offsetCfg = cfg.offsets || [];

    let rate = cfg.rate;
    let balance = Math.max(0, cfg.principal || 0);
    let accrued = 0;
    let monthsElapsed = 0;
    let repayment = periodicFromMonthly(pmt(balance, rate, termMonths), cfg.freq, cfg.method);
    const initialRepayment = repayment;
    const offs = offsetCfg.map(o => Math.max(0, o.initial || 0));
    const invs = investors.map(p => Math.max(0, p.initial || 0));
    let investContrib = 0;
    let cash = 0;                  // freed-up cash after the loan is gone (if not invested)
    let paidOff = balance <= 0;
    let payoffDay = paidOff ? 0 : null;
    let interestFreeDay = null;
    let interestPaid = 0;
    let repaid = 0;
    let lumpSum = 0;
    let ci = 0;
    let peakRepayment = repayment;
    const repaymentHistory = [{ day: 0, repayment, rate }];
    const snaps = [];

    const sumOffs = () => { let s = 0; for (let i = 0; i < offs.length; i++) s += offs[i]; return s; };
    const sumInv = () => { let s = 0; for (let i = 0; i < nInv; i++) s += invs[i]; return s; };
    // Put money into investments: one person's, or shared by the split.
    const addInvest = (amount, who) => {
      investContrib += amount;
      if (who != null && who >= 0 && who < nInv) { invs[who] += amount; return; }
      for (let i = 0; i < nInv; i++) invs[i] += amount * split[i];
    };
    const snap = (day) => {
      const off = sumOffs();
      const invest = sumInv();
      snaps.push({
        day, t: day / YEAR_DAYS, m: monthsElapsed,
        balance: Math.max(0, balance),
        offsets: offs.slice(), offset: off, invest, invests: invs.slice(), cash,
        rate, repayment: paidOff ? 0 : repayment,
        cumInterest: interestPaid, cumRepaid: repaid,
        net: off + invest + cash - Math.max(0, balance),
      });
    };
    snap(0);

    for (let day = 1; day <= maxDays; day++) {
      // 1. Savings land (payday). Once the loan is gone, or already fully covered by the offsets
      //    (extra offset money earns nothing), they can be redirected to investments.
      const covered = paidOff || (interestFreeDay !== null && sumOffs() >= balance + accrued);
      const redirect = covered && canRedirect;
      for (let i = 0; i < offsetCfg.length; i++) {
        const o = offsetCfg[i];
        if (o.amount && isDue(o.freq, day, monthly)) {
          if (redirect) addInvest(o.amount, owner[i]); else offs[i] += o.amount;
        }
      }
      for (let k = 0; k < nInv; k++) {
        const p = investors[k];
        if (!p.amount || !isDue(p.freq, day, monthly)) continue;
        if (day >= startDays[k] || redirect) addInvest(p.amount, k);
        else {
          // paused: the same money sits in an offset instead (their own, by default)
          const to = p.pauseOffset != null && p.pauseOffset < offs.length ? p.pauseOffset : 0;
          if (offs.length) offs[to] += p.amount; else cash += p.amount;
        }
      }

      // 2. Loan repayment (or, once paid off, the freed-up repayment amount).
      if (isDue(cfg.freq, day, monthly)) {
        if (!paidOff) {
          const owing = balance + accrued;
          if (repayment >= owing) {
            repaid += owing; interestPaid += accrued; accrued = 0; balance = 0;
            paidOff = true; payoffDay = day;
            // The rest of this final repayment is money the household still has.
            const left = repayment - owing;
            if (canRedirect) addInvest(left, null); else cash += left;
          } else {
            balance -= repayment; repaid += repayment;
          }
        } else if (payoffDay < day) {
          if (canRedirect) addInvest(repayment, null); else cash += repayment;
        }
      }

      // 3. Interest-free point & optional pay-out from the offsets.
      if (!paidOff) {
        const off = sumOffs();
        if (interestFreeDay === null && off >= balance) interestFreeDay = day;
        if (cfg.strategy === 'payoff' && off >= balance + accrued && interestFreeDay !== null) {
          const owing = balance + accrued;
          const ratio = off > 0 ? owing / off : 0;
          for (let i = 0; i < offs.length; i++) offs[i] -= offs[i] * ratio;
          lumpSum = owing; repaid += owing; interestPaid += accrued;
          balance = 0; accrued = 0; paidOff = true; payoffDay = day;
        } else {
          accrued += Math.max(0, balance - off) * rate / 365;
        }
      }

      // 4. Month end: interest is charged to the loan.
      if (monthly[day]) {
        monthsElapsed++;
        if (!paidOff) { balance += accrued; interestPaid += accrued; accrued = 0; }
      }

      // 5. Rate changes (from tomorrow); lender recalculates the minimum repayment on the
      //    balance after today's repayment/charge, over the remaining term.
      while (ci < changes.length && changes[ci].day <= day) {
        rate = changes[ci].rate;
        ci++;
        if (!paidOff) {
          const remaining = Math.max(1, termMonths - monthsElapsed);
          const next = periodicFromMonthly(pmt(balance + accrued, rate, remaining), cfg.freq, cfg.method);
          repayment = cfg.onRateChange === 'keepHigher' ? Math.max(repayment, next) : next;
          peakRepayment = Math.max(peakRepayment, repayment);
        }
        repaymentHistory.push({ day, repayment: paidOff ? 0 : repayment, rate });
      }

      // 6. Growth on investments, and on cash once it's no longer offsetting a loan.
      for (let k = 0; k < nInv; k++) invs[k] *= 1 + invDaily[k];
      if (paidOff) {
        cash *= 1 + savDaily;
        for (let i = 0; i < offs.length; i++) offs[i] *= 1 + savDaily;
      }

      if (monthly[day] || day === payoffDay) snap(day);
      if (paidOff && day >= horizonDays && monthly[day]) break;
    }

    const last = snaps[snaps.length - 1];
    return {
      snaps,
      initialRepayment,
      peakRepayment,
      repaymentHistory,
      payoffDay,
      interestFreeDay,
      interestPaid,
      repaid,
      lumpSum,
      investContrib,
      paidOff,
      final: last,
    };
  }

  /** Value of a snapshot series at year t (step: last snapshot at or before t). */
  function at(snaps, t, key) {
    let lo = 0, hi = snaps.length - 1;
    if (t >= snaps[hi].t) return key ? snaps[hi][key] : snaps[hi];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (snaps[mid].t <= t) lo = mid; else hi = mid - 1;
    }
    return key ? snaps[lo][key] : snaps[lo];
  }

  /** Per loan-year totals: interest charged, principal repaid, closing balances. */
  function yearly(result) {
    const rows = [];
    const s = result.snaps;
    let prev = s[0];
    let year = 1;
    for (let i = 1; i < s.length; i++) {
      const cur = s[i];
      const isYearEnd = cur.m === year * 12 && cur.m !== prev.m;
      const isEnd = i === s.length - 1;
      if (isYearEnd || isEnd) {
        rows.push({
          year,
          interest: cur.cumInterest - prev.cumInterest,
          principal: Math.max(0, prev.balance - cur.balance),
          repaid: cur.cumRepaid - prev.cumRepaid,
          balance: cur.balance,
          offset: cur.offset,
          invest: cur.invest,
          cash: cur.cash,
          net: cur.net,
          rate: cur.rate,
          repayment: cur.repayment,
        });
        prev = cur;
        year++;
        if (cur.balance <= 0 && rows.length && rows[rows.length - 1].interest === 0 && isEnd) break;
      }
    }
    return rows;
  }

  const api = {
    MAX_YEARS, YEAR_DAYS, PER_YEAR,
    parseDate, addMonths, addDays, pmt, periodicFromMonthly, perMonth, fromMonthly,
    rateSchedule, simulate, at, yearly,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof window !== 'undefined' ? window : globalThis);
