import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.SESSION_SECRET = randomBytes(32).toString('base64');
const { hashPassword, verifyPassword, signSession, verifySession, sessionCookie, clearCookie } =
  await import('../lib/session.js');

const DAY = 86400000;

test('password hash format and verify', () => {
  const h = hashPassword('pw');
  assert.match(h, /^scrypt\$32768\$8\$1\$[^$]+\$[^$]+$/);
  assert.equal(verifyPassword('pw', h), true);
  assert.equal(verifyPassword('pw2', h), false);
});
test('verifyPassword rejects malformed stored values', () => {
  assert.equal(verifyPassword('pw', ''), false);
  assert.equal(verifyPassword('pw', 'garbage'), false);
  assert.equal(verifyPassword('pw', undefined), false);
});
test('session valid within lifetime, invalid after', () => {
  const t = 1_700_000_000_000;
  const v = signSession(t);
  assert.equal(verifySession(v, t + 1000), true);
  assert.equal(verifySession(v, t + 14 * DAY - 1), true);
  assert.equal(verifySession(v, t + 14 * DAY + 1), false);
});
test('altered payload fails', () => {
  const t = 1_700_000_000_000;
  const [p, s] = signSession(t).split('.');
  const flipped = (p[0] === 'A' ? 'B' : 'A') + p.slice(1);
  assert.equal(verifySession(`${flipped}.${s}`, t + 1), false);
});
test('signature from another secret fails', () => {
  const t = 1_700_000_000_000;
  const v = signSession(t);
  const old = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = randomBytes(32).toString('base64');
  try { assert.equal(verifySession(v, t + 1), false); } finally { process.env.SESSION_SECRET = old; }
});
test('garbage cookie values fail without throwing', () => {
  for (const v of ['', 'abc', 'a.b', undefined, null, '.']) assert.equal(verifySession(v, Date.now()), false);
});
test('cookie flags', () => {
  const c = sessionCookie('val');
  for (const f of ['bb_session=val', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=1209600']) assert.ok(c.includes(f), f);
  const x = clearCookie();
  assert.ok(x.includes('bb_session=;') && x.includes('Max-Age=0') && x.includes('HttpOnly'));
});
