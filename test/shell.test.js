// The browser shell (Task 12) loaded in vm against a tiny fake DOM: every index.html
// script runs, sections register, untrusted strings never reach innerHTML unescaped,
// the drawer sums net, and the Plaid duplicate check matches on name + masks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeWindow, loadScripts, indexScripts } from './helpers-dom.js';

const EVIL = '<img src=x onerror=alert(1)>';

const json = (status, body) => ({
  status, ok: status < 300,
  headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
  text: async () => JSON.stringify(body),
});

const DATA = {
  dashboard: { goal: { name: EVIL, target: 1000, startDate: '2026-12-01', saved: { total: 10, txIds: [] }, pct: 1 } },
  rows: [], accounts: [], items: [],
  toSort: [{ id: 't1' }, { id: 't2' }], csvReview: [{ id: 1 }],
  incomeSources: [{ id: 's1', name: EVIL, payerKey: EVIL, accountId: null, amountMin: 100, amountMax: 200 }],
  categories: [], lastSyncAt: null,
};
const ITEMS = [{ itemId: 'i1', institutionName: EVIL, status: 'login_required', errorCode: 'ITEM_LOGIN_REQUIRED', lastSyncedAt: null,
  accounts: [{ id: 'a1', name: EVIL, mask: '1234', role: 'checking', hidden: false }] }];

function boot(hash = '') {
  const calls = [];
  const win = makeWindow({
    hash,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (url.startsWith('/api/data')) return json(200, DATA);
      if (url === '/api/sync') return json(200, { lastSyncAt: new Date(Date.now() - 2 * 3600e3).toISOString(), stale: false, sources: [] });
      if (url === '/api/items') return json(200, ITEMS);
      return json(404, { error: 'not found' });
    },
  });
  for (const id of ['nav-sections', 'subnav', 'main', 'toast', 'sync-status', 'to-sort-badge', 'nav-settings']) {
    const n = win.document.createElement(id === 'main' ? 'main' : 'div');
    n.id = id;
    win.document.body.appendChild(n);
  }
  const FD = loadScripts(win, indexScripts());
  return { win, FD, calls, $: (id) => win.document.getElementById(id) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('index.html loads only the shell scripts that exist, and never the deleted ones', () => {
  const s = indexScripts();
  for (const f of s) assert.ok(fs.existsSync(f), f);
  for (const gone of ['js/store.js', 'js/supabase.config.js', 'js/charts.js']) {
    assert.ok(!fs.existsSync(gone), gone + ' should be deleted');
    assert.ok(!s.includes(gone));
  }
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(!/<script>(?!\s*<\/script>)|<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'no inline scripts (CSP)');
  assert.ok(!/googleapis|gstatic|supabase\.co|jsdelivr|unpkg/.test(html));
});

test('every script registers: Finance · Health as sections, Settings behind the gear', async () => {
  const { FD, $ } = boot();
  await tick(); await tick();
  assert.deepEqual(Array.from(FD.router.sections(), (s) => s.id), ['finance', 'health']);
  assert.equal(FD.router.get('settings').nav, false);
  const labels = $('nav-sections').children.map((n) => n.textContent);
  assert.deepEqual(labels, ['Finance', 'Health']);
  assert.equal($('nav-sections').children[0].getAttribute('aria-current'), 'page');
  assert.match($('sync-status').textContent, /Synced 2h ago · Refresh/);
  assert.equal($('to-sort-badge').hidden, false);
  assert.equal($('to-sort-badge').textContent, '3 to sort');
  const tabs = $('subnav').find((n) => n.className === 'subnav-tabs');
  assert.deepEqual(tabs.children.map((n) => n.textContent), ['Dashboard', 'Ledger', 'To sort3']); // badge: 2 to sort + 1 csv review
  assert.ok($('subnav').find((n) => n.id === 'month-select'), 'month picker on the finance sub-bar');
});

test('Health is the one placeholder card', async () => {
  const { $ } = boot('#/health');
  await tick();
  assert.match($('main').textContent, /Health — coming later\. WHOOP and habits will live here\./);
  assert.equal($('subnav').hidden, true);
});

test('Settings renders server strings as text only, with the Trial note on Unlink', async () => {
  const { $, win, calls } = boot('#/settings');
  await tick(); await tick(); await tick();
  const main = $('main');
  assert.ok(main.textContent.includes(EVIL), 'untrusted names shown as text');
  assert.ok(!main.allHTML.includes('<img'), 'no untrusted string reached innerHTML');
  assert.ok(main.find((n) => n.textContent === 'Re-login' && n.tagName === 'BUTTON'), 'Re-login for login_required');
  assert.ok(main.find((n) => n.textContent === 'Link a new account'));
  assert.ok(main.find((n) => n.textContent === 'Sign out'));
  assert.ok(main.find((n) => n.textContent === 'Dark') && main.find((n) => n.textContent === 'Light'));
  assert.ok(calls.some((c) => c.url === '/api/items' && c.method === 'GET'));

  const unlink = main.find((n) => n.tagName === 'BUTTON' && n.textContent === 'Unlink');
  unlink.dispatch('click');
  const modal = win.document.body.find((n) => n.className === 'modal');
  assert.ok(modal.textContent.includes("On Plaid's Trial plan this does not free one of your 10 connection slots"));
  assert.ok(!win.document.body.allHTML.includes('<img'));
  modal.find((n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel').dispatch('click');
  await tick();
  assert.ok(!calls.some((c) => c.method === 'DELETE'), 'cancel sends nothing');
});

test('Appearance: theme switch stores only the theme and sets data-theme', async () => {
  const { FD, win } = boot('#/settings');
  await tick();
  FD.ui.theme.set('light');
  assert.equal(win.document.documentElement.getAttribute('data-theme'), 'light');
  assert.deepEqual([...win.storage.keys()], ['bb-theme']);
  assert.equal(FD.ui.theme.colors().income, '#0E8174');
  FD.ui.theme.set('dark');
  assert.equal(FD.ui.theme.colors().income, '#2DD4BF');
});

test('drawer: Σ net equals total; a mismatch is shown, not hidden; text is escaped', () => {
  const { FD, win } = boot();
  const rows = [
    { date: '2026-12-02', merchant: EVIL, account: 'Checking', amount: -60, net: 40, reason: 'reimbursed by Venmo', kind: 'spending' },
    { date: '2026-12-03', merchant: 'Starbucks', account: 'Visa', amount: -4.33, net: 4.33, reason: 'card', kind: 'spending' },
    { date: '2026-12-03', merchant: 'Starbucks', account: 'Visa', amount: -4.33, net: 4.33, reason: 'card', kind: 'spending' },
  ];
  const a = FD.ui.drawer.open({ title: 'Spending', total: 48.66, rows });
  assert.equal(a.sum, 48.66);
  assert.equal(a.mismatch, false);
  const layer = win.document.body.find((n) => n.className === 'drawer-layer');
  assert.ok(layer.textContent.includes(EVIL));
  assert.ok(!layer.allHTML.includes('<img'));
  assert.match(layer.find((n) => n.className === 'drawer-sum').textContent, /\$48\.66/);
  const b = FD.ui.drawer.open({ title: 'x', total: 50, rows });
  assert.equal(b.mismatch, true);
  assert.ok(win.document.body.find((n) => n.className === 'drawer-warn'));
  assert.equal(win.document.body.findAll((n) => n.className === 'drawer-layer').length, 1, 'opening replaces the previous drawer');
  FD.ui.drawer.close();
  assert.equal(win.document.body.findAll((n) => n.className === 'drawer-layer').length, 0);
});

test('charts: labels escaped in innerHTML, colours must be hex, formatX used', () => {
  const { FD, win } = boot();
  const host = win.document.createElement('div');
  FD.ui.charts.bars(host, [{ key: 'm', label: EVIL, value: 10, color: 'red;background:url(//x)' }]);
  assert.ok(host.allHTML.includes('&lt;img'));
  assert.ok(!host.allHTML.includes('<img'));
  assert.ok(!host.allHTML.includes('url('));
  const lines = win.document.createElement('div');
  FD.ui.charts.lines(lines, { months: ['2026-11-30', '2026-12-07'], series: [{ key: 's', label: 'Spending', color: '#A78BFA', values: [1, 2] }], formatX: (k) => 'wk ' + k.slice(5) });
  assert.ok(lines.find((n) => n.textContent === 'wk 11-30'));
  assert.ok(lines.find((n) => n.tagName === 'PATH' && n.getAttribute('stroke-width') === '3'), 'line stroke 3');
  assert.ok(lines.find((n) => n.tagName === 'STOP' && n.getAttribute('stop-opacity') === '0.32'));
  assert.equal(FD.ui.charts.formatX('2026-03'), 'Mar');
  assert.equal(FD.ui.charts.formatX('2026-03-01'), 'Mar 1');
  const donut = win.document.createElement('div');
  FD.ui.charts.donut(donut, [{ key: 'food', label: 'Food', value: 3, color: '#5EEAD4' }, { key: 'other', label: 'Other', value: 1, color: '#94A3B8' }]);
  assert.ok(donut.findAll((n) => n.tagName === 'PATH').every((p) => p.getAttribute('stroke') === 'none'));
});

test('plaidLink.findDuplicate: institution name + overlapping masks', () => {
  const { FD } = boot();
  const items = [{ itemId: 'i1', institutionName: 'First Platypus Bank', accounts: [{ mask: '0000' }, { mask: '1111' }] }];
  const meta = (name, masks) => ({ institution: { name, institution_id: 'ins_109508' }, accounts: masks.map((m) => ({ mask: m })) });
  assert.equal(FD.plaidLink.findDuplicate(items, meta('First Platypus Bank', ['1111'])).itemId, 'i1');
  assert.equal(FD.plaidLink.findDuplicate(items, meta('  first platypus  bank ', ['0000'])).itemId, 'i1');
  assert.equal(FD.plaidLink.findDuplicate(items, meta('First Platypus Bank', ['9999'])), null);
  assert.equal(FD.plaidLink.findDuplicate(items, meta('First Platypus Bank', [])).itemId, 'i1', 'no masks to compare: assume same');
  assert.equal(FD.plaidLink.findDuplicate(items, meta('Tattersall FCU', ['0000'])), null);
  assert.equal(FD.plaidLink.findDuplicate([], meta('X', ['1'])), null);
  assert.equal(FD.plaidLink.findDuplicate(items, null), null);
});

test('config: category order mirrors lib/finance/rules.js and has colours in both themes', async () => {
  const { FD } = boot();
  const { CATEGORY_ORDER } = await import('../lib/finance/rules.js');
  assert.deepEqual(Array.from(FD.CONFIG.categories.order), CATEGORY_ORDER);
  for (const t of ['dark', 'light']) for (const k of CATEGORY_ORDER) assert.match(FD.CONFIG.colors[t].categories[k], /^#[0-9A-F]{6}$/, t + ' ' + k);
  for (const v of Object.values(FD.CONFIG.cardCategoryMap)) assert.ok(CATEGORY_ORDER.includes(v), v);
  for (const k of Object.keys(FD.CONFIG.merchantMap)) assert.ok(CATEGORY_ORDER.includes(k), k);
});

test('design colours are copied exactly from docs/design', () => {
  const { FD } = boot();
  const ts = fs.readFileSync('docs/design/categories.ts', 'utf8');
  for (const [k, hex] of ts.matchAll(/^\s+(\w+): "(#[0-9A-F]{6})",/gm)) {
    if (FD.CONFIG.colors.dark.categories[k]) assert.equal(FD.CONFIG.colors.dark.categories[k], hex, k);
  }
  const css = fs.readFileSync('css/styles.css', 'utf8');
  const design = fs.readFileSync('docs/design/theme.css', 'utf8');
  for (const m of design.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (m[1] === '--font') continue;
    assert.ok(css.includes(m[1] + ': ' + m[2] + ';'), m[1] + ' ' + m[2]);
  }
  assert.ok(!/@import/.test(css));
  const fontHead = fs.readFileSync('fonts/InterVariable.woff2').subarray(0, 4).toString('latin1');
  assert.equal(fontHead, 'wOF2');
});

test('CSP: Plaid origins only, no Supabase, no inline scripts', () => {
  const v = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  const csp = v.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  const dir = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...r]) => [k, r]));
  assert.deepEqual(dir['script-src'], ["'self'", 'https://cdn.plaid.com']);
  assert.deepEqual(dir['frame-src'], ['https://cdn.plaid.com']);
  assert.deepEqual(dir['font-src'], ["'self'"]);
  assert.ok(dir['connect-src'].includes("'self'"));
  assert.ok(dir['connect-src'].includes('https://production.plaid.com') && dir['connect-src'].includes('https://sandbox.plaid.com'));
  assert.ok(!/supabase/.test(csp));
  assert.ok(!dir['script-src'].includes("'unsafe-inline'"));
});

test('oauth-return: re-opens Link with the server-held token and receivedRedirectUri, then exchanges', async () => {
  const calls = [];
  const win = makeWindow({
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (url === '/api/link-token?resume=1') return json(200, { linkToken: 'link-sandbox-abc', itemId: null });
      if (url === '/api/items') return json(200, []);
      if (url === '/api/exchange') return json(200, { itemId: 'item9' });
      return json(404, { error: 'not found' });
    },
  });
  const href = 'https://app.test/oauth-return?oauth_state_id=abc-123';
  win.location.href = href;
  win.location.search = '?oauth_state_id=abc-123';
  let created;
  win.Plaid = { create(cfg) { created = cfg; return { open() { cfg.onSuccess('public-sandbox-1', { institution: { name: 'Bank' }, accounts: [] }); }, destroy() {} }; } };
  const msg = win.document.createElement('p'); msg.id = 'oauth-msg'; win.document.body.appendChild(msg);
  const toast = win.document.createElement('div'); toast.id = 'toast'; win.document.body.appendChild(toast);
  const html = fs.readFileSync('oauth-return.html', 'utf8');
  const scripts = [...html.matchAll(/<script src="\/?([^"]+)"/g)].map((m) => m[1]);
  loadScripts(win, scripts);
  for (let i = 0; i < 6; i++) await tick();
  assert.equal(created.token, 'link-sandbox-abc');
  assert.equal(created.receivedRedirectUri, href);
  const ex = calls.find((c) => c.url === '/api/exchange');
  assert.ok(ex && ex.method === 'POST');
  assert.equal(ex.body, '{"public_token":"public-sandbox-1"}');
  assert.equal(win.location.assigned, '/#/settings');
  assert.deepEqual([...win.storage.keys()].filter((k) => k !== 'bb-theme'), [], 'no token in browser storage');
});

test('oauth-return: an expired or missing token (404) says so and links nothing', async () => {
  const calls = [];
  const win = makeWindow({ fetch: async (url, init) => { calls.push({ url, method: init.method }); return json(404, { error: 'not found' }); } });
  win.location.search = '?oauth_state_id=x';
  win.location.href = 'https://app.test/oauth-return?oauth_state_id=x';
  win.Plaid = { create() { throw new Error('should not open'); } };
  const msg = win.document.createElement('p'); msg.id = 'oauth-msg'; win.document.body.appendChild(msg);
  loadScripts(win, ['js/ui/theme.js', 'js/api.js', 'js/ui/components.js', 'js/plaid-link.js', 'js/oauth-return.js']);
  for (let i = 0; i < 6; i++) await tick();
  assert.match(msg.textContent, /expired/);
  assert.ok(!calls.some((c) => c.method === 'POST'));
});

test('Link onSuccess: GET /api/items failing keeps the public token and asks first; yes exchanges, no exits', async () => {
  const run = async (answer) => {
    const calls = [];
    const win = makeWindow({
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body });
        if (url === '/api/link-token') return json(200, { link_token: 'link-sandbox-abc' });
        if (url === '/api/items') return json(500, { error: 'items failed' });
        if (url === '/api/exchange') return json(200, { itemId: 'item9' });
        return json(404, { error: 'not found' });
      },
    });
    win.Plaid = { create(cfg) { return { open() { cfg.onSuccess('public-sandbox-1', { institution: { name: 'Bank' }, accounts: [] }); }, destroy() {} }; } };
    const toast = win.document.createElement('div'); toast.id = 'toast'; win.document.body.appendChild(toast);
    loadScripts(win, ['js/ui/theme.js', 'js/api.js', 'js/ui/components.js', 'js/plaid-link.js']);
    const p = win.FD.plaidLink.open({});
    for (let i = 0; i < 6; i++) await tick();
    const modal = win.document.body.find((n) => n.className === 'modal');
    assert.ok(modal, 'asks before linking');
    assert.match(modal.textContent, /Link without the duplicate check\?/);
    assert.ok(!calls.some((c) => c.url === '/api/exchange'), 'nothing exchanged yet');
    const btn = modal.find((n) => n.tagName === 'BUTTON' && n.textContent === (answer ? 'Link anyway' : 'Don’t link'));
    btn.dispatch('click');
    const out = await p;
    return { out, calls };
  };
  const yes = await run(true);
  assert.equal(yes.out.status, 'linked');
  const ex = yes.calls.find((c) => c.url === '/api/exchange');
  assert.equal(ex.body, '{"public_token":"public-sandbox-1"}');
  const no = await run(false);
  assert.equal(no.out.status, 'cancelled');
  assert.ok(!no.calls.some((c) => c.url === '/api/exchange'));
});
