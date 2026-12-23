import { decrypt } from '../../crypto.js';
import { log } from '../../log.js';
import { inferRole } from './roles.js';

const MAX_RESTARTS = 3;
const LOGIN_CODES = new Set(['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION']);

const codeOf = (err) => (err && err.body && err.body.error_code) || null;
const iso = (now) => new Date(now()).toISOString();

// Plaid's sign (positive = money out) is flipped once, here.
export function toTx(p) {
  return {
    id: p.transaction_id,
    accountId: p.account_id,
    source: 'plaid',
    date: p.date,
    authorizedDate: p.authorized_date ?? null,
    name: p.name,
    merchantName: p.merchant_name ?? null,
    originalDescription: p.original_description ?? null,
    amount: -p.amount,
    pfcPrimary: p.personal_finance_category?.primary ?? null,
    pfcDetailed: p.personal_finance_category?.detailed ?? null,
    pending: !!p.pending,
    pendingTransactionId: p.pending_transaction_id ?? null,
    counterpartyName: p.counterparties?.[0]?.name ?? null,
  };
}

// Pages through /transactions/sync, buffering everything; restarts from the
// original cursor if the data mutates mid-pagination.
async function fetchAll(plaid, accessToken, startCursor) {
  for (let attempt = 0; ; attempt++) {
    const out = { added: [], modified: [], removed: [], cursor: startCursor };
    try {
      let cursor = startCursor;
      for (;;) {
        const req = { access_token: accessToken, count: 500, options: { include_original_description: true } };
        if (cursor) req.cursor = cursor;
        const p = await plaid.transactions.sync(req);
        out.added.push(...(p.added || []));
        out.modified.push(...(p.modified || []));
        out.removed.push(...(p.removed || []));
        cursor = p.next_cursor;
        if (!p.has_more) { out.cursor = cursor; return out; }
      }
    } catch (err) {
      if (codeOf(err) === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < MAX_RESTARTS) continue;
      throw err;
    }
  }
}

async function refreshAccounts({ plaid, repo, accessToken, itemId, now }) {
  const acc = await plaid.accounts.get({ access_token: accessToken });
  const institutionId = acc.item?.institution_id ?? null;
  const existing = new Map((await repo.getAccounts()).map((a) => [a.id, a]));
  await repo.upsertAccounts((acc.accounts || []).map((a) => {
    const prev = existing.get(a.account_id);
    return {
      id: a.account_id,
      itemId,
      name: a.name,
      officialName: a.official_name ?? null,
      mask: a.mask ?? null,
      type: a.type,
      subtype: a.subtype ?? null,
      // The user may have changed the role: only new accounts get an inferred one.
      role: prev?.role ?? inferRole({ name: a.name, type: a.type, subtype: a.subtype }, institutionId),
      currentBalance: a.balances?.current ?? null,
      availableBalance: a.balances?.available ?? null,
      isoCurrency: a.balances?.iso_currency_code ?? null,
      balanceAsOf: iso(now),
      hidden: prev?.hidden ?? false,
    };
  }));
}

export async function syncItem({ plaid, repo, itemId, now }) {
  const secret = await repo.getItemSecret(itemId);
  if (!secret) throw new Error('item not found');
  const accessToken = decrypt(secret.accessTokenEnc);

  let data;
  try {
    data = await fetchAll(plaid, accessToken, secret.cursor || null);
    // Accounts first so a newly added account exists before its transactions.
    await refreshAccounts({ plaid, repo, accessToken, itemId, now });
  } catch (err) {
    const code = codeOf(err);
    if (LOGIN_CODES.has(code)) {
      await repo.setItemStatus(itemId, 'login_required', code);
      log.info('item needs login', { item_id: itemId, error_code: code });
      return { added: 0, modified: 0, removed: 0, status: 'login_required', errorCode: code };
    }
    throw err;
  }

  // Dedupe by id (last copy wins: modified after added).
  const byId = new Map();
  for (const p of [...data.added, ...data.modified]) byId.set(p.transaction_id, toTx(p));

  // Ids to delete: everything Plaid removed, plus pending rows a posted row replaces.
  const deletes = new Set(data.removed.map((r) => r.transaction_id));
  const moves = [];
  for (const t of byId.values()) {
    if (t.pendingTransactionId && t.pendingTransactionId !== t.id) {
      moves.push([t.pendingTransactionId, t.id]);
      deletes.add(t.pendingTransactionId);
    }
  }
  // Never store a row that is being deleted (added then removed, or replaced by its posted row).
  const upserts = [...byId.values()].filter((t) => !deletes.has(t.id));
  if (upserts.length) await repo.upsertTransactions(upserts);

  // Carry decisions/links to the posted id, only for pending ids that have any.
  if (moves.length) {
    const referenced = await repo.referencedTxIds(moves.map(([from]) => from));
    for (const [from, to] of moves) {
      if (referenced.has(from) && !deletes.has(to)) await repo.moveTxReferences(from, to);
    }
  }
  if (deletes.size) await repo.deleteTransactions([...deletes]);

  // Last, so a failure above re-fetches the same changes next time.
  await repo.saveCursor(itemId, data.cursor);
  await repo.setItemStatus(itemId, 'ok', null);

  try {
    const rec = await plaid.transactions.getRecurring({ access_token: accessToken });
    await repo.setState(`recurring:${itemId}`, {
      inflow_streams: rec.inflow_streams || [],
      outflow_streams: rec.outflow_streams || [],
      updated_at: iso(now),
    });
  } catch (err) {
    // Includes PRODUCT_NOT_READY on a fresh Item; keep the previous snapshot.
    log.error('recurring fetch failed', err, { item_id: itemId });
  }

  return { added: data.added.length, modified: data.modified.length, removed: data.removed.length, status: 'ok' };
}

// deps: { plaid, repo }. `plaid` may be a getter so the client is created lazily.
export function makePlaidSource(deps) {
  return {
    id: 'plaid',
    domain: 'finance',
    async syncAll({ now }) {
      const items = await deps.repo.getItems();
      const results = [];
      for (const item of items) {
        try {
          const r = await syncItem({ plaid: deps.plaid, repo: deps.repo, itemId: item.itemId, now });
          results.push({ itemId: item.itemId, ...r });
        } catch (err) {
          const code = codeOf(err);
          log.error('item sync failed', err, { item_id: item.itemId });
          try {
            await deps.repo.setItemStatus(item.itemId, 'error', code);
          } catch (e) {
            log.error('item status write failed', e, { item_id: item.itemId });
          }
          // Code only: never a message, which may carry request details.
          results.push({ itemId: item.itemId, status: 'error', errorCode: code });
        }
      }
      // "Last synced" must not claim freshness when nothing synced (zero items is a clean run).
      if (!items.length || results.some((r) => r.status === 'ok')) {
        await deps.repo.setState('last_sync_at:plaid', iso(now));
      }
      return results;
    },
    async disconnect(itemId) {
      const secret = await deps.repo.getItemSecret(itemId);
      if (secret) {
        try {
          await deps.plaid.item.remove({ access_token: decrypt(secret.accessTokenEnc) });
        } catch (err) {
          if (codeOf(err) !== 'ITEM_NOT_FOUND') throw err;
        }
      }
      await deps.repo.deleteItemCascade(itemId);
    },
  };
}
