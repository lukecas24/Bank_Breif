import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../supabase/migrations/20261219000000_init.sql', import.meta.url), 'utf8');
const tables = [...sql.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)/gi)].map((m) => m[1]);

test('migration defines the expected tables', () => {
  assert.equal(tables.length, 10);
  for (const n of ['fin_plaid_items', 'fin_accounts', 'fin_transactions', 'fin_decisions', 'fin_reimbursements',
    'fin_income_sources', 'fin_csv_review', 'fin_savings_goal', 'app_state', 'app_login_attempts']) {
    assert.ok(tables.includes(n), n);
  }
});

test('every table is fin_* or app_*, with RLS and a revoke', () => {
  for (const name of tables) {
    assert.match(name, /^(fin_|app_)/);
    assert.match(sql, new RegExp(`alter table (public\\.)?${name} enable row level security`, 'i'), `${name} rls`);
    assert.match(sql, new RegExp(`revoke all on table (public\\.)?${name} from anon, authenticated`, 'i'), `${name} revoke`);
  }
  assert.doesNotMatch(sql, /create policy/i);
});

test('lock function is revoked from public roles; hint_category and reimbursement pk exist', () => {
  assert.match(sql, /revoke all on function public\.app_try_lock\(text, int\) from public, anon, authenticated/i);
  assert.match(sql, /hint_category text/);
  assert.match(sql, /venmo_tx_id text primary key/);
});

test('lock-token migration revokes new functions from public roles', () => {
  const m = readFileSync(new URL('../supabase/migrations/20261220000000_lock_token.sql', import.meta.url), 'utf8');
  assert.match(m, /revoke all on function public\.app_try_lock\(text, int, text\) from public, anon, authenticated/i);
  assert.match(m, /revoke all on function public\.app_unlock\(text, text\) from public, anon, authenticated/i);
});

test('sequences migration revokes every public sequence from anon and authenticated', () => {
  const m = readFileSync(new URL('../supabase/migrations/20261223000000_revoke_sequences.sql', import.meta.url), 'utf8');
  assert.match(m, /^revoke all on all sequences in schema public from anon, authenticated;$/im);
});
