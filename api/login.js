import { json, requireMutation, readJson } from '../lib/http.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

export function makeHandler(deps) {
  return async function login(req, res) {
    if (!requireMutation(req, res)) return;
    const { repo, verifyPassword, signSession, sessionCookie, now, sleep } = deps;
    const t = now();
    // Record the attempt as a failure first so concurrent requests count each
    // other; lock when the count (including this attempt) exceeds the limit.
    const id = await repo.recordLogin(false);
    if ((await repo.recentFailures(new Date(t - WINDOW_MS).toISOString())) > MAX_FAILURES) {
      return json(res, 429, { error: 'locked' });
    }
    const body = await readJson(req);
    // trim matches scripts/set-env.js --hash
    const pw = typeof body.password === 'string' ? body.password.trim() : '';
    if (!pw || !verifyPassword(pw, deps.storedHash())) {
      await sleep(1000);
      return json(res, 401, { error: 'wrong password' });
    }
    await repo.markLoginOk(id);
    res.statusCode = 204;
    res.setHeader('set-cookie', sessionCookie(signSession(t)));
    res.end();
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, s] = await Promise.all([import('../lib/finance/repo.js'), import('../lib/session.js')]);
    real = makeHandler({
      repo,
      verifyPassword: s.verifyPassword,
      signSession: s.signSession,
      sessionCookie: s.sessionCookie,
      storedHash: () => process.env.APP_PASSWORD_HASH,
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
  }
  return real(req, res);
}
