// Task 13: the Finance pages loaded in vm against the stub DOM, talking to the REAL
// api/data, api/decide and api/csv handlers over an in-memory repo. Every body the
// pages see is a real server body, so these tests cover R7 (re-fetch after every
// decision), drawer sums, escaping, the CSV dialog, the §9.5 migration and boot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeWindow, loadScripts, indexScripts } from './helpers-dom.js';
import { fakeRepo, mkRes } from './helpers-fake.js';

process.env.SESSION_SECRET = 'test-secret';
const { signSession } = await import('../lib/session.js');
const dataApi = (await import('../api/data.js')).makeHandler;
const decideApi = (await import('../api/decide.js')).makeHandler;
const csvApi = (await import('../api/csv.js')).makeHandler;

const EVIL = '<img src=x onerror=alert(1)>';
const NOW = Date.parse('2026-12-21T12:00:00Z');
const PFC_CARD = 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT';

const tx = (o) => ({ accountId: 'chk', source: 'plaid', date: '2026-12-10', authorizedDate: null, name: 'Cafe', merchantName: null,
  originalDescription: null, amount: -10, pfcPrimary: null, pfcDetailed: null, pending: false, pendingTransactionId: null,
  counterpartyName: null, hintCategory: null, ...o });

function seed() {
  return {
    accounts: [
      { id: 'chk', itemId: 'i1', name: 'Checking', mask: '1234', role: 'checking', hidden: false, currentBalance: 1500, balanceAsOf: '2026-12-21T10:00:00Z' },
      { id: 'visa', itemId: 'i1', name: 'Visa', mask: '4417', role: 'credit', hidden: false, currentBalance: 320.5, balanceAsOf: '2026-12-21T10:00:00Z' },
      { id: 'ven', itemId: 'i1', name: 'Venmo', mask: null, role: 'venmo', hidden: false, currentBalance: 0 },
    ],
    txs: [
      tx({ id: 'pay', date: '2026-12-01', name: 'ACME PAYROLL', amount: 2000, pfcPrimary: 'INCOME' }),
      tx({ id: 'c1', date: '2026-12-05', name: 'Pizza Place', merchantName: 'Pizza Place', amount: -60, pfcPrimary: 'FOOD_AND_DRINK' }),
      tx({ id: 'c2', date: '2026-12-06', name: 'Tiny Shop', merchantName: 'Tiny Shop', amount: -10, pfcPrimary: 'GENERAL_MERCHANDISE' }),
      tx({ id: 's1', accountId: 'visa', date: '2026-12-03', name: 'Starbucks', merchantName: 'Starbucks', amount: -4.33, pfcPrimary: 'FOOD_AND_DRINK' }),
      tx({ id: 's2', accountId: 'visa', date: '2026-12-03', name: 'Starbucks', merchantName: 'Starbucks', amount: -4.33, pfcPrimary: 'FOOD_AND_DRINK', pending: true }),
      tx({ id: 'e1', date: '2026-12-08', name: EVIL, merchantName: EVIL, amount: -7, pfcPrimary: 'GENERAL_MERCHANDISE' }),
      tx({ id: 'cp', date: '2026-12-09', name: 'Payment to Chase card', amount: -100, pfcDetailed: PFC_CARD }),
      tx({ id: 'n1', date: '2026-11-15', name: 'Pizza Place', merchantName: 'Pizza Place', amount: -25, pfcPrimary: 'FOOD_AND_DRINK' }),
      tx({ id: 'v1', accountId: 'ven', date: '2026-12-07', name: 'pizza ' + EVIL, counterpartyName: EVIL, amount: 20 }),
      tx({ id: 'v2', accountId: 'ven', date: '2026-12-07', name: 'rent', counterpartyName: 'Sam Lee', amount: 65 }),
    ],
    goal: { name: EVIL, target: 1000, startDate: '2026-12-01' },
    review: [{ id: 1, row: { date: '2026-12-03', description: EVIL, merchant: EVIL, amount: -4.33, dedupeKey: 'k1', accountId: 'visa' }, candidateTxId: 's1', resolved: null }],
  };
}

function server(over = {}) {
  const repo = fakeRepo({ ...seed(), ...over });
  repo.getState = async (k) => (k === 'last_sync_at:plaid' ? new Date(NOW - 3600e3).toISOString() : null);
  repo.getTransactionsByAccount = async (id) => repo.s.txs.filter((t) => t.accountId === id).map((t) => ({ ...t }));
  repo.addCsvReview = async (row, candidateTxId) => { repo.s.review.push({ id: repo.s.review.length + 100, row, candidateTxId, resolved: null }); };
  const handlers = {
    '/api/data': dataApi({ repo, now: () => NOW }),
    '/api/decide': decideApi({ repo, now: () => NOW }),
    '/api/csv': csvApi({ repo }),
  };
  return { repo, handlers };
}

const reply = (status, body) => ({
  status, ok: status < 300,
  headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

/* Boot every index.html script against the fake server. opts.sync(method, n) can
   override /api/sync; opts.intercept(url, init) can answer first. */
function boot({ hash = '#/finance/dashboard', srv = server(), sync, intercept, storage, fastTimers } = {}) {
  const calls = [];
  const cookie = `bb_session=${signSession(Date.now())}`;
  let syncPosts = 0;
  const win = makeWindow({
    hash,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (intercept) { const r = await intercept(url, init); if (r) return r; }
      if (url === '/api/sync') {
        if (sync) return sync(init.method, init.method === 'POST' ? ++syncPosts : 0);
        return reply(200, { lastSyncAt: new Date(NOW - 3600e3).toISOString(), stale: false, sources: [] });
      }
      if (url === '/api/items') return reply(200, []);
      const path = url.split('?')[0];
      const h = srv.handlers[path];
      if (!h) return reply(404, { error: 'not found' });
      const req = { method: init.method, url, headers: { cookie, host: 'bb.test', origin: 'http://bb.test', 'content-type': init.headers['content-type'] },
        body: init.body ? JSON.parse(init.body) : undefined };
      const res = mkRes();
      await h(req, res);
      return reply(res.statusCode, res.body ? JSON.parse(res.body) : undefined);
    },
  });
  for (const [k, v] of Object.entries(storage || {})) win.localStorage.setItem(k, v);
  if (fastTimers) {
    win.delays = [];
    win.setTimeout = (fn, ms) => { win.delays.push(ms); return setTimeout(fn, 0); };
  }
  for (const id of ['skip-link', 'nav-sections', 'subnav', 'main', 'toast', 'sync-status', 'to-sort-badge', 'nav-settings']) {
    const n = win.document.createElement(id === 'main' ? 'main' : id === 'skip-link' ? 'a' : 'div');
    n.id = id;
    win.document.body.appendChild(n);
  }
  const FD = loadScripts(win, indexScripts());
  return { win, FD, calls, srv, $: (id) => win.document.getElementById(id) };
}

async function ready(opts) {
  const b = boot(opts);
  await settle();
  await b.FD.app.setMonth('2026-12');
  await settle();
  return b;
}

const go = async (b, hash) => { b.win.location.hash = hash; b.FD.router.render(); await settle(); };
const byText = (root, tag, re) => root.find((n) => n.tagName === tag && (typeof re === 'string' ? n.textContent === re : re.test(n.textContent)));
const drawerLayer = (win) => win.document.body.find((n) => n.className === 'drawer-layer');

/* Every Fig in a dashboard body, with its path. */
function figs(o, path = 'dashboard', out = []) {
  if (o && typeof o === 'object') {
    if (Array.isArray(o.txIds) && 'total' in o) out.push({ path, fig: o });
    for (const [k, v] of Object.entries(o)) if (k !== 'txIds') figs(v, path + '.' + k, out);
  }
  return out;
}
const at = (o, path) => path.split('.').slice(1).reduce((x, k) => (x == null ? x : x[k]), o);

/* ------------------------------------------------------------------ tests */

test('dashboard: four sections render with numbers; heroes use Palette A classes', async () => {
  const b = await ready();
  const main = b.$('main');
  for (const id of ['fin-income', 'fin-spending', 'fin-goes', 'fin-stand']) assert.ok(main.find((n) => n.id === id), id);
  const heroes = main.findAll((n) => /hero-number/.test(n.className));
  assert.ok(heroes.some((n) => n.className === 'hero-number income' && n.textContent === '$2,000.00'), 'income hero');
  const d = b.FD.app.state.data.dashboard;
  const spend = b.FD.ui.money(d.spending.vsLast.total.cur.total);
  assert.ok(heroes.some((n) => n.className === 'hero-number spending' && n.textContent === spend), 'spending hero');
  assert.ok(main.find((n) => n.className === 'bar-track' && /^--c:#/.test(n.getAttribute('style') || '')), 'merchant bars carry --c');
  assert.ok(main.textContent.includes('$320.50 owed'), 'credit balance shown as owed');
  assert.ok(main.textContent.includes('$1,500.00'));
  assert.ok(main.findAll((n) => n.tagName === 'SECTION' && /\bcard\b/.test(n.className)).length >= 8, 'cards');
});

test('dashboard: every figure and chart mark opens a drawer whose Σ net equals it', async () => {
  const b = await ready();
  const main = b.$('main');
  const clickable = main.findAll((n) => (n.getAttribute('data-fig') === '1' || /is-clickable/.test(n.className)) && (n.listeners.click || []).length);
  assert.ok(clickable.length >= 15, 'found ' + clickable.length + ' clickable figures');
  let opened = 0;
  for (const n of clickable) {
    n.dispatch('click');
    const layer = drawerLayer(b.win);
    assert.ok(layer, 'drawer for ' + n.textContent);
    assert.equal(layer.find((x) => x.className === 'drawer-warn'), null, 'Σ net ≠ figure for ' + n.textContent);
    assert.ok(!layer.allHTML.includes('<img'));
    opened += 1;
  }
  assert.equal(opened, clickable.length);
  // The goal drawer is signed (income up, spending down) and still matches saved.total.
  const goal = main.find((n) => /goal-saved/.test(n.className));
  goal.dispatch('click');
  const saved = b.FD.app.state.data.dashboard.goal.saved.total;
  assert.equal(drawerLayer(b.win).find((x) => x.className === 'drawer-sum').textContent, b.FD.ui.money(saved));
});

test('dashboard: Weekly/Monthly toggle swaps the series; merchants toggle to the year', async () => {
  const b = await ready();
  const main = b.$('main');
  const weekly = byText(main, 'BUTTON', 'Weekly');
  weekly.dispatch('click');
  const svg = () => main.find((n) => n.tagName === 'SVG' && /Spending per/.test(n.getAttribute('aria-label') || ''));
  assert.match(svg().getAttribute('aria-label'), /26 weeks/);
  assert.equal(svg().findAll((n) => /\bplot-hit\b/.test(n.className)).length, 26);
  byText(main, 'BUTTON', 'Monthly').dispatch('click');
  assert.match(svg().getAttribute('aria-label'), /12 months/);
  assert.equal(svg().findAll((n) => /\bplot-hit\b/.test(n.className)).length, 12);
  byText(main, 'BUTTON', 'This year').dispatch('click');
  const pizza = main.find((n) => /merchant-row/.test(n.className) && n.textContent.includes('Pizza Place'));
  assert.ok(pizza.textContent.includes('$85.00'), 'year includes November');
  assert.ok(pizza.textContent.includes('2 visits'));
});

test('dashboard: untrusted merchant, person, memo and goal names stay text', async () => {
  const b = await ready();
  for (const hash of ['#/finance/dashboard', '#/finance/ledger', '#/finance/to-sort']) {
    await go(b, hash);
    const main = b.$('main');
    assert.ok(main.textContent.includes(EVIL), hash + ' shows the string');
    assert.ok(!b.win.document.body.allHTML.includes('<img'), hash + ' never as HTML');
  }
});

test('R7: excluding a row re-fetches /api/data and every figure that held it drops', async () => {
  const b = await ready();
  const before = b.FD.app.state.data;
  const holding = figs(before.dashboard).filter((x) => x.fig.txIds.includes('c1'));
  assert.ok(holding.length >= 6, 'c1 sits in ' + holding.length + ' figures');
  const dataGets = () => b.calls.filter((c) => c.url.startsWith('/api/data')).length;
  const gets = dataGets();

  await go(b, '#/finance/ledger');
  const row = b.$('main').find((n) => n.tagName === 'TR' && n.getAttribute('data-id') === 'c1');
  row.find((n) => n.className === 'x-btn').dispatch('click');
  await settle();

  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').map((c) => c.body), [{ type: 'exclude', txId: 'c1', excluded: true }]);
  assert.equal(dataGets(), gets + 1, 'one fresh GET /api/data');
  const after = b.FD.app.state.data;
  assert.notEqual(after, before, 'a new body, not a patched one');
  assert.equal(after.rows.find((r) => r.id === 'c1').kind, 'excluded');
  for (const { path, fig } of holding) {
    const now = at(after.dashboard, path);
    assert.ok(now, path);
    // goal.saved is signed (income − spending, R13): dropping a $60 charge raises it by $60.
    if (path === 'dashboard.goal.saved') assert.equal(Math.round(now.total * 100) - Math.round(fig.total * 100), 6000, path);
    else assert.ok(now.total < fig.total, `${path}: ${now.total} < ${fig.total}`);
  }
  assert.equal(figs(after.dashboard).filter((x) => x.fig.txIds.includes('c1')).length, 0, 'no stale figure holds c1');

  // The ledger re-rendered from the fresh body: the row is greyed with ↺.
  const row2 = b.$('main').find((n) => n.tagName === 'TR' && n.getAttribute('data-id') === 'c1');
  assert.match(row2.className, /is-off/);
  assert.equal(row2.find((n) => n.className === 'x-btn').textContent, '↺');

  // The dashboard shows the new totals, and no old one.
  await go(b, '#/finance/dashboard');
  const main = b.$('main');
  const oldSpend = b.FD.ui.money(before.dashboard.spending.vsLast.total.cur.total);
  const newSpend = b.FD.ui.money(after.dashboard.spending.vsLast.total.cur.total);
  const hero = main.find((n) => n.className === 'hero-number spending');
  assert.equal(hero.textContent, newSpend);
  assert.notEqual(oldSpend, newSpend);
  assert.ok(!main.findAll((n) => /fig-btn|hero-number/.test(n.className)).some((n) => n.textContent === oldSpend), 'old total gone');
  assert.ok(!main.find((n) => /merchant-row/.test(n.className) && n.textContent.includes('Pizza Place')), 'merchant with only that row is gone this month');
});

test('to sort: Link to the suggestion, then a 422 shows "Only $X left on that charge"', async () => {
  const b = await ready({ hash: '#/finance/to-sort' });
  const main = () => b.$('main');
  const cards = main().findAll((n) => /sort-card--in/.test(n.className));
  assert.equal(cards.length, 2);
  // v2 (65) has no charge big enough; pick c1 (60) by hand → 422.
  const rent = cards.find((c) => c.textContent.includes('Sam Lee'));
  byText(rent, 'BUTTON', 'Pick another charge').dispatch('click');
  const search = rent.find((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'search');
  search.value = 'pizza';
  search.dispatch('input');
  const pick = rent.findAll((n) => n.className === 'pick-row');
  assert.ok(pick.length >= 1);
  assert.ok(pick.every((p) => p.textContent.toLowerCase().includes('pizza')));
  pick.find((p) => p.textContent.includes('2026-12-05')).dispatch('click');
  await settle();
  const alert = rent.find((n) => n.className === 'sort-alert');
  assert.equal(alert.hidden, false);
  assert.equal(alert.textContent, 'Only $60.00 left on that charge');
  assert.deepEqual(b.srv.repo.s.reimbs, [], 'nothing linked');

  // v1 (20) suggests c1; one tap links it, and the fresh body drops it from To sort.
  const pizzaCard = cards.find((c) => c.textContent.includes(EVIL));
  const link = pizzaCard.find((n) => n.tagName === 'BUTTON' && /^Link to Pizza Place/.test(n.textContent));
  link.dispatch('click');
  await settle();
  assert.deepEqual(b.srv.repo.s.reimbs, [{ venmoTxId: 'v1', chargeTxId: 'c1' }]);
  assert.equal(main().findAll((n) => /sort-card--in/.test(n.className)).length, 1);
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === 'c1').net, 40);
});

test('to sort: Income with a name, Ignore, and the CSV review pair', async () => {
  const b = await ready({ hash: '#/finance/to-sort' });
  let main = b.$('main');
  const rent = main.findAll((n) => /sort-card--in/.test(n.className)).find((c) => c.textContent.includes('Sam Lee'));
  const name = rent.find((n) => n.tagName === 'INPUT' && /optional/.test(n.getAttribute('aria-label') || ''));
  name.value = 'Rent share';
  byText(rent, 'BUTTON', 'Income').dispatch('click');
  await settle();
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'incomeName', txId: 'v2', name: 'Rent share' });
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === 'v2').incomeSourceName, 'Rent share');

  main = b.$('main');
  const csv = main.find((n) => /sort-card--csv/.test(n.className));
  assert.ok(csv.textContent.includes('From your CSV') && csv.textContent.includes('Already in Bank Brief'));
  assert.ok(csv.textContent.includes('Starbucks'));
  byText(csv, 'BUTTON', 'Keep both').dispatch('click');
  await settle();
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'csvReview', id: 1, resolution: 'kept' });
  assert.ok(!b.$('main').find((n) => /sort-card--csv/.test(n.className)), 'resolved entry gone after re-fetch');

  const pizza = b.$('main').find((n) => /sort-card--in/.test(n.className));
  byText(pizza, 'BUTTON', 'Ignore').dispatch('click');
  await settle();
  assert.match(b.$('main').textContent, /Nothing to sort/);
  assert.equal(b.$('to-sort-badge').hidden, true);
});

test('R22: mark a deposit Income, then undo it from the drawer: it is back in To sort', async () => {
  const b = await ready({ hash: '#/finance/to-sort' });
  const rent = b.$('main').findAll((n) => /sort-card--in/.test(n.className)).find((c) => c.textContent.includes('Sam Lee'));
  byText(rent, 'BUTTON', 'Income').dispatch('click');
  await settle();
  let data = b.FD.app.state.data;
  assert.equal(data.rows.find((r) => r.id === 'v2').kind, 'income');
  assert.equal(data.rows.find((r) => r.id === 'v2').sortState, 'income');
  assert.ok(!data.toSort.some((r) => r.id === 'v2'));
  const before = data.dashboard.income.month.total;

  await go(b, '#/finance/dashboard');
  b.$('main').find((n) => n.className === 'hero-number income').parentNode.dispatch('click');
  let layer = drawerLayer(b.win);
  const undoRow = layer.findAll((n) => n.tagName === 'TR').find((tr) => tr.textContent.includes('Sam Lee'));
  const undo = byText(undoRow, 'BUTTON', 'Back to To sort');
  assert.ok(undo, 'undo offered on the sorted deposit');
  assert.equal(layer.findAll((n) => /drawer-undo/.test(n.className)).length, 1, 'payroll (rule income) has no undo');
  const gets = b.calls.filter((c) => c.url.startsWith('/api/data')).length;
  undo.dispatch('click');
  await settle();

  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'sort', txId: 'v2', action: 'undo' });
  assert.equal(b.calls.filter((c) => c.url.startsWith('/api/data')).length, gets + 1, 'R7 re-fetch');
  data = b.FD.app.state.data;
  assert.ok(data.toSort.some((r) => r.id === 'v2'), 'back in To sort');
  assert.equal(data.dashboard.income.month.total, before - 65);
  layer = drawerLayer(b.win);
  assert.ok(layer, 'drawer re-opened from the fresh body');
  assert.ok(!layer.textContent.includes('Sam Lee'));
  assert.equal(layer.find((n) => n.className === 'drawer-warn'), null);
  assert.equal(layer.find((n) => n.className === 'drawer-sum').textContent, b.FD.ui.money(before - 65));
  assert.equal(b.$('main').find((n) => n.className === 'hero-number income').textContent, b.FD.ui.money(before - 65));
  await go(b, '#/finance/to-sort');
  assert.ok(b.$('main').findAll((n) => /sort-card--in/.test(n.className)).some((c) => c.textContent.includes('Sam Lee')));
});

test('R22: Include again from a Ledger row drawer; no Reset category (decide cannot clear one)', async () => {
  const b = await ready({ hash: '#/finance/ledger' });
  const tr = (id) => b.$('main').find((n) => n.tagName === 'TR' && n.getAttribute('data-id') === id);
  const sel = tr('c2').find((n) => n.tagName === 'SELECT');
  sel.value = 'travel';
  sel.dispatch('change');
  await settle();
  tr('c1').find((n) => n.className === 'x-btn').dispatch('click');
  await settle();
  tr('c1').find((n) => /tx-open/.test(n.className)).dispatch('click');
  let layer = drawerLayer(b.win);
  byText(layer, 'BUTTON', 'Include again').dispatch('click');
  await settle();
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'exclude', txId: 'c1', excluded: false });
  layer = drawerLayer(b.win);
  assert.ok(layer.find((n) => /kind-chip kind-spending/.test(n.className)), 'drawer shows the fresh row');
  assert.equal(layer.findAll((n) => /drawer-undo/.test(n.className)).length, 0);
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === 'c1').kind, 'spending');
  assert.ok(!/is-off/.test(tr('c1').className || ''));

  tr('c2').find((n) => /tx-open/.test(n.className)).dispatch('click');
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === 'c2').userCategory, 'travel');
  assert.equal(drawerLayer(b.win).findAll((n) => /drawer-undo/.test(n.className)).length, 0, 'no Reset category');
});

test('ledger: kind badge, pending, reason on hover, Paid card marker, category, name income, no controls on fees', async () => {
  const srv = server();
  srv.repo.s.accounts.push({ id: 'ven2', itemId: 'i1', name: 'Venmo 2', role: 'venmo', hidden: false });
  srv.repo.s.txs.push(
    tx({ id: 'o', date: '2026-12-12', amount: -100, name: 'Venmo transfer', pfcPrimary: 'TRANSFER_OUT' }),
    tx({ id: 'i', accountId: 'ven2', date: '2026-12-12', amount: 99, name: 'Standard transfer' }));
  const b = await ready({ hash: '#/finance/ledger', srv });
  const main = b.$('main');
  const tr = (id) => main.find((n) => n.tagName === 'TR' && n.getAttribute('data-id') === id);
  assert.ok(tr('cp').className.includes('row-marker'));
  assert.ok(tr('cp').textContent.includes('Paid card — $100.00'));
  assert.ok(tr('s2').find((n) => n.className === 'pending-chip'), 'pending marker');
  assert.ok(tr('c1').find((n) => n.className === 'cell-merchant').getAttribute('title'), 'reason on hover');
  assert.ok(tr('c1').find((n) => /kind-chip kind-spending/.test(n.className)));
  const fee = tr('fee:o');
  assert.ok(fee, 'fee row listed');
  assert.equal(fee.find((n) => n.className === 'x-btn'), null);
  assert.equal(fee.find((n) => n.tagName === 'SELECT'), null);

  const sel = tr('c2').find((n) => n.tagName === 'SELECT');
  sel.value = 'groceries';
  sel.dispatch('change');
  await settle();
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'category', txId: 'c2', category: 'groceries' });
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === 'c2').category, 'groceries');

  const payRow = b.$('main').find((n) => n.tagName === 'TR' && n.getAttribute('data-id') === 'pay');
  byText(payRow, 'BUTTON', 'Name this income').dispatch('click');
  const form = payRow.find((n) => n.tagName === 'FORM');
  form.find((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'text').value = 'Acme';
  form.dispatch('submit');
  await settle();
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').at(-1).body, { type: 'incomeName', txId: 'pay', name: 'Acme', applyToSimilar: false });
  await go(b, '#/finance/dashboard');
  assert.ok(b.$('main').find((n) => n.className === 'fig-row-name' && n.textContent === 'Acme'));
});

test('csv dialog: new CSV-only account, rows carry incomeHint/isCardPayment, report lists present and To sort', async () => {
  const b = await ready({ hash: '#/finance/ledger' });
  byText(b.$('main'), 'BUTTON', 'Upload CSV').dispatch('click');
  const dlg = b.win.document.body.find((n) => /csv-dialog/.test(n.className));
  assert.ok(dlg);
  const select = dlg.find((n) => n.tagName === 'SELECT');
  select.value = '__new';
  select.dispatch('change');
  dlg.find((n) => n.tagName === 'INPUT' && /New CSV-only/.test(n.getAttribute('aria-label') || '')).value = 'Chase checking CSV';
  const text = fs.readFileSync('sample/chase-checking.csv', 'utf8');
  await b.FD.finance.csvUpload.importTexts([{ name: 'chase-checking.csv', text }]);
  await settle();

  const post = b.calls.find((c) => c.url === '/api/csv');
  assert.equal(post.body.newAccountName, 'Chase checking CSV');
  assert.equal(post.body.accountId, undefined);
  const rows = post.body.rows;
  assert.equal(rows.length, 19);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), ['amount', 'category', 'date', 'dedupeKey', 'description', 'incomeHint', 'isCardPayment', 'kind', 'merchant']);
    assert.equal(typeof r.incomeHint, 'boolean');
    assert.equal(typeof r.isCardPayment, 'boolean');
  }
  assert.equal(rows.find((r) => /PAYROLL/.test(r.description)).incomeHint, true);
  assert.equal(rows.find((r) => /Payment to Chase card/.test(r.description)).isCardPayment, true);
  assert.match(dlg.textContent, /19 added · Already present \(0\) · Sent to To sort \(0\)/);
  assert.ok(b.FD.app.state.data.accounts.some((a) => a.id === 'csv:chase-checking-csv'), 'fresh data after upload');

  // The same file again: every row is listed as already present, none added.
  assert.equal(select.value, 'csv:chase-checking-csv', 'the new account is now picked');
  await b.FD.finance.csvUpload.importTexts([{ name: 'chase-checking.csv', text }]);
  await settle();
  assert.equal(b.calls.filter((c) => c.url === '/api/csv').at(-1).body.accountId, 'csv:chase-checking-csv');
  assert.match(dlg.textContent, /0 added · Already present \(19\)/);
  const present = dlg.find((n) => n.className === 'csv-present');
  assert.equal(present.findAll((n) => n.tagName === 'LI').length, 19);
});

test('csv dialog: a file over 10,000 rows is refused with a message and nothing is sent', async () => {
  const b = await ready({ hash: '#/finance/ledger' });
  b.FD.finance.csvUpload.open();
  const dlg = b.win.document.body.find((n) => /csv-dialog/.test(n.className));
  const lines = ['Date,Description,Amount'];
  for (let i = 0; i < 10001; i++) lines.push(`12/0${1 + (i % 9)}/2026,Shop ${i},-1.00`);
  await b.FD.finance.csvUpload.importTexts([{ name: 'big.csv', text: lines.join('\n') }]);
  assert.equal(b.calls.filter((c) => c.url === '/api/csv').length, 0);
  assert.match(dlg.textContent, /10,001 rows; the limit is 10,000 per upload\. Nothing was sent/);
});

function oldBrowserData() {
  const win = makeWindow();
  const FD = loadScripts(win, ['js/config.js', 'js/csv.js', 'js/parse.js', 'js/classify.js']);
  const res = FD.parse.parseFile(fs.readFileSync('sample/chase-checking.csv', 'utf8'), 'chase-checking.csv');
  const txs = JSON.parse(JSON.stringify(res.transactions.slice(0, 5).map((t) => FD.classify.classify(t))));
  return { txs, excluded: [txs[1].id, 'stale-id'] };
}

test('§9.5 migration: banner, /api/csv into "Imported from browser", exclusions carried, fd.* cleared', async () => {
  const old = oldBrowserData();
  const storage = { 'fd.transactions.v1': JSON.stringify(old.txs), 'fd.exclusions.v1': JSON.stringify(old.excluded), 'fd.session.v1': '{"access_token":"x"}' };
  const b = await ready({ storage });
  const banner = b.$('main').find((n) => /banner/.test(n.className));
  assert.ok(banner.textContent.includes('Move 5 transactions from this browser into Bank Brief'));
  assert.match(banner.textContent, /separate from your linked banks, so months that overlap a linked bank may show twice\. Exclude the extra rows/);
  byText(banner, 'BUTTON', 'Move them').dispatch('click');
  await settle(10);

  const csv = b.calls.filter((c) => c.url === '/api/csv');
  assert.equal(csv.length, 1);
  assert.equal(csv[0].body.newAccountName, 'Imported from browser');
  assert.equal(csv[0].body.rows.length, 5);
  const want = 'csv:csv:imported-from-browser:' + old.txs[1].dedupeKey;
  assert.deepEqual(b.calls.filter((c) => c.url === '/api/decide').map((c) => c.body), [{ type: 'exclude', txId: want, excluded: true }]);
  assert.equal(b.FD.app.state.data.rows.find((r) => r.id === want).kind, 'excluded');
  assert.deepEqual([...b.win.storage.keys()].filter((k) => k.startsWith('fd.')), [], 'old keys cleared');
  assert.match(b.$('main').textContent, /5 added, 0 already present, 0 sent to To sort\. 1 excluded mark carried over/);
});

test('§9.5 migration: a failed call keeps the old data and says so', async () => {
  const old = oldBrowserData();
  const storage = { 'fd.transactions.v1': JSON.stringify(old.txs), 'fd.exclusions.v1': JSON.stringify(old.excluded) };
  const b = await ready({ storage, intercept: (url) => (url === '/api/decide' ? reply(500, { error: 'decide failed' }) : null) });
  byText(b.$('main').find((n) => /banner/.test(n.className)), 'BUTTON', 'Move them').dispatch('click');
  await settle(10);
  assert.ok(b.win.storage.has('fd.transactions.v1') && b.win.storage.has('fd.exclusions.v1'), 'kept');
  assert.match(b.$('main').textContent, /The move stopped: .*Your old data is still in this browser/);
});

test('boot: stale → "Syncing…", POST with 409 retried every 5 s up to 3 times, then GET /api/data', async () => {
  const stale = (m, n) => (m === 'GET' ? reply(200, { lastSyncAt: null, stale: true, sources: [] }) : n <= 2 ? reply(409, { error: 'sync running' }) : reply(200, { results: {} }));
  const b = boot({ sync: stale, fastTimers: true });
  await tick();
  assert.match(b.$('sync-status').textContent, /Syncing…/);
  assert.match(b.$('main').textContent, /Syncing your accounts…/);
  await b.FD.app.booted;
  const seq = b.calls.map((c) => c.method + ' ' + c.url.split('?')[0]);
  assert.deepEqual(seq.slice(0, 5), ['GET /api/sync', 'POST /api/sync', 'POST /api/sync', 'POST /api/sync', 'GET /api/data']);
  assert.deepEqual(b.win.delays.filter((d) => d === 5000).length, 2);
  assert.equal(seq.filter((s) => s === 'POST /api/sync').length, 3, 'no double sync');

  const busy = (m) => (m === 'GET' ? reply(200, { lastSyncAt: null, stale: true, sources: [] }) : reply(409, { error: 'sync running' }));
  const c = boot({ sync: busy, fastTimers: true });
  await c.FD.app.booted;
  assert.equal(c.calls.filter((x) => x.method === 'POST').length, 4, 'one try + 3 retries');
  assert.ok(c.calls.some((x) => x.url.startsWith('/api/data')), 'data still loads');

  const fresh = boot();
  await fresh.FD.app.booted;
  assert.equal(fresh.calls.filter((x) => x.method === 'POST').length, 0, 'not stale → no sync');
});

test('skip link focuses #main without touching the route', async () => {
  const b = await ready();
  const before = b.win.location.hash;
  b.$('skip-link').dispatch('click');
  assert.equal(b.win.document.activeElement, b.$('main'));
  assert.equal(b.win.location.hash, before);
});

test('settings: a background reload keeps a half-typed form', async () => {
  const b = await ready({ hash: '#/settings' });
  const input = () => b.$('main').find((n) => n.tagName === 'INPUT' && n.getAttribute('aria-label') === 'Goal name');
  const first = input();
  first.value = 'half typ';
  first.dispatch('input');
  await b.FD.app.reload();
  assert.equal(input(), first, 'not re-rendered while dirty');
  assert.equal(input().value, 'half typ');
  b.FD.router.render();                         // an explicit render (e.g. after its own save) starts fresh
  assert.notEqual(input(), first);
  await b.FD.app.reload();
  const again = input();
  await b.FD.app.reload();
  assert.notEqual(input(), again, 'clean form follows the fresh data');
});

test('no FD.trends anywhere, finance.css uses tokens only', () => {
  assert.ok(!fs.existsSync('js/trends.js'));
  for (const f of [...indexScripts(), 'index.html']) assert.ok(!/FD\.trends|trends\.js/.test(fs.readFileSync(f, 'utf8')), f);
  const css = fs.readFileSync('css/finance.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'no raw hex in finance.css');
  assert.ok(!/rgba?\(\s*\d/.test(css), 'no raw rgb in finance.css');
});

test('sync toast: "Synced." only when every item synced; failures say so, even on a quiet boot sync', async () => {
  const okBody = { ok: true, synced: 1, failed: 0, results: { plaid: [{ itemId: 'i1', status: 'ok' }] } };
  const badBody = { ok: false, synced: 1, failed: 1, results: { plaid: [{ itemId: 'i1', status: 'ok' }, { itemId: 'i2', status: 'error', errorCode: 'INSTITUTION_DOWN' }] } };
  const fresh = (m) => (m === 'GET' ? reply(200, { lastSyncAt: new Date(NOW - 3600e3).toISOString(), stale: false, sources: [] }) : null);

  let b = await ready({ sync: (m) => fresh(m) || reply(200, okBody) });
  await b.FD.app.runSync();
  assert.equal(b.$('toast').textContent, 'Synced.');

  b = await ready({ sync: (m) => fresh(m) || reply(200, badBody) });
  await b.FD.app.runSync();
  assert.match(b.$('toast').textContent, /^Sync finished with errors: 1 connection did not sync/);
  assert.ok(!/^Synced\./.test(b.$('toast').textContent));

  const stale = (m) => (m === 'GET' ? reply(200, { lastSyncAt: null, stale: true, sources: [] }) : reply(200, { ...badBody, synced: 0, failed: 2 }));
  b = boot({ sync: stale, fastTimers: true });
  await b.FD.app.booted;
  assert.match(b.$('toast').textContent, /^Sync finished with errors: 2 connections did not sync/);
});

test('settings: an error item shows a "Sync error" pill with its code; ITEM_* codes offer Re-login', async () => {
  const items = [
    { itemId: 'i1', institutionName: 'Bank One', status: 'error', errorCode: 'INSTITUTION_DOWN', lastSyncedAt: null, accounts: [] },
    { itemId: 'i2', institutionName: 'Bank Two', status: 'error', errorCode: 'ITEM_LOCKED', lastSyncedAt: null, accounts: [] },
    { itemId: 'i3', institutionName: 'Bank Three', status: 'ok', errorCode: null, lastSyncedAt: null, accounts: [] },
  ];
  const b = await ready({ hash: '#/settings', intercept: (url, init) => (url === '/api/items' && init.method === 'GET' ? reply(200, items) : null) });
  await settle();
  const cards = b.$('main').find((n) => n.className === 'conn-list').children;
  assert.equal(cards.length, 3);
  const pill = (c) => c.find((n) => /status-pill/.test(n.className));
  const relogin = (c) => c.find((n) => n.tagName === 'BUTTON' && n.textContent === 'Re-login');
  assert.equal(pill(cards[0]).textContent, 'Sync error · INSTITUTION_DOWN');
  assert.match(pill(cards[0]).className, /status-err/);
  assert.ok(!relogin(cards[0]), 'a bank outage is not fixed by logging in again');
  assert.equal(pill(cards[1]).textContent, 'Sync error · ITEM_LOCKED');
  assert.ok(relogin(cards[1]), 'ITEM_* offers update mode');
  assert.equal(pill(cards[2]).textContent, 'OK');
  assert.ok(!relogin(cards[2]));
});

test('errText: the link rejection reason wins over remaining (which the server always sends)', async () => {
  const b = await ready();
  const t = b.FD.finance.util.errText;
  const e = (reason, remaining) => ({ status: 422, reason, remaining, message: 'link rejected' });
  assert.equal(t(e('charge_not_found', 0)), 'That charge is no longer there — refresh.');
  assert.equal(t(e('not_a_charge', 0)), "That row can't be linked: it is not a charge.");
  assert.match(t(e('too_much', 12.5)), /^Only \$12\.50 left on that charge$/);
  assert.match(t(e(null, 3)), /^Only \$3\.00 left on that charge$/);
  assert.equal(t(e('not_a_deposit', null)), 'Only money in can be sorted or named.');
});
