import { requireMutation } from '../lib/http.js';

export function makeHandler(deps) {
  return async function logout(req, res) {
    if (!requireMutation(req, res)) return;
    res.statusCode = 204;
    res.setHeader('set-cookie', deps.clearCookie());
    res.end();
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const { clearCookie } = await import('../lib/session.js');
    real = makeHandler({ clearCookie });
  }
  return real(req, res);
}
