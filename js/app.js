/* ===========================================================================
   app.js — the shell: top bar, data loading, sync status, router start.

   State lives in memory only (never localStorage/sessionStorage):
     FD.app.state = { month, data, error, sync }
   data is the GET /api/data?month= response; pages read it through ctx.

   Page context passed to every render(el, ctx):
     { data, error, month, months, setMonth(m), reload(), route,
       api, ui, drawer, charts, config }

   Finance mount points (Task 13): register the real section before this
   script runs, e.g. in js/finance/*.js,
     FD.router.register({ id: 'finance', label: 'Finance', tabs: [
       { id: 'dashboard', ... }, { id: 'ledger', ... }, { id: 'to-sort', ... } ] })
   or set FD.finance.pages[tabId] = render(el, ctx). The placeholder below
   only registers when no finance section exists yet.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD, ui = FD.ui, el = ui.el, api = FD.api, router = FD.router;
  var doc = global.document;

  var LA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' });

  function thisMonth() { return LA.format(new Date()).slice(0, 7); }

  function addMonths(m, n) {
    var y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + n;
    y += Math.floor(mo / 12);
    mo = ((mo % 12) + 12) % 12;
    return y + '-' + (mo < 9 ? '0' : '') + (mo + 1);
  }

  var state = { month: thisMonth(), data: null, error: null, sync: null, loading: null, syncing: false };

  function months() {
    var out = [], cur = thisMonth();
    for (var i = 0; i < 24; i++) out.push(addMonths(cur, -i));
    return out;
  }

  function toSortCount() {
    var d = state.data;
    return d ? (d.toSort || []).length + (d.csvReview || []).length : 0;
  }

  /* ------------------------------------------------------------- loading */

  function loadData() {
    var month = state.month;
    var p = api.get('/api/data?month=' + encodeURIComponent(month)).then(function (d) {
      if (month !== state.month) return;     // a newer month was picked meanwhile
      state.data = d;
      state.error = null;
    }, function (e) {
      if (month !== state.month) return;
      state.error = e;
      ui.toast('Could not load data: ' + (e.message || e.status), 'error');
    });
    state.loading = p;
    return p;
  }

  function loadSync() {
    return api.get('/api/sync').then(function (s) { state.sync = s; }, function () { state.sync = null; });
  }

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

  function refresh(quiet) {
    if (state.syncing) return Promise.resolve();
    state.syncing = true;
    renderSync();
    return api.post('/api/sync').then(function () {
      if (quiet !== true) ui.toast('Synced.');
    }, function (e) {
      if (quiet === true && e.status === 409) return;
      ui.toast(e.status === 409 ? 'A sync is already running.' : 'Sync failed: ' + (e.message || e.status), 'error');
    }).then(function () {
      state.syncing = false;
      return reload();
    });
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
    host.appendChild(el('span', { class: 'sync-text' + (s && s.stale ? ' is-stale' : '') }, text));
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
      setMonth: setMonth, reload: reload, route: route,
      api: api, ui: ui, drawer: ui.drawer, charts: ui.charts, config: FD.CONFIG
    };
  }

  function render() {
    router.render();
    renderSync();
    renderBadge();
  }

  /* ----------------------------------------------- finance placeholder */

  FD.finance = FD.finance || {};
  FD.finance.pages = FD.finance.pages || {};

  function placeholder(tabId, label) {
    return function (el2, c) {
      var page = FD.finance.pages[tabId];
      if (typeof page === 'function') return page(el2, c);
      if (!c.data) {
        el2.appendChild(ui.components.emptyState(c.error ? 'Could not load data.' : 'Loading…'));
        return;
      }
      el2.appendChild(ui.components.card(label, ui.components.emptyState(label + ' is built in the next step.')));
    };
  }

  if (!router.get('finance')) {
    router.register({
      id: 'finance',
      label: 'Finance',
      tabs: [
        { id: 'dashboard', label: 'Dashboard', render: placeholder('dashboard', 'Dashboard') },
        { id: 'ledger', label: 'Ledger', render: placeholder('ledger', 'Ledger') },
        { id: 'to-sort', label: 'To sort', render: placeholder('to-sort', 'To sort'), badge: toSortCount }
      ]
    });
  }

  /* ----------------------------------------------------------------- boot */

  function boot() {
    router.onRoute(renderGear);
    router.start({
      nav: doc.getElementById('nav-sections'),
      subnav: doc.getElementById('subnav'),
      main: doc.getElementById('main'),
      ctx: ctx,
      subnavExtra: subnavExtra
    });
    ui.theme.onChange(function () { ui.charts.hideTip(); router.render(); });
    reload().then(function () {
      var s = state.sync;
      var running = s && s.sources && s.sources.some(function (x) { return x.running; });
      if (s && s.stale && !running) return refresh(true);   // stale after 4h: sync once on open
    });
  }

  FD.app = { state: state, reload: reload, setMonth: setMonth, refresh: refresh, render: render, toSortCount: toSortCount };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot); else boot();
})(window);
