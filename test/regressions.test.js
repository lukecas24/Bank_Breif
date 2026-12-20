// Regression checks for CSV parsing, rules and disconnect cascade (task 4b).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import fs from 'node:fs';

const root = pathToFileURL(process.cwd() + '/');
const { makeRepo } = await import(new URL('lib/finance/repo.js', root));
const { createClient } = createRequire(new URL('package.json', root))('@supabase/supabase-js');

const ctx = vm.createContext({ window: {}, console });
for (const name of ['config', 'csv', 'parse', 'classify']) {
  const path = 'js/' + name + '.js';
  vm.runInContext(fs.readFileSync(path, 'utf8'), ctx, { filename: path });
}
const FD = ctx.window.FD;

function parse(csv) {
  const result = FD.parse.parseFile(csv, 'example.csv');
  assert.equal(result.errors.length, 0, result.errors.join(', '));
  return FD.classify.classifyAll(result.transactions);
}

test('both Debit Amount and Credit Amount are imported', () => {
  const tx = parse('Date,Description,Debit Amount,Credit Amount\n2026-04-13,Cafe,10.00,\n2026-04-14,Payroll,,900.00');
  assert.deepEqual(Array.from(tx, (t) => t.amount), [-10, 900]);
});

test('an explicit credit stays positive in a credit-only file', () => {
  const [tx] = parse('Date,Description,Amount\n2026-03-01,Acme,125.00 CR');
  assert.equal(tx.amount, 125);
});

test('an attached DR suffix means debit even in a signed file', () => {
  const [tx] = parse('Date,Description,Amount\n2026-03-01,Acme,125.00DR\n2026-03-02,Cafe,-2');
  assert.equal(tx.amount, -125);
});

test('invalid calendar days are skipped', () => {
  assert.equal(parse('Date,Description,Amount\n2026-02-30,Cafe,-10').length, 0);
});

test('identical purchases from two explicitly different accounts both survive', () => {
  const file = (account) => parse('Date,Description,Amount,Account\n2026-03-01,Cafe,-6.50,' + account);
  const both = FD.parse.merge(file('Checking'), file('Visa'));
  assert.equal(both.transactions.length, 2);
  assert.equal(FD.parse.merge(both.transactions, file('Visa')).added, 0);
});

test('a utility bill on autopay is spending', () => {
  const [tx] = parse('Date,Description,Amount\n2026-03-01,Water utility autopay,-54.00');
  assert.equal(tx.kind, 'spending');
});

test('disconnect releases a surviving Venmo deposit when its charge disappears', async () => {
  const db = {
    fin_accounts: [{ id: 'a', item_id: 'bank' }, { id: 'v', item_id: 'venmo' }],
    fin_transactions: Array.from({ length: 1001 }, (_, i) => ({ id: 't' + i, account_id: 'a', amount: -10, date: '2026-01-01' }))
      .concat([{ id: 'v1', account_id: 'v', amount: 5, date: '2026-01-01' }]),
    fin_decisions: [{ tx_id: 't1000', excluded: true }, { tx_id: 'v1', sort_state: 'linked' }],
    fin_reimbursements: [{ venmo_tx_id: 'v1', charge_tx_id: 't0' }],
    fin_income_sources: [], app_state: [], fin_plaid_items: [{ item_id: 'bank' }, { item_id: 'venmo' }],
  };
  const client = createClient('https://mock.invalid', 'fake', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, opts) => {
      const u = new URL(url), table = u.pathname.split('/').at(-1), q = u.searchParams;
      const matches = (row) => [...q].every(([k, v]) => v.startsWith('eq.') ? row[k] === v.slice(3)
        : v.startsWith('in.(') ? v.slice(4, -1).split(',').includes(row[k]) : true);
      if (opts.method === 'GET') {
        const start = Number(q.get('offset') || 0);
        const result = db[table].filter(matches).slice(start, start + Math.min(1000, Number(q.get('limit') || 1000)));
        return Response.json(result, { headers: { 'Content-Range': start + '-' + (start + result.length - 1) + '/*' } });
      }
      if (opts.method === 'DELETE') db[table] = db[table].filter((r) => !matches(r));
      else if (opts.method === 'PATCH') db[table].filter(matches).forEach((r) => Object.assign(r, JSON.parse(opts.body)));
      else throw Error(opts.method);
      return new Response(null, { status: 204 });
    } },
  });
  await makeRepo(client).deleteItemCascade('bank');
  assert.equal(db.fin_reimbursements.length, 0);
  assert.equal(db.fin_decisions.find((d) => d.tx_id === 'v1')?.sort_state ?? null, null);
});
