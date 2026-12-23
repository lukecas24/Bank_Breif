// The sync lock's TTL. Invariant: LOCK_TTL_MS >= the Vercel function maxDuration
// (vercel.json "functions" -> "api/**/*.js" -> maxDuration, 60 s), so a lock can only
// expire after the function holding it has been killed. test/sync.test.js checks this.
export const LOCK_TTL_MS = 120000;

// Runs one source's syncAll under its lock. Returns {busy:true} if already running.
export async function runLocked(source, { repo, now }) {
  const key = 'sync:' + source.id;
  const token = await repo.tryLock(key, LOCK_TTL_MS);
  if (!token) return { busy: true };
  try {
    return { busy: false, results: await source.syncAll({ now }) };
  } finally {
    await repo.unlock(key, token);
  }
}

// Per-item outcome counts over { sourceId: results[] }. Items carry only id, status,
// error code and counts, never a message.
export function summarize(bySource) {
  const all = Object.values(bySource).flatMap((r) => (Array.isArray(r) ? r : []));
  const synced = all.filter((r) => r && r.status === 'ok').length;
  const failed = all.length - synced;
  return { ok: failed === 0, synced, failed };
}

// Only the fields the client and cron logs need: no message, no token.
export function publicResults(results) {
  return (Array.isArray(results) ? results : []).map((r) => {
    const o = { itemId: r.itemId, status: r.status };
    if (r.errorCode !== undefined) o.errorCode = r.errorCode;
    for (const k of ['added', 'modified', 'removed']) if (typeof r[k] === 'number') o[k] = r[k];
    return o;
  });
}
