import { scryptSync, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

const N = 32768, R = 8, P = 1, KEYLEN = 64;
const MAXMEM = 128 * N * R * 2;
const LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
export const COOKIE_NAME = 'bb_session';

export function hashPassword(pw) {
  const salt = randomBytes(16);
  const h = scryptSync(String(pw), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ['scrypt', N, R, P, salt.toString('base64'), h.toString('base64')].join('$');
}

export function verifyPassword(pw, stored) {
  try {
    const [alg, n, r, p, salt, hash] = String(stored || '').split('$');
    if (alg !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'base64');
    const n_ = Number(n), r_ = Number(r), p_ = Number(p);
    const got = scryptSync(String(pw), Buffer.from(salt, 'base64'), expected.length, {
      N: n_, r: r_, p: p_, maxmem: 128 * n_ * r_ * 2,
    });
    return got.length === expected.length && timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error('SESSION_SECRET is not set');
  return s;
}
const mac = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');

export function signSession(nowMs) {
  const payload = Buffer.from(JSON.stringify({ iat: nowMs, exp: nowMs + LIFETIME_MS })).toString('base64url');
  return `${payload}.${mac(payload)}`;
}

export function verifySession(value, nowMs) {
  try {
    if (typeof value !== 'string') return false;
    const [payload, sig, extra] = value.split('.');
    if (!payload || !sig || extra !== undefined) return false;
    const a = Buffer.from(sig), b = Buffer.from(mac(payload));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof exp === 'number' && nowMs <= exp;
  } catch {
    return false;
  }
}

const FLAGS = 'HttpOnly; Secure; SameSite=Lax; Path=/';
export const sessionCookie = (value) => `${COOKIE_NAME}=${value}; ${FLAGS}; Max-Age=${LIFETIME_MS / 1000}`;
export const clearCookie = () => `${COOKIE_NAME}=; ${FLAGS}; Max-Age=0`;
