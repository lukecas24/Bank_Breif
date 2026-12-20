import { verifySession, COOKIE_NAME } from './session.js';
import { readCookie } from './gate.js';

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

export function requireSession(req, res) {
  const c = readCookie(req.headers.cookie, COOKIE_NAME);
  if (c && verifySession(c, Date.now())) return true;
  json(res, 401, { error: 'unauthorized' });
  return false;
}

const hostOf = (v) => { try { return new URL(v).host; } catch { return null; } };

export function requireMutation(req, res) {
  const h = req.headers;
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  const origin = h.origin ? hostOf(h.origin) : null;
  const ctype = String(h['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ok = (req.method === 'POST' || req.method === 'DELETE')
    && ctype === 'application/json' && origin && host && origin === host;
  if (!ok) json(res, 403, { error: 'forbidden' });
  return !!ok;
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let raw = '';
  if (typeof req.body === 'string') raw = req.body;
  else {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    raw = Buffer.concat(chunks).toString('utf8');
  }
  try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
