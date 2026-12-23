// R18: the last link token lives server-side (app_state 'link_token:last') so /oauth-return can
// re-open Link with the same token. Fakes only; no DB, no Plaid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.TOKEN_ENC_KEY = randomBytes(32).toString('base64');
process.env.SESSION_SECRET = 'test-secret';
const { makeHandler, LAST_TOKEN_KEY } = await import('../api/link-token.js');
const { signSession } = await import('../lib/session.js');
const { encrypt, decrypt } = await import('../lib/crypto.js');

const NOW = Date.parse('2026-12-22T12:00:00Z');

function stateRepo() {
  const rows = new Map();
  return {
    rows,
    getItemSecret: async () => ({ accessTokenEnc: encrypt('access-sandbox-upd'), cursor: null }),
    setExpiringState: async (key, value, expiresAt) => { rows.set(key, { value, expiresAt }); },
    getUnexpiredState: async (key, nowMs) => {
      const r = rows.get(key);
      return r && Date.parse(r.expiresAt) > nowMs ? r.value : null;
    },
    setState: async () => { throw new Error('setState must not be used here'); },
  };
}
const plaid = (expiration = '2026-12-22T16:00:00Z') => ({
  link: { createToken: async () => ({ link_token: 'link-sandbox-abc', expiration }) },
});
const mkRes = () => {
  const r = { statusCode: 0, headers: {}, body: '' };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b = '') => { r.body = b; };
  return r;
};
const cookie = () => `bb_session=${signSession(Date.now())}`;
const post = (body) => ({ method: 'POST', url: '/api/link-token', body,
  headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json', cookie: cookie() } });
const getResume = (over = {}) => ({ method: 'GET', url: '/api/link-token?resume=1', headers: { host: 'app.test', cookie: cookie() }, ...over });
const handler = (repo, p = plaid(), now = () => NOW) => {
  const h = makeHandler({ plaid: p, repo, decrypt, redirectUri: () => 'https://app.test/oauth-return', now });
  return async (req) => { const res = mkRes(); await h(req, res); return res; };
};

test('POST saves {linkToken, itemId:null} under link_token:last with Plaid expiration', async () => {
  const repo = stateRepo();
  const res = await handler(repo)(post({}));
  assert.equal(res.statusCode, 200);
  assert.equal(LAST_TOKEN_KEY, 'link_token:last');
  assert.deepEqual(repo.rows.get('link_token:last'), {
    value: { linkToken: 'link-sandbox-abc', itemId: null }, expiresAt: '2026-12-22T16:00:00.000Z',
  });
});

test('POST in update mode saves the itemId; the access token is never stored or returned', async () => {
  const repo = stateRepo();
  const res = await handler(repo)(post({ itemId: 'item1' }));
  assert.equal(res.statusCode, 200);
  const saved = repo.rows.get('link_token:last');
  assert.deepEqual(saved.value, { linkToken: 'link-sandbox-abc', itemId: 'item1' });
  assert.ok(!JSON.stringify(saved).includes('access-'));
  assert.ok(!res.body.includes('access-'));
});

test('POST without a Plaid expiration falls back to a 30-minute expiry', async () => {
  const repo = stateRepo();
  await handler(repo, plaid(null))(post({}));
  assert.equal(repo.rows.get('link_token:last').expiresAt, new Date(NOW + 30 * 60 * 1000).toISOString());
});

test('POST still returns the token when saving it fails (pop-up flow unaffected)', async () => {
  const repo = stateRepo();
  repo.setExpiringState = async () => { throw new Error('db down'); };
  const orig = console.error; console.error = () => {};
  try {
    const res = await handler(repo)(post({}));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { link_token: 'link-sandbox-abc' });
  } finally { console.error = orig; }
});

test('GET ?resume=1 returns {linkToken, itemId} while fresh', async () => {
  const repo = stateRepo();
  await handler(repo)(post({ itemId: 'item1' }));
  const res = await handler(repo)(getResume());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { linkToken: 'link-sandbox-abc', itemId: 'item1' });
});

test('GET ?resume=1 is 404 when expired or missing', async () => {
  const repo = stateRepo();
  assert.equal((await handler(repo)(getResume())).statusCode, 404);
  await handler(repo)(post({}));
  const later = handler(repo, plaid(), () => Date.parse('2026-12-22T16:00:01Z'));
  assert.equal((await later(getResume())).statusCode, 404);
  repo.rows.set('link_token:last', { value: { linkToken: '' }, expiresAt: '2099-01-01T00:00:00Z' });
  assert.equal((await handler(repo)(getResume())).statusCode, 404);
});

test('GET ?resume=1 is 401 without a session; plain GET is still rejected', async () => {
  const repo = stateRepo();
  await handler(repo)(post({}));
  const res = await handler(repo)(getResume({ headers: { host: 'app.test' } }));
  assert.equal(res.statusCode, 401);
  assert.ok(!res.body.includes('link-sandbox'));
  const plain = await handler(repo)({ method: 'GET', url: '/api/link-token', headers: { host: 'app.test', cookie: cookie() } });
  assert.equal(plain.statusCode, 403);
});

test('PLAID_REDIRECT_URI whose path is not /oauth-return logs once (no URI in the log); a correct one is silent', async () => {
  const lines = [];
  const orig = console.log; console.log = (...a) => lines.push(a.join(' '));
  try {
    const mk = (uri) => {
      const h = makeHandler({ plaid: plaid(), repo: stateRepo(), decrypt, redirectUri: () => uri, now: () => NOW });
      return async () => { const res = mkRes(); await h(post({}), res); return res; };
    };
    const good = mk('https://app.test/oauth-return');
    await good(); await good();
    assert.deepEqual(lines, []);
    const bad = mk('https://app.test/oauth-return.html');
    const r = await bad(); await bad();
    assert.equal(r.statusCode, 200, 'still works: Plaid decides');
    assert.equal(lines.length, 1, 'once per instance');
    assert.match(lines[0], /redirect_uri_path_mismatch/);
    assert.ok(!lines[0].includes('app.test') && !lines[0].includes('.html'));
    const unset = mk('');
    await unset();
    assert.equal(lines.length, 1);
  } finally { console.log = orig; }
});
