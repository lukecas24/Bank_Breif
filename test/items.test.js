import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeRepo, mkRes } from './helpers-fake.js';

process.env.SESSION_SECRET = 'test-secret';
const { makeHandler } = await import('../api/items.js');
const { signSession } = await import('../lib/session.js');

const mkReq = (method, body, over = {}) => ({ method, url: '/api/items', body,
  headers: { cookie: `bb_session=${signSession(Date.now())}`, host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' }, ...over });
const mkDeps = (repo, over = {}) => {
  const plaid = { removed: [], item: { remove: async (r) => { plaid.removed.push(r); if (plaid.err) throw plaid.err; return {}; } } };
  return { repo, plaid, decrypt: (v) => 'tok:' + v, ...over };
};
const run = async (deps, method, body, over) => { const res = mkRes(); await makeHandler(deps)(mkReq(method, body, over), res); return res; };

test('items: 401, 405 and 403 (missing Origin) guards', async () => {
  const d = mkDeps(fakeRepo());
  assert.equal((await run(d, 'GET', undefined, { headers: {} })).statusCode, 401);
  assert.equal((await run(d, 'PUT', {})).statusCode, 405);
  const del = mkReq('DELETE', { itemId: 'i1' });
  delete del.headers.origin;
  const res = mkRes();
  await makeHandler(d)(del, res);
  assert.equal(res.statusCode, 403);
  assert.equal(d.plaid.removed.length, 0);
});

test('GET items returns only the listed fields and never a token', async () => {
  const repo = fakeRepo();
  const res = await run(mkDeps(repo), 'GET');
  assert.equal(res.statusCode, 200);
  assert.ok(!/accessTokenEnc|access_token|v1:/.test(res.body));
  assert.deepEqual(JSON.parse(res.body), [{
    itemId: 'i1', institutionName: 'Bank', status: 'ok', errorCode: null, lastSyncedAt: '2026-12-01T00:00:00Z',
    accounts: [{ id: 'chk', name: 'Chk', mask: '1234', role: 'checking', hidden: false }, { id: 'ven', name: 'Venmo', mask: null, role: 'venmo', hidden: false }],
  }]);
});

test('DELETE: 400 on bad body, 404 unknown item', async () => {
  const d = mkDeps(fakeRepo());
  assert.equal((await run(d, 'DELETE', {})).statusCode, 400);
  assert.equal((await run(d, 'DELETE', { itemId: 5 })).statusCode, 400);
  assert.equal((await run(d, 'DELETE', { itemId: 'nope' })).statusCode, 404);
});

test('DELETE: removes at Plaid with the decrypted token, cascades, no dangling references, lock released', async () => {
  const repo = fakeRepo();
  repo.s.reimbs = [{ venmoTxId: 'v1', chargeTxId: 'c1' }];
  repo.s.decisions.set('c1', { excluded: true });
  repo.s.decisions.set('o1', { excluded: true });
  const d = mkDeps(repo);
  const res = await run(d, 'DELETE', { itemId: 'i1' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(d.plaid.removed, [{ access_token: 'tok:v1:secret' }]);
  const gone = new Set(['c1', 'c2', 'v1', 'v2']);
  assert.ok(repo.s.reimbs.every((r) => !gone.has(r.venmoTxId) && !gone.has(r.chargeTxId)));
  assert.ok([...repo.s.decisions.keys()].every((k) => !gone.has(k)));
  assert.ok(repo.s.decisions.has('o1'));
  assert.deepEqual(await repo.getItems(), []);
  assert.equal(repo.s.locks.size, 0);
});

test('DELETE: ITEM_NOT_FOUND counts as already gone', async () => {
  const repo = fakeRepo();
  const d = mkDeps(repo);
  d.plaid.err = Object.assign(new Error('boom'), { body: { error_code: 'ITEM_NOT_FOUND' } });
  assert.equal((await run(d, 'DELETE', { itemId: 'i1' })).statusCode, 200);
  assert.deepEqual(await repo.getItems(), []);
});

test('DELETE: other Plaid errors give 502, delete nothing, release the lock', async () => {
  const repo = fakeRepo();
  const d = mkDeps(repo);
  d.plaid.err = Object.assign(new Error('secret detail'), { body: { error_code: 'INTERNAL_SERVER_ERROR' } });
  const res = await run(d, 'DELETE', { itemId: 'i1' });
  assert.equal(res.statusCode, 502);
  assert.ok(!res.body.includes('secret'));
  assert.equal((await repo.getItems()).length, 1);
  assert.ok(!repo.s.writes.some((w) => w[0] === 'cascade'));
  assert.equal(repo.s.locks.size, 0);
});

test('DELETE: sync lock held gives 409 and touches nothing', async () => {
  const repo = fakeRepo();
  repo.s.locks.set('sync:plaid', 'other');
  const d = mkDeps(repo);
  const res = await run(d, 'DELETE', { itemId: 'i1' });
  assert.equal(res.statusCode, 409);
  assert.equal(d.plaid.removed.length, 0);
  assert.equal(repo.s.locks.get('sync:plaid'), 'other');
  assert.equal((await repo.getItems()).length, 1);
});

test('DELETE: db failure gives generic 500 and still unlocks', async () => {
  const repo = fakeRepo();
  repo.deleteItemCascade = async () => { throw new Error('db: secret detail'); };
  const res = await run(mkDeps(repo), 'DELETE', { itemId: 'i1' });
  assert.equal(res.statusCode, 500);
  assert.ok(!res.body.includes('secret'));
  assert.equal(repo.s.locks.size, 0);
});
