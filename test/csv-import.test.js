import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCsvRows, csvRowToTx, newCsvAccount } from '../lib/finance/csv-import.js';

const ex = (o) => ({ id: 'p1', accountId: 'a', source: 'plaid', date: '2026-12-07', authorizedDate: null, name: 'McDonalds', merchantName: 'McDonalds',
  originalDescription: null, amount: -12, pfcPrimary: null, pfcDetailed: null, pending: false, pendingTransactionId: null, counterpartyName: null, hintCategory: null, ...o });
const row = (o) => ({ date: '2026-12-07', description: "MCDONALD'S F1234", merchant: "MCDONALD'S F1234", amount: -12, kind: 'spending', category: 'food & drink', isCardPayment: false, dedupeKey: 'k1#0', ...o });
const count = (r) => r.insert.length + r.present.length + r.review.length;

test('exact match is present', () => {
  const r = matchCsvRows([row()], [ex()], 'a');
  assert.equal(r.present.length, 1);
  assert.equal(r.present[0].txId, 'p1');
  assert.equal(count(r), 1);
});
test('authorizedDate counts as the date', () => {
  const r = matchCsvRows([row({ date: '2026-12-05' })], [ex({ date: '2026-12-07', authorizedDate: '2026-12-05' })], 'a');
  assert.equal(r.present.length, 1);
});
test('next-day date goes to review', () => {
  const r = matchCsvRows([row({ date: '2026-12-08' })], [ex()], 'a');
  assert.equal(r.review.length, 1);
  assert.equal(r.review[0].candidateTxId, 'p1');
});
test('different merchant, same amount and date goes to review', () => {
  const r = matchCsvRows([row({ description: 'Shell', merchant: 'Shell' })], [ex()], 'a');
  assert.equal(r.review.length, 1);
});
test('new amount is inserted; far date with same amount is inserted', () => {
  assert.equal(matchCsvRows([row({ amount: -13 })], [ex()], 'a').insert.length, 1);
  assert.equal(matchCsvRows([row({ date: '2026-12-20' })], [ex()], 'a').insert.length, 1);
});
test('other accounts are ignored', () => {
  assert.equal(matchCsvRows([row()], [ex({ accountId: 'b' })], 'a').insert.length, 1);
});
test('two identical CSV rows against one existing row: one present, one review', () => {
  const r = matchCsvRows([row({ dedupeKey: 'k#0' }), row({ dedupeKey: 'k#1' })], [ex()], 'a');
  assert.equal(r.present.length, 1);
  assert.equal(r.review.length, 1);
  assert.equal(r.review[0].candidateTxId, 'p1');
  assert.equal(count(r), 2);
});
test('two identical CSV rows against two existing rows: both present', () => {
  const r = matchCsvRows([row({ dedupeKey: 'k#0' }), row({ dedupeKey: 'k#1' })], [ex(), ex({ id: 'p2' })], 'a');
  assert.deepEqual(r.present.map((p) => p.txId).sort(), ['p1', 'p2']);
});
test('csv id already stored is present; a repeat of that id in one upload goes to review', () => {
  const stored = ex({ id: 'csv:a:k9#0', source: 'csv', name: 'Whatever', merchantName: null, amount: -5 });
  const r = matchCsvRows([row({ dedupeKey: 'k9#0', amount: -5 }), row({ dedupeKey: 'k9#0', amount: -5 })], [stored], 'a');
  assert.equal(r.present.length, 1);
  assert.equal(r.review.length, 1);
});
test('a repeated new id within one upload: first inserted, repeat to review', () => {
  const r = matchCsvRows([row({ amount: -1, dedupeKey: 'z#0' }), row({ amount: -2, dedupeKey: 'z#0' })], [], 'a');
  assert.equal(r.insert.length, 1);
  assert.equal(r.review.length, 1);
});
test('nothing dropped, for a mixed input', () => {
  const rows = [row(), row({ dedupeKey: 'a#1' }), row({ date: '2026-12-09', dedupeKey: 'b#0' }), row({ amount: -99, dedupeKey: 'c#0' }),
    row({ amount: -99, dedupeKey: 'c#0' }), row({ merchant: 'Shell', description: 'Shell', dedupeKey: 'd#0' })];
  const r = matchCsvRows(rows, [ex()], 'a');
  assert.equal(count(r), rows.length);
  assert.equal(matchCsvRows([], [ex()], 'a').insert.length, 0);
});
test('merchant tokens of 4+ letters match', () => {
  const r = matchCsvRows([row({ description: 'STARBUCKS #1234 SEATTLE', merchant: 'STARBUCKS #1234 SEATTLE' })], [ex({ name: 'Starbucks Coffee', merchantName: 'Starbucks' })], 'a');
  assert.equal(r.present.length, 1);
});

test('csvRowToTx maps fields, remaps categories, sets pfc hints', () => {
  const t = csvRowToTx(row(), 'a');
  assert.equal(t.id, 'csv:a:k1#0');
  assert.equal(t.source, 'csv');
  assert.equal(t.accountId, 'a');
  assert.equal(t.name, "MCDONALD'S F1234");
  assert.equal(t.hintCategory, 'food');
  assert.equal(t.pending, false);
  assert.equal(t.pfcPrimary, null);
  assert.equal(csvRowToTx(row({ category: 'personal' }), 'a').hintCategory, 'other');
  assert.equal(csvRowToTx(row({ category: 'weird' }), 'a').hintCategory, 'other');
  assert.equal(csvRowToTx(row({ category: null }), 'a').hintCategory, null);
  assert.equal(csvRowToTx(row({ incomeHint: true, amount: 100, kind: 'income' }), 'a').pfcPrimary, 'INCOME');
  const out = csvRowToTx(row({ kind: 'transfer', isCardPayment: true, amount: -50 }), 'a');
  assert.equal(out.pfcPrimary, 'TRANSFER_OUT');
  assert.equal(out.pfcDetailed, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT');
  assert.equal(csvRowToTx(row({ kind: 'transfer', amount: 50 }), 'a').pfcPrimary, 'TRANSFER_IN');
});
test('inserted rows from matchCsvRows are Tx shaped', () => {
  const r = matchCsvRows([row({ amount: -99 })], [], 'a');
  assert.equal(r.insert[0].id, 'csv:a:k1#0');
  assert.equal(r.insert[0].accountId, 'a');
});
test('same rows uploaded to two accounts both insert, with distinct ids', () => {
  const rows = [row({ amount: -99, dedupeKey: 'n#0' })];
  const a = matchCsvRows(rows, [], 'A');
  const stored = a.insert;
  const b = matchCsvRows(rows, stored, 'B');
  assert.equal(b.insert.length, 1);
  assert.equal(b.present.length, 0);
  assert.notEqual(a.insert[0].id, b.insert[0].id);
  assert.equal(a.insert[0].id, 'csv:A:n#0');
  assert.equal(b.insert[0].id, 'csv:B:n#0');
});
test('newCsvAccount: slug id and inferred role', () => {
  assert.deepEqual(newCsvAccount('Old Venmo!'), { id: 'csv:old-venmo', name: 'Old Venmo!', role: 'venmo' });
  assert.equal(newCsvAccount('Chase Visa Card').role, 'credit');
  assert.equal(newCsvAccount('Main Checking').role, 'checking');
  assert.equal(newCsvAccount('Chase Debit Card').role, 'checking');
  assert.equal(newCsvAccount('Shoebox').role, 'other');
});
