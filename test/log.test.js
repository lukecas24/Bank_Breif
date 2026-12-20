import { test } from 'node:test';
import assert from 'node:assert/strict';
import { log } from '../lib/log.js';
import { inferRole } from '../lib/sources/plaid/roles.js';

function capture(fn) {
  const out = [];
  const o = { log: console.log, error: console.error, info: console.info, warn: console.warn };
  console.log = console.error = console.info = console.warn = (...a) => out.push(a.join(' '));
  try { fn(); } finally { Object.assign(console, o); }
  return out.join('\n');
}

test('log.error keeps allowlisted fields and drops secrets', () => {
  const err = Object.assign(new Error('boom'), {
    statusCode: 400,
    config: { headers: { 'PLAID-SECRET': 's3cr3t' } },
    body: { error_code: 'ITEM_LOGIN_REQUIRED', error_type: 'ITEM_ERROR', access_token: 'access-x' },
  });
  const out = capture(() => log.error('sync failed', err, { item_id: 'i1', access_token: 'access-y', count: 3 }));
  assert.match(out, /ITEM_LOGIN_REQUIRED/);
  assert.match(out, /ITEM_ERROR/);
  assert.match(out, /i1/);
  assert.doesNotMatch(out, /s3cr3t|access-/);
});

test('log.info filters fields', () => {
  const out = capture(() => log.info('hi', { count: 2, token: 'zzz' }));
  assert.match(out, /"count":2/);
  assert.doesNotMatch(out, /zzz/);
});

test('inferRole', () => {
  assert.equal(inferRole({ type: 'credit' }, 'ins_1'), 'credit');
  assert.equal(inferRole({ type: 'depository', subtype: 'cash management' }, 'ins_132083'), 'venmo');
  assert.equal(inferRole({ name: 'Venmo', type: 'depository' }, 'ins_9'), 'venmo');
  assert.equal(inferRole({ type: 'depository', subtype: 'checking' }, 'ins_9'), 'checking');
  assert.equal(inferRole({ type: 'depository', subtype: 'savings' }, 'ins_9'), 'other');
  assert.equal(inferRole({ type: 'investment' }, null), 'other');
});

test('log drops non-scalar field values', () => {
  const out = capture(() => log.info('x', { item_id: { token: 'access-nested' }, count: [1], status: 200 }));
  assert.doesNotMatch(out, /access-nested|token/);
  assert.match(out, /"status":200/);
  assert.doesNotMatch(out, /item_id|count/);
});
