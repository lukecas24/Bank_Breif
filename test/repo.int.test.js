import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// Minimal .env loader (no dotenv dependency); real env vars win.
const envPath = new URL('../.env', import.meta.url);
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
process.env.SUPABASE_URL ||= 'https://vkrtjpxltnupxuaczzpq.supabase.co';

const skip = !process.env.SUPABASE_SECRET_KEY && 'SUPABASE_SECRET_KEY not set';

test('state and lock round-trip against the real database', { skip }, async () => {
  const repo = await import('../lib/finance/repo.js');
  const key = 'test-lock-' + Date.now();
  let tok;
  try {
    await repo.setState('t', { a: 1 });
    assert.deepEqual(await repo.getState('t'), { a: 1 });
    tok = await repo.tryLock(key, 60000);
    assert.equal(typeof tok, 'string');
    assert.equal(await repo.tryLock(key, 60000), null);
    assert.equal(await repo.isLocked(key), true);
    await repo.unlock(key, 'wrong-token');
    assert.equal(await repo.isLocked(key), true);
    await repo.unlock(key, tok);
    assert.equal(await repo.isLocked(key), false);
  } finally {
    if (tok) await repo.unlock(key, tok);
    await (await import('../lib/db.js')).db().from('app_state').delete().eq('key', 't');
  }
  const t2 = await repo.tryLock(key, 60000);
  assert.ok(t2);
  await repo.unlock(key, t2);
});
