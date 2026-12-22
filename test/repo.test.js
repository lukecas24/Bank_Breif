import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from '../lib/finance/repo.js';

// Tiny chainable fake of the supabase-js query builder. Records every call and
// resolves with whatever `respond(call)` returns ({data, error, count}).
function fakeClient(respond = () => ({ data: [], error: null })) {
  const calls = [];
  const client = {
    calls,
    from(table) {
      const call = { table, op: 'select', cols: null, payload: null, filters: [], opts: null };
      calls.push(call);
      const b = {
        select(cols, opts) { if (call.op === 'select') call.cols = cols; call.opts = opts; return b; },
        insert(p) { call.op = 'insert'; call.payload = p; return b; },
        upsert(p, opts) { call.op = 'upsert'; call.payload = p; call.opts = opts; return b; },
        update(p) { call.op = 'update'; call.payload = p; return b; },
        delete() { call.op = 'delete'; return b; },
        eq(c, v) { call.filters.push(['eq', c, v]); return b; },
        in(c, v) { call.filters.push(['in', c, v]); return b; },
        is(c, v) { call.filters.push(['is', c, v]); return b; },
        gte(c, v) { call.filters.push(['gte', c, v]); return b; },
        order() { return b; },
        limit() { return b; },
        range(a, z) { call.range = [a, z]; return b; },
        maybeSingle() { call.single = true; return b; },
        single() { call.single = true; return b; },
        then(res, rej) { return Promise.resolve(respond(call)).then(res, rej); },
      };
      return b;
    },
    rpc(fn, args) {
      const call = { table: null, op: 'rpc', fn, args, filters: [] };
      calls.push(call);
      return Promise.resolve(respond(call));
    },
  };
  return client;
}

const txRow = {
  id: 't1', account_id: 'a1', source: 'plaid', date: '2026-03-01', authorized_date: null,
  name: 'STARBUCKS', merchant_name: 'Starbucks', original_description: 'STARBUCKS #1',
  amount: -4.33, pfc_primary: 'FOOD_AND_DRINK', pfc_detailed: 'FOOD_AND_DRINK_COFFEE',
  pending: false, pending_transaction_id: null, counterparty_name: null, hint_category: 'food',
};

test('transaction round-trip maps camelCase <-> snake_case', async () => {
  const c = fakeClient((call) => (call.op === 'select' ? { data: [txRow], error: null } : { data: null, error: null }));
  const repo = makeRepo(c);
  await repo.upsertTransactions([{
    id: 't1', accountId: 'a1', source: 'plaid', date: '2026-03-01', authorizedDate: null,
    name: 'STARBUCKS', merchantName: 'Starbucks', originalDescription: 'STARBUCKS #1', amount: -4.33,
    pfcPrimary: 'FOOD_AND_DRINK', pfcDetailed: 'FOOD_AND_DRINK_COFFEE', pending: false,
    pendingTransactionId: null, counterpartyName: null, hintCategory: 'food',
  }]);
  const up = c.calls.find((x) => x.op === 'upsert');
  assert.equal(up.table, 'fin_transactions');
  assert.equal(up.payload[0].account_id, 'a1');
  assert.equal(up.payload[0].merchant_name, 'Starbucks');
  assert.equal(up.payload[0].hint_category, 'food');
  assert.equal('accountId' in up.payload[0], false);

  const [tx] = await repo.getTransactions();
  assert.equal(tx.accountId, 'a1');
  assert.equal(tx.merchantName, 'Starbucks');
  assert.equal(tx.originalDescription, 'STARBUCKS #1');
  assert.equal(tx.pfcDetailed, 'FOOD_AND_DRINK_COFFEE');
  assert.equal(tx.pendingTransactionId, null);
  assert.equal(tx.hintCategory, 'food');
  assert.equal(tx.amount, -4.33);
});

test('getItems never selects access_token_enc', async () => {
  const c = fakeClient(() => ({
    data: [{ item_id: 'i1', institution_id: 'ins_1', institution_name: 'Bank', status: 'ok', error_code: null, last_synced_at: null, created_at: 'x', removed_at: null }],
    error: null,
  }));
  const items = await makeRepo(c).getItems();
  const sel = c.calls.find((x) => x.table === 'fin_plaid_items');
  assert.ok(sel.cols && sel.cols !== '*');
  assert.ok(!/access_token_enc/.test(sel.cols));
  assert.equal(items[0].itemId, 'i1');
  assert.equal(items[0].institutionName, 'Bank');
  assert.equal('accessTokenEnc' in items[0], false);
});

test('getItemSecret returns accessTokenEnc and cursor', async () => {
  const c = fakeClient(() => ({ data: { access_token_enc: 'v1:abc', cursor: 'cur' }, error: null }));
  assert.deepEqual(await makeRepo(c).getItemSecret('i1'), { accessTokenEnc: 'v1:abc', cursor: 'cur' });
});

test('deleteItemCascade clears reimbursements on both columns, children first', async () => {
  const c = fakeClient((call) => {
    if (call.table === 'fin_accounts' && call.op === 'select') return { data: [{ id: 'a1' }], error: null };
    if (call.table === 'fin_transactions' && call.op === 'select') return { data: [{ id: 't1' }, { id: 't2' }], error: null };
    if (call.table === 'fin_income_sources' && call.op === 'select') return { data: [{ id: 's1' }], error: null };
    return { data: [], error: null };
  });
  await makeRepo(c).deleteItemCascade('i1');
  const dels = c.calls.filter((x) => x.op === 'delete');
  const reimb = dels.filter((x) => x.table === 'fin_reimbursements');
  const cols = reimb.flatMap((x) => x.filters.map((f) => f[1]));
  assert.ok(cols.includes('venmo_tx_id'));
  assert.ok(cols.includes('charge_tx_id'));
  const order = dels.map((x) => x.table);
  const last = (t) => order.lastIndexOf(t);
  assert.ok(last('fin_reimbursements') < order.indexOf('fin_transactions'));
  assert.ok(last('fin_decisions') < order.indexOf('fin_transactions'));
  assert.ok(order.indexOf('fin_transactions') < order.indexOf('fin_accounts'));
  assert.ok(order.indexOf('fin_accounts') < order.indexOf('fin_plaid_items'));
  assert.ok(dels.some((x) => x.table === 'fin_income_sources'));
  assert.ok(dels.some((x) => x.table === 'app_state'));
});

test('moveTxReferences updates decisions and both reimbursement columns', async () => {
  const c = fakeClient();
  await makeRepo(c).moveTxReferences('old', 'new');
  const ups = c.calls.filter((x) => x.op === 'update');
  assert.ok(ups.some((x) => x.table === 'fin_decisions' && x.payload.tx_id === 'new'));
  assert.ok(ups.some((x) => x.table === 'fin_reimbursements' && x.payload.venmo_tx_id === 'new'));
  assert.ok(ups.some((x) => x.table === 'fin_reimbursements' && x.payload.charge_tx_id === 'new'));
});

test('getDecisions returns a Map keyed by txId', async () => {
  const c = fakeClient(() => ({ data: [{ tx_id: 't1', sort_state: 'income', user_category: null, income_source_id: 's1', excluded: false }], error: null }));
  const m = await makeRepo(c).getDecisions();
  assert.ok(m instanceof Map);
  assert.deepEqual(m.get('t1'), { txId: 't1', sortState: 'income', userCategory: null, incomeSourceId: 's1', excluded: false });
});

test('tryLock returns a token when taken, null otherwise', async () => {
  const c = fakeClient(() => ({ data: true, error: null }));
  const tok = await makeRepo(c).tryLock('sync', 120000);
  assert.equal(typeof tok, 'string');
  const r = c.calls[0];
  assert.equal(r.fn, 'app_try_lock');
  assert.deepEqual(r.args, { p_key: 'sync', p_ttl_ms: 120000, p_token: tok });
  assert.equal(await makeRepo(fakeClient(() => ({ data: false, error: null }))).tryLock('sync', 1), null);
});

test('unlock is owner-scoped via rpc', async () => {
  const c = fakeClient(() => ({ data: true, error: null }));
  await makeRepo(c).unlock('sync', 'tok');
  assert.equal(c.calls[0].fn, 'app_unlock');
  assert.deepEqual(c.calls[0].args, { p_key: 'sync', p_token: 'tok' });
});

test('isLocked honours expires_at', async () => {
  const mk = (exp) => makeRepo(fakeClient(() => ({ data: exp === undefined ? null : { expires_at: exp }, error: null })));
  assert.equal(await mk(new Date(Date.now() + 60000).toISOString()).isLocked('k'), true);
  assert.equal(await mk(new Date(Date.now() - 60000).toISOString()).isLocked('k'), false);
  assert.equal(await mk(undefined).isLocked('k'), false);
});

test('referencedTxIds queries decisions and both reimbursement columns', async () => {
  const c = fakeClient((call) => {
    if (call.table === 'fin_decisions') return { data: [{ tx_id: 'p1' }], error: null };
    if (call.filters[0][1] === 'venmo_tx_id') return { data: [{ venmo_tx_id: 'p2' }], error: null };
    return { data: [], error: null };
  });
  const got = await makeRepo(c).referencedTxIds(['p1', 'p2', 'p3']);
  assert.deepEqual([...got].sort(), ['p1', 'p2']);
  assert.equal(c.calls.length, 3);
});

test('errors throw without leaking row data', async () => {
  const c = fakeClient(() => ({ data: null, error: { message: 'boom' } }));
  await assert.rejects(() => makeRepo(c).getAccounts(), /boom/);
});

test('recordLogin returns the new row id; markLoginOk flips it', async () => {
  const c = fakeClient((call) => (call.op === 'insert' ? { data: { id: 42 }, error: null } : { data: null, error: null }));
  const r = makeRepo(c);
  assert.equal(await r.recordLogin(false), 42);
  assert.deepEqual(c.calls[0].payload, { ok: false });
  await r.markLoginOk(42);
  const up = c.calls[1];
  assert.equal(up.table, 'app_login_attempts');
  assert.equal(up.op, 'update');
  assert.deepEqual(up.payload, { ok: true });
  assert.deepEqual(up.filters, [['eq', 'id', 42]]);
});

test('recentFailures returns the count', async () => {
  const c = fakeClient(() => ({ data: null, count: 3, error: null }));
  assert.equal(await makeRepo(c).recentFailures('2026-01-01T00:00:00Z'), 3);
});

test('selects page past the 1000-row PostgREST cap', async () => {
  const total = 2500;
  const all = Array.from({ length: total }, (_, i) => ({ ...txRow, id: 't' + i }));
  const c = fakeClient((call) => {
    if (call.op !== 'select' || !call.range) return { data: [], error: null };
    return { data: all.slice(call.range[0], call.range[1] + 1), error: null };
  });
  const repo = makeRepo(c);
  const txs = await repo.getTransactions();
  assert.equal(txs.length, total);
  assert.equal(txs[2499].id, 't2499');
  assert.equal(c.calls.filter((x) => x.table === 'fin_transactions').length, 3);
});

test('deleteItemCascade sees all transaction ids beyond 1000 and chunks in() lists', async () => {
  const ids = Array.from({ length: 1500 }, (_, i) => ({ id: 't' + i }));
  const c = fakeClient((call) => {
    if (call.table === 'fin_accounts' && call.op === 'select') return { data: [{ id: 'a1' }], error: null };
    if (call.table === 'fin_transactions' && call.op === 'select') return { data: ids.slice(call.range[0], call.range[1] + 1), error: null };
    return { data: [], error: null };
  });
  await makeRepo(c).deleteItemCascade('i1');
  const dec = c.calls.filter((x) => x.table === 'fin_decisions' && x.op === 'delete');
  const deleted = dec.flatMap((x) => x.filters[0][2]);
  assert.equal(deleted.length, 1500);
  assert.ok(dec.every((x) => x.filters[0][2].length <= 100));
});

test('every makeRepo function is also a named export of the module', async () => {
  const mod = await import('../lib/finance/repo.js');
  const missing = Object.keys(makeRepo(fakeClient())).filter((k) => typeof mod[k] !== 'function');
  assert.deepEqual(missing, []);
});

test('setExpiringState writes value + expires_at; getUnexpiredState honours expiry', async () => {
  const c = fakeClient(() => ({ data: null, error: null }));
  await makeRepo(c).setExpiringState('link_token:last', { linkToken: 't', itemId: null }, '2026-12-22T16:00:00Z');
  assert.equal(c.calls[0].table, 'app_state');
  assert.equal(c.calls[0].op, 'upsert');
  assert.equal(c.calls[0].payload.key, 'link_token:last');
  assert.deepEqual(c.calls[0].payload.value, { linkToken: 't', itemId: null });
  assert.equal(c.calls[0].payload.expires_at, '2026-12-22T16:00:00.000Z');
  await assert.rejects(() => makeRepo(c).setExpiringState('k', 1, null));
  const mk = (row) => makeRepo(fakeClient(() => ({ data: row, error: null })));
  const now = Date.parse('2026-12-22T12:00:00Z');
  assert.deepEqual(await mk({ value: { a: 1 }, expires_at: '2026-12-22T13:00:00Z' }).getUnexpiredState('k', now), { a: 1 });
  assert.equal(await mk({ value: { a: 1 }, expires_at: '2026-12-22T11:00:00Z' }).getUnexpiredState('k', now), null);
  assert.equal(await mk({ value: { a: 1 }, expires_at: null }).getUnexpiredState('k', now), null);
  assert.equal(await mk(null).getUnexpiredState('k', now), null);
});
