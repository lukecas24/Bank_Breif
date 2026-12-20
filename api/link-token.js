import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { log } from '../lib/log.js';

export function makeHandler(deps) {
  return async function linkToken(req, res) {
    if (!requireSession(req, res)) return;
    if (!requireMutation(req, res)) return;
    try {
      const { plaid, repo, decrypt, optionalProducts, redirectUri } = deps;
      const body = await readJson(req);
      const base = {
        client_name: 'Bank Brief',
        language: 'en',
        country_codes: ['US'],
        user: { client_user_id: 'owner' },
      };
      let request;
      if (body.itemId) {
        const secret = await repo.getItemSecret(String(body.itemId));
        if (!secret) return json(res, 404, { error: 'not found' });
        request = { ...base, access_token: decrypt(secret.accessTokenEnc) };
      } else {
        request = {
          ...base,
          products: ['transactions'],
          optional_products: optionalProducts,
          transactions: { days_requested: 730 },
        };
        const ru = redirectUri();
        if (ru) request.redirect_uri = ru;
      }
      const r = await plaid.link.createToken(request);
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
      optionalProducts: c.OPTIONAL_PRODUCTS,
      redirectUri: () => process.env.PLAID_REDIRECT_URI || '',
    });
  }
  return real(req, res);
}
