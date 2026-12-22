import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboard } from '../lib/finance/dashboard.js';

let n = 0;
const row = (over) => {
  n += 1;
  return {
    id: 'r' + n, accountId: 'chk', accountRole: 'checking', date: '2026-12-10', name: 'Thing', merchantName: null,
    counterpartyName: null, amount: -10, kind: 'spending', category: 'food', net: 10, reason: 'Spending', ...over,
  };
};
const spend = (over) => row({ kind: 'spending', ...over, net: Math.abs(over.amount ?? -10) });
const inc = (over) => row({ kind: 'income', category: null, incomeSourceName: 'Pay', ...over, net: over.amount });

const build = (rows, over = {}) => buildDashboard({
  rows, accounts: [], recurring: [], goal: null, month: '2026-12', today: '2026-12-20', ...over,
});

// Walks every Fig ({total, txIds}); goal.saved is signed (income minus spending).
function figs(obj, path = '', out = []) {
  if (obj && typeof obj === 'object') {
    if (Array.isArray(obj.txIds) && 'total' in obj) out.push([path, obj]);
    for (const k of Object.keys(obj)) figs(obj[k], path + '.' + k, out);
  }
  return out;
}
function walkAssert(d, rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [path, f] of figs(d)) {
    let c = 0;
    for (const id of f.txIds) {
      const r = byId.get(id);
      const sign = path === '.goal.saved' && r.kind !== 'income' ? -1 : 1;
      c += sign * Math.round(r.net * 100);
    }
    assert.equal(Math.round(f.total * 100), c, 'fig sum ' + path);
  }
}
function noNaN(o) {
  if (typeof o === 'number') assert.ok(Number.isFinite(o));
  else if (o && typeof o === 'object') for (const v of Object.values(o)) noNaN(v);
  assert.notEqual(o, undefined);
}

test('every Fig total equals the sum of net over its txIds', () => {
  const rows = [
    inc({ amount: 3000.1, date: '2026-12-01' }), inc({ amount: 2000.2, date: '2026-03-05', incomeSourceName: 'Other income' }),
    spend({ amount: -0.1, date: '2026-12-02' }), spend({ amount: -0.2, date: '2026-12-03', category: 'fees' }),
    spend({ amount: -33.33, date: '2026-11-03', merchantName: 'Cafe' }), spend({ amount: -12.1, date: '2026-12-03', merchantName: 'Cafe' }),
    row({ kind: 'refund', amount: 5.05, net: -5.05, date: '2026-12-04', merchantName: 'Cafe' }),
  ];
  const d = build(rows, { goal: { name: 'g', target: 1000, startDate: '2026-11-01' } });
  walkAssert(d, rows);
  assert.ok(figs(d).length > 20);
});

test('boundaries: 2026-03-01 is March and the week of Mon 2026-02-23', () => {
  const rows = [spend({ amount: -7, date: '2026-03-01' })];
  const d = build(rows, { month: '2026-03', today: '2026-03-15' });
  assert.equal(d.spending.monthly.find((m) => m.month === '2026-03').fig.total, 7);
  assert.equal(d.spending.monthly.find((m) => m.month === '2026-02').fig.total, 0);
  assert.equal(d.spending.weekly.find((w) => w.weekStart === '2026-02-23').fig.total, 7);
});

test('series lengths and last week', () => {
  const d = build([]);
  assert.equal(d.spending.monthly.length, 12);
  assert.equal(d.spending.weekly.length, 26);
  assert.equal(d.spending.monthly.at(-1).month, '2026-12');
  assert.equal(d.spending.weekly.at(-1).weekStart, '2026-12-14'); // Monday on or before today 2026-12-20
  const past = build([], { month: '2026-03', today: '2026-12-20' });
  assert.equal(past.spending.weekly.at(-1).weekStart, '2026-03-30'); // month end 2026-03-31 is a Tuesday
});

test('month vs last, including a January wrap', () => {
  const rows = [spend({ amount: -10, date: '2026-12-02' }), spend({ amount: -4, date: '2026-11-30', category: 'travel' }), spend({ amount: -6, date: '2025-12-31' }), spend({ amount: -2, date: '2026-01-02' })];
  const d = build(rows);
  assert.equal(d.spending.vsLast.total.cur.total, 10);
  assert.equal(d.spending.vsLast.total.prev.total, 4);
  assert.deepEqual(d.spending.vsLast.byCategory.map((c) => c.category), ['food', 'travel']);
  const j = build(rows, { month: '2026-01', today: '2026-01-31' });
  assert.equal(j.spending.vsLast.total.prev.total, 6);
  assert.equal(j.spending.vsLast.total.cur.total, 2);
});

test('income: month, ytd, by source, by month Jan..selected', () => {
  const rows = [inc({ amount: 100, date: '2026-12-01' }), inc({ amount: 50, date: '2026-02-01', incomeSourceName: 'Other income' }), inc({ amount: 900, date: '2025-12-31' }), inc({ amount: 1, date: '2027-01-01' })];
  const d = build(rows);
  assert.equal(d.income.month.total, 100);
  assert.equal(d.income.ytd.total, 150);
  assert.equal(d.income.byMonth.length, 12);
  assert.equal(d.income.byMonth[0].month, '2026-01');
  assert.deepEqual(d.income.bySource.map((s) => [s.name, s.fig.total]), [['Pay', 100], ['Other income', 50]]);
});

test('merchants: visits count spending only; Venmo ranks under the person', () => {
  const rows = [
    spend({ amount: -20, merchantName: 'Cafe' }), spend({ amount: -5, merchantName: 'Cafe' }),
    row({ kind: 'refund', amount: 3, net: -3, merchantName: 'Cafe' }),
    spend({ amount: -40, accountRole: 'venmo', accountId: 'ven', name: 'pizza', counterpartyName: 'Alex' }),
  ];
  const m = build(rows).merchants.month;
  assert.deepEqual(m.map((x) => x.merchant), ['Alex', 'Cafe']);
  const cafe = m.find((x) => x.merchant === 'Cafe');
  assert.equal(cafe.visits, 2);
  assert.equal(cafe.fig.total, 22);
});

test('subscriptions from Plaid streams', () => {
  const stream = (o) => ({ stream_id: 's1', merchant_name: 'Gym', frequency: 'BIWEEKLY', last_amount: { amount: 10 }, is_active: true, status: 'MATURE', predicted_next_date: '2026-12-30', transaction_ids: ['r-x'], ...o });
  const rec = [{ outflow_streams: [stream(), stream({ stream_id: 's2', status: 'TOMBSTONED' }), stream({ stream_id: 's3', is_active: false })], inflow_streams: [] }];
  const s = build([], { recurring: rec }).subscriptions;
  assert.equal(s.source, 'plaid');
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].monthly, 21.67);
  assert.equal(s.items[0].nextDate, '2026-12-30');
  assert.equal(s.totalMonthly, 21.67);
});

test('subscriptions fallback', () => {
  const rows = [spend({ amount: -15.49, date: '2026-10-01', name: 'Netflix' }), spend({ amount: -15.49, date: '2026-10-31', name: 'Netflix' }), spend({ amount: -15.49, date: '2026-11-30', name: 'Netflix' })];
  const s = build(rows, { recurring: [] }).subscriptions;
  assert.equal(s.source, 'fallback');
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].monthly, 15.49);
  assert.equal(s.items[0].txIds.length, 3);
});

test('goal', () => {
  const rows = [inc({ amount: 3000, date: '2026-11-15' }), spend({ amount: -2500, date: '2026-12-01' }), spend({ amount: -99, date: '2026-10-01' })];
  const g = build(rows, { goal: { name: 'Trip', target: 1000, startDate: '2026-11-01' } }).goal;
  assert.equal(g.saved.total, 500);
  assert.equal(g.pct, 50);
  assert.equal(g.saved.txIds.length, 2);
  const neg = build([spend({ amount: -50, date: '2026-11-02' })], { goal: { name: 'T', target: 1000, startDate: '2026-11-01' } }).goal;
  assert.equal(neg.saved.total, -50);
  assert.equal(neg.pct, 0);
});

test('balances', () => {
  const d = build([], { accounts: [{ id: 'a', name: 'Chk', mask: '1', role: 'checking', currentBalance: 5, availableBalance: null, balanceAsOf: 'x' }] });
  assert.deepEqual(d.balances, [{ accountId: 'a', name: 'Chk', mask: '1', role: 'checking', current: 5, available: null, asOf: 'x' }]);
});

test('empty input has no NaN and no goal', () => {
  const d = buildDashboard({ rows: [], accounts: [], recurring: [], goal: null, month: '2026-01', today: '2026-01-05' });
  noNaN(d);
  assert.equal(d.goal, null);
  assert.equal(d.subscriptions.totalMonthly, 0);
  const e = buildDashboard({ month: '2026-01', today: '2026-01-05' });
  assert.equal(e.income.ytd.total, 0);
});
