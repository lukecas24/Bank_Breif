// Pure read-time classification (spec §6). Sign: amount > 0 is money in.
import {
  CARD_PAYMENT_PATTERNS, TRANSFER_SIGNAL_PATTERNS, VENMO, VENMO_CASHOUT, VENMO_FROM_BANK, SPENDING_PFC_PRIMARIES,
  PFC_CARD_PAYMENT, TRANSFER_WINDOW_DAYS, VENMO_TOLERANCE, OTHER_INCOME,
  normalizeCategory, pfcCategory, normalizePayer,
} from './rules.js';

const cents = (n) => Math.round(Number(n) * 100);
const dayNum = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s ?? ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
};
const text = (t) => [t.name, t.merchantName, t.originalDescription].filter(Boolean).join(' ');
const matchesAny = (patterns, s) => patterns.some((re) => re.test(s));

function lookup(coll, id) {
  if (!coll) return undefined;
  if (coll instanceof Map) return coll.get(id);
  if (Array.isArray(coll)) return coll.find((d) => (d.txId ?? d.id) === id);
  return coll[id];
}

// Greedy one-to-one matching: smallest date gap, then smallest amount gap, then ids.
function greedy(pairs) {
  pairs.sort((a, b) => a.gap - b.gap || a.diff - b.diff || (a.a.id < b.a.id ? -1 : a.a.id > b.a.id ? 1 : a.b.id < b.b.id ? -1 : a.b.id > b.b.id ? 1 : 0));
  const used = new Set();
  const out = [];
  for (const p of pairs) {
    if (used.has(p.a.id) || used.has(p.b.id)) continue;
    used.add(p.a.id);
    used.add(p.b.id);
    out.push(p);
  }
  return out;
}

export function classify({ transactions = [], accounts = [], decisions, reimbursements = [], incomeSources = [] } = {}) {
  const roleOf = new Map((accounts || []).map((a) => [a.id, a.role]));
  const role = (t) => roleOf.get(t.accountId) || 'other';
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const reimbByVenmo = new Map((reimbursements || []).map((r) => [r.venmoTxId, r.chargeTxId]));

  const res = new Map(); // id -> { kind, category, incomeSource, reason, pairId, reimbursedBy }
  const fees = [];
  const set = (t, o) => res.set(t.id, { category: null, incomeSource: null, reason: '', pairId: null, ...o });
  const open = (t) => !res.has(t.id);

  // Rule 1: excluded.
  for (const t of transactions) {
    if (lookup(decisions, t.id)?.excluded) set(t, { kind: 'excluded', reason: 'Excluded by you' });
  }

  // Rule 3: card payments are transfers.
  for (const t of transactions) {
    if (!open(t)) continue;
    const r = role(t);
    const debit = t.amount < 0 && r !== 'credit' && r !== 'venmo';
    const credit = t.amount > 0 && r === 'credit';
    if (!debit && !credit) continue;
    const cardCredit = credit && (t.pfcPrimary === 'TRANSFER_IN' || t.pfcPrimary === 'LOAN_PAYMENTS');
    if (cardCredit || t.pfcDetailed === PFC_CARD_PAYMENT || matchesAny(CARD_PAYMENT_PATTERNS, text(t))) {
      set(t, { kind: 'transfer', reason: credit ? 'Card payment received' : 'Card payment' });
    }
  }

  // Rule 4: pair across own accounts.
  const isBankSide = (t) => VENMO_CASHOUT.test(text(t)) || VENMO_FROM_BANK.test(text(t));
  // On a Venmo account only bank-side wording marks a transfer; a TRANSFER_* PFC alone could be a person.
  const isSignal = (t) => role(t) === 'venmo'
    ? isBankSide(t)
    : t.pfcPrimary === 'TRANSFER_IN' || t.pfcPrimary === 'TRANSFER_OUT' ||
      matchesAny(TRANSFER_SIGNAL_PATTERNS, text(t)) ||
      VENMO.test(text(t)) || isBankSide(t);
  const cands = transactions.filter((t) => open(t) && t.amount !== 0 && isSignal(t));
  const outs = cands.filter((t) => t.amount < 0);
  const ins = cands.filter((t) => t.amount > 0);
  const pairs = [];
  for (const o of outs) {
    for (const i of ins) {
      if (o.accountId === i.accountId) continue;
      const gap = Math.abs(dayNum(o.date) - dayNum(i.date));
      if (!(gap <= TRANSFER_WINDOW_DAYS)) continue;
      const oc = -cents(o.amount);
      const ic = cents(i.amount);
      const diff = Math.abs(oc - ic);
      const venmoSide = role(o) === 'venmo' || role(i) === 'venmo';
      const ok = diff === 0 || (venmoSide && diff <= VENMO_TOLERANCE * Math.max(oc, ic));
      if (ok) pairs.push({ a: o, b: i, gap, diff });
    }
  }
  for (const { a: o, b: i, diff } of greedy(pairs)) {
    const pairId = 'pair:' + o.id;
    set(o, { kind: 'transfer', pairId, reason: 'Transfer between your accounts' });
    set(i, { kind: 'transfer', pairId, reason: 'Transfer between your accounts' });
    if (diff > 0) {
      fees.push({
        id: 'fee:' + o.id, accountId: i.accountId, source: i.source, date: i.date, authorizedDate: null,
        name: 'Venmo instant transfer fee', merchantName: 'Venmo instant transfer fee',
        originalDescription: null, amount: -diff / 100, pfcPrimary: null, pfcDetailed: null,
        pending: false, pendingTransactionId: null, counterpartyName: null, hintCategory: null,
        kind: 'spending', category: 'fees', incomeSourceId: null, incomeSourceName: null,
        net: diff / 100, reason: 'Fee on a Venmo transfer (the amounts differ)', pairId,
      });
    }
  }

  // Rule 5: unpaired Venmo-related movements.
  for (const t of transactions) {
    if (!open(t)) continue;
    const r = role(t);
    if (r !== 'venmo' && t.amount > 0 && VENMO.test(text(t)) && VENMO_CASHOUT.test(text(t))) {
      set(t, { kind: 'transfer', reason: 'Venmo cashout to your bank' });
    } else if (r === 'venmo' && t.amount < 0 && VENMO_CASHOUT.test(text(t))) {
      set(t, { kind: 'transfer', reason: 'Venmo cashout to your bank' });
    } else if (r === 'venmo' && t.amount > 0 && VENMO_FROM_BANK.test(text(t))) {
      set(t, { kind: 'transfer', reason: 'Funded from your bank' });
    }
  }
  const fundDebits = transactions.filter((t) => open(t) && t.amount < 0 && role(t) !== 'credit' && role(t) !== 'venmo' && VENMO.test(text(t)));
  const venmoOuts = transactions.filter((t) => open(t) && t.amount < 0 && role(t) === 'venmo');
  const fp = [];
  for (const c of fundDebits) {
    for (const v of venmoOuts) {
      const gap = Math.abs(dayNum(c.date) - dayNum(v.date));
      if (gap <= TRANSFER_WINDOW_DAYS && cents(c.amount) === cents(v.amount)) fp.push({ a: c, b: v, gap, diff: 0 });
    }
  }
  const funded = new Set();
  for (const { a: c, b: v } of greedy(fp)) {
    set(c, { kind: 'transfer', reason: 'Funded a Venmo payment' });
    funded.add(v.id);
  }

  // Rules 6-11: everything left.
  const decide = (t) => lookup(decisions, t.id) || {};
  const sources = incomeSources || [];
  function incomeSourceFor(t) {
    const d = decide(t);
    if (d.incomeSourceId) {
      const s = sources.find((x) => x.id === d.incomeSourceId);
      if (s) return s;
    }
    const key = normalizePayer(t.merchantName || t.name);
    if (!key) return null;
    const c = cents(t.amount) / 100;
    return sources.find((s) =>
      s.payerKey && normalizePayer(s.payerKey) === key &&
      (!s.accountId || s.accountId === t.accountId) &&
      (s.amountMin == null || c >= Number(s.amountMin)) &&
      (s.amountMax == null || c <= Number(s.amountMax))) || null;
  }
  const incomeRow = (t, s, reason) => ({ kind: 'income', incomeSource: s, reason: reason || (s ? 'Income from ' + s.name : 'Income, no source named') });
  const categoryOf = (t) =>
    normalizeCategory(decide(t).userCategory) || pfcCategory(t.pfcPrimary, t.pfcDetailed) || normalizeCategory(t.hintCategory) || 'other';

  const reimbursedFor = new Map(); // chargeId -> cents
  // Shared by every deposit that is neither paired nor a card refund. Returns a result or null.
  function userDecision(t) {
    const d = decide(t);
    const chargeId = reimbByVenmo.get(t.id);
    if (chargeId && txById.has(chargeId) && chargeId !== t.id) {
      reimbursedFor.set(chargeId, (reimbursedFor.get(chargeId) || 0) + cents(t.amount));
      return { kind: 'ignored', reason: 'Linked to a charge it reimburses' };
    }
    if (d.sortState === 'ignored') return { kind: 'ignored', reason: 'Ignored by you' };
    if (d.sortState === 'income') return incomeRow(t, incomeSourceFor(t), 'Marked as income by you');
    if (d.sortState === 'linked') return { kind: 'to_sort', reason: 'Marked as linked but no charge is linked' };
    return null;
  }

  for (const t of transactions) {
    if (!open(t)) continue;
    const r = role(t);
    const pend = t.pending ? ' (pending)' : '';
    if (t.amount > 0) {
      if (r === 'credit') {
        set(t, { kind: 'refund', category: categoryOf(t), reason: 'Refund or credit on a card' + pend });
        continue;
      }
      const u = userDecision(t);
      if (u) { set(t, u); continue; }
      if (r === 'venmo') {
        set(t, { kind: 'to_sort', reason: 'Money in from a person, waiting for you to sort it' });
        continue;
      }
      const src = incomeSourceFor(t);
      if (src || t.pfcPrimary === 'INCOME') set(t, incomeRow(t, src));
      else if (SPENDING_PFC_PRIMARIES.includes(t.pfcPrimary)) set(t, { kind: 'refund', category: categoryOf(t), reason: 'Refund of spending' + pend });
      else set(t, { kind: 'to_sort', reason: 'Unrecognised deposit, waiting for you to sort it' });
      continue;
    }
    if (t.amount < 0) {
      let reason = '';
      let category = categoryOf(t);
      if (r !== 'venmo' && VENMO.test(text(t))) {
        reason = 'Venmo payment, no matching Venmo record';
        category = normalizeCategory(decide(t).userCategory) || 'other';
      } else if (funded.has(t.id)) reason = 'Venmo payment, paid from checking';
      set(t, { kind: 'spending', category, reason: (reason || 'Spending') + pend });
      continue;
    }
    set(t, { kind: 'ignored', reason: 'Zero amount' });
  }

  const rows = transactions.map((t) => {
    const x = res.get(t.id);
    let net = 0;
    if (x.kind === 'income') net = cents(t.amount) / 100;
    else if (x.kind === 'refund') net = -cents(t.amount) / 100;
    else if (x.kind === 'spending') net = Math.max(0, -cents(t.amount) - (reimbursedFor.get(t.id) || 0)) / 100;
    return {
      ...t,
      kind: x.kind,
      category: x.kind === 'spending' || x.kind === 'refund' ? x.category : null,
      incomeSourceId: x.kind === 'income' ? x.incomeSource?.id ?? null : null,
      incomeSourceName: x.kind === 'income' ? x.incomeSource?.name ?? OTHER_INCOME : null,
      net,
      reason: x.reason,
      pairId: x.pairId,
    };
  });
  return { rows, fees };
}
