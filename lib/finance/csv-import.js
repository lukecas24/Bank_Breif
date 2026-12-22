// Pure CSV import matching (spec 9.3). No DB, env or network.
import { normalizeCategory, cents, dayNum, PFC_CARD_PAYMENT } from './rules.js';
import { inferRole } from '../sources/plaid/roles.js';

const PARTIAL_DAYS = 3;
const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const tokens = (s) => new Set(String(s ?? '').toLowerCase().match(/[a-z]{4,}/g) || []);

// Names match when equal, one contains the other, or they share a token of 4+ letters.
export function merchantMatches(csvNames, txNames) {
  const a = csvNames.filter(Boolean);
  const b = txNames.filter(Boolean);
  for (const x of a) {
    const cx = compact(x);
    if (!cx) continue;
    const tx = tokens(x);
    for (const y of b) {
      const cy = compact(y);
      if (!cy) continue;
      if (cx === cy || (Math.min(cx.length, cy.length) >= 3 && (cx.includes(cy) || cy.includes(cx)))) return true;
      for (const t of tokens(y)) if (tx.has(t)) return true;
    }
  }
  return false;
}

// Canonical Tx for a parsed CSV row (sign: amount > 0 is money in).
export function csvRowToTx(row, accountId) {
  let pfcPrimary = null;
  if (row.kind === 'transfer') pfcPrimary = row.amount > 0 ? 'TRANSFER_IN' : 'TRANSFER_OUT';
  else if (row.incomeHint === true) pfcPrimary = 'INCOME';
  return {
    id: 'csv:' + accountId + ':' + row.dedupeKey,
    accountId,
    source: 'csv',
    date: row.date,
    authorizedDate: null,
    name: row.description,
    merchantName: row.merchant || null,
    originalDescription: row.description ?? null,
    amount: Math.round(Number(row.amount) * 100) / 100,
    pfcPrimary,
    pfcDetailed: row.isCardPayment ? PFC_CARD_PAYMENT : null,
    pending: false,
    pendingTransactionId: null,
    counterpartyName: null,
    hintCategory: normalizeCategory(row.category),
  };
}

// A CSV-only account: id 'csv:'+slug. A CSV account has no Plaid type, so the role is inferred
// from the name: debit/checking names are depository/checking, card-like names are typed 'credit' depository/checking, the
// rest fall to inferRole's name rules (venmo) or 'other'.
export function newCsvAccount(name) {
  const n = String(name).trim();
  const slug = n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
  let type;
  let subtype;
  if (/debit|checking|chequing/i.test(n)) { type = 'depository'; subtype = 'checking'; }
  else if (/credit|card|visa|mastercard|amex/i.test(n)) type = 'credit';
  return { id: 'csv:' + slug, name: n, role: inferRole({ name: n, type, subtype }, null) };
}

const distance = (rowDate, tx) => {
  const d = dayNum(rowDate);
  const ds = [dayNum(tx.date), tx.authorizedDate ? dayNum(tx.authorizedDate) : NaN].filter((x) => !Number.isNaN(x)).map((x) => Math.abs(x - d));
  return ds.length && !ds.some(Number.isNaN) ? Math.min(...ds) : Infinity;
};

// Every input row lands in exactly one of insert / present / review.
export function matchCsvRows(csvRows, existingTxs, accountId) {
  const out = { insert: [], present: [], review: [] };
  const mine = existingTxs.filter((t) => t.accountId === accountId);
  const byId = new Map(existingTxs.map((t) => [t.id, t]));
  const consumed = new Set();
  const seenIds = new Set();

  for (const row of csvRows) {
    const tx = csvRowToTx(row, accountId);
    if (seenIds.has(tx.id)) { out.review.push({ row, candidateTxId: tx.id }); continue; }
    seenIds.add(tx.id);
    if (byId.has(tx.id)) { out.present.push({ row, txId: tx.id }); continue; }

    const names = [row.merchant, row.description];
    const c = cents(row.amount);
    let full = null;
    let partial = null;
    let partialDist = Infinity;
    for (const t of mine) {
      if (cents(t.amount) !== c) continue;
      const dist = distance(row.date, t);
      if (dist > PARTIAL_DAYS) continue;
      const merchant = merchantMatches(names, [t.merchantName, t.name, t.originalDescription, t.counterpartyName]);
      if (dist === 0 && merchant && !consumed.has(t.id)) { full = t; break; }
      if (dist < partialDist) { partial = t; partialDist = dist; }
    }
    if (full) { consumed.add(full.id); out.present.push({ row, txId: full.id }); }
    else if (partial) out.review.push({ row, candidateTxId: partial.id });
    else out.insert.push(tx);
  }
  return out;
}
