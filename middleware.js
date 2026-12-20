import { decide, readCookie } from './lib/gate.js';
import { verifySession, COOKIE_NAME } from './lib/session.js';

export const config = { matcher: '/:path*', runtime: 'nodejs' };

export default function middleware(req) {
  const url = new URL(req.url);
  const result = decide({
    pathname: url.pathname,
    method: req.method,
    cookie: readCookie(req.headers.get('cookie'), COOKIE_NAME),
    authorization: req.headers.get('authorization'),
    now: Date.now(),
    verify: verifySession,
    cronSecret: process.env.CRON_SECRET,
  });
  switch (result.action) {
    case 'allow': return undefined;
    case 'unauthorized':
      return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } });
    case 'redirect': return Response.redirect(new URL('/login', req.url), 302);
    default: return new Response('Not found', { status: 404 });
  }
}
