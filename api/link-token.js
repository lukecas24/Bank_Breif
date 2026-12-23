import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { log } from '../lib/log.js';

// The last link token, kept server-side so /oauth-return can re-open Link with the SAME token
// after a full-page OAuth redirect (ruling R18). Never stored in the browser. Not a lock key.
export const LAST_TOKEN_KEY = 'link_token:last';
const FALLBACK_TTL_MS = 30 * 60 * 1000;
// vercel.json has cleanUrls: the page is served at /oauth-return, never /oauth-return.html.
export const OAUTH_RETURN_PATH = '/oauth-return';

const redirectPathOk = (uri) => {
  try { return new URL(uri).pathname === OAUTH_RETURN_PATH; } catch { return false; }
};

const isResume = (req) => {
  try { return new URL(req.url || '/', 'http://localhost').searchParams.get('resume') === '1'; } catch { return false; }
};

async function resume(deps, res) {
  try {
    const v = await deps.repo.getUnexpiredState(LAST_TOKEN_KEY, deps.now());
    if (!v || typeof v.linkToken !== 'string' || !v.linkToken) return json(res, 404, { error: 'not found' });
    return json(res, 200, { linkToken: v.linkToken, itemId: typeof v.itemId === 'string' ? v.itemId : null });
  } catch (err) {
    log.error('link-token resume failed', err);
    return json(res, 500, { error: 'resume failed' });
  }
}

export function makeHandler(deps) {
  const now = deps.now || (() => Date.now());
  let warned = false;
  return async function linkToken(req, res) {
    if (!requireSession(req, res)) return;
    if (req.method === 'GET' && isResume(req)) return resume({ ...deps, now }, res);
    if (!requireMutation(req, res)) return;
    try {
      const { plaid, repo, decrypt, redirectUri } = deps;
      const body = await readJson(req);
      const base = {
        client_name: 'Bank Brief',
        language: 'en',
        country_codes: ['US'],
        user: { client_user_id: 'owner' },
      };
      const ru = redirectUri();
      if (ru) {
        base.redirect_uri = ru;
        if (!warned && !redirectPathOk(ru)) {
          warned = true;
          // The URI itself is not logged; see README "Setup and release".
          log.info('PLAID_REDIRECT_URI path is not /oauth-return', { status: 'redirect_uri_path_mismatch' });
        }
      }
      let request;
      if (body.itemId) {
        const secret = await repo.getItemSecret(String(body.itemId));
        if (!secret) return json(res, 404, { error: 'not found' });
        request = { ...base, access_token: decrypt(secret.accessTokenEnc) };
      } else {
        request = {
          ...base,
          products: ['transactions'],
          transactions: { days_requested: 730 },
        };
      }
      const r = await plaid.link.createToken(request);
      const parsed = Date.parse(r.expiration);
      const expiresAt = new Date(Number.isFinite(parsed) ? parsed : now() + FALLBACK_TTL_MS).toISOString();
      try {
        await repo.setExpiringState(LAST_TOKEN_KEY, { linkToken: r.link_token, itemId: body.itemId ? String(body.itemId) : null }, expiresAt);
      } catch (err) {
        // Link still works in the pop-up flow; only a full-page OAuth resume is lost.
        log.error('link-token save failed', err);
      }
      return json(res, 200, { link_token: r.link_token });
    } catch (err) {
      log.error('link-token failed', err);
      return json(res, 500, { error: 'link token failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const [{ repo }, c, { decrypt }] = await Promise.all([
      import('../lib/finance/repo.js'),
      import('../lib/sources/plaid/client.js'),
      import('../lib/crypto.js'),
    ]);
    real = makeHandler({
      get plaid() { return c.plaid(); },
      repo, decrypt,
      redirectUri: () => process.env.PLAID_REDIRECT_URI || '',
      now: () => Date.now(),
    });
  }
  return real(req, res);
}
