import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../lib/gate.js';

const NOW = 1_700_000_000_000;
const verify = (c, now) => c === 'good' && now <= NOW + 1000;
const base = { method: 'GET', authorization: null, now: NOW, verify, cronSecret: 's3cret' };
const d = (pathname, o = {}) => decide({ ...base, pathname, cookie: null, ...o });

test('no cookie: pages redirect to /login', () => {
  for (const p of ['/', '/index.html', '/js/app.js', '/css/styles.css']) {
    assert.deepEqual(d(p), { action: 'redirect', location: '/login' }, p);
  }
});
test('no cookie: api is unauthorized', () => {
  for (const p of ['/api/data', '/api/sync', '/api/items', '/api/csv', '/api/decide', '/api/link-token', '/api/exchange']) {
    assert.deepEqual(d(p), { action: 'unauthorized' }, p);
    assert.deepEqual(d(p, { method: 'POST' }), { action: 'unauthorized' }, p);
  }
});
test('no cookie: login assets allowed', () => {
  for (const p of ['/login', '/login.html', '/api/login', '/css/login.css', '/js/login.js']) {
    assert.deepEqual(d(p), { action: 'allow' }, p);
  }
});
test('cron needs the bearer', () => {
  assert.deepEqual(d('/api/cron/sync'), { action: 'unauthorized' });
  assert.deepEqual(d('/api/cron/sync', { authorization: 'Bearer nope' }), { action: 'unauthorized' });
  assert.deepEqual(d('/api/cron/sync', { authorization: 's3cret' }), { action: 'unauthorized' });
  assert.deepEqual(d('/api/cron/sync', { authorization: 'Bearer s3cret' }), { action: 'allow' });
  assert.deepEqual(d('/api/cron/sync', { authorization: 'Bearer s3cret', cronSecret: '' }), { action: 'unauthorized' });
  assert.deepEqual(d('/api/cron/sync', { authorization: 'Bearer ', cronSecret: '' }), { action: 'unauthorized' });
});
test('valid cookie allows everything normal', () => {
  for (const p of ['/', '/index.html', '/js/app.js', '/css/styles.css', '/api/data', '/api/sync', '/api/items', '/login', '/api/login']) {
    assert.deepEqual(d(p, { cookie: 'good' }), { action: 'allow' }, p);
  }
});
test('expired or bad cookie behaves like none', () => {
  assert.deepEqual(d('/', { cookie: 'good', now: NOW + 5000 }), { action: 'redirect', location: '/login' });
  assert.deepEqual(d('/api/data', { cookie: 'bad' }), { action: 'unauthorized' });
});
test('private paths are always 404', () => {
  for (const p of ['/lib/session.js', '/supabase/x.sql', '/test/run.cjs', '/docs/a.md', '/scripts/set-env.js', '/.env', '/plaid-sandbox/x',
    '/LIB/session.js', '/%6Cib/session.js', '/a/../lib/x.js', '//lib/x.js', '/.git/config', '/js/.hidden', '/lib']) {
    assert.deepEqual(d(p), { action: 'deny404' }, p);
    assert.deepEqual(d(p, { cookie: 'good' }), { action: 'deny404' }, p);
  }
});
test('malformed encoding is 404', () => {
  assert.deepEqual(d('/%E0%A4%A'), { action: 'deny404' });
});
test('encoded-slash / backslash traversal is 404', () => {
  for (const p of ['/api/data%2f..%2f..%2flogin', '/api/data%2F..%2F..%2Fapi%2Flogin', '/x%5c..%5clogin', '/x\\..\\login', '/api/data/../login', '/login/.']) {
    assert.deepEqual(d(p), { action: 'deny404' }, p);
    assert.deepEqual(d(p, { cookie: 'good' }), { action: 'deny404' }, p);
  }
});
test('Task 12 shell files: served with a session, gated without one', () => {
  const files = ['/oauth-return', '/oauth-return.html', '/fonts/OFL.txt',
    '/js/ui/charts.js', '/js/ui/drawer.js', '/js/ui/components.js', '/js/ui/theme.js', '/js/router.js',
    '/js/api.js', '/js/plaid-link.js', '/js/settings.js', '/js/health.js', '/js/oauth-return.js', '/css/finance.css'];
  for (const p of files) {
    assert.deepEqual(d(p, { cookie: 'good' }), { action: 'allow' }, p);
    assert.deepEqual(d(p), { action: 'redirect', location: '/login' }, p);
  }
});

test('R20: exactly /fonts/InterVariable.woff2 is public; the rest of /fonts stays gated', () => {
  assert.deepEqual(d('/fonts/InterVariable.woff2'), { action: 'allow' });
  assert.deepEqual(d('/fonts/InterVariable.woff2', { cookie: 'good' }), { action: 'allow' });
  for (const p of ['/fonts/OFL.txt', '/fonts/', '/fonts', '/fonts/InterVariable.woff2/x', '/fonts/InterVariable-Italic.woff2']) {
    assert.deepEqual(d(p), { action: 'redirect', location: '/login' }, p);
  }
  assert.deepEqual(d('/fonts/../lib/gate.js'), { action: 'deny404' });
});
