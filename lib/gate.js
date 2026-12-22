import { timingSafeEqual } from 'node:crypto';

const PRIVATE = ['lib', 'supabase', 'test', 'docs', 'scripts', 'plaid-sandbox', 'node_modules'];
// Exact paths only, compared after normalize() lowercases them. The font is public so the
// signed-out login page can use Inter (R20): /fonts/InterVariable.woff2.
const PUBLIC = new Set(['/login', '/login.html', '/api/login', '/css/login.css', '/js/login.js', '/fonts/intervariable.woff2']);

// Fail closed: any non-canonical path (encoded slashes, backslashes, dot segments) is rejected.
function normalize(pathname) {
  const raw = String(pathname);
  if (/%2f|%5c/i.test(raw)) return null;
  let p;
  try { p = decodeURIComponent(raw); } catch { return null; }
  if (p.includes('\\')) return null;
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '.' || seg === '..') return null;
    if (seg === '') continue;
    out.push(seg.toLowerCase());
  }
  return out;
}

function bearerOk(authorization, secret) {
  if (!secret || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
  const a = Buffer.from(authorization.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Pure routing decision. verify(cookie, nowMs) -> boolean is injected.
export function decide({ pathname, cookie, authorization, now, verify, cronSecret }) {
  const segs = normalize(pathname);
  if (!segs) return { action: 'deny404' };
  if (segs.some((s) => s.startsWith('.')) || PRIVATE.includes(segs[0])) return { action: 'deny404' };
  const path = '/' + segs.join('/');
  if (path === '/api/cron' || path.startsWith('/api/cron/')) {
    return bearerOk(authorization, cronSecret) ? { action: 'allow' } : { action: 'unauthorized' };
  }
  if (PUBLIC.has(path)) return { action: 'allow' };
  if (cookie && verify(cookie, now)) return { action: 'allow' };
  return path === '/api' || path.startsWith('/api/') ? { action: 'unauthorized' } : { action: 'redirect', location: '/login' };
}

export function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}
