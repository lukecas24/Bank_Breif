import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.TOKEN_ENC_KEY = randomBytes(32).toString('base64');
const { encrypt, decrypt } = await import('../lib/crypto.js');

test('round trip', () => {
  assert.equal(decrypt(encrypt('access-sandbox-abc')), 'access-sandbox-abc');
});
test('two encrypts differ', () => {
  assert.notEqual(encrypt('x'), encrypt('x'));
});
test('format v1 and no plaintext leak', () => {
  const e = encrypt('access-sandbox-abc');
  assert.ok(e.startsWith('v1:'));
  assert.ok(!e.includes('access-'));
  assert.equal(e.split(':').length, 4);
});
test('tampered ciphertext throws', () => {
  const parts = encrypt('access-sandbox-abc').split(':');
  const ct = Buffer.from(parts[3], 'base64');
  ct[0] ^= 1;
  parts[3] = ct.toString('base64');
  assert.throws(() => decrypt(parts.join(':')));
});
test('wrong key throws', () => {
  const e = encrypt('secret');
  const old = process.env.TOKEN_ENC_KEY;
  process.env.TOKEN_ENC_KEY = randomBytes(32).toString('base64');
  try { assert.throws(() => decrypt(e)); } finally { process.env.TOKEN_ENC_KEY = old; }
});
test('unknown version throws', () => {
  const e = encrypt('secret').replace(/^v1:/, 'v2:');
  assert.throws(() => decrypt(e), /version/i);
});
test('bad key length throws', () => {
  const old = process.env.TOKEN_ENC_KEY;
  process.env.TOKEN_ENC_KEY = Buffer.alloc(16).toString('base64');
  try { assert.throws(() => encrypt('x')); } finally { process.env.TOKEN_ENC_KEY = old; }
});
test('truncated auth tag throws', () => {
  const parts = encrypt('secret').split(':');
  parts[2] = Buffer.from(parts[2], 'base64').subarray(0, 4).toString('base64');
  assert.throws(() => decrypt(parts.join(':')), /malformed/);
});
test('wrong iv length throws', () => {
  const parts = encrypt('secret').split(':');
  parts[1] = Buffer.alloc(8).toString('base64');
  assert.throws(() => decrypt(parts.join(':')), /malformed/);
});
