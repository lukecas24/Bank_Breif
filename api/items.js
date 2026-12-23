import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { log } from '../lib/log.js';
// Same lock as sync; its TTL is kept >= the function maxDuration in vercel.json.
import { LOCK_TTL_MS } from '../lib/sources/run.js';

const LOCK_KEY = 'sync:plaid';

const errCode = (err) => err?.body?.error_code ?? err?.response?.data?.error_code ?? null;

async function list(repo) {
  const [items, accounts] = await Promise.all([repo.getItems(), repo.getAccounts()]);
  return (items || []).map((i) => ({
    itemId: i.itemId,
    institutionName: i.institutionName ?? null,
    status: i.status ?? null,
    errorCode: i.errorCode ?? null,
    lastSyncedAt: i.lastSyncedAt ?? null,
    accounts: (accounts || []).filter((a) => a.itemId === i.itemId).map((a) => ({
      id: a.id, name: a.name, mask: a.mask ?? null, role: a.role, hidden: !!a.hidden,
    })),
  }));
}

async function unlink(deps, res, itemId) {
  const { repo } = deps;
  if (!(await repo.getItems()).some((i) => i.itemId === itemId)) return json(res, 404, { error: 'not found' });
  const token = await repo.tryLock(LOCK_KEY, LOCK_TTL_MS);
  if (!token) return json(res, 409, { error: 'sync in progress' });
  try {
    const secret = await repo.getItemSecret(itemId);
    if (secret?.accessTokenEnc) {
      try {
        await deps.plaid.item.remove({ access_token: deps.decrypt(secret.accessTokenEnc) });
      } catch (err) {
        if (errCode(err) !== 'ITEM_NOT_FOUND') {
          log.error('item remove failed', err, { item_id: itemId });
          return json(res, 502, { error: 'unlink failed' });
        }
      }
    }
    await repo.deleteItemCascade(itemId);
    return json(res, 200, { ok: true });
  } finally {
    try { await repo.unlock(LOCK_KEY, token); } catch (err) { log.error('unlock failed', err); }
  }
}

export function makeHandler(deps) {
  return async function items(req, res) {
    if (!requireSession(req, res)) return;
    if (req.method === 'GET') {
      try {
        return json(res, 200, await list(deps.repo));
      } catch (err) {
        log.error('items failed', err);
        return json(res, 500, { error: 'items failed' });
      }
    }
    if (req.method !== 'DELETE') return json(res, 405, { error: 'method not allowed' });
    if (!requireMutation(req, res)) return;
    try {
      const body = await readJson(req);
      if (typeof body.itemId !== 'string' || body.itemId === '') return json(res, 400, { error: 'itemId required' });
      return await unlink(deps, res, body.itemId);
    } catch (err) {
      log.error('unlink failed', err);
      return json(res, 500, { error: 'unlink failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, c, { decrypt }] = await Promise.all([
      import('../lib/finance/repo.js'),
      import('../lib/sources/plaid/client.js'),
      import('../lib/crypto.js'),
    ]);
    real = makeHandler({
      get plaid() { return c.plaid(); },
      repo, decrypt,
    });
  }
  return real(req, res);
}
