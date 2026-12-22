import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../lib/finance/classify.js';
import { payerKey, newIncomeSource, suggestCharges, validateLink } from '../lib/finance/sort.js';
import { tx, input, decisionMap, byId } from './fixtures/money.js';

const run = (txs, over) => { const res = classify(input(txs, over)); return { res, r: byId(res) }; };

test('payerKey: counterparty, then merchant, then name; digits, # and * stripped', () => {
  assert.equal(payerKey({ name: 'T-HOUSE PAYROLL 1234' }), 't-house payroll');
  assert.equal(payerKey({ name: 'T-HOUSE PAYROLL 9981' }), 't-house payroll');
  assert.equal(payerKey({ name: 'x', merchantName: 'Acme   Co #12*' }), 'acme co');
  assert.equal(payerKey({ name: 'x', merchantName: 'Acme', counterpartyName: 'Alex' }), 'alex');
  assert.equal(payerKey({ name: null, merchantName: null }), '');
});

test('payerKey: two Venmo deposits from Alex with different memos share a key', () => {
  const a = tx({ accountId: 'ven', name: 'pizza', counterpartyName: 'Alex', amount: 20 });
  const b = tx({ accountId: 'ven', name: 'uber ride', counterpartyName: 'Alex', amount: 9 });
  assert.equal(payerKey(a), payerKey(b));
});

test('newIncomeSource builds a +/-25% band in cents', () => {
  const t = tx({ accountId: 'chk', amount: 2000, name: 'T-HOUSE PAYROLL 1234' });
  assert.deepEqual(newIncomeSource(t, 'T-house paycheck'), {
    name: 'T-house paycheck', payerKey: 't-house payroll', accountId: 'chk', amountMin: 1500, amountMax: 2500,
  });
  const u = newIncomeSource(tx({ amount: 33.33 }), 'x');
  assert.equal(u.amountMin, 25);
  assert.equal(u.amountMax, 41.66);
});

test('income source: named paycheck applies to later deposits in band, else Other income', () => {
  const first = tx({ id: 'p1', amount: 2000, name: 'T-HOUSE PAYROLL 1234' });
  const src = { id: 's1', ...newIncomeSource(first, 'T-house paycheck') };
  const { r } = run([
    tx({ id: 'p2', amount: 2100, name: 'T-HOUSE PAYROLL 9981' }),
    tx({ id: 'edge1', amount: 1500, name: 'T-HOUSE PAYROLL 1' }),
    tx({ id: 'edge2', amount: 2500, name: 'T-HOUSE PAYROLL 2' }),
    tx({ id: 'big', amount: 3000, name: 'T-HOUSE PAYROLL 5555', pfcPrimary: 'INCOME' }),
    tx({ id: 'ovr', amount: 3000, name: 'T-HOUSE PAYROLL 6', pfcPrimary: 'INCOME' }),
  ], { incomeSources: [src], decisions: decisionMap({ txId: 'ovr', incomeSourceId: 's1' }) });
  assert.equal(r.p2.incomeSourceName, 'T-house paycheck');
  assert.equal(r.edge1.incomeSourceName, 'T-house paycheck');
  assert.equal(r.edge2.incomeSourceName, 'T-house paycheck');
  assert.equal(r.big.incomeSourceName, 'Other income');
  assert.equal(r.ovr.incomeSourceName, 'T-house paycheck');
});

test('income source matches a Venmo-style payer by counterparty', () => {
  const src = { id: 's2', name: 'Alex rent', payerKey: 'alex', accountId: null, amountMin: 500, amountMax: 900 };
  const { r } = run([tx({ id: 'a', accountId: 'chk', amount: 700, name: 'Zelle memo 77', counterpartyName: 'Alex' })], { incomeSources: [src] });
  assert.equal(r.a.incomeSourceName, 'Alex rent');
});

const pizzaRows = () => {
  const { res } = run([
    tx({ id: 'pz', accountId: 'chk', amount: -60, name: 'Pizza Palace', date: '2026-12-10' }),
    tx({ id: 'sh', accountId: 'chk', amount: -80, name: 'Shell', date: '2026-12-11' }),
    tx({ id: 'v', accountId: 'ven', amount: 20, name: 'pizza', counterpartyName: 'Sam', date: '2026-12-12' }),
  ]);
  return res.rows;
};

test('suggestCharges: memo overlap beats the larger/closer charge', () => {
  const rows = pizzaRows();
  const s = suggestCharges(rows.find((x) => x.id === 'v'), rows);
  assert.equal(s[0].txId, 'pz');
  assert.equal(s[0].remaining, 60);
  assert.deepEqual(s.map((x) => x.txId), ['pz', 'sh']);
});

test('suggestCharges: 7-day window is inclusive of day 7, excludes day 8', () => {
  const { res } = run([
    tx({ id: 'old', amount: -50, name: 'A', date: '2026-12-04' }),
    tx({ id: 'ok', amount: -50, name: 'B', date: '2026-12-05' }),
    tx({ id: 'future', amount: -50, name: 'C', date: '2026-12-13' }),
    tx({ id: 'v', accountId: 'ven', amount: 20, name: '', date: '2026-12-12' }),
  ]);
  const s = suggestCharges(res.rows.find((x) => x.id === 'v'), res.rows);
  assert.deepEqual(s.map((x) => x.txId), ['ok']);
});

test('suggestCharges: no memo orders by date closeness, then smallest amount', () => {
  const { res } = run([
    tx({ id: 'far', amount: -30, name: 'A', date: '2026-12-06' }),
    tx({ id: 'near', amount: -90, name: 'B', date: '2026-12-11' }),
    tx({ id: 'nearsmall', amount: -40, name: 'C', date: '2026-12-11' }),
    tx({ id: 'small', amount: -15, name: 'D', date: '2026-12-11' }), // not above the deposit
    tx({ id: 'v', accountId: 'ven', amount: 20, name: '', counterpartyName: null, date: '2026-12-12' }),
  ]);
  const s = suggestCharges(res.rows.find((x) => x.id === 'v'), res.rows);
  assert.deepEqual(s.map((x) => x.txId), ['nearsmall', 'near', 'far']);
  assert.equal(suggestCharges(res.rows.find((x) => x.id === 'v'), res.rows, 1).length, 1);
});

test('suggestCharges: skips venmo-account charges, non-spending rows and used-up charges', () => {
  const { res } = run([
    tx({ id: 'vc', accountId: 'ven', amount: -50, name: 'Pay friend', date: '2026-12-10' }),
    tx({ id: 'full', amount: -50, name: 'Full', date: '2026-12-10' }),
    tx({ id: 'v1', accountId: 'ven', amount: 45, name: 'x', date: '2026-12-11' }),
    tx({ id: 'v', accountId: 'ven', amount: 20, name: 'y', date: '2026-12-12' }),
  ], { reimbursements: [{ venmoTxId: 'v1', chargeTxId: 'full' }] });
  assert.deepEqual(suggestCharges(res.rows.find((x) => x.id === 'v'), res.rows), []);
});

test('validateLink: too much returns the remaining amount', () => {
  const { res } = run([
    tx({ id: 'c', amount: -60, name: 'Dinner', date: '2026-12-10' }),
    tx({ id: 'v1', accountId: 'ven', amount: 20, name: 'a', date: '2026-12-11' }),
    tx({ id: 'v2', accountId: 'ven', amount: 50, name: 'b', date: '2026-12-12' }),
  ], { reimbursements: [{ venmoTxId: 'v1', chargeTxId: 'c' }] });
  const get = (id) => res.rows.find((x) => x.id === id);
  assert.deepEqual(validateLink(get('v2'), get('c'), res.rows), { ok: false, reason: 'too_much', remaining: 40 });
  const ok = validateLink({ ...get('v2'), amount: 40 }, get('c'), res.rows);
  assert.deepEqual(ok, { ok: true });
});

test('validateLink: rejects bad targets', () => {
  const { res } = run([
    tx({ id: 'c', amount: -60, name: 'Dinner' }),
    tx({ id: 'vc', accountId: 'ven', amount: -60, name: 'Pay' }),
    tx({ id: 'inc', amount: 100, name: 'Pay', pfcPrimary: 'INCOME' }),
    tx({ id: 'v', accountId: 'ven', amount: 20, name: 'a' }),
  ]);
  const get = (id) => res.rows.find((x) => x.id === id);
  assert.equal(validateLink(get('v'), get('vc'), res.rows).ok, false);
  assert.equal(validateLink(get('v'), get('inc'), res.rows).ok, false);
  assert.equal(validateLink(get('v'), { id: 'nope' }, res.rows).ok, false);
  assert.equal(validateLink(get('v'), null, res.rows).ok, false);
});

test('dangling reimbursement is ignored and nothing throws', () => {
  const { res, r } = run([
    tx({ id: 'c', amount: -60, name: 'Dinner' }),
    tx({ id: 'v', accountId: 'ven', amount: 20, name: 'a' }),
  ], { reimbursements: [{ venmoTxId: 'v', chargeTxId: 'gone' }, { venmoTxId: 'ghost', chargeTxId: 'c' }] });
  assert.equal(r.c.net, 60);
  assert.equal(r.v.kind, 'to_sort');
  assert.doesNotThrow(() => suggestCharges(r.v, res.rows));
  assert.doesNotThrow(() => validateLink(r.v, r.c, res.rows));
});
