// Money evidence (spec §10): the Sandbox fixtures run through the real toTx, classify, validateLink and buildDashboard.
// M is fixed at 2026-12-01 so the test is deterministic. Plaid fields a custom-user fixture cannot set (pfc,
// merchant_name, counterparties) are modelled in EXTRAS below, exactly as the notes in the Task 14 report list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toTx } from '../lib/sources/plaid/sync.js';
import { classify } from '../lib/finance/classify.js';
import { buildDashboard } from '../lib/finance/dashboard.js';
import { validateLink } from '../lib/finance/sort.js';
import { loadFixture, resolveFixture } from '../scripts/sandbox-seed.js';

const MONTH = '2026-12';
const TODAY = '2026-12-23';
const ACCOUNTS = [
  { id: 'chk', role: 'checking' },
  { id: 'cc', role: 'credit' },
  { id: 'ven', role: 'venmo' },
];

// What Plaid would add on top of the fixture row, keyed by description.
const P = (primary, detailed) => ({ personal_finance_category: { primary, detailed } });
const EXTRAS = {
  'T-HOUSE PAYROLL': P('INCOME', 'INCOME_WAGES'),
  'PIZZA PALACE': { ...P('FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT'), merchant_name: 'Pizza Palace' },
  'Payment to Chase card': P('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'),
  'VENMO CASHOUT': P('TRANSFER_IN', 'TRANSFER_IN_ACCOUNT_TRANSFER'),
  'VENMO PAYMENT': P('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER'),
  NETFLIX: { ...P('ENTERTAINMENT', 'ENTERTAINMENT_TV_AND_MOVIES'), merchant_name: 'Netflix' },
  'WHOLE FOODS': { ...P('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES'), merchant_name: 'Whole Foods' },
  UBER: { ...P('TRANSPORTATION', 'TRANSPORTATION_TAXIS_AND_RIDE_SHARES'), merchant_name: 'Uber' },
  'Payment Thank You': P('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'),
  'Alex pizza': { counterparties: [{ name: 'Alex', type: 'marketplace' }] },
  'Sam climbing': { counterparties: [{ name: 'Sam', type: 'marketplace' }] },
};
const ACCOUNT_IDS = ['chk', 'cc', 'ven'];

function build() {
  const txs = [];
  let n = 0;
  const files = ['test/fixtures/sandbox-bank.json', 'test/fixtures/sandbox-venmo.json'];
  const accts = files.flatMap((f) => resolveFixture(loadFixture(f), MONTH).override_accounts);
  accts.forEach((a, ai) => {
    for (const t of a.transactions) {
      n += 1;
      txs.push(toTx({
        transaction_id: 'p' + n, account_id: ACCOUNT_IDS[ai], date: t.date_posted, name: t.description,
        original_description: t.description, amount: t.amount, pending: false, ...(EXTRAS[t.description] || {}),
      }));
    }
  });
  return txs;
}

const run = (transactions, extra = {}) => {
  const { rows, fees } = classify({ transactions, accounts: ACCOUNTS, decisions: new Map(), reimbursements: [], incomeSources: [], ...extra });
  const all = [...rows, ...fees];
  return { all, d: buildDashboard({ rows: all, accounts: [], recurring: [], goal: null, month: MONTH, today: TODAY }) };
};
const find = (all, name, amt) => all.find((r) => r.name === name && (amt == null || r.amount === amt));

test('fixtures: resolve to the expected dates and counts', () => {
  const txs = build();
  assert.equal(txs.length, 18);
  assert.equal(find(txs, 'T-HOUSE PAYROLL', 2000).date, '2026-12-01');
  assert.equal(txs.filter((t) => t.name === 'T-HOUSE PAYROLL')[1].date, '2026-11-17');
  assert.equal(find(txs, 'Sam climbing').date, '2026-12-10');
});

test('fixtures: income 2000, spending 247.24, transfers recognised', () => {
  const { all, d } = run(build());
  assert.equal(d.income.month.total, 2000);
  assert.equal(d.spending.vsLast.total.cur.total, 247.24);
  assert.equal(d.spending.monthly[11].fig.total, 247.24);
  for (const r of [
    find(all, 'Payment to Chase card'), find(all, 'Payment Thank You'),
    find(all, 'VENMO CASHOUT', 100), find(all, 'Transfer to bank'),
    find(all, 'VENMO CASHOUT', 98.25), find(all, 'Instant transfer'), find(all, 'VENMO PAYMENT'),
  ]) assert.equal(r.kind, 'transfer', r.name);
  assert.equal(find(all, 'Alex pizza').kind, 'to_sort');
  assert.equal(find(all, 'Sam climbing').kind, 'spending');
  const fee = all.find((r) => r.id.startsWith('fee:'));
  assert.equal(fee.net, 1.75);
  assert.equal(all.filter((r) => r.id.startsWith('fee:')).length, 1);
});

test('fixtures: removing the card pair and the $100 cashout pair changes no totals', () => {
  const full = run(build());
  const drop = new Set(['Payment to Chase card', 'Payment Thank You', 'Transfer to bank']);
  const trimmed = build().filter((t) => !drop.has(t.name) && !(t.name === 'VENMO CASHOUT' && t.amount === 100));
  assert.equal(trimmed.length, build().length - 4);
  const r = run(trimmed);
  assert.equal(r.d.income.month.total, full.d.income.month.total);
  assert.equal(r.d.spending.vsLast.total.cur.total, full.d.spending.vsLast.total.cur.total);
  assert.equal(r.d.spending.vsLast.total.cur.total, 247.24);
});

test('fixtures: linking Alex to PIZZA PALACE drops its net to 40 and spending to 227.24', () => {
  const txs = build();
  const before = run(txs);
  const alex = find(before.all, 'Alex pizza');
  const pizza = find(before.all, 'PIZZA PALACE');
  assert.equal(pizza.net, 60);
  assert.deepEqual(validateLink(alex, pizza, before.all), { ok: true });
  const after = run(txs, { reimbursements: [{ venmoTxId: alex.id, chargeTxId: pizza.id }] });
  assert.equal(find(after.all, 'PIZZA PALACE').net, 40);
  assert.equal(find(after.all, 'Alex pizza').kind, 'ignored');
  assert.equal(after.d.income.month.total, 2000);
  assert.equal(after.d.spending.vsLast.total.cur.total, 227.24);
});
