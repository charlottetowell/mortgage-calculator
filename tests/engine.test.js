// Run: node tests/engine.test.js
const E = require('../js/engine.js');
const assert = require('assert');
const start = E.parseDate('2026-01-15');
const base = { principal: 660000, rate: 0.0549, termYears: 30, freq: 'monthly', method: 'standard', start,
  rateChanges: [], onRateChange: 'recalc', offsets: [], strategy: 'keep', savingsRate: 0, horizonYears: 0 };
const close = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// 1. Monthly P&I with no offset amortises in ~30 years; interest close to textbook (monthly compounding).
const r = E.simulate(base);
const M = E.pmt(660000, 0.0549, 360);
close(r.initialRepayment, M, 1e-9, 'pmt');
close(r.payoffDay / 365.25, 30, 0.1, 'term');
const textbook = M * 360 - 660000;
close(r.interestPaid, textbook, textbook * 0.01, 'interest vs textbook (daily accrual ~= monthly)');
console.log('monthly repayment', M.toFixed(2), 'interest', r.interestPaid.toFixed(0), 'textbook', textbook.toFixed(0));

// 2. Weekly repayments (monthly x 12/52) finish a little early.
const w = E.simulate({ ...base, freq: 'weekly' });
close(w.initialRepayment, M * 12 / 52, 1e-9, 'weekly');
assert(w.payoffDay < r.payoffDay, 'weekly finishes earlier');
console.log('weekly', w.initialRepayment.toFixed(2), 'payoff yrs', (w.payoffDay / 365.25).toFixed(2), 'interest', w.interestPaid.toFixed(0));

// 3. Offset == balance => zero interest; keep vs payoff have the same net position when savings rate = 0.
const full = E.simulate({ ...base, offsets: [{ initial: 660000, amount: 0, freq: 'monthly' }] });
close(full.interestPaid, 0, 1e-6, 'fully offset');
const offs = [{ initial: 50000, amount: 1500, freq: 'monthly' }];
const keep = E.simulate({ ...base, offsets: offs, horizonYears: 30 });
const pay = E.simulate({ ...base, offsets: offs, strategy: 'payoff', horizonYears: 30 });
assert(keep.interestFreeDay && pay.interestFreeDay, 'reaches interest free');
assert(Math.abs(keep.interestFreeDay - pay.interestFreeDay) <= 1, 'same IF day');
close(keep.interestPaid, pay.interestPaid, 1, 'same interest');
const tk = E.at(keep.snaps, 30), tp = E.at(pay.snaps, 30);
close(tk.net, tp.net, 50, 'same net at 30y');
console.log('IF yrs', (keep.interestFreeDay / 365.25).toFixed(2), 'keep payoff', (keep.payoffDay / 365.25).toFixed(2), 'pay payoff', (pay.payoffDay / 365.25).toFixed(2));

// 4. Rate rise recalculates repayment on remaining term.
const rise = E.simulate({ ...base, rateChanges: E.rateSchedule([{ years: 1, rate: 7.49 }]) });
const balAt1 = E.at(r.snaps, 1, 'balance');
close(rise.repaymentHistory[1].repayment, E.pmt(balAt1, 0.0749, 348), 50, 'recalc after rise (approx: change lands a day before the 12th charge)');
close(rise.payoffDay / 365.25, 30, 0.1, 'still 30y term');
console.log('repayment after +2%:', rise.repaymentHistory[1].repayment.toFixed(2));

// 5. Each person's paused investing goes to their own offset; investing starts at their own time.
const three = [{ initial: 0, amount: 0, freq: 'monthly' }, { initial: 0, amount: 0, freq: 'monthly' }, { initial: 0, amount: 0, freq: 'monthly' }];
const inv = {
  people: [
    { initial: 10000, amount: 1000, freq: 'monthly', startYears: 2, returnRate: 0, pauseOffset: 1 },
    { initial: 0, amount: 500, freq: 'monthly', startYears: 0, returnRate: 0, pauseOffset: 2 },
  ],
  offsetOwner: [null, 0, 1], split: [0.5, 0.5], redirectAfterPayoff: false,
};
const p = E.simulate({ ...base, offsets: three, invest: inv, horizonYears: 30 });
const s1 = E.at(p.snaps, 1.999);
close(s1.offsets[1], 23000, 1001, 'person 1 paused money in own offset');
close(s1.offsets[2], 0, 1e-9, 'person 2 not paused');
close(s1.invests[1], 11500, 501, 'person 2 investing from day one');
close(E.at(p.snaps, 3).invests[0], 10000 + 12000, 1001, 'person 1 investing after pause');

// 6. Returns compound per person.
const g = E.simulate({ ...base, principal: 0, offsets: [], horizonYears: 10,
  invest: { people: [{ initial: 1000, amount: 0, freq: 'monthly', startYears: 0, returnRate: 0.07 }, { initial: 1000, amount: 0, freq: 'monthly', startYears: 0, returnRate: 0.03 }] } });
close(E.at(g.snaps, 10).invests[0], 1000 * Math.pow(1.07, 10), 5, '7% compounding');
close(E.at(g.snaps, 10).invests[1], 1000 * Math.pow(1.03, 10), 5, '3% compounding');
console.log('all engine tests passed');
