// Task 13 step 1: the drawer data behind any figure. rowsFor(fig, rowsById) resolves a
// Fig's txIds to drawer rows, newest first, and their Σ net (in cents) equals fig.total.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWindow, loadScripts } from './helpers-dom.js';

function load() {
  const win = makeWindow();
  return loadScripts(win, ['js/config.js', 'js/ui/theme.js', 'js/ui/components.js', 'js/finance/dashboard.js']);
}

const rows = [
  { id: 'a', accountId: 'chk', date: '2026-12-01', name: 'Cafe', merchantName: 'Cafe', amount: -4.33, net: 4.33, kind: 'spending', reason: 'Spending' },
  { id: 'b', accountId: 'chk', date: '2026-12-09', name: 'Cafe', merchantName: 'Cafe', amount: -4.33, net: 4.33, kind: 'spending', reason: 'Spending' },
  { id: 'c', accountId: 'visa', date: '2026-12-05', name: 'Refund', merchantName: 'Shop', amount: 10.1, net: -10.1, kind: 'refund', reason: 'Refund or credit on a card' },
  { id: 'd', accountId: 'chk', date: '2026-12-09', name: 'Pizza', merchantName: 'Pizza', amount: -60, net: 40.07, kind: 'spending', reason: 'Spending' },
  { id: 'e', accountId: 'chk', date: '2026-11-30', name: 'Payroll', merchantName: null, amount: 1000.01, net: 1000.01, kind: 'income', reason: 'Income from Acme' },
];

test('rowsFor: newest first, Σ net in cents equals fig.total', () => {
  const FD = load();
  const byId = FD.finance.util.indexRows(rows);
  const fig = { total: 38.63, txIds: ['a', 'b', 'c', 'd'] }; // 4.33 + 4.33 - 10.10 + 40.07
  const out = FD.finance.rowsFor(fig, byId);
  const dates = Array.from(out, (r) => r.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.equal(dates[0], '2026-12-09');
  assert.equal(out.length, 4);
  const sum = out.reduce((a, r) => a + Math.round(r.net * 100), 0);
  assert.equal(sum, Math.round(fig.total * 100));
  assert.equal(FD.ui.drawer === undefined, true, 'helper is pure, needs no drawer');
});

test('rowsFor: same-day rows keep a stable order, accounts resolve to names', () => {
  const FD = load();
  const byId = FD.finance.util.indexRows(rows);
  const accounts = FD.finance.util.indexAccounts([{ id: 'chk', name: 'Checking', mask: '1234' }]);
  const out = FD.finance.rowsFor({ total: 44.4, txIds: ['d', 'b'] }, byId, { accounts });
  assert.deepEqual(Array.from(out, (r) => r.id), ['b', 'd']);
  assert.equal(out[0].account, 'Checking ••1234');
  assert.equal(out[0].merchant, 'Cafe');
});

test('rowsFor signed (savings goal): income counts up, spending down, Σ equals saved.total', () => {
  const FD = load();
  const byId = FD.finance.util.indexRows(rows);
  const saved = { total: 961.38, txIds: ['a', 'b', 'c', 'd', 'e'] }; // 1000.01 - 38.63
  const out = FD.finance.rowsFor(saved, byId, { signed: true });
  assert.equal(out.reduce((a, r) => a + Math.round(r.net * 100), 0), Math.round(saved.total * 100));
});

test('rowsFor: empty or missing figs give no rows, never a throw', () => {
  const FD = load();
  assert.deepEqual(Array.from(FD.finance.rowsFor(null, {})), []);
  assert.deepEqual(Array.from(FD.finance.rowsFor({ total: 0, txIds: [] }, {})), []);
  // A dangling id is left out, so the drawer's mismatch alert shows instead of a silent fix.
  assert.equal(FD.finance.rowsFor({ total: 4.33, txIds: ['a', 'gone'] }, FD.finance.util.indexRows(rows)).length, 1);
});
