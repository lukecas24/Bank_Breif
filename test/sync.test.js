import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.TOKEN_ENC_KEY = randomBytes(32).toString('base64');
process.env.SESSION_SECRET = 'test-secret';
process.env.CRON_SECRET = 'cron-secret-xyz';
const { syncItem, toTx, makePlaidSource } = await import('../lib/sources/plaid/sync.js');
const { makeHandler: makeSync } = await import('../api/sync.js');
const { makeHandler: makeCron } = await import('../api/cron/sync.js');
const { signSession, COOKIE_NAME } = await import('../lib/session.js');
const { encrypt } = await import('../lib/crypto.js');

const NOW = Date.parse('2026-12-20T12:00:00Z');
const now = () => NOW;
const ptx = (id, amount, extra = {}) => ({ transaction_id: id, account_id: 'a1', date: '2026-12-01', name: 'N', amount, pending: false, ...extra });
const plaidErr = (code) => Object.assign(new Error(code), { statusCode: 400, body: { error_code: code, error_type: 'X' } });

function mkRepo(over = {}) {
  const calls = [];
  const rec = (n, ret) => async (...a) => { calls.push([n, ...a]); return typeof ret === 'function' ? ret(...a) : ret; };
  const r = {
    calls, state: {},
    getItemSecret: rec('getItemSecret', { accessTokenEnc: encrypt('access-x'), cursor: 'c0' }),
    getAccounts: rec('getAccounts', []),
    upsertAccounts: rec('upsertAccounts'),
    upsertTransactions: rec('upsertTransactions'),
    deleteTransactions: rec('deleteTransactions'),
    moveTxReferences: rec('moveTxReferences'),
    saveCursor: rec('saveCursor'),
    setItemStatus: rec('setItemStatus'),
    setState: async (k, v) => { calls.push(['setState', k, v]); r.state[k] = v; },
    referencedTxIds: async (ids) => new Set(ids.filter((i) => (over.refs || ['p1']).includes(i))),
    isLocked: async () => false,
    getState: async (k) => r.state[k] ?? null,
    getItems: async () => [{ itemId: 'i1' }],
    ...over,
  };
  delete r.refs;
  return r;
}
const acctGet = async () => ({ item: { institution_id: 'ins_1' }, accounts: [{ account_id: 'a1', name: 'Chk', type: 'depository', subtype: 'checking', balances: { current: 10, available: 9, iso_currency_code: 'USD' } }] });
const mkPlaid = (pages, over = {}) => {
  const reqs = [];
  let i = 0;
  return {
    reqs,
    transactions: {
      sync: async (r) => { reqs.push(r); const p = pages[i++]; if (p instanceof Error) throw p; return p; },
      getRecurring: async () => ({ inflow_streams: [{ a: 1 }], outflow_streams: [{ b: 2 }] }),
    },
    accounts: { get: acctGet },
    item: { remove: async () => ({}) },
    ...over,
  };
};
const page = (o = {}) => ({ added: [], modified: [], removed: [], has_more: false, next_cursor: 'c1', ...o });
const names = (r) => r.calls.map((c) => c[0]);

test('toTx flips sign and maps fields', () => {
  const t = toTx({ transaction_id: 't', account_id: 'a', date: '2026-01-02', authorized_date: null, name: 'n', merchant_name: 'M', original_description: 'ORIG', amount: 12.5, pending: true, pending_transaction_id: 'p', personal_finance_category: { primary: 'FOOD', detailed: 'FOOD_X' }, counterparties: [{ name: 'Cp' }] });
  assert.equal(t.amount, -12.5);
  assert.deepEqual([t.id, t.accountId, t.source, t.merchantName, t.originalDescription, t.pfcPrimary, t.pfcDetailed, t.counterpartyName, t.pendingTransactionId, t.pending], ['t', 'a', 'plaid', 'M', 'ORIG', 'FOOD', 'FOOD_X', 'Cp', 'p', true]);
  const u = toTx({ transaction_id: 't', account_id: 'a', date: 'd', name: 'n', amount: 0 });
  assert.equal(u.counterpartyName, null);
  assert.equal(u.pfcPrimary, null);
});

test('pagination: all rows upserted, cursor saved once and last of tx writes', async () => {
  const repo = mkRepo();
  const plaid = mkPlaid([page({ added: [ptx('t1', 5)], has_more: true, next_cursor: 'cA' }), page({ added: [ptx('t2', 6)], next_cursor: 'cB' })]);
  const out = await syncItem({ plaid, repo, itemId: 'i1', now });
  assert.deepEqual([out.added, out.modified, out.removed, out.status], [2, 0, 0, 'ok']);
  const ups = repo.calls.filter((c) => c[0] === 'upsertTransactions').flatMap((c) => c[1]);
  assert.deepEqual(ups.map((t) => t.id).sort(), ['t1', 't2']);
  const saves = repo.calls.filter((c) => c[0] === 'saveCursor');
  assert.deepEqual(saves, [['saveCursor', 'i1', 'cB']]);
  assert.equal(plaid.reqs[0].cursor, 'c0');
  assert.equal(plaid.reqs[1].cursor, 'cA');
  assert.equal(plaid.reqs[0].options.include_original_description, true);
  assert.ok(names(repo).lastIndexOf('upsertTransactions') < names(repo).indexOf('saveCursor'));
});

test('mutation during pagination restarts from original cursor', async () => {
  const repo = mkRepo();
  const plaid = mkPlaid([
    page({ added: [ptx('t1', 5)], has_more: true, next_cursor: 'cA' }),
    plaidErr('TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'),
    page({ added: [ptx('t1', 5)], has_more: true, next_cursor: 'cX' }),
    page({ added: [ptx('t2', 6)], next_cursor: 'cY' }),
  ]);
  const out = await syncItem({ plaid, repo, itemId: 'i1', now });
  assert.equal(out.added, 2);
  assert.equal(plaid.reqs[2].cursor, 'c0');
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'saveCursor'), [['saveCursor', 'i1', 'cY']]);
});

test('removed ids deleted after upserts', async () => {
  const repo = mkRepo();
  const plaid = mkPlaid([page({ added: [ptx('t2', 1)], removed: [{ transaction_id: 't1' }] })]);
  await syncItem({ plaid, repo, itemId: 'i1', now });
  const n = names(repo);
  assert.ok(n.indexOf('deleteTransactions') > n.lastIndexOf('upsertTransactions'));
  assert.deepEqual(repo.calls.find((c) => c[0] === 'deleteTransactions')[1], ['t1']);
});

test('pending -> posted moves references before deleting the pending id', async () => {
  const repo = mkRepo();
  const plaid = mkPlaid([page({ added: [ptx('p2', 72, { pending_transaction_id: 'p1' })], removed: [{ transaction_id: 'p1' }] })]);
  await syncItem({ plaid, repo, itemId: 'i1', now });
  const n = names(repo);
  assert.deepEqual(repo.calls.find((c) => c[0] === 'moveTxReferences').slice(1), ['p1', 'p2']);
  assert.ok(n.indexOf('moveTxReferences') < n.indexOf('deleteTransactions'));
  const dels = repo.calls.filter((c) => c[0] === 'deleteTransactions').flatMap((c) => c[1]);
  assert.deepEqual(dels, ['p1']);
});

test('pending id is deleted even when Plaid does not list it as removed', async () => {
  const repo = mkRepo();
  const plaid = mkPlaid([page({ added: [ptx('p2', 72, { pending_transaction_id: 'p1' })] })]);
  await syncItem({ plaid, repo, itemId: 'i1', now });
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'deleteTransactions').flatMap((c) => c[1]), ['p1']);
});

for (const code of ['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION']) {
  test(`${code} marks login_required and saves no cursor`, async () => {
    const repo = mkRepo();
    const plaid = mkPlaid([plaidErr(code)]);
    const out = await syncItem({ plaid, repo, itemId: 'i1', now });
    assert.equal(out.status, 'login_required');
    assert.deepEqual(repo.calls.find((c) => c[0] === 'setItemStatus'), ['setItemStatus', 'i1', 'login_required', code]);
    assert.equal(names(repo).includes('saveCursor'), false);
  });
}

test('other errors propagate', async () => {
  const repo = mkRepo();
  await assert.rejects(syncItem({ plaid: mkPlaid([plaidErr('INTERNAL_SERVER_ERROR')]), repo, itemId: 'i1', now }));
  assert.equal(names(repo).includes('saveCursor'), false);
});

test('accounts upserted with balanceAsOf=now; existing role and hidden kept', async () => {
  const repo = mkRepo({ getAccounts: async () => [{ id: 'a1', role: 'savings', hidden: true }] });
  await syncItem({ plaid: mkPlaid([page()]), repo, itemId: 'i1', now });
  const a = repo.calls.find((c) => c[0] === 'upsertAccounts')[1][0];
  assert.equal(a.balanceAsOf, new Date(NOW).toISOString());
  assert.equal(a.role, 'savings');
  assert.equal(a.hidden, true);
  assert.equal(a.currentBalance, 10);
});

test('new account gets inferred role', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page()]), repo, itemId: 'i1', now });
  const a = repo.calls.find((c) => c[0] === 'upsertAccounts')[1][0];
  assert.equal(typeof a.role, 'string');
  assert.equal(a.hidden, false);
});

test('recurring snapshot stored; errors are non-fatal and keep previous snapshot', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page()]), repo, itemId: 'i1', now });
  const s = repo.state['recurring:i1'];
  assert.deepEqual(s.inflow_streams, [{ a: 1 }]);
  assert.deepEqual(s.outflow_streams, [{ b: 2 }]);
  assert.equal(s.updated_at, new Date(NOW).toISOString());

  const repo2 = mkRepo();
  const plaid = mkPlaid([page()]);
  plaid.transactions.getRecurring = async () => { throw plaidErr('PRODUCT_NOT_READY'); };
  const out = await syncItem({ plaid, repo: repo2, itemId: 'i1', now });
  assert.equal(out.status, 'ok');
  assert.equal(repo2.state['recurring:i1'], undefined);
});

// ---- source + endpoints
test('syncAll sets last_sync_at even when an item needs login; one item failing does not stop others', async () => {
  const repo = mkRepo({ getItems: async () => [{ itemId: 'i1' }, { itemId: 'i2' }, { itemId: 'i3' }] });
  let n = 0;
  const plaid = mkPlaid([], {});
  plaid.transactions.sync = async () => { n++; if (n === 1) throw plaidErr('ITEM_LOGIN_REQUIRED'); if (n === 2) throw plaidErr('INTERNAL_SERVER_ERROR'); return page(); };
  const src = makePlaidSource({ plaid, repo });
  const res = await src.syncAll({ now });
  assert.deepEqual(res.map((r) => r.status), ['login_required', 'error', 'ok']);
  assert.equal(repo.state['last_sync_at:plaid'], new Date(NOW).toISOString());
});

test('syncAll: a failing item gets status error with its Plaid code; a later success sets ok', async () => {
  const repo = mkRepo({ getItems: async () => [{ itemId: 'i1' }, { itemId: 'i2' }] });
  const plaid = mkPlaid([], {});
  let n = 0;
  plaid.transactions.sync = async () => { n++; if (n === 1) throw plaidErr('INSTITUTION_DOWN'); if (n === 2) throw new Error('db exploded with secret detail'); return page(); };
  const res = await makePlaidSource({ plaid, repo }).syncAll({ now });
  assert.deepEqual(res, [
    { itemId: 'i1', status: 'error', errorCode: 'INSTITUTION_DOWN' },
    { itemId: 'i2', status: 'error', errorCode: null },
  ]);
  const st = repo.calls.filter((c) => c[0] === 'setItemStatus').map((c) => c.slice(1));
  assert.deepEqual(st, [['i1', 'error', 'INSTITUTION_DOWN'], ['i2', 'error', null]]);
  // A later good run for i1 puts it back to ok.
  const repo2 = mkRepo();
  await makePlaidSource({ plaid: mkPlaid([page()]), repo: repo2 }).syncAll({ now });
  assert.deepEqual(repo2.calls.filter((c) => c[0] === 'setItemStatus').map((c) => c.slice(1)), [['i1', 'ok', null]]);
});

test('syncAll: last_sync_at does not advance when every item fails; does with zero items', async () => {
  const repo = mkRepo({ getItems: async () => [{ itemId: 'i1' }, { itemId: 'i2' }] });
  const plaid = mkPlaid([], {});
  let n = 0;
  plaid.transactions.sync = async () => { n++; throw plaidErr(n === 1 ? 'ITEM_LOGIN_REQUIRED' : 'INTERNAL_SERVER_ERROR'); };
  const res = await makePlaidSource({ plaid, repo }).syncAll({ now });
  assert.deepEqual(res.map((r) => [r.status, r.errorCode]), [['login_required', 'ITEM_LOGIN_REQUIRED'], ['error', 'INTERNAL_SERVER_ERROR']]);
  assert.equal(repo.state['last_sync_at:plaid'], undefined);

  const empty = mkRepo({ getItems: async () => [] });
  await makePlaidSource({ plaid, repo: empty }).syncAll({ now });
  assert.equal(empty.state['last_sync_at:plaid'], new Date(NOW).toISOString());
});

test('syncAll: a failing status write does not stop the run', async () => {
  const repo = mkRepo({ getItems: async () => [{ itemId: 'i1' }], setItemStatus: async () => { throw new Error('db down'); } });
  const plaid = mkPlaid([plaidErr('INSTITUTION_DOWN')]);
  const res = await makePlaidSource({ plaid, repo }).syncAll({ now });
  assert.deepEqual(res, [{ itemId: 'i1', status: 'error', errorCode: 'INSTITUTION_DOWN' }]);
});

test('disconnect removes at Plaid then cascades', async () => {
  const removed = [];
  const repo = mkRepo({ deleteItemCascade: async (id) => { removed.push(['cascade', id]); } });
  const plaid = mkPlaid([], { item: { remove: async (r) => { removed.push(['remove', r.access_token]); } } });
  await makePlaidSource({ plaid, repo }).disconnect('i1');
  assert.deepEqual(removed, [['remove', 'access-x'], ['cascade', 'i1']]);
});

function mkRes() {
  const r = { statusCode: 0, headers: {}, body: '' };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b = '') => { r.body = b; };
  return r;
}
const sessionCookie = () => `${COOKIE_NAME}=${signSession(Date.now())}`;
const post = (extra = {}) => ({ method: 'POST', headers: { host: 'x.test', origin: 'https://x.test', 'content-type': 'application/json', cookie: sessionCookie(), ...extra }, body: {} });

test('concurrent POST /api/sync -> 200 and 409; unlock in finally', async () => {
  let held = false; const unlocked = [];
  const repo = mkRepo({ tryLock: async () => { if (held) return null; held = true; return 'tok1'; }, unlock: async (k, t) => { unlocked.push([k, t]); held = false; } });
  let release; const gate = new Promise((r) => { release = r; });
  const src = { id: 'plaid', domain: 'finance', syncAll: async () => { await gate; return [{ itemId: 'i1', status: 'ok' }]; }, disconnect: async () => {} };
  const h = makeSync({ repo, sources: [src], now });
  const r1 = mkRes(), r2 = mkRes();
  const p1 = h(post(), r1);
  await new Promise((r) => setImmediate(r));
  await h(post(), r2);
  release();
  await p1;
  assert.deepEqual([r1.statusCode, r2.statusCode].sort(), [200, 409]);
  assert.deepEqual(JSON.parse(r2.body), { error: 'sync running' });
  assert.deepEqual(unlocked, [['sync:plaid', 'tok1']]);
  assert.deepEqual(JSON.parse(r1.body), { ok: true, synced: 1, failed: 0, results: { plaid: [{ itemId: 'i1', status: 'ok' }] } });
});

test('POST /api/sync reports per-item failures by code only', async () => {
  const repo = mkRepo({ tryLock: async () => 'tok', unlock: async () => {} });
  const src = { id: 'plaid', syncAll: async () => [
    { itemId: 'i1', status: 'ok', added: 2, modified: 0, removed: 0 },
    { itemId: 'i2', status: 'error', errorCode: 'INSTITUTION_DOWN' },
    { itemId: 'i3', status: 'login_required', errorCode: 'ITEM_LOGIN_REQUIRED' },
  ] };
  const res = mkRes();
  await makeSync({ repo, sources: [src], now })(post(), res);
  assert.equal(res.statusCode, 200);
  const b = JSON.parse(res.body);
  assert.equal(b.ok, false);
  assert.equal(b.synced, 1);
  assert.equal(b.failed, 2);
  assert.deepEqual(b.results.plaid.map((r) => [r.itemId, r.status, r.errorCode ?? null]),
    [['i1', 'ok', null], ['i2', 'error', 'INSTITUTION_DOWN'], ['i3', 'login_required', 'ITEM_LOGIN_REQUIRED']]);
});

test('lock ttl 120000 and unlock even when syncAll throws', async () => {
  const seen = []; const unlocked = [];
  const repo = mkRepo({ tryLock: async (k, ttl) => { seen.push([k, ttl]); return 'tokX'; }, unlock: async (k, t) => { unlocked.push([k, t]); } });
  const src = { id: 'plaid', syncAll: async () => { throw new Error('boom'); } };
  const res = mkRes();
  await makeSync({ repo, sources: [src], now })(post(), res);
  assert.deepEqual(seen, [['sync:plaid', 120000]]);
  assert.deepEqual(unlocked, [['sync:plaid', 'tokX']]);
  assert.equal(res.statusCode, 500);
});

test('POST /api/sync requires session and same-origin', async () => {
  const h = makeSync({ repo: mkRepo(), sources: [], now });
  const a = mkRes(); await h({ method: 'POST', headers: {}, body: {} }, a); assert.equal(a.statusCode, 401);
  const b = mkRes(); await h(post({ origin: 'https://evil.test' }), b); assert.equal(b.statusCode, 403);
});

test('GET /api/sync: oldest lastSyncAt, stale, running', async () => {
  const mk = (iso, running = false) => mkRepo({ isLocked: async (k) => k === 'sync:a' && running, getState: async (k) => (k === 'last_sync_at:a' ? iso : k === 'last_sync_at:b' ? '2026-12-20T11:00:00.000Z' : null) });
  const get = async (repo, srcs) => { const res = mkRes(); await makeSync({ repo, sources: srcs, now })({ method: 'GET', headers: { cookie: sessionCookie() } }, res); return JSON.parse(res.body); };
  const s = [{ id: 'a' }, { id: 'b' }];
  let b = await get(mk('2026-12-20T10:00:00.000Z', true), s);
  assert.equal(b.lastSyncAt, '2026-12-20T10:00:00.000Z');
  assert.equal(b.stale, false);
  assert.deepEqual(b.sources[0], { id: 'a', lastSyncAt: '2026-12-20T10:00:00.000Z', running: true });
  b = await get(mk('2026-12-20T06:00:00.000Z'), s);
  assert.equal(b.stale, true);
  b = await get(mk(null), s);
  assert.equal(b.lastSyncAt, null);
  assert.equal(b.stale, true);
});

test('cron: bearer required (fail closed), runs all sources despite one failing', async () => {
  const repo = mkRepo({ tryLock: async () => 'tok', unlock: async () => {} });
  const ran = [];
  const sources = [
    { id: 'a', syncAll: async () => { ran.push('a'); throw new Error('x'); } },
    { id: 'b', syncAll: async () => { ran.push('b'); return [{ status: 'ok' }]; } },
  ];
  const h = makeCron({ repo, sources, now });
  let res = mkRes(); await h({ method: 'GET', headers: {} }, res); assert.equal(res.statusCode, 401);
  res = mkRes(); await h({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, res); assert.equal(res.statusCode, 401);
  assert.deepEqual(ran, []);
  res = mkRes(); await h({ method: 'GET', headers: { authorization: 'Bearer cron-secret-xyz' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ran, ['a', 'b']);
  const saved = process.env.CRON_SECRET; delete process.env.CRON_SECRET;
  res = mkRes(); await h({ method: 'GET', headers: { authorization: 'Bearer ' } }, res); assert.equal(res.statusCode, 401);
  process.env.CRON_SECRET = saved;
});

test('cron: 500 when every item failed, 200 with counts when some synced; no messages in the body', async () => {
  const repo = mkRepo({ tryLock: async () => 'tok', unlock: async () => {} });
  const auth = { method: 'GET', headers: { authorization: 'Bearer cron-secret-xyz' } };
  const allBad = [{ id: 'plaid', syncAll: async () => [{ itemId: 'i1', status: 'error', errorCode: 'INSTITUTION_DOWN' }, { itemId: 'i2', status: 'login_required', errorCode: 'ITEM_LOGIN_REQUIRED' }] }];
  let res = mkRes(); await makeCron({ repo, sources: allBad, now })(auth, res);
  assert.equal(res.statusCode, 500);
  let b = JSON.parse(res.body);
  assert.equal(b.ok, false);
  assert.equal(b.synced, 0);
  assert.equal(b.failed, 2);
  assert.deepEqual(b.results.plaid.map((r) => r.errorCode), ['INSTITUTION_DOWN', 'ITEM_LOGIN_REQUIRED']);

  const mixed = [{ id: 'plaid', syncAll: async () => [{ itemId: 'i1', status: 'ok' }, { itemId: 'i2', status: 'error', errorCode: null }] }];
  res = mkRes(); await makeCron({ repo, sources: mixed, now })(auth, res);
  assert.equal(res.statusCode, 200);
  b = JSON.parse(res.body);
  assert.deepEqual([b.ok, b.synced, b.failed], [false, 1, 1]);

  const thrown = [{ id: 'plaid', syncAll: async () => { throw new Error('secret-ish message'); } }];
  res = mkRes(); await makeCron({ repo, sources: thrown, now })(auth, res);
  assert.equal(res.statusCode, 500);
  assert.ok(!res.body.includes('secret-ish'));
  assert.equal(JSON.parse(res.body).sources.plaid, 'error');

  const none = [{ id: 'plaid', syncAll: async () => [] }];
  res = mkRes(); await makeCron({ repo, sources: none, now })(auth, res);
  assert.equal(res.statusCode, 200);
});

test('count 500 is requested', async () => {
  const plaid = mkPlaid([page()]);
  await syncItem({ plaid, repo: mkRepo(), itemId: 'i1', now });
  assert.equal(plaid.reqs[0].count, 500);
});

test('added then removed in one run: deleted, not upserted', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page({ added: [ptx('p1', 5, { pending: true })], removed: [{ transaction_id: 'p1' }] })]), repo, itemId: 'i1', now });
  assert.equal(repo.calls.filter((c) => c[0] === 'upsertTransactions').flatMap((c) => c[1]).length, 0);
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'deleteTransactions').flatMap((c) => c[1]), ['p1']);
});

test('pending and its posted row in the same added list: only posted stored, pending deleted', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page({ added: [ptx('p1', 60, { pending: true }), ptx('p2', 72, { pending_transaction_id: 'p1' })] })]), repo, itemId: 'i1', now });
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'upsertTransactions').flatMap((c) => c[1]).map((t) => t.id), ['p2']);
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'deleteTransactions').flatMap((c) => c[1]), ['p1']);
});

test('same id in added and modified: one upsert row, the modified copy', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page({ added: [ptx('t1', 5)], modified: [ptx('t1', 9)] })]), repo, itemId: 'i1', now });
  const ups = repo.calls.filter((c) => c[0] === 'upsertTransactions').flatMap((c) => c[1]);
  assert.equal(ups.length, 1);
  assert.equal(ups[0].amount, -9);
});

test('references moved only for pending ids that have references', async () => {
  const repo = mkRepo();
  await syncItem({ plaid: mkPlaid([page({ added: [ptx('q2', 1, { pending_transaction_id: 'q1' }), ptx('p2', 2, { pending_transaction_id: 'p1' })] })]), repo, itemId: 'i1', now });
  assert.deepEqual(repo.calls.filter((c) => c[0] === 'moveTxReferences').map((c) => c.slice(1)), [['p1', 'p2']]);
  assert.deepEqual(repo.calls.find((c) => c[0] === 'deleteTransactions')[1].sort(), ['p1', 'q1']);
});

test('vercel.json pins maxDuration 60 for every api function (cron included); lock TTL >= maxDuration', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { matchesGlob, join } = await import('node:path');
  const { LOCK_TTL_MS } = await import('../lib/sources/run.js');
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(v.functions, { 'api/**/*.js': { maxDuration: 60 } });
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
  walk('api');
  assert.ok(files.includes(join('api', 'cron', 'sync.js')) && files.includes(join('api', 'sync.js')));
  for (const f of files) assert.ok(matchesGlob(f, 'api/**/*.js'), f);
  // A lock must never expire while the function that holds it can still be running.
  assert.equal(LOCK_TTL_MS, 120000);
  assert.ok(LOCK_TTL_MS >= v.functions['api/**/*.js'].maxDuration * 1000);
});
