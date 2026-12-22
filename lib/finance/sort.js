// Pure helpers for income sources and the "To sort" page. No DB, env or network.
import { cents, dayNum, REIMBURSEMENT_WINDOW_DAYS, INCOME_BAND } from './rules.js';

// Who a deposit is from: counterparty, else merchant, else name. Lowercased; digits, # and *
// removed; whitespace runs collapsed.
export function payerKey(tx) {
  const raw = tx?.counterpartyName || tx?.merchantName || tx?.name || '';
  return String(raw).toLowerCase().replace(/[\d#*]/g, '').replace(/\s+/g, ' ').trim();
}

// Band is +/-25% around the amount, computed in cents so it is exact.
export function newIncomeSource(tx, name) {
  const c = cents(tx.amount);
  return {
    name,
    payerKey: payerKey(tx),
    accountId: tx.accountId ?? null,
    amountMin: Math.round(c * (1 - INCOME_BAND)) / 100,
    amountMax: Math.round(c * (1 + INCOME_BAND)) / 100,
  };
}

const STOP = new Set(['the', 'and', 'for', 'from', 'venmo', 'payment', 'paid', 'pay', 'inc', 'llc', 'co']);
const tokens = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)));

// Row.net is |amount| minus linked reimbursements, floored at 0, so it is the room left on a charge.
const isCharge = (r) => r && r.kind === 'spending' && r.accountRole !== 'venmo';

export function suggestCharges(venmoRow, rows, limit = 5) {
  const dep = cents(venmoRow.amount);
  const day = dayNum(venmoRow.date);
  const memo = new Set([...tokens(venmoRow.name), ...tokens(venmoRow.counterpartyName)]);
  const out = [];
  for (const r of rows || []) {
    if (!isCharge(r) || r.id === venmoRow.id) continue;
    const gap = day - dayNum(r.date);
    if (!(gap >= 0 && gap <= REIMBURSEMENT_WINDOW_DAYS)) continue;
    if (!(-cents(r.amount) > dep)) continue;
    const remaining = cents(r.net);
    if (remaining < dep) continue;
    let overlap = 0;
    for (const w of tokens([r.merchantName, r.name].filter(Boolean).join(' '))) if (memo.has(w)) overlap += 1;
    out.push({ txId: r.id, score: overlap * 100 + (REIMBURSEMENT_WINDOW_DAYS - gap), remaining: remaining / 100, overlap, gap, cents: -cents(r.amount) });
  }
  out.sort((a, b) => b.overlap - a.overlap || a.gap - b.gap || a.cents - b.cents || (a.txId < b.txId ? -1 : 1));
  return out.slice(0, limit).map(({ txId, score, remaining }) => ({ txId, score, remaining }));
}

export function validateLink(venmoRow, chargeRow, rows) {
  const live = chargeRow && (rows || []).find((r) => r.id === chargeRow.id);
  if (!live) return { ok: false, reason: 'charge_not_found', remaining: 0 };
  if (live.kind !== 'spending' || live.accountRole === 'venmo') return { ok: false, reason: 'not_a_charge', remaining: 0 };
  const remaining = cents(live.net);
  if (!(cents(venmoRow?.amount) > 0)) return { ok: false, reason: 'not_a_deposit', remaining: remaining / 100 };
  if (cents(venmoRow.amount) > remaining) return { ok: false, reason: 'too_much', remaining: remaining / 100 };
  return { ok: true };
}
