import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { classify } from '../lib/finance/classify.js';
import * as rules from '../lib/finance/rules.js';
import { tx, input, decisionMap, byId } from './fixtures/money.js';

const run = (txs, over) => { const res = classify(input(txs, over)); return { res, r: byId(res) }; };
const totals = (res) => ({
  income: res.rows.filter((r) => r.kind === 'income').reduce((s, r) => s + r.net, 0),
  spending: [...res.rows, ...res.fees].filter((r) => r.kind === 'spending' || r.kind === 'refund').reduce((s, r) => s + r.net, 0),
});

test('rules.js patterns equal the derived set from js/config.js', () => {
  const sandbox = { window: {} };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(fs.readFileSync(new URL('../js/config.js', import.meta.url), 'utf8'), sandbox);
  const t = sandbox.window.FD.CONFIG.transfer;
  const key = (re) => re.source + '/' + re.flags;
  const bare = '\\bautopay\\b';
  assert.ok(t.cardPaymentPatterns.some((re) => re.source === bare));
  const cardSpecific = (re) => /thank|chase|\(card\|loan|auto\\s\*pay|credit\\s\+card\\s\+payment|payment\\s\*-\?\\s\*\(received/.test(re.source);
  // Deliberate deltas from config (rules.js is the source of truth): separator-tolerant
  // "payment - thank you", and "epay" also matching "epayment".
  const deltas = new Map([
    ['payment\\s+thank\\s*-?\\s*you/i', 'payment\\s*[-–,]?\\s*thank\\s*-?\\s*you/i'],
    ['\\bepay\\b/i', '\\bepay(ment)?\\b/i'],
  ]);
  const base = [
    ...t.cardPaymentPatterns.filter((re) => re.source !== bare).map(key),
    ...t.patterns.filter(cardSpecific).map(key),
  ];
  for (const k of deltas.keys()) assert.ok(base.includes(k), 'config no longer has ' + k);
  const derived = new Set(base.map((k) => deltas.get(k) || k));
  assert.deepEqual(new Set(rules.CARD_PAYMENT_PATTERNS.map(key)), derived);
  assert.equal(rules.CARD_PAYMENT_PATTERNS.length, derived.size);
  // the generic ones are all present as pairing signals
  const generic = t.patterns.filter((re) => !cardSpecific(re) && !t.cardPaymentPatterns.some((c) => key(c) === key(re)));
  assert.deepEqual(new Set(rules.TRANSFER_SIGNAL_PATTERNS.map(key)), new Set(generic.map(key)));
});

test('unpaired generic transfer wording and utility autopay are spending', () => {
  const { r } = run([
    tx({ id: 'a', amount: -50, name: 'Transfer to Jordan' }),
    tx({ id: 'b', amount: -80, name: 'PG&E AUTOPAY' }),
  ]);
  assert.equal(r.a.kind, 'spending');
  assert.equal(r.b.kind, 'spending');
});

test('online transfer pairs with an opposite amount on another own account', () => {
  const { r } = run([
    tx({ id: 'a', amount: -200, name: 'ONLINE TRANSFER TO SAV', date: '2026-12-10' }),
    tx({ id: 'b', accountId: 'sav', amount: 200, name: 'ONLINE TRANSFER FROM CHK', date: '2026-12-12' }),
  ]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.b.kind, 'transfer');
  assert.equal(r.a.pairId, r.b.pairId);
});

test('rules.js constants', () => {
  assert.equal(rules.VENMO.source, '\\bvenmo\\b');
  assert.ok(rules.VENMO_CASHOUT.test('Standard Transfer'));
  assert.ok(rules.VENMO_FROM_BANK.test('Added funds'));
  assert.equal(rules.PFC_CATEGORY_MAP.FOOD_AND_DRINK_GROCERIES, 'groceries');
  assert.equal(rules.PFC_CATEGORY_MAP.ENTERTAINMENT_MUSIC_AND_AUDIO, 'subscriptions');
  assert.equal(rules.PFC_CATEGORY_MAP.ENTERTAINMENT_TV_AND_MOVIES, 'subscriptions');
  assert.equal(rules.PFC_CATEGORY_MAP.BANK_FEES, 'fees');
  assert.ok(!rules.SPENDING_PFC_PRIMARIES.includes('INCOME'));
  assert.ok(!rules.SPENDING_PFC_PRIMARIES.includes('BANK_FEES'));
  assert.ok(!rules.SPENDING_PFC_PRIMARIES.includes('TRANSFER_IN'));
  assert.ok(rules.SPENDING_PFC_PRIMARIES.includes('FOOD_AND_DRINK'));
});

test('card payment, both sides linked: transfers, totals unchanged', () => {
  const spend = tx({ id: 's', amount: -30, name: 'Cafe', pfcPrimary: 'FOOD_AND_DRINK' });
  const pay = tx({ id: 'a', amount: -500, pfcDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' });
  const rcv = tx({ id: 'b', accountId: 'cc', amount: 500, name: 'Payment Thank You' });
  const base = totals(classify(input([spend])));
  const { res, r } = run([spend, pay, rcv]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.b.kind, 'transfer');
  assert.deepEqual(totals(res), base);
});

test('card payment, card not linked: checking side is a transfer', () => {
  const { r } = run([tx({ id: 'a', amount: -500, pfcDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' })]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.a.net, 0);
});

test('card payment by description pattern on checking', () => {
  const { r } = run([tx({ id: 'a', amount: -80, name: 'CHASE CREDIT CRD AUTOPAY' })]);
  assert.equal(r.a.kind, 'transfer');
});

test('venmo cashout pair', () => {
  const { res, r } = run([
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Transfer to bank', date: '2026-12-05' }),
    tx({ id: 'c', amount: 100, name: 'VENMO CASHOUT', date: '2026-12-06' }),
  ]);
  assert.equal(r.v.kind, 'transfer');
  assert.equal(r.c.kind, 'transfer');
  assert.ok(r.v.pairId && r.v.pairId === r.c.pairId);
  assert.equal(res.fees.length, 0);
});

test('instant transfer with fee', () => {
  const { res, r } = run([
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Instant transfer', date: '2026-12-05' }),
    tx({ id: 'c', amount: 98.25, name: 'VENMO CASHOUT', date: '2026-12-05' }),
  ]);
  assert.equal(r.v.kind, 'transfer');
  assert.equal(r.c.kind, 'transfer');
  assert.equal(res.fees.length, 1);
  const f = res.fees[0];
  assert.equal(f.id, 'fee:v');
  assert.equal(f.kind, 'spending');
  assert.equal(f.category, 'fees');
  assert.equal(f.merchantName, 'Venmo instant transfer fee');
  assert.equal(f.date, '2026-12-05');
  assert.equal(f.net, 1.75);
});

test('beyond 2% tolerance: not paired', () => {
  const { res, r } = run([
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Instant transfer' }),
    tx({ id: 'c', amount: 97, name: 'VENMO CASHOUT' }),
  ]);
  assert.equal(r.v.pairId ?? null, null);
  assert.equal(r.c.pairId ?? null, null);
  assert.equal(res.fees.length, 0);
  assert.equal(r.c.kind, 'transfer'); // unpaired cashout is still a transfer (rule 5)
});

test('outside the 3 day window: not paired', () => {
  const { r } = run([
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Transfer to bank', date: '2026-12-01' }),
    tx({ id: 'c', amount: 100, name: 'VENMO CASHOUT', date: '2026-12-05' }),
  ]);
  assert.equal(r.v.pairId ?? null, null);
  assert.equal(r.c.pairId ?? null, null);
});

test('exactly 3 days apart still pairs', () => {
  const { r } = run([
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Transfer to bank', date: '2026-02-27' }),
    tx({ id: 'c', amount: 100, name: 'VENMO CASHOUT', date: '2026-03-02' }),
  ]);
  assert.ok(r.v.pairId);
});

test('cashout unpaired is a transfer', () => {
  const { r } = run([tx({ id: 'c', amount: 100, name: 'VENMO CASHOUT' })]);
  assert.equal(r.c.kind, 'transfer');
  assert.equal(r.c.net, 0);
});

test('non-venmo accounts need cent-exact amounts to pair', () => {
  const { r } = run([
    tx({ id: 'a', amount: -100, pfcPrimary: 'TRANSFER_OUT' }),
    tx({ id: 'b', accountId: 'cc', amount: 99, pfcPrimary: 'TRANSFER_IN' }),
  ]);
  assert.equal(r.a.pairId ?? null, null);
});

test('transfer pair by pfc across own accounts', () => {
  const { r } = run([
    tx({ id: 'a', amount: -100, pfcPrimary: 'TRANSFER_OUT' }),
    tx({ id: 'b', accountId: 'sav', amount: 100, pfcPrimary: 'TRANSFER_IN' }),
  ]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.b.kind, 'transfer');
  assert.equal(r.a.pairId, r.b.pairId);
});

test('funding match: checking is transfer, venmo side is spending', () => {
  const { r } = run([
    tx({ id: 'c', amount: -40, name: 'VENMO PAYMENT', date: '2026-12-03' }),
    tx({ id: 'v', accountId: 'ven', amount: -40, counterpartyName: 'Sam', date: '2026-12-03' }),
  ]);
  assert.equal(r.c.kind, 'transfer');
  assert.equal(r.v.kind, 'spending');
  assert.equal(r.v.net, 40);
});

test('venmo debit with no venmo side is spending', () => {
  const { r } = run([tx({ id: 'c', amount: -40, name: 'VENMO PAYMENT' })]);
  assert.equal(r.c.kind, 'spending');
  assert.equal(r.c.category, 'other');
  assert.equal(r.c.net, 40);
  assert.match(r.c.reason, /no matching Venmo record/);
});

test('incoming venmo: to_sort, income, ignored, reimbursement', () => {
  const v = tx({ id: 'v', accountId: 'ven', amount: 20, counterpartyName: 'Alex', name: 'pizza' });
  let { r } = run([v]);
  assert.equal(r.v.kind, 'to_sort');
  assert.equal(r.v.net, 0);
  ({ r } = run([v], { decisions: decisionMap({ txId: 'v', sortState: 'income' }) }));
  assert.equal(r.v.kind, 'income');
  assert.equal(r.v.net, 20);
  ({ r } = run([v], { decisions: decisionMap({ txId: 'v', sortState: 'ignored' }) }));
  assert.equal(r.v.kind, 'ignored');
  const charge = tx({ id: 'ch', amount: -60, name: 'PIZZA PLACE' });
  ({ r } = run([v, charge], {
    decisions: decisionMap({ txId: 'v', sortState: 'linked' }),
    reimbursements: [{ venmoTxId: 'v', chargeTxId: 'ch' }],
  }));
  assert.equal(r.v.kind, 'ignored');
});

test('sortState linked without a reimbursement row is to_sort', () => {
  const v = tx({ id: 'v', accountId: 'ven', amount: 20, counterpartyName: 'Alex' });
  const { r } = run([v], { decisions: decisionMap({ txId: 'v', sortState: 'linked' }) });
  assert.equal(r.v.kind, 'to_sort');
});

test('reimbursement row pointing at a missing charge is to_sort', () => {
  const v = tx({ id: 'v', accountId: 'ven', amount: 20, counterpartyName: 'Alex' });
  const { r } = run([v], { reimbursements: [{ venmoTxId: 'v', chargeTxId: 'gone' }] });
  assert.equal(r.v.kind, 'to_sort');
});

test('reimbursement reduces the charge, floored at 0', () => {
  const charge = tx({ id: 'ch', amount: -60, name: 'PIZZA PLACE' });
  const v1 = tx({ id: 'v1', accountId: 'ven', amount: 20, counterpartyName: 'A' });
  let { r } = run([charge, v1], { reimbursements: [{ venmoTxId: 'v1', chargeTxId: 'ch' }] });
  assert.equal(r.ch.net, 40);
  const v2 = tx({ id: 'v2', accountId: 'ven', amount: 50, counterpartyName: 'B' });
  ({ r } = run([charge, v1, v2], {
    reimbursements: [{ venmoTxId: 'v1', chargeTxId: 'ch' }, { venmoTxId: 'v2', chargeTxId: 'ch' }],
  }));
  assert.equal(r.ch.net, 0);
});

test('two identical charges stay separate; incoming venmo goes to To sort', () => {
  const a = tx({ id: 'a', amount: -4.33, name: 'Starbucks' });
  const b = tx({ id: 'b', amount: -4.33, name: 'Starbucks' });
  const v = tx({ id: 'v', accountId: 'ven', amount: 4.33, counterpartyName: 'Sam' });
  const { r } = run([a, b, v]);
  assert.equal(r.a.kind, 'spending');
  assert.equal(r.b.kind, 'spending');
  assert.equal(r.v.kind, 'to_sort');
});

test('two identical venmo-funded debits and one bank credit: at most one pairs', () => {
  const a = tx({ id: 'a', amount: -4.33, name: 'VENMO' });
  const b = tx({ id: 'b', amount: -4.33, name: 'VENMO' });
  const v = tx({ id: 'v', accountId: 'ven', amount: 4.33, name: 'Added funds' });
  const { r } = run([a, b, v]);
  assert.equal(r.v.kind, 'transfer');
  const paired = [r.a, r.b].filter((x) => x.pairId);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].pairId, r.v.pairId);
});

test('pairing is greedy by date gap, each id used once', () => {
  const { r } = run([
    tx({ id: 'c1', amount: 100, name: 'VENMO CASHOUT', date: '2026-12-08' }),
    tx({ id: 'c2', amount: 100, name: 'VENMO CASHOUT', date: '2026-12-06' }),
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Transfer to bank', date: '2026-12-05' }),
  ]);
  assert.equal(r.v.pairId, r.c2.pairId);
  assert.equal(r.c1.pairId ?? null, null);
  assert.equal(r.c1.kind, 'transfer');
});

test('refunds: card and checking', () => {
  const { r } = run([
    tx({ id: 'a', accountId: 'cc', amount: 25, pfcPrimary: 'FOOD_AND_DRINK', name: 'Cafe refund' }),
    tx({ id: 'b', amount: 25, pfcPrimary: 'GENERAL_MERCHANDISE' }),
  ]);
  assert.equal(r.a.kind, 'refund');
  assert.equal(r.a.net, -25);
  assert.equal(r.a.category, 'food');
  assert.equal(r.b.kind, 'refund');
  assert.equal(r.b.net, -25);
  assert.equal(r.b.category, 'shopping');
});

test('checking deposits', () => {
  const { r } = run([
    tx({ id: 'a', amount: 2000, pfcPrimary: 'INCOME', pfcDetailed: 'INCOME_WAGES' }),
    tx({ id: 'b', amount: 150, pfcPrimary: 'TRANSFER_IN' }),
    tx({ id: 'c', amount: 5, pfcPrimary: 'OTHER' }),
  ]);
  assert.equal(r.a.kind, 'income');
  assert.equal(r.a.net, 2000);
  assert.equal(r.a.incomeSourceName, 'Other income');
  assert.equal(r.b.kind, 'to_sort');
  assert.equal(r.c.kind, 'to_sort');
});

test('income sources: by payer and band, and by explicit decision', () => {
  const incomeSources = [
    { id: 'src1', name: 'Acme', payerKey: 'acme payroll', accountId: null, amountMin: 1500, amountMax: 2500 },
  ];
  const { r } = run([
    tx({ id: 'a', amount: 2000, name: 'ACME  Payroll 42' }),
    tx({ id: 'b', amount: 9000, name: 'ACME Payroll' }),
    tx({ id: 'c', amount: 40, name: 'Odd deposit' }),
  ], { incomeSources, decisions: decisionMap({ txId: 'c', incomeSourceId: 'src1' }) });
  assert.equal(r.a.kind, 'income');
  assert.equal(r.a.incomeSourceId, 'src1');
  assert.equal(r.a.incomeSourceName, 'Acme');
  assert.equal(r.b.kind, 'to_sort'); // out of band, no PFC
  assert.equal(r.c.kind, 'income');
  assert.equal(r.c.incomeSourceId, 'src1');
});

test('checking deposit can be marked income or ignored from To sort', () => {
  const { r } = run([
    tx({ id: 'a', amount: 150, pfcPrimary: 'TRANSFER_IN' }),
    tx({ id: 'b', amount: 150, pfcPrimary: 'TRANSFER_IN' }),
  ], { decisions: decisionMap({ txId: 'a', sortState: 'income' }, { txId: 'b', sortState: 'ignored' }) });
  assert.equal(r.a.kind, 'income');
  assert.equal(r.b.kind, 'ignored');
});

test('excluded wins over everything', () => {
  const { r } = run([
    tx({ id: 'a', amount: -500, pfcDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }),
    tx({ id: 'b', amount: 2000, pfcPrimary: 'INCOME' }),
    tx({ id: 'c', amount: -9, name: 'Cafe' }),
  ], { decisions: decisionMap({ txId: 'a', excluded: true }, { txId: 'b', excluded: true }, { txId: 'c', excluded: true }) });
  for (const id of ['a', 'b', 'c']) {
    assert.equal(r[id].kind, 'excluded');
    assert.equal(r[id].net, 0);
  }
});

test('category precedence: user > PFC > hint > other', () => {
  const base = { amount: -9, name: 'x' };
  const { r } = run([
    tx({ ...base, id: 'a', pfcPrimary: 'FOOD_AND_DRINK', hintCategory: 'travel' }),
    tx({ ...base, id: 'b', hintCategory: 'travel' }),
    tx({ ...base, id: 'c' }),
    tx({ ...base, id: 'd', pfcPrimary: 'FOOD_AND_DRINK', hintCategory: 'travel' }),
    tx({ ...base, id: 'e', pfcPrimary: 'PERSONAL_CARE' }),
    tx({ ...base, id: 'f', pfcPrimary: 'FOOD_AND_DRINK', pfcDetailed: 'FOOD_AND_DRINK_GROCERIES' }),
    tx({ ...base, id: 'g', pfcPrimary: 'ENTERTAINMENT', pfcDetailed: 'ENTERTAINMENT_MUSIC_AND_AUDIO' }),
    tx({ ...base, id: 'h', pfcPrimary: 'BANK_FEES' }),
    tx({ ...base, id: 'i', hintCategory: 'personal' }),
  ], { decisions: decisionMap({ txId: 'd', userCategory: 'shopping' }) });
  assert.equal(r.a.category, 'food');
  assert.equal(r.b.category, 'travel');
  assert.equal(r.c.category, 'other');
  assert.equal(r.d.category, 'shopping');
  assert.equal(r.e.category, 'other');
  assert.equal(r.f.category, 'groceries');
  assert.equal(r.g.category, 'subscriptions');
  assert.equal(r.h.category, 'fees');
  assert.equal(r.i.category, 'other');
});

test('legacy user category keys map to canonical ones', () => {
  const { r } = run([tx({ id: 'a', amount: -9 }), tx({ id: 'b', amount: -9 })], {
    decisions: decisionMap({ txId: 'a', userCategory: 'personal' }, { txId: 'b', userCategory: 'food & drink' }),
  });
  assert.equal(r.a.category, 'other');
  assert.equal(r.b.category, 'food');
});

test('pending spending is counted', () => {
  const { r } = run([tx({ id: 'a', amount: -12.5, pending: true })]);
  assert.equal(r.a.kind, 'spending');
  assert.ok(r.a.net > 0);
});

test('empty input', () => {
  const res = classify({ transactions: [], accounts: [], decisions: new Map(), reimbursements: [], incomeSources: [] });
  assert.deepEqual(res, { rows: [], fees: [] });
  assert.deepEqual(classify({ transactions: [] }), { rows: [], fees: [] });
});

test('unknown account role is treated as other', () => {
  const { r } = run([tx({ id: 'a', accountId: 'zzz', amount: -5 })]);
  assert.equal(r.a.kind, 'spending');
});

test('card payment: reviewer case, card credit with unmatched wording and TRANSFER_IN', () => {
  const spend = tx({ id: 's', amount: -30, name: 'Cafe', pfcPrimary: 'FOOD_AND_DRINK' });
  const base = totals(classify(input([spend])));
  const { res, r } = run([
    spend,
    tx({ id: 'a', amount: -500, pfcDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }),
    tx({ id: 'b', accountId: 'cc', amount: 500, name: 'SOMETHING UNMATCHED', pfcPrimary: 'TRANSFER_IN' }),
  ]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.b.kind, 'transfer');
  assert.deepEqual(totals(res), base);
  const r2 = run([tx({ id: 'c', accountId: 'cc', amount: 500, name: 'ONLINE PAYMENT - THANK YOU' })]).r;
  assert.equal(r2.c.kind, 'transfer');
  const r3 = run([tx({ id: 'c', accountId: 'cc', amount: 500, pfcPrimary: 'LOAN_PAYMENTS', pfcDetailed: 'LOAN_PAYMENTS_OTHER_PAYMENT' })]).r;
  assert.equal(r3.c.kind, 'transfer');
});

test('card payment wording: AUTOPAY PAYMENT - THANK YOU and AMEX EPAYMENT', () => {
  const { r } = run([
    tx({ id: 'a', accountId: 'cc', amount: 100, name: 'AUTOPAY PAYMENT - THANK YOU' }),
    tx({ id: 'b', amount: -100, name: 'AMEX EPAYMENT ACH PMT' }),
  ]);
  assert.equal(r.a.kind, 'transfer');
  assert.equal(r.b.kind, 'transfer');
});

test('incoming venmo with TRANSFER_IN pfc is not paired away', () => {
  const { r } = run([
    tx({ id: 'v1', accountId: 'ven', amount: 20, counterpartyName: 'Alex', name: 'dinner', pfcPrimary: 'TRANSFER_IN' }),
    tx({ id: 'c', amount: -20, name: 'VENMO PAYMENT' }),
    tx({ id: 'v2', accountId: 'ven', amount: -20, counterpartyName: 'Sam', name: 'lunch' }),
  ]);
  assert.equal(r.v1.kind, 'to_sort');
  assert.equal(r.v2.kind, 'spending');
  assert.equal(r.v2.net, 20);
  assert.equal(r.c.kind, 'transfer');
});

test('positive MEDICAL deposit on checking is a refund', () => {
  const { r } = run([tx({ id: 'a', amount: 30, pfcPrimary: 'MEDICAL' })]);
  assert.equal(r.a.kind, 'refund');
  assert.equal(r.a.net, -30);
});

test('cashout and instant-transfer pairs leave totals unchanged apart from the fee', () => {
  const spend = tx({ id: 's', amount: -30, name: 'Cafe', pfcPrimary: 'FOOD_AND_DRINK' });
  const base = totals(classify(input([spend])));
  let res = classify(input([spend,
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Transfer to bank', date: '2026-12-05' }),
    tx({ id: 'c', amount: 100, name: 'VENMO CASHOUT', date: '2026-12-06' })]));
  assert.deepEqual(totals(res), base);
  res = classify(input([spend,
    tx({ id: 'v', accountId: 'ven', amount: -100, name: 'Instant transfer' }),
    tx({ id: 'c', amount: 98.25, name: 'VENMO CASHOUT' })]));
  const t = totals(res);
  assert.equal(t.income, base.income);
  assert.equal(Math.round((t.spending - base.spending) * 100) / 100, 1.75);
});
