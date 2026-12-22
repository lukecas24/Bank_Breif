import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { log } from '../lib/log.js';
import { matchCsvRows, newCsvAccount } from '../lib/finance/csv-import.js';

const MAX_ROWS = 10000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const validDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const validRow = (r) => !!r && typeof r === 'object' && validDate(r.date)
  && typeof r.amount === 'number' && Number.isFinite(r.amount)
  && typeof r.description === 'string' && typeof r.merchant === 'string'
  && typeof r.dedupeKey === 'string' && r.dedupeKey !== '';

export function makeHandler(deps) {
  return async function csv(req, res) {
    if (!requireSession(req, res)) return;
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    if (!requireMutation(req, res)) return;
    try {
      const body = await readJson(req);
      if (!Array.isArray(body.rows) || body.rows.length > MAX_ROWS || !body.rows.every(validRow)) {
        return json(res, 400, { error: 'invalid rows' });
      }
      const accounts = await deps.repo.getAccounts();
      let accountId;
      let created = null;
      if (body.accountId !== undefined && body.accountId !== null) {
        if (typeof body.accountId !== 'string' || !accounts.some((a) => a.id === body.accountId)) {
          return json(res, 400, { error: 'unknown account' });
        }
        accountId = body.accountId;
      } else if (typeof body.newAccountName === 'string' && body.newAccountName.trim()) {
        const acc = newCsvAccount(body.newAccountName);
        accountId = acc.id;
        // A second upload under the same name reuses the account.
        if (!accounts.some((a) => a.id === acc.id)) created = { ...acc, itemId: null };
      } else {
        return json(res, 400, { error: 'account required' });
      }

      const existing = created ? [] : await deps.repo.getTransactionsByAccount(accountId);
      const m = matchCsvRows(body.rows, existing, accountId);

      if (created) await deps.repo.upsertAccounts([created]);
      if (m.insert.length) await deps.repo.upsertTransactions(m.insert);

      // Only entries queued before this request are de-duplicated (one prior entry per row, by
      // accountId+dedupeKey). Rows repeated within the upload are always stored.
      // Entries already resolved as 'duplicate' count as present, one per entry, and are not re-queued.
      const prior = new Map();
      const dup = new Map();
      for (const r of await deps.repo.getCsvReview(false)) {
        const k = `${r.row?.accountId}\u0000${r.row?.dedupeKey}`;
        if (r.resolved === 'duplicate') dup.set(k, (dup.get(k) || 0) + 1);
        else if (!r.resolved) prior.set(k, (prior.get(k) || 0) + 1);
      }
      const present = m.present.map(({ row }) => ({ date: row.date, description: row.description, amount: row.amount }));
      let reviewCount = 0;
      for (const r of m.review) {
        const k = `${accountId}\u0000${r.row.dedupeKey}`;
        if (dup.get(k) > 0) {
          dup.set(k, dup.get(k) - 1);
          present.push({ date: r.row.date, description: r.row.description, amount: r.row.amount });
          continue;
        }
        reviewCount += 1;
        if (prior.get(k) > 0) { prior.set(k, prior.get(k) - 1); continue; }
        const stored = { ...r.row, accountId };
        if (created) stored.newAccountName = created.name;
        await deps.repo.addCsvReview(stored, r.candidateTxId);
      }

      return json(res, 200, {
        inserted: m.insert.length,
        present,
        review: reviewCount,
      });
    } catch (err) {
      log.error('csv failed', err);
      return json(res, 500, { error: 'csv failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const { repo } = await import('../lib/finance/repo.js');
    real = makeHandler({ repo });
  }
  return real(req, res);
}
