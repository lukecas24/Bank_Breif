import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'test-secret';
const { makeHandler } = await import('../api/data.js');
const { signSession } = await import('../lib/session.js');

const tx = (o) => ({ id: 't', accountId: 'chk', source: 'plaid', date: '2026-12-10', authorizedDate: null, name: 'Cafe', merchantName: null,
  originalDescription: null, amount: -10, pfcPrimary: null, pfcDetailed: null, pending: false, pendingTransactionId: null, counterpartyName: null, hintCategory: null, ...o });
const repo = (over = {}) => ({
  getTransactions: async () => [tx({ id: 'c1', amount: -30 }), tx({ id: 'v1', accountId: 'ven', amount: 10, name: 'pizza', counterpartyName: 'Alex', date: '2026-12-11' }), tx({ id: 'v2', accountId: 'ven', amount: 5, name: 'x', date: '2026-12-11' })],
  getAccounts: async () => [{ id: 'chk', itemId: 'i1', name: 'Chk', role: 'checking' }, { id: 'ven', itemId: 'i1', name: 'Venmo', role: 'venmo' }],
  getDecisions: async () => new Map(),
  getReimbursements: async () => [{ venmoTxId: 'v1', chargeTxId: 'c1' }, { venmoTxId: 'gone', chargeTxId: 'c1' }],
  getIncomeSources: async () => [],
  getItems: async () => [{ itemId: 'i1', institutionName: 'Bank', status: 'ok', lastSyncedAt: 'z', accessTokenEnc: 'v1:SECRET', access_token: 'x', cursor: 'c' }],
  getGoal: async () => null,
  getCsvReview: async () => [{ id: 1, row: {}, candidateTxId: 'deleted', dupOf: 'also-deleted' }],
  getState: async (k) => (k === 'last_sync_at:plaid' ? '2026-12-20T00:00:00Z' : null),
  ...over,
});
const mkRes = () => { const r = { statusCode: 0, body: '' }; r.setHeader = () => {}; r.end = (b = '') => { r.body = b; }; return r; };
const NOW = Date.parse('2026-12-21T12:00:00Z');
const req = (url = '/api/data', over = {}) => ({ method: 'GET', url, headers: { cookie: `bb_session=${signSession(Date.now())}` }, ...over });
const run = async (r, rq, deps = {}) => { const res = mkRes(); await makeHandler({ repo: r, now: () => NOW, ...deps })(rq, res); return res; };

test('data: 401 without a session, 405 for non-GET, 400 for a bad month', async () => {
  assert.equal((await run(repo(), { method: 'GET', url: '/api/data', headers: {} })).statusCode, 401);
  assert.equal((await run(repo(), req('/api/data', { method: 'POST' }))).statusCode, 405);
  assert.equal((await run(repo(), req('/api/data?month=2026-13'))).statusCode, 400);
});

test('data: no secrets, explicit picks, links, suggestions, dangling csv refs', async () => {
  const res = await run(repo(), req('/api/data?month=2026-12'));
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.includes('v1:') && !res.body.includes('accessToken') && !res.body.includes('access_token') && !res.body.includes('SECRET'));
  const b = JSON.parse(res.body);
  assert.deepEqual(Object.keys(b.items[0]).sort(), ['id', 'institutionName', 'lastSyncAt', 'status']);
  assert.equal(b.rows.find((x) => x.id === 'v1').linkedTo, 'c1');
  assert.deepEqual(b.rows.find((x) => x.id === 'c1').reimbursedBy, [{ venmoTxId: 'v1', amount: 10 }]);
  assert.equal(b.rows.find((x) => x.id === 'v1').memo, 'pizza');
  assert.ok(!('accountRole' in b.rows[0]));
  assert.equal(b.toSort.length, 1);
  assert.equal(b.toSort[0].id, 'v2');
  assert.ok(Array.isArray(b.toSort[0].suggestions));
  assert.equal(b.csvReview[0].candidateTxId, 'deleted');
  assert.deepEqual(b.categories, ['food', 'shopping', 'groceries', 'transport', 'entertainment', 'subscriptions', 'travel', 'other', 'fees']);
  assert.equal(b.lastSyncAt, '2026-12-20T00:00:00Z');
});

test('data: rows carry Luke\'s decisions as explicit picks (R22)', async () => {
  const decisions = new Map([['c1', { txId: 'c1', excluded: true, userCategory: 'travel', sortState: null, secret: 'x' }], ['v2', { txId: 'v2', sortState: 'ignored' }]]);
  const b = JSON.parse((await run(repo({ getDecisions: async () => decisions }), req('/api/data?month=2026-12'))).body);
  const c1 = b.rows.find((x) => x.id === 'c1');
  assert.deepEqual(Object.keys(c1).sort(), ['accountId', 'amount', 'category', 'counterpartyName', 'date', 'excluded', 'id', 'incomeSourceName', 'kind',
    'linkedTo', 'memo', 'merchantName', 'name', 'net', 'pairId', 'pending', 'reason', 'reimbursedBy', 'sortState', 'userCategory']);
  assert.equal(c1.excluded, true);
  assert.equal(c1.userCategory, 'travel');
  assert.equal(c1.sortState, null);
  assert.equal(b.rows.find((x) => x.id === 'v2').sortState, 'ignored');
  assert.deepEqual([b.rows.find((x) => x.id === 'v1').excluded, b.rows.find((x) => x.id === 'v1').userCategory], [false, null]);
});

test('data: defaults to the current LA month; empty data is fine', async () => {
  const empty = repo({ getTransactions: async () => [], getAccounts: async () => [], getReimbursements: async () => [], getItems: async () => [], getCsvReview: async () => [] });
  const b = JSON.parse((await run(empty, req('/api/data'), { now: () => Date.parse('2026-12-01T03:00:00Z') })).body);
  assert.equal(b.dashboard.spending.monthly.at(-1).month, '2026-11'); // 03:00Z is still Nov 30 in LA
  assert.equal(b.dashboard.goal, null);
});

test('data: fee rows count as spending', async () => {
  const r = repo({
    getTransactions: async () => [tx({ id: 'o', accountId: 'chk', amount: -100, name: 'Venmo transfer to bank', pfcPrimary: 'TRANSFER_OUT' }), tx({ id: 'i', accountId: 'ven', amount: 99, name: 'Standard transfer' })],
    getReimbursements: async () => [],
  });
  const b = JSON.parse((await run(r, req('/api/data?month=2026-12'))).body);
  const fee = b.rows.find((x) => x.id.startsWith('fee:'));
  assert.ok(fee);
  assert.equal(b.dashboard.spending.byCategory.find((c) => c.category === 'fees').fig.total, 1);
});
