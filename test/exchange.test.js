import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.TOKEN_ENC_KEY = randomBytes(32).toString('base64');
process.env.SESSION_SECRET = 'test-secret';
const { exchangePublicToken, makeHandler: makeExchange } = await import('../api/exchange.js');
const { makeHandler: makeLink } = await import('../api/link-token.js');
const { signSession } = await import('../lib/session.js');
const { encrypt, decrypt } = await import('../lib/crypto.js');

const fakePlaid = (over = {}) => {
  const p = {
  item: { exchangePublicToken: async () => ({ access_token: 'access-sandbox-xyz', item_id: 'item1' }) },
  accounts: {
    get: async () => ({
      item: { institution_id: 'ins_132083' },
      accounts: [
        { account_id: 'a1', name: 'Venmo', type: 'depository', subtype: 'cash management', mask: '1', balances: { current: 5, available: 5, iso_currency_code: 'USD' } },
        { account_id: 'a2', name: 'Card', type: 'credit', balances: { current: 1, available: null, iso_currency_code: 'USD' } },
      ],
    }),
  },
  institutions: { getById: async () => ({ institution: { name: 'Venmo Inc' } }) },
  link: { createToken: async (r) => { p.lastReq = r; return { link_token: 'link-sandbox-1' }; } },
  ...over,
  };
  return p;
};
const fakeRepo = () => {
  const r = { items: [], accounts: [] };
  r.saveItem = async (i) => { r.items.push(i); };
  r.upsertAccounts = async (a) => { r.accounts.push(...a); };
  r.getItemSecret = async () => ({ accessTokenEnc: encrypt('access-sandbox-upd'), cursor: null });
  r.setExpiringState = async () => {};
  return r;
};
function mkRes() {
  const r = { statusCode: 0, headers: {}, body: '' };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b = '') => { r.body = b; };
  return r;
}
const NOW = 1_700_000_000_000;
const req = (body, over = {}) => ({
  method: 'POST',
  headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json', cookie: `bb_session=${signSession(Date.now())}` },
  body,
  ...over,
});

test('exchange encrypts token, saves accounts with roles, response has no token', async () => {
  const repo = fakeRepo(); let synced = null;
  const res = mkRes();
  await makeExchange({ plaid: fakePlaid(), repo, syncItem: async (id) => { synced = id; }, now: () => NOW })(req({ public_token: 'public-x' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { itemId: 'item1' });
  assert.ok(!res.body.includes('access-'));
  assert.ok(repo.items[0].accessTokenEnc.startsWith('v1:'));
  assert.equal(decrypt(repo.items.at(-1).accessTokenEnc), 'access-sandbox-xyz');
  assert.equal(repo.items.at(-1).institutionName, 'Venmo Inc');
  assert.deepEqual(repo.accounts.map((a) => a.role), ['venmo', 'credit']);
  assert.equal(synced, 'item1');
});

test('syncItem failure is logged without secrets and does not fail exchange', async () => {
  const repo = fakeRepo();
  const lines = [];
  const orig = console.error; console.error = (...a) => lines.push(a.join(' '));
  let out;
  try {
    out = await exchangePublicToken({
      plaid: fakePlaid(), repo, publicToken: 'p', now: () => NOW,
      syncItem: async () => { throw Object.assign(new Error('x access-sandbox-xyz'), { statusCode: 500, body: { error_code: 'INTERNAL' } }); },
    });
  } finally { console.error = orig; }
  assert.deepEqual(out, { itemId: 'item1' });
  assert.equal(repo.items.length, 2);
  assert.match(lines.join(), /INTERNAL/);
  assert.doesNotMatch(lines.join(), /access-/);
});

test('exchange: 401 without session, 403 without same-origin, 400 without token', async () => {
  const h = makeExchange({ plaid: fakePlaid(), repo: fakeRepo(), syncItem: async () => {}, now: () => NOW });
  let res = mkRes();
  await h(req({ public_token: 'p' }, { headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' } }), res);
  assert.equal(res.statusCode, 401);
  res = mkRes();
  await h(req({ public_token: 'p' }, { headers: { host: 'app.test', origin: 'https://evil.test', 'content-type': 'application/json', cookie: `bb_session=${signSession(Date.now())}` } }), res);
  assert.equal(res.statusCode, 403);
  res = mkRes();
  await h(req({}), res);
  assert.equal(res.statusCode, 400);
});

test('link-token new link uses the global-constraint params', async () => {
  const p = fakePlaid();
  const res = mkRes();
  await makeLink({ plaid: p, repo: fakeRepo(), decrypt, redirectUri: () => 'https://app.test/oauth-return' })(req({}), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { link_token: 'link-sandbox-1' });
  const r = p.lastReq;
  assert.deepEqual(r.products, ['transactions']);
  assert.equal(r.optional_products, undefined);
  assert.equal(r.transactions.days_requested, 730);
  assert.deepEqual(r.country_codes, ['US']);
  assert.equal(r.user.client_user_id, 'owner');
  assert.equal(r.client_name, 'Bank Brief');
  assert.equal(r.redirect_uri, 'https://app.test/oauth-return');
  assert.equal(r.access_token, undefined);
});

test('link-token update mode passes decrypted token, omits products, never returns it', async () => {
  const p = fakePlaid();
  const res = mkRes();
  await makeLink({ plaid: p, repo: fakeRepo(), decrypt, redirectUri: () => '' })(req({ itemId: 'item1' }), res);
  assert.equal(p.lastReq.access_token, 'access-sandbox-upd');
  assert.equal(p.lastReq.products, undefined);
  assert.ok(!res.body.includes('access-'));
});

test('link-token requires session and mutation', async () => {
  const h = makeLink({ plaid: fakePlaid(), repo: fakeRepo(), decrypt, redirectUri: () => '' });
  let res = mkRes();
  await h(req({}, { headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' } }), res);
  assert.equal(res.statusCode, 401);
  res = mkRes();
  await h(req({}, { method: 'GET' }), res);
  assert.equal(res.statusCode, 403);
});

function captureErr() {
  const lines = []; const orig = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  return { lines, restore: () => { console.error = orig; } };
}

test('accounts.get throws: item already saved with v1 token, 500 fixed body, no leak', async () => {
  const repo = fakeRepo(); const cap = captureErr(); const res = mkRes();
  let removed = false;
  const p = fakePlaid({
    accounts: { get: async () => { throw Object.assign(new Error('boom access-sandbox-xyz'), { statusCode: 500, body: { error_code: 'INTERNAL_SERVER_ERROR' } }); } },
  });
  p.item.remove = async () => { removed = true; };
  try {
    await makeExchange({ plaid: p, repo, syncItem: async () => {}, now: () => NOW })(req({ public_token: 'p' }), res);
  } finally { cap.restore(); }
  assert.equal(res.statusCode, 500);
  assert.deepEqual(JSON.parse(res.body), { error: 'exchange failed' });
  assert.ok(repo.items[0].accessTokenEnc.startsWith('v1:'));
  assert.equal(removed, false);
  assert.ok(!res.body.includes('access-'));
  assert.doesNotMatch(cap.lines.join(), /access-/);
});

test('saveItem throws: item.remove called with the token, 500', async () => {
  const repo = fakeRepo(); repo.saveItem = async () => { throw new Error('db down'); };
  const cap = captureErr(); const res = mkRes();
  let removedWith = null;
  const p = fakePlaid();
  p.item.remove = async (r) => { removedWith = r.access_token; };
  try {
    await makeExchange({ plaid: p, repo, syncItem: async () => {}, now: () => NOW })(req({ public_token: 'p' }), res);
  } finally { cap.restore(); }
  assert.equal(res.statusCode, 500);
  assert.equal(removedWith, 'access-sandbox-xyz');
  assert.ok(!res.body.includes('access-'));
  assert.doesNotMatch(cap.lines.join(), /access-/);
});

test('link-token update mode also sends redirect_uri', async () => {
  const p = fakePlaid(); const res = mkRes();
  await makeLink({ plaid: p, repo: fakeRepo(), decrypt, redirectUri: () => 'https://app.test/oauth-return' })(req({ itemId: 'item1' }), res);
  assert.equal(p.lastReq.redirect_uri, 'https://app.test/oauth-return');
  assert.equal(p.lastReq.access_token, 'access-sandbox-upd');
});
