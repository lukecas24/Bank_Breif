/* ===========================================================================
   app.js — boot, data load, the stale-sync check and the top bar.

   State lives in memory only (never localStorage/sessionStorage):
     FD.app.state = { month, data, error, sync, syncing }
   data is the GET /api/data?month= body; pages read it through ctx.

   Boot (Task 13):
     1. GET /api/sync. If stale: show "Syncing…", POST /api/sync; a 409
        (a sync already running) is retried every 5 s, at most 3 times.
     2. GET /api/data?month=
     3. Render.
   runSync() is the only sync path: boot uses it quietly with retries, the
   Refresh button uses it once. A sync never starts while one is running.

   Page context passed to every render(el, ctx):
     { data, error, month, months, setMonth(m), reload(), route, syncing,
       api, ui, drawer, charts, config }
   Pages (js/finance/*.js, js/settings.js, js/health.js) register with
   FD.router before this script runs.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD, ui = FD.ui, el = ui.el, api = FD.api, router = FD.router;
  var doc = global.document;

  var RETRY_MS = 5000, RETRIES = 3;

  var LA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' });

  function thisMonth() { return LA.format(new Date()).slice(0, 7); }

  function addMonths(m, n) {
    var y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + n;
    y += Math.floor(mo / 12);
    mo = ((mo % 12) + 12) % 12;
    return y + '-' + (mo < 9 ? '0' : '') + (mo + 1);
  }

  var state = { month: thisMonth(), data: null, error: null, sync: null, syncing: false };

  function months() {
    var out = [], cur = thisMonth();
    for (var i = 0; i < 24; i++) out.push(addMonths(cur, -i));
    if (out.indexOf(state.month) === -1) out.unshift(state.month);
    return out;
  }

  function toSortCount() {
    var d = state.data;
    return d ? (d.toSort || []).length + (d.csvReview || []).length : 0;
  }

  function wait(ms) { return new Promise(function (r) { global.setTimeout(r, ms); }); }

  /* ------------------------------------------------------------- loading */

  function loadData() {
    var month = state.month;
    return api.get('/api/data?month=' + encodeURIComponent(month)).then(function (d) {
      if (month !== state.month) return;     // a newer month was picked meanwhile
      state.data = d;
      state.error = null;
    }, function (e) {
      if (month !== state.month) return;
      state.error = e;
      ui.toast('Could not load data: ' + (e.message || e.status), 'error');
    });
  }

  function loadSync() {
    return api.get('/api/sync').then(function (s) { state.sync = s; }, function () { state.sync = null; });
  }

  /* Re-fetch everything and re-render every page from the fresh body (R7). */
  function reload() {
    return Promise.all([loadData(), loadSync()]).then(render);
  }

  function setMonth(m) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(m)) || m === state.month) return Promise.resolve();
    state.month = m;
    state.data = null;
    render();
    return loadData().then(render);
  }

  /* The one sync path. opts.retries: how many times a 409 is retried
     (every RETRY_MS). opts.quiet: no success or 409 toast (a sync that
     finished with failed items is always toasted). Resolves to true when
     a sync ran. */
  function runSync(opts) {
    opts = opts || {};
    if (state.syncing) return Promise.resolve(false);
    state.syncing = true;
    render();
    var left = opts.retries || 0;
    function attempt() {
      return api.post('/api/sync').then(function (body) {
        // The POST is 200 even when items failed; the body counts them (failed: n).
        var failed = body && typeof body.failed === 'number' ? body.failed : 0;
        if (failed) ui.toast('Sync finished with errors: ' + failed + (failed === 1 ? ' connection' : ' connections') + ' did not sync. See Settings.', 'error');
        else if (!opts.quiet) ui.toast('Synced.');
        return true;
      }, function (e) {
        if (e.status === 409 && left > 0) { left -= 1; return wait(RETRY_MS).then(attempt); }
        if (e.status === 409) { if (!opts.quiet) ui.toast('A sync is already running.', 'error'); return false; }
        ui.toast('Sync failed: ' + (e.message || e.status), 'error');
        return false;
      });
    }
    return attempt().then(function (ran) { state.syncing = false; return ran; });
  }

  /* Refresh button: one sync, then reload. */
  function refresh() {
    if (state.syncing) return Promise.resolve();
    return runSync({ retries: 0 }).then(reload);
  }

  /* ------------------------------------------------------------- top bar */

  function renderSync() {
    var host = doc.getElementById('sync-status');
    if (!host) return;
    host.textContent = '';
    var s = state.sync;
    var text = state.syncing ? 'Syncing…'
      : s && s.sources && s.sources.some(function (x) { return x.running; }) ? 'Syncing…'
      : s && s.lastSyncAt ? 'Synced ' + ui.ago(s.lastSyncAt) : 'Not synced yet';
    var btn = el('button', { type: 'button', class: 'link-btn', disabled: state.syncing, onclick: function () { refresh(); } }, 'Refresh');
    host.appendChild(el('span', { class: 'sync-text' + (s && s.stale && !state.syncing ? ' is-stale' : '') }, text));
    host.appendChild(el('span', { class: 'sync-sep', 'aria-hidden': 'true' }, ' · '));
    host.appendChild(btn);
  }

  function renderBadge() {
    var a = doc.getElementById('to-sort-badge');
    if (!a) return;
    var n = toSortCount();
    a.hidden = !n;
    a.textContent = n ? n + ' to sort' : '';
    a.setAttribute('aria-label', n + ' transactions to sort');
  }

  function renderGear(route) {
    var g = doc.getElementById('nav-settings');
    if (!g) return;
    if (route.section === 'settings') g.setAttribute('aria-current', 'page'); else g.removeAttribute('aria-current');
  }

  /* The finance sub-bar carries the month selector, which drives "this month" everywhere. */
  function subnavExtra(host, route) {
    if (route.section !== 'finance') return;
    var sel = el('select', { id: 'month-select', 'aria-label': 'Month' }, months().map(function (m) {
      return el('option', { value: m, selected: m === state.month }, ui.monthLabel(m));
    }));
    sel.addEventListener('change', function () { setMonth(sel.value); });
    host.appendChild(el('label', { class: 'month-picker' }, [el('span', { class: 'label' }, 'Month'), sel]));
  }

  function ctx(route) {
    return {
      data: state.data, error: state.error, month: state.month, months: months(),
      setMonth: setMonth, reload: reload, route: route, syncing: state.syncing,
      api: api, ui: ui, drawer: ui.drawer, charts: ui.charts, config: FD.CONFIG
    };
  }

  /* A background reload must not wipe a half-typed Settings form: while
     Settings has a dirty form or a focused field, only the top bar updates.
     Settings re-renders itself after its own writes. */
  function settingsBusy() {
    if (router.current().section !== 'settings') return false;
    if (FD.settings && typeof FD.settings.isDirty === 'function' && FD.settings.isDirty()) return true;
    var a = doc.activeElement, main = doc.getElementById('main');
    if (!a || !/^(INPUT|SELECT|TEXTAREA)$/.test(String(a.tagName || ''))) return false;
    for (var n = a; n; n = n.parentNode) if (n === main) return true;
    return false;
  }

  function render() {
    if (!settingsBusy()) router.render();
    renderSync();
    renderBadge();
  }

  /* ----------------------------------------------------------------- boot */

  /* The skip link focuses #main itself; a "#main" hash would be read as a route. */
  function wireSkipLink() {
    var skip = doc.getElementById('skip-link');
    var main = doc.getElementById('main');
    if (!skip || !main) return;
    skip.addEventListener('click', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      main.focus();
    });
  }

  function boot() {
    wireSkipLink();
    router.onRoute(renderGear);
    router.start({
      nav: doc.getElementById('nav-sections'),
      subnav: doc.getElementById('subnav'),
      main: doc.getElementById('main'),
      ctx: ctx,
      subnavExtra: subnavExtra
    });
    ui.theme.onChange(function () { ui.charts.hideTip(); router.render(); });
    renderSync();
    return loadSync().then(function () {
      var s = state.sync;
      return s && s.stale ? runSync({ quiet: true, retries: RETRIES }) : false;
    }).then(function (ran) {
      return Promise.all([loadData(), ran ? loadSync() : null]);
    }).then(render);
  }

  FD.app = { state: state, reload: reload, setMonth: setMonth, refresh: refresh, runSync: runSync, render: render, toSortCount: toSortCount, RETRY_MS: RETRY_MS, RETRIES: RETRIES };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { FD.app.booted = boot(); });
  else FD.app.booted = boot();
})(window);
