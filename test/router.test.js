// js/router.js is a classic browser script; load it in vm the way test/run.cjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load() {
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL('../js/router.js', import.meta.url), 'utf8'), sandbox, { filename: 'js/router.js' });
  const router = sandbox.window.FD.router;
  const noop = () => {};
  router.register({
    id: 'finance', label: 'Finance',
    tabs: [
      { id: 'dashboard', label: 'Dashboard', render: noop },
      { id: 'ledger', label: 'Ledger', render: noop },
      { id: 'to-sort', label: 'To sort', render: noop },
    ],
  });
  router.register({ id: 'health', label: 'Health', tabs: null, render: noop });
  router.register({ id: 'settings', label: 'Settings', tabs: null, nav: false, render: noop });
  return router;
}

// JSON round-trip strips the vm realm's prototypes so deepEqual compares plain shapes.
const plain = (v) => JSON.parse(JSON.stringify(v));

test('parse: finance tabs', () => {
  const r = load();
  assert.deepEqual(plain(r.parse('#/finance/ledger')), { section: 'finance', tab: 'ledger' });
  assert.deepEqual(plain(r.parse('#/finance/to-sort')), { section: 'finance', tab: 'to-sort' });
  assert.deepEqual(plain(r.parse('#/finance/dashboard')), { section: 'finance', tab: 'dashboard' });
});

test('parse: empty and default routes go to finance/dashboard', () => {
  const r = load();
  for (const h of ['', '#', '#/', undefined, null]) {
    assert.deepEqual(plain(r.parse(h)), { section: 'finance', tab: 'dashboard' }, String(h));
  }
  assert.deepEqual(plain(r.parse('#/finance')), { section: 'finance', tab: 'dashboard' });
});

test('parse: tabless sections have no tab key', () => {
  const r = load();
  assert.deepEqual(plain(r.parse('#/health')), { section: 'health' });
  assert.deepEqual(plain(r.parse('#/settings')), { section: 'settings' });
  assert.deepEqual(plain(r.parse('#/health/extra')), { section: 'health' });
});

test('parse: unknown routes go to finance/dashboard', () => {
  const r = load();
  for (const h of ['#/nope', '#/finance/nope', '#/whoop', '#/__proto__', '#/constructor', '#/finance/__proto__', 'garbage', '#//']) {
    assert.deepEqual(plain(r.parse(h)), { section: 'finance', tab: 'dashboard' }, h);
  }
});

test('parse: case-insensitive, trailing slash tolerated', () => {
  const r = load();
  assert.deepEqual(plain(r.parse('#/Finance/Ledger/')), { section: 'finance', tab: 'ledger' });
});

test('format is the inverse of parse', () => {
  const r = load();
  assert.equal(r.format({ section: 'finance', tab: 'ledger' }), '#/finance/ledger');
  assert.equal(r.format({ section: 'health' }), '#/health');
  for (const h of ['#/finance/dashboard', '#/finance/ledger', '#/finance/to-sort', '#/health', '#/settings']) {
    assert.equal(r.format(r.parse(h)), h);
  }
});

test('register: a second registration with the same id replaces the first; nav order kept', () => {
  const r = load();
  const render = () => {};
  r.register({ id: 'finance', label: 'Finance', tabs: [{ id: 'dashboard', label: 'Dashboard', render }] });
  assert.deepEqual(plain(r.parse('#/finance/ledger')), { section: 'finance', tab: 'dashboard' });
  assert.equal(r.get('finance').tabs[0].render, render);
  assert.deepEqual(Array.from(r.sections(), (s) => s.id), ['finance', 'health']); // settings is nav:false
});

test('register: a new section (e.g. a future health section with tabs) plugs in with one call', () => {
  const r = load();
  r.register({ id: 'health', label: 'Health', tabs: [{ id: 'sleep', label: 'Sleep', render() {} }, { id: 'habits', label: 'Habits', render() {} }] });
  assert.deepEqual(plain(r.parse('#/health')), { section: 'health', tab: 'sleep' });
  assert.deepEqual(plain(r.parse('#/health/habits')), { section: 'health', tab: 'habits' });
});

test('sections: the default section leads the nav whatever the script order', () => {
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL('../js/router.js', import.meta.url), 'utf8'), sandbox);
  const r = sandbox.window.FD.router;
  r.register({ id: 'health', label: 'Health', tabs: null, render() {} });
  r.register({ id: 'settings', label: 'Settings', tabs: null, nav: false, render() {} });
  r.register({ id: 'finance', label: 'Finance', tabs: [{ id: 'dashboard', label: 'Dashboard', render() {} }] });
  assert.deepEqual(Array.from(r.sections(), (s) => s.id), ['finance', 'health']);
});

test('register: rejects malformed sections', () => {
  const r = load();
  assert.throws(() => r.register({ id: '', label: 'x', tabs: null, render() {} }));
  assert.throws(() => r.register({ id: 'x', label: 'x', tabs: null }));            // no render
  assert.throws(() => r.register({ id: 'x', label: 'x', tabs: [{ id: 'a', label: 'A' }] })); // tab without render
  assert.throws(() => r.register({ id: 'Bad Id', label: 'x', tabs: null, render() {} }));
});

test('router loads without a DOM', () => {
  assert.doesNotThrow(load);
});
