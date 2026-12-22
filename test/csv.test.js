import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'test-secret';
const { makeHandler } = await import('../api/csv.js');
const { signSession } = await import('../lib/session.js');

const ex = (o) => ({ id: 'p1', accountId: 'chk', source: 'plaid', date: '2026-12-07', authorizedDate: null, name: 'McDonalds', merchantName: 'McDonalds',
  amount: -12, pfcPrimary: null, pfcDetailed: null, pending: false, ...o });
const mkRepo = (over = {}) => {
  const log = { accounts: [], txs: [], review: [] };
  return Object.assign({
    log,
    getAccounts: async () => [{ id: 'chk', name: 'Chk', role: 'checking' }],
    getTransactionsByAccount: async (id) => (id === 'chk' ? [ex()] : []),
    getCsvReview: async () => [],
    upsertAccounts: async (a) => { log.accounts.push(...a); },
    upsertTransactions: async (t) => { log.txs.push(...t); },
    addCsvReview: async (row, cand) => { log.review.push({ row, cand }); },
  }, over);
};
const mkRes = () => { const r = { statusCode: 0, body: '' }; r.setHeader = () => {}; r.end = (b = '') => { r.body = b; }; return r; };
const r1 = (o) => ({ date: '2026-12-07', description: "MCDONALD'S F1234", merchant: "MCDONALD'S F1234", amount: -12, kind: 'spending', category: 'food & drink', dedupeKey: 'k1#0', ...o });
const mkReq = (body, over = {}) => ({ method: 'POST', url: '/api/csv', body,
  headers: { cookie: `bb_session=${signSession(Date.now())}`, host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' }, ...over });
const run = async (repo, rq) => { const res = mkRes(); await makeHandler({ repo })(rq, res); return res; };

test('csv: 401 without a session, 405 on GET, 403 on bad origin', async () => {
  assert.equal((await run(mkRepo(), mkReq({}, { headers: {} }))).statusCode, 401);
  assert.equal((await run(mkRepo(), mkReq({}, { method: 'GET' }))).statusCode, 405);
  const bad = mkReq({ accountId: 'chk', rows: [] });
  bad.headers.origin = 'https://evil.test';
  assert.equal((await run(mkRepo(), bad)).statusCode, 403);
});
test('csv: 400 on bad bodies', async () => {
  const bads = [
    {}, { accountId: 'chk' }, { accountId: 'chk', rows: 'x' },
    { accountId: 'chk', rows: [r1({ date: '12/07/2026' })] },
    { accountId: 'chk', rows: [r1({ date: '2026-02-31' })] },
    { accountId: 'chk', rows: [r1({ amount: '12' })] },
    { accountId: 'chk', rows: [r1({ amount: Infinity })] },
    { accountId: 'chk', rows: [r1({ description: 5 })] },
    { accountId: 'chk', rows: [r1({ merchant: null })] },
    { accountId: 'chk', rows: [r1({ dedupeKey: '' })] },
    { accountId: 'chk', rows: [null] },
    { accountId: 'nope', rows: [r1()] },
    { rows: [r1()] },
    { newAccountName: '  ', rows: [r1()] },
    { newAccountName: 7, rows: [r1()] },
    { accountId: 'chk', rows: Array.from({ length: 10001 }, (_, i) => r1({ dedupeKey: 'k' + i })) },
  ];
  for (const b of bads) assert.equal((await run(mkRepo(), mkReq(b))).statusCode, 400, JSON.stringify(b).slice(0, 80));
});
test('csv: response shape; inserts upserted; review stored with accountId', async () => {
  const repo = mkRepo();
  const rows = [r1(), r1({ dedupeKey: 'k1#1' }), r1({ amount: -99, dedupeKey: 'n#0' }), r1({ date: '2026-12-08', dedupeKey: 'm#0' })];
  const res = await run(repo, mkReq({ accountId: 'chk', rows }));
  assert.equal(res.statusCode, 200);
  const b = JSON.parse(res.body);
  assert.deepEqual(b, { inserted: 1, present: [{ date: '2026-12-07', description: "MCDONALD'S F1234", amount: -12 }], review: 2 });
  assert.equal(repo.log.txs.length, 1);
  assert.equal(repo.log.txs[0].id, 'csv:chk:n#0');
  assert.equal(repo.log.review.length, 2);
  assert.ok(repo.log.review.every((x) => x.row.accountId === 'chk' && x.cand === 'p1'));
  assert.equal(repo.log.accounts.length, 0);
});
test('csv: new CSV-only account is created; review rows carry its id and name', async () => {
  const repo = mkRepo();
  const res = await run(repo, mkReq({ newAccountName: 'Old Visa Card', rows: [r1(), r1({ dedupeKey: 'k1#0' })] }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(repo.log.accounts, [{ id: 'csv:old-visa-card', name: 'Old Visa Card', role: 'credit', itemId: null }]);
  assert.equal(repo.log.txs.length, 1);
  assert.equal(repo.log.txs[0].accountId, 'csv:old-visa-card');
  assert.equal(repo.log.review.length, 1);
  assert.equal(repo.log.review[0].row.accountId, 'csv:old-visa-card');
  assert.equal(repo.log.review[0].row.newAccountName, 'Old Visa Card');
});
test('csv: re-upload does not duplicate an already-queued review row', async () => {
  const repo = mkRepo({ getCsvReview: async () => [{ id: 1, row: { accountId: 'chk', dedupeKey: 'm#0' }, candidateTxId: 'p1' }] });
  const res = await run(repo, mkReq({ accountId: 'chk', rows: [r1({ date: '2026-12-08', dedupeKey: 'm#0' })] }));
  assert.equal(JSON.parse(res.body).review, 1);
  assert.equal(repo.log.review.length, 0);
});
test('csv: db failure gives a generic 500', async () => {
  const repo = mkRepo({ upsertTransactions: async () => { throw new Error('db: secret detail'); } });
  const res = await run(repo, mkReq({ accountId: 'chk', rows: [r1({ amount: -99 })] }));
  assert.equal(res.statusCode, 500);
  assert.ok(!res.body.includes('secret'));
});
test('csv: three identical rows against one existing tx: 1 present, 2 review stored, response says 2', async () => {
  const repo = mkRepo();
  const res = await run(repo, mkReq({ accountId: 'chk', rows: [r1(), r1(), r1()] }));
  const b = JSON.parse(res.body);
  assert.equal(b.present.length, 1);
  assert.equal(b.inserted, 0);
  assert.equal(b.review, 2);
  assert.equal(repo.log.review.length, 2);
  assert.equal(b.inserted + b.present.length + b.review, 3);
});
test('csv: review count = newly stored + already queued before this request', async () => {
  const repo = mkRepo({ getCsvReview: async () => [{ id: 1, row: { accountId: 'chk', dedupeKey: 'k1#0' }, candidateTxId: 'p1' }] });
  const res = await run(repo, mkReq({ accountId: 'chk', rows: [r1(), r1(), r1()] }));
  const b = JSON.parse(res.body);
  assert.equal(b.review, 2);
  assert.equal(repo.log.review.length, 1); // one of the two was already queued before
});
test('csv: same rows into a second account do not touch the first account', async () => {
  const repo = mkRepo({ getAccounts: async () => [{ id: 'chk', name: 'Chk' }, { id: 'sav', name: 'Sav' }], getTransactionsByAccount: async () => [] });
  await run(repo, mkReq({ accountId: 'chk', rows: [r1({ amount: -99, dedupeKey: 'n#0' })] }));
  await run(repo, mkReq({ accountId: 'sav', rows: [r1({ amount: -99, dedupeKey: 'n#0' })] }));
  assert.deepEqual(repo.log.txs.map((t) => t.id), ['csv:chk:n#0', 'csv:sav:n#0']);
});
test('csv: a row already resolved as duplicate counts as present and is not re-queued', async () => {
  const repo = mkRepo({ getCsvReview: async () => [{ id: 1, resolved: 'duplicate', row: { accountId: 'chk', dedupeKey: 'm#0' }, candidateTxId: 'p1' }] });
  const res = await run(repo, mkReq({ accountId: 'chk', rows: [r1({ date: '2026-12-08', dedupeKey: 'm#0' })] }));
  const b = JSON.parse(res.body);
  assert.equal(b.review, 0);
  assert.equal(b.present.length, 1);
  assert.equal(b.inserted + b.present.length + b.review, 1);
  assert.equal(repo.log.review.length, 0);
});
