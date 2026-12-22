import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeRepo, mkRes } from './helpers-fake.js';

process.env.SESSION_SECRET = 'test-secret';
const { makeHandler } = await import('../api/decide.js');
const { signSession } = await import('../lib/session.js');

const NOW = Date.parse('2026-12-20T20:00:00Z');
const mkReq = (body, over = {}) => ({ method: 'POST', url: '/api/decide', body,
  headers: { cookie: `bb_session=${signSession(Date.now())}`, host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' }, ...over });
const run = async (repo, body, over) => { const res = mkRes(); await makeHandler({ repo, now: () => NOW })(mkReq(body, over), res); return res; };
const ok = (res) => { assert.equal(res.statusCode, 200, res.body); assert.deepEqual(JSON.parse(res.body), { ok: true }); };

test('decide: 401 no session, 405 GET, 403 missing/bad Origin', async () => {
  assert.equal((await run(fakeRepo(), {}, { headers: {} })).statusCode, 401);
  assert.equal((await run(fakeRepo(), {}, { method: 'GET' })).statusCode, 405);
  const noOrigin = mkReq({ type: 'exclude', txId: 'c1', excluded: true });
  delete noOrigin.headers.origin;
  const res = mkRes();
  await makeHandler({ repo: fakeRepo(), now: () => NOW })(noOrigin, res);
  assert.equal(res.statusCode, 403);
});

test('decide: 400 on bad bodies', async () => {
  const bads = [
    {}, { type: 'nope' }, { type: 'sort', txId: 'v1', action: 'nope' }, { type: 'sort', action: 'income' },
    { type: 'sort', txId: 'v1', action: 'link' }, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 5 },
    { type: 'category', txId: 'c1', category: 'bogus' }, { type: 'category', txId: 'c1' },
    { type: 'exclude', txId: 'c1', excluded: 'yes' },
    { type: 'incomeName', txId: 'v1', name: '', applyToSimilar: false }, { type: 'incomeName', txId: 'v1', name: 'x'.repeat(101) },
    { type: 'incomeName', txId: 'v1', name: 'A', applyToSimilar: 'y' },
    { type: 'incomeSource', id: 5 }, { type: 'incomeSource', id: 'x' },
    { type: 'goal' }, { type: 'goal', goal: { name: 'a', target: 0 } }, { type: 'goal', goal: { name: 'a', target: -1 } },
    { type: 'goal', goal: { name: 'a', target: Infinity } }, { type: 'goal', goal: { name: 'a', target: '5' } },
    { type: 'goal', goal: { name: 5, target: 5 } }, { type: 'goal', goal: { name: 'x'.repeat(101), target: 5 } },
    { type: 'accountRole', accountId: 'chk', role: 'bogus' }, { type: 'accountRole', accountId: 7, role: 'credit' },
    { type: 'csvReview', id: 1, resolution: 'bogus' }, { type: 'csvReview', id: 'x', resolution: 'kept' },
  ];
  for (const b of bads) assert.equal((await run(fakeRepo(), b)).statusCode, 400, JSON.stringify(b));
});

test('decide: unknown ids give 404', async () => {
  for (const b of [
    { type: 'category', txId: 'zzz', category: 'food' }, { type: 'exclude', txId: 'zzz', excluded: true },
    { type: 'sort', txId: 'zzz', action: 'income' }, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'zzz' },
    { type: 'accountRole', accountId: 'zzz', role: 'credit' }, { type: 'incomeSource', id: 'zzz', delete: true },
    { type: 'csvReview', id: 99, resolution: 'kept' },
  ]) assert.equal((await run(fakeRepo(), b)).statusCode, 404, JSON.stringify(b));
});

test('sort link: success sets reimbursement and sortState linked', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c1' }));
  assert.deepEqual(repo.s.reimbs, [{ venmoTxId: 'v1', chargeTxId: 'c1' }]);
  assert.equal(repo.s.decisions.get('v1').sortState, 'linked');
});

test('sort link: over the remaining amount is 422 with reason and remaining, nothing written', async () => {
  const repo = fakeRepo();
  const res = await run(repo, { type: 'sort', txId: 'v2', action: 'link', chargeTxId: 'c1' });
  assert.equal(res.statusCode, 422);
  assert.deepEqual(JSON.parse(res.body), { reason: 'too_much', remaining: 60, error: 'link rejected' });
  assert.equal(repo.s.reimbs.length, 0);
  assert.equal(repo.s.writes.length, 0);
});

test('sort link: relinking the same charge is not rejected; relink to another replaces the row', async () => {
  const repo = fakeRepo();
  repo.s.txs.find((t) => t.id === 'v1').amount = 60; // exactly the whole charge
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c1' }));
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c1' }));
  assert.equal(repo.s.reimbs.length, 1);
  repo.s.txs.find((t) => t.id === 'v1').amount = 5;
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c2' }));
  assert.deepEqual(repo.s.reimbs, [{ venmoTxId: 'v1', chargeTxId: 'c2' }]);
  assert.ok(!repo.s.writes.some((w) => w[0] === 'removeReimbursement'));
});

test('sort link: non-deposit, charge-as-deposit and non-to_sort deposits are 422', async () => {
  const repo = fakeRepo();
  assert.equal((await run(repo, { type: 'sort', txId: 'c2', action: 'link', chargeTxId: 'c1' })).statusCode, 422);
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'ignore' }));
  assert.equal((await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c1' })).statusCode, 422);
  assert.equal(repo.s.reimbs.length, 0);
});

test('sort income / ignore set sortState; undo clears it, removes the reimbursement and the source override', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'sort', txId: 'v2', action: 'income' }));
  assert.equal(repo.s.decisions.get('v2').sortState, 'income');
  ok(await run(repo, { type: 'sort', txId: 'v2', action: 'ignore' }));
  assert.equal(repo.s.decisions.get('v2').sortState, 'ignored');
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'link', chargeTxId: 'c1' }));
  repo.s.decisions.get('v1').incomeSourceId = 'srcX';
  ok(await run(repo, { type: 'sort', txId: 'v1', action: 'undo' }));
  assert.equal(repo.s.decisions.get('v1').sortState, null);
  assert.equal(repo.s.decisions.get('v1').incomeSourceId, null);
  assert.equal(repo.s.reimbs.length, 0);
});

test('category: canonical accepted, unknown 400; exclude sets flag', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'category', txId: 'c1', category: 'groceries' }));
  assert.equal(repo.s.decisions.get('c1').userCategory, 'groceries');
  assert.equal((await run(repo, { type: 'category', txId: 'c1', category: 'food & drink' })).statusCode, 400);
  ok(await run(repo, { type: 'exclude', txId: 'c1', excluded: true }));
  assert.equal(repo.s.decisions.get('c1').excluded, true);
});

test('incomeName: creates a source and sets this tx override; to_sort deposit is settled as income', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'incomeName', txId: 'v2', name: 'Roommate', applyToSimilar: false }));
  assert.equal(repo.s.sources.length, 1);
  assert.equal(repo.s.sources[0].name, 'Roommate');
  assert.equal(repo.s.decisions.get('v2').incomeSourceId, repo.s.sources[0].id);
  assert.equal(repo.s.decisions.get('v2').sortState, 'income');
});

test('incomeName applyToSimilar: widens the same-payer source band in cents, matching by payerKey', async () => {
  const repo = fakeRepo();
  repo.s.sources = [{ id: 'sA', name: 'Sam', payerKey: 'sam lee', accountId: null, amountMin: 10.1, amountMax: 20.2 }];
  repo.s.txs.push({ id: 'v3', accountId: 'ven', date: '2026-12-08', name: 'x', counterpartyName: 'Sam Lee 4421', amount: 55.55, pending: false });
  ok(await run(repo, { type: 'incomeName', txId: 'v3', name: 'Whatever', applyToSimilar: true }));
  assert.equal(repo.s.sources.length, 1);
  assert.equal(repo.s.sources[0].amountMin, 10.1);
  assert.equal(repo.s.sources[0].amountMax, 55.55);
  assert.equal(repo.s.decisions.get('v3').incomeSourceId, 'sA');
  // lower side
  repo.s.txs.push({ id: 'v4', accountId: 'ven', date: '2026-12-08', name: 'x', counterpartyName: 'sam lee', amount: 3.3, pending: false });
  ok(await run(repo, { type: 'incomeName', txId: 'v4', name: 'W', applyToSimilar: true }));
  assert.equal(repo.s.sources[0].amountMin, 3.3);
});

test('incomeName applyToSimilar with no existing source creates one', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'incomeName', txId: 'v2', name: 'Roommate', applyToSimilar: true }));
  assert.equal(repo.s.sources.length, 1);
});

test('incomeSource: rename and delete', async () => {
  const repo = fakeRepo();
  repo.s.sources = [{ id: 'sA', name: 'Sam', payerKey: 'sam lee', accountId: null, amountMin: 1, amountMax: 2 }];
  ok(await run(repo, { type: 'incomeSource', id: 'sA', name: 'Samuel' }));
  assert.equal(repo.s.sources[0].name, 'Samuel');
  assert.equal(repo.s.sources[0].payerKey, 'sam lee');
  ok(await run(repo, { type: 'incomeSource', id: 'sA', delete: true }));
  assert.equal(repo.s.sources.length, 0);
});

test('goal: startDate is today (Los Angeles) on create, kept on edit; null deletes', async () => {
  const repo = fakeRepo();
  ok(await run(repo, { type: 'goal', goal: { name: 'Trip', target: 1500 } }));
  assert.deepEqual(repo.s.goal, { name: 'Trip', target: 1500, startDate: '2026-12-20' });
  repo.s.goal.startDate = '2026-01-01';
  ok(await run(repo, { type: 'goal', goal: { name: 'Trip 2', target: 2000 } }));
  assert.deepEqual(repo.s.goal, { name: 'Trip 2', target: 2000, startDate: '2026-01-01' });
  ok(await run(repo, { type: 'goal', goal: null }));
  assert.equal(repo.s.goal, null);
});

test('goal: startDate uses LA date, not UTC', async () => {
  const repo = fakeRepo();
  const res = mkRes();
  await makeHandler({ repo, now: () => Date.parse('2026-12-21T03:00:00Z') })(mkReq({ type: 'goal', goal: { name: 'T', target: 1 } }), res);
  assert.equal(repo.s.goal.startDate, '2026-12-20');
});

test('accountRole: enum accepted', async () => {
  const repo = fakeRepo();
  for (const role of ['checking', 'credit', 'venmo', 'other']) {
    ok(await run(repo, { type: 'accountRole', accountId: 'chk', role }));
    assert.equal(repo.s.accounts[0].role, role);
  }
});

test('csvReview: kept upserts the tx and resolves; duplicate only resolves; resolved is 409', async () => {
  const row = { accountId: 'chk', date: '2026-12-09', description: 'Cafe', merchant: 'Cafe', amount: -4.33, dedupeKey: 'k#0' };
  const repo = fakeRepo({ review: [{ id: 1, row, candidateTxId: 'c1' }, { id: 2, row: { ...row, dedupeKey: 'k#1' }, candidateTxId: 'c1' }] });
  ok(await run(repo, { type: 'csvReview', id: 1, resolution: 'kept' }));
  assert.equal(repo.s.review[0].resolved, 'kept');
  const tx = repo.s.txs.find((t) => t.id === 'csv:chk:k#0');
  assert.ok(tx);
  assert.equal(tx.accountId, 'chk');
  assert.equal(tx.amount, -4.33);
  const before = repo.s.txs.length;
  ok(await run(repo, { type: 'csvReview', id: 2, resolution: 'duplicate' }));
  assert.equal(repo.s.review[1].resolved, 'duplicate');
  assert.equal(repo.s.txs.length, before);
  assert.equal((await run(repo, { type: 'csvReview', id: 1, resolution: 'kept' })).statusCode, 409);
});

test('decide: repo failure gives a generic 500', async () => {
  const repo = fakeRepo();
  repo.setDecision = async () => { throw new Error('db: secret detail'); };
  const res = await run(repo, { type: 'exclude', txId: 'c1', excluded: true });
  assert.equal(res.statusCode, 500);
  assert.ok(!res.body.includes('secret'));
});
