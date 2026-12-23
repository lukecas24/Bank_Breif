import { json, requireSession, requireMutation } from '../lib/http.js';
import { log } from '../lib/log.js';
import { runLocked, summarize, publicResults } from '../lib/sources/run.js';

const STALE_MS = 4 * 3600 * 1000;

export function makeHandler(deps) {
  return async function sync(req, res) {
    if (!requireSession(req, res)) return;
    try {
      if (req.method === 'GET') {
        const list = [];
        for (const s of deps.sources) {
          list.push({
            id: s.id,
            lastSyncAt: (await deps.repo.getState('last_sync_at:' + s.id)) || null,
            running: await deps.repo.isLocked('sync:' + s.id),
          });
        }
        const times = list.map((s) => s.lastSyncAt).filter(Boolean);
        // Oldest wins; a source that never synced makes the whole thing null.
        const lastSyncAt = list.length && times.length === list.length
          ? times.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : null;
        const stale = !lastSyncAt || deps.now() - Date.parse(lastSyncAt) > STALE_MS;
        return json(res, 200, { lastSyncAt, stale, sources: list });
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      if (!requireMutation(req, res)) return;
      const results = {};
      let busy = false;
      for (const s of deps.sources) {
        const r = await runLocked(s, { repo: deps.repo, now: deps.now });
        if (r.busy) busy = true; else results[s.id] = publicResults(r.results);
      }
      if (busy) return json(res, 409, { error: 'sync running' });
      // 200 even when items failed: the request itself worked; the body says what did not.
      return json(res, 200, { ...summarize(results), results });
    } catch (err) {
      log.error('sync failed', err);
      return json(res, 500, { error: 'sync failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, { sources }] = await Promise.all([
      import('../lib/finance/repo.js'),
      import('../lib/sources/index.js'),
    ]);
    real = makeHandler({ repo, sources, now: () => Date.now() });
  }
  return real(req, res);
}
