// js/api.js (classic browser script) in vm with a stub fetch and location (ruling R7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(respond) {
  const calls = [];
  const sandbox = {
    console,
    location: { assigned: null, pathname: '/', assign(u) { this.assigned = u; } },
    fetch: async (url, init) => { calls.push({ url, init }); return respond(url, init); },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL('../js/api.js', import.meta.url), 'utf8'), sandbox, { filename: 'js/api.js' });
  return { api: sandbox.window.FD.api, calls, location: sandbox.location };
}

const res = (status, body, type = 'application/json') => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => (k.toLowerCase() === 'content-type' ? type : null) },
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

test('get: same-origin credentials, parsed JSON', async () => {
  const { api, calls } = load(() => res(200, { a: 1 }));
  const out = await api.get('/api/data?month=2026-12');
  assert.equal(out.a, 1);
  assert.equal(calls[0].url, '/api/data?month=2026-12');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.body, undefined);
});

test('post/del: JSON content type and body (an empty body is still {})', async () => {
  const { api, calls } = load(() => res(200, { ok: true }));
  await api.post('/api/sync');
  await api.post('/api/decide', { type: 'goal', goal: null });
  await api.del('/api/items', { itemId: 'i1' });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(calls[0].init.body, '{}');
  assert.equal(calls[1].init.body, '{"type":"goal","goal":null}');
  assert.equal(calls[2].init.method, 'DELETE');
  assert.equal(calls[2].init.body, '{"itemId":"i1"}');
  assert.equal(calls[2].init.credentials, 'same-origin');
});

test('204 resolves to null', async () => {
  const { api } = load(() => res(204, undefined, null));
  assert.equal(await api.post('/api/logout'), null);
});

test('401 sends the browser to /login and rejects', async () => {
  const { api, location } = load(() => res(401, { error: 'unauthorized' }));
  await assert.rejects(api.get('/api/data'), (e) => e.status === 401);
  assert.equal(location.assigned, '/login');
});

test('422 rejects with reason and remaining surfaced', async () => {
  const { api } = load(() => res(422, { error: 'link rejected', reason: 'exceeds_charge', remaining: 12.5 }));
  await assert.rejects(api.post('/api/decide', { type: 'sort' }), (e) => {
    assert.equal(e.status, 422);
    assert.equal(e.reason, 'exceeds_charge');
    assert.equal(e.remaining, 12.5);
    assert.equal(e.message, 'link rejected');
    return true;
  });
});

test('every non-2xx rejects, including 409, 500 and non-JSON bodies', async () => {
  for (const [s, body, type] of [[409, { error: 'sync running' }], [500, 'oops', 'text/plain'], [404, ''], [302, '']]) {
    const { api } = load(() => res(s, body, type));
    await assert.rejects(api.post('/api/sync'), (e) => e.status === s, String(s));
  }
});

test('a 2xx that is not JSON (e.g. an HTML login page after a redirect) rejects', async () => {
  const { api } = load(() => res(200, '<!DOCTYPE html><html></html>', 'text/html'));
  await assert.rejects(api.get('/api/data'), (e) => e.status === 200 && /unexpected/i.test(e.message));
});

test('a redirected response to /login is treated as signed out', async () => {
  const { api, location } = load(() => ({ ...res(200, '<html></html>', 'text/html'), redirected: true, url: 'https://x.test/login' }));
  await assert.rejects(api.get('/api/data'), (e) => e.status === 401);
  assert.equal(location.assigned, '/login');
});

test('a network failure rejects with status 0', async () => {
  const { api } = load(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(api.get('/api/data'), (e) => e.status === 0);
});

test('only same-origin relative paths are allowed', async () => {
  const { api, calls } = load(() => res(200, {}));
  await assert.rejects(api.get('https://evil.test/api/data'));
  await assert.rejects(api.get('//evil.test/x'));
  assert.equal(calls.length, 0);
});
