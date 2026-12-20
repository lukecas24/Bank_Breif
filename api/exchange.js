import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { encrypt } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { inferRole } from '../lib/sources/plaid/roles.js';

export async function exchangePublicToken({ plaid, repo, syncItem, publicToken, now }) {
  const ex = await plaid.item.exchangePublicToken({ public_token: publicToken });
  const itemId = ex.item_id;
  const accessToken = ex.access_token;

  // Persist the encrypted token first so a later failure never orphans a live Item.
  try {
    await repo.saveItem({ itemId, accessTokenEnc: encrypt(accessToken), status: 'ok' });
  } catch (err) {
    log.error('save item failed; removing item', err, { item_id: itemId });
    try {
      await plaid.item.remove({ access_token: accessToken });
    } catch (rmErr) {
      log.error('item remove failed', rmErr, { item_id: itemId });
    }
    throw err;
  }

  const acc = await plaid.accounts.get({ access_token: accessToken });
  const institutionId = acc.item?.institution_id ?? null;
  let institutionName = null;
  if (institutionId) {
    try {
      const inst = await plaid.institutions.getById({ institution_id: institutionId, country_codes: ['US'] });
      institutionName = inst.institution?.name ?? null;
    } catch (err) {
      log.error('institution lookup failed', err, { item_id: itemId });
    }
  }

  await repo.saveItem({
    itemId,
    accessTokenEnc: encrypt(accessToken),
    institutionId,
    institutionName,
    status: 'ok',
  });

  await repo.upsertAccounts((acc.accounts || []).map((a) => ({
    id: a.account_id,
    itemId,
    name: a.name,
    officialName: a.official_name ?? null,
    mask: a.mask ?? null,
    type: a.type,
    subtype: a.subtype ?? null,
    role: inferRole({ name: a.name, type: a.type, subtype: a.subtype }, institutionId),
    currentBalance: a.balances?.current ?? null,
    availableBalance: a.balances?.available ?? null,
    isoCurrency: a.balances?.iso_currency_code ?? null,
    balanceAsOf: new Date(now()).toISOString(),
    hidden: false,
  })));

  try {
    await syncItem(itemId);
  } catch (err) {
    // Item is saved; the next sync picks it up.
    log.error('initial sync failed', err, { item_id: itemId });
  }
  return { itemId };
}

export function makeHandler(deps) {
  return async function exchange(req, res) {
    if (!requireSession(req, res)) return;
    if (!requireMutation(req, res)) return;
    const body = await readJson(req);
    const publicToken = typeof body.public_token === 'string' ? body.public_token : '';
    if (!publicToken) return json(res, 400, { error: 'public_token required' });
    try {
      const out = await exchangePublicToken({
        plaid: deps.plaid, repo: deps.repo, syncItem: deps.syncItem,
        now: deps.now, publicToken,
      });
      return json(res, 200, { itemId: out.itemId });
    } catch (err) {
      log.error('exchange failed', err);
      return json(res, 500, { error: 'exchange failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, c, { syncItem }] = await Promise.all([
      import('../lib/finance/repo.js'),
      import('../lib/sources/plaid/client.js'),
      import('../lib/sources/plaid/sync.js'),
    ]);
    real = makeHandler({
      get plaid() { return c.plaid(); },
      repo, now: () => Date.now(),
      syncItem: (itemId) => syncItem({ plaid: c.plaid(), repo, itemId, now: () => Date.now() }),
    });
  }
  return real(req, res);
}
