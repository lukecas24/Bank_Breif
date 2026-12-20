import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler as makeLogin } from '../api/login.js';
import { makeHandler as makeLogout } from '../api/logout.js';

function mkRes() {
  const r = { statusCode: 0, headers: {}, body: '' };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b = '') => { r.body = b; };
  return r;
}
const req = (body, over = {}) => ({
  method: 'POST',
  headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' },
  body,
  ...over,
});
function deps(over = {}) {
  const calls = { rows: [], slept: 0, since: null, pw: null, checks: 0 };
  const d = {
    calls,
    repo: {
      recentFailures: async (since) => { calls.since = since; return calls.rows.filter((r) => r.ok === false).length + (over.failures ?? 0); },
      recordLogin: async (ok) => { calls.rows.push({ ok }); return calls.rows.length - 1; },
      markLoginOk: async (id) => { calls.rows[id].ok = true; },
    },
    verifyPassword: (pw) => { calls.pw = pw; calls.checks++; return pw === 'right'; },
    signSession: () => 'signed',
    sessionCookie: (v) => `bb_session=${v}; X`,
    storedHash: () => 'h',
    now: () => 1_700_000_000_000,
    sleep: async () => { calls.slept++; },
  };
  return d;
}

test('403 without same-origin JSON', async () => {
  const res = mkRes();
  await makeLogin(deps())(req({ password: 'right' }, { headers: { host: 'app.test', origin: 'https://evil.test', 'content-type': 'application/json' } }), res);
  assert.equal(res.statusCode, 403);
});
test('429 when 10 prior failures, and no password check', async () => {
  const d = deps({ failures: 10 }); const res = mkRes();
  await makeLogin(d)(req({ password: 'right' }), res);
  assert.equal(res.statusCode, 429);
  assert.deepEqual(JSON.parse(res.body), { error: 'locked' });
  assert.equal(d.calls.since, new Date(1_700_000_000_000 - 15 * 60 * 1000).toISOString());
  assert.equal(d.calls.pw, null);
});
test('9 failures still allowed', async () => {
  const res = mkRes();
  await makeLogin(deps({ failures: 9 }))(req({ password: 'right' }), res);
  assert.equal(res.statusCode, 204);
});
test('401 on wrong password, records failure, waits', async () => {
  const d = deps(); const res = mkRes();
  await makeLogin(d)(req({ password: 'nope' }), res);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(JSON.parse(res.body), { error: 'wrong password' });
  assert.deepEqual(d.calls.rows, [{ ok: false }]);
  assert.equal(d.calls.slept, 1);
  assert.equal(res.headers['set-cookie'], undefined);
});
test('401 on missing/non-string password', async () => {
  const res = mkRes();
  await makeLogin(deps())(req({}), res);
  assert.equal(res.statusCode, 401);
});
test('204 with cookie on success; password is trimmed', async () => {
  const d = deps(); const res = mkRes();
  await makeLogin(d)(req({ password: '  right \n' }), res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['set-cookie'], 'bb_session=signed; X');
  assert.deepEqual(d.calls.rows, [{ ok: true }]);
  assert.equal(d.calls.slept, 0);
});
test('logout clears cookie with 204', async () => {
  const res = mkRes();
  await makeLogout({ clearCookie: () => 'bb_session=; Max-Age=0' })(
    { method: 'POST', headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' } }, res);
  assert.equal(res.statusCode, 204);
  assert.match(res.headers['set-cookie'], /Max-Age=0/);
});
test('x-forwarded-host is preferred for origin check', async () => {
  const res = mkRes();
  await makeLogin(deps())(req({ password: 'right' }, { headers: { host: 'internal', 'x-forwarded-host': 'app.test', origin: 'https://app.test', 'content-type': 'application/json' } }), res);
  assert.equal(res.statusCode, 204);
});
test('20 concurrent wrong attempts: at most 10 password checks', async () => {
  const d = deps(); const h = makeLogin(d);
  const results = await Promise.all(Array.from({ length: 20 }, () => { const r = mkRes(); return h(req({ password: 'bad' }), r).then(() => r); }));
  assert.ok(d.calls.checks <= 10, 'checks=' + d.calls.checks);
  assert.equal(results.filter((r) => r.statusCode === 429).length, 20 - d.calls.checks);
});
test('successful login does not count as a failure', async () => {
  const d = deps();
  for (let i = 0; i < 15; i++) { const r = mkRes(); await makeLogin(d)(req({ password: 'right' }), r); assert.equal(r.statusCode, 204); }
});
