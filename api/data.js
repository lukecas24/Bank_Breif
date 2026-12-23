import { json, requireSession } from '../lib/http.js';
import { log } from '../lib/log.js';
import { classify } from '../lib/finance/classify.js';
import { suggestCharges } from '../lib/finance/sort.js';
import { buildDashboard } from '../lib/finance/dashboard.js';
import { CATEGORY_ORDER } from '../lib/finance/rules.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const LA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const laDate = (ms) => LA.format(new Date(ms)); // YYYY-MM-DD

// Explicit field picks only; Tx has no memo column, and Venmo notes land in `name`.
// sortState / excluded / userCategory are Luke's own decisions, so the UI can offer undo (R22).
const decisionOf = (decisions, id) => (decisions instanceof Map ? decisions.get(id) : Array.isArray(decisions) ? decisions.find((d) => (d.txId ?? d.id) === id) : undefined);
function pickRow(r, linkedTo, reimbursedBy, d) {
  return {
    id: r.id, accountId: r.accountId, date: r.date, name: r.name, merchantName: r.merchantName ?? null,
    counterpartyName: r.counterpartyName ?? null, memo: r.accountRole === 'venmo' ? r.name ?? null : null,
    amount: r.amount, pending: !!r.pending, kind: r.kind, category: r.category ?? null, net: r.net,
    reason: r.reason, incomeSourceName: r.incomeSourceName ?? null, pairId: r.pairId ?? null,
    linkedTo: linkedTo ?? null, reimbursedBy: reimbursedBy ?? [],
    sortState: d?.sortState ?? null, excluded: !!d?.excluded, userCategory: d?.userCategory ?? null,
  };
}

export function makeHandler(deps) {
  return async function data(req, res) {
    if (!requireSession(req, res)) return;
    if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
    try {
      const today = laDate(deps.now());
      const q = new URL(req.url || '/', 'http://localhost').searchParams.get('month');
      const month = q == null ? today.slice(0, 7) : q;
      if (!MONTH_RE.test(month)) return json(res, 400, { error: 'invalid month' });

      const r = deps.repo;
      const [transactions, accounts, decisions, reimbursements, incomeSources, items, goal, csv, lastSync] = await Promise.all([
        r.getTransactions(), r.getAccounts(), r.getDecisions(), r.getReimbursements(), r.getIncomeSources(),
        r.getItems(), r.getGoal(), r.getCsvReview(), r.getState('last_sync_at:plaid'),
      ]);
      const recurring = await Promise.all((items || []).map((i) => r.getState(`recurring:${i.itemId}`)));

      const { rows: base, fees } = classify({ transactions, accounts, decisions, reimbursements, incomeSources });
      const rows = [...base, ...fees];
      const dashboard = buildDashboard({ rows, accounts, recurring: recurring.filter(Boolean), goal, month, today });

      const byId = new Map(rows.map((x) => [x.id, x]));
      const linkedTo = new Map();
      const reimbursedBy = new Map();
      for (const l of reimbursements || []) {
        const v = byId.get(l.venmoTxId);
        if (!v || !byId.has(l.chargeTxId)) continue;
        linkedTo.set(l.venmoTxId, l.chargeTxId);
        if (!reimbursedBy.has(l.chargeTxId)) reimbursedBy.set(l.chargeTxId, []);
        reimbursedBy.get(l.chargeTxId).push({ venmoTxId: l.venmoTxId, amount: v.amount });
      }
      const out = rows.map((x) => pickRow(x, linkedTo.get(x.id), reimbursedBy.get(x.id), decisionOf(decisions, x.id)));
      const toSort = rows.filter((x) => x.kind === 'to_sort').map((x) => ({
        ...pickRow(x, null, [], decisionOf(decisions, x.id)),
        suggestions: x.amount > 0 ? suggestCharges(x, rows) : [],
      }));

      return json(res, 200, {
        dashboard,
        rows: out,
        accounts: (accounts || []).map((a) => ({
          id: a.id, itemId: a.itemId, name: a.name, officialName: a.officialName ?? null, mask: a.mask ?? null, type: a.type ?? null,
          subtype: a.subtype ?? null, role: a.role, currentBalance: a.currentBalance ?? null,
          availableBalance: a.availableBalance ?? null, balanceAsOf: a.balanceAsOf ?? null, hidden: !!a.hidden,
        })),
        items: (items || []).map((i) => ({ id: i.itemId, institutionName: i.institutionName ?? null, status: i.status ?? null, lastSyncAt: i.lastSyncedAt ?? null })),
        toSort,
        csvReview: (csv || []).map((c) => ({ id: c.id, row: c.row, candidateTxId: c.candidateTxId ?? null, dupOf: c.dupOf ?? null, createdAt: c.createdAt ?? null })),
        incomeSources: (incomeSources || []).map((s) => ({ id: s.id, name: s.name, payerKey: s.payerKey ?? null, accountId: s.accountId ?? null, amountMin: s.amountMin ?? null, amountMax: s.amountMax ?? null })),
        categories: CATEGORY_ORDER,
        lastSyncAt: lastSync || null,
      });
    } catch (err) {
      log.error('data failed', err);
      return json(res, 500, { error: 'data failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const { repo } = await import('../lib/finance/repo.js');
    real = makeHandler({ repo, now: () => Date.now() });
  }
  return real(req, res);
}
