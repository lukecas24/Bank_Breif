import { timingSafeEqual } from 'node:crypto';
import { json } from '../../lib/http.js';
import { log } from '../../lib/log.js';
import { runLocked } from '../../lib/sources/run.js';

function bearerOk(header) {
  const secret = process.env.CRON_SECRET;
  if (!secret || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function makeHandler(deps) {
  return async function cron(req, res) {
    if (!bearerOk(req.headers.authorization)) return json(res, 401, { error: 'unauthorized' });
    const out = {};
    for (const s of deps.sources) {
      try {
        const r = await runLocked(s, { repo: deps.repo, now: deps.now });
        out[s.id] = r.busy ? 'busy' : 'ok';
      } catch (err) {
        log.error('cron source failed', err, { source: s.id });
        out[s.id] = 'error';
      }
    }
    return json(res, 200, { sources: out });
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
