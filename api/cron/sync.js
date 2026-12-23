import { timingSafeEqual } from 'node:crypto';
import { json } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { runLocked, summarize, publicResults } from '../../lib/sources/run.js';

function bearerOk(header) {
  const secret = process.env.CRON_SECRET;
  if (!secret || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function makeHandler(deps) {
  return async function cron(req, res) {
    if (!bearerOk(req.headers.authorization)) return json(res, 401, { error: 'unauthorized' });
    const out = {}, results = {};
    for (const s of deps.sources) {
      try {
        const r = await runLocked(s, { repo: deps.repo, now: deps.now });
        out[s.id] = r.busy ? 'busy' : 'ok';
        if (!r.busy) results[s.id] = publicResults(r.results);
      } catch (err) {
        log.error('cron source failed', err, { source: s.id });
        out[s.id] = 'error';
      }
    }
    const sum = summarize(results);
    const errored = Object.values(out).filter((v) => v === 'error').length;
    if (errored) sum.ok = false;
    // Non-2xx so Vercel marks the run failed: every item failed, or nothing ran because
    // every source that ran threw.
    const ran = Object.values(out).filter((v) => v !== 'busy').length;
    const allFailed = (sum.synced + sum.failed > 0 && sum.synced === 0) || (ran > 0 && errored === ran);
    if (allFailed) log.info('cron sync all failed', { count: sum.failed });
    return json(res, allFailed ? 500 : 200, { ...sum, sources: out, results });
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, { sources }] = await Promise.all([
      import('../../lib/finance/repo.js'),
      import('../../lib/sources/index.js'),
    ]);
    real = makeHandler({ repo, sources, now: () => Date.now() });
  }
  return real(req, res);
}
