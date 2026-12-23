/* ===========================================================================
   finance/dashboard.js — the Finance Dashboard (spec §8) and the helpers the
   other Finance pages share (FD.finance.util).

   Four scrolling sections, every figure clickable down to its transactions:
     Income         hero tiles (month, year to date), sources, bars by month
     Spending       hero tile, Weekly/Monthly lines, donut, vs last month
     Where it goes  merchants (This month / This year), subscriptions strip
     Where I stand  balances (credit shown as owed), savings goal

   Every number comes from GET /api/data (ctx.data). Nothing is computed
   from rows here except drawer lists and display deltas, and nothing is
   patched locally after a decision: decisions re-fetch (ruling R7).
   Server strings go in as text nodes (FD.ui.el); the only HTML strings are
   inside FD.ui.charts, built from escaped labels, safeColor() and numbers.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD = global.FD || {};
  FD.finance = FD.finance || {};
  FD.finance.pages = FD.finance.pages || {};

  /* ======================================================= shared helpers */

  function cents(n) { return Math.round((Number(n) || 0) * 100); }

  function indexRows(rows) {
    var m = Object.create(null);
    (rows || []).forEach(function (r) { if (r && r.id != null) m[r.id] = r; });
    return m;
  }

  function indexAccounts(accounts) {
    var m = Object.create(null);
    (accounts || []).forEach(function (a) { if (a && a.id != null) m[a.id] = a; });
    return m;
  }

  function accountLabel(a) {
    if (!a) return '';
    return String(a.name || 'Account') + (a.mask ? ' ••' + a.mask : '');
  }

  /* A Venmo row (memo is only set on Venmo rows) ranks under the person. */
  function merchantOf(r) {
    if (!r) return '';
    if (r.memo != null) return String(r.counterpartyName || r.merchantName || r.name || 'Unknown');
    return String(r.merchantName || r.name || r.counterpartyName || 'Unknown');
  }

  /* rowsFor(fig, rowsById, { accounts, signed, actionFor }) → drawer rows, newest first.
     signed: the savings goal's view, where income counts up and spending
     (and refunds) count down, matching goal.saved (ruling R13). Ids that no
     longer resolve are left out, so the drawer's mismatch alert shows. */
  function rowsFor(fig, rowsById, opts) {
    opts = opts || {};
    var out = [];
    var ids = fig && Array.isArray(fig.txIds) ? fig.txIds : [];
    ids.forEach(function (id) {
      var r = rowsById && rowsById[id];
      if (!r) return;
      var net = cents(r.net);
      if (opts.signed && r.kind !== 'income') net = -net;
      out.push({
        id: r.id, date: String(r.date || ''), merchant: merchantOf(r),
        account: accountLabel(opts.accounts && opts.accounts[r.accountId]),
        amount: Number(r.amount) || 0, net: net / 100,
        reason: r.reason ? String(r.reason) + (r.pending ? ' · pending' : '') : (r.pending ? 'pending' : ''),
        kind: r.kind
      });
      if (typeof opts.actionFor === 'function') {
        var a = opts.actionFor(r);
        if (a) out[out.length - 1].action = a;
      }
    });
    out.sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
    });
    return out;
  }

  /* Per-data indexes, rebuilt only when a fresh body arrives. */
  var cache = { data: null, rows: null, accounts: null };
  function indexes(data) {
    if (cache.data !== data) cache = { data: data, rows: indexRows(data && data.rows), accounts: indexAccounts(data && data.accounts) };
    return cache;
  }

  function categoryLabel(key) {
    var labels = (FD.CONFIG && FD.CONFIG.categories && FD.CONFIG.categories.labels) || {};
    var k = String(key || 'other');
    if (Object.prototype.hasOwnProperty.call(labels, k)) return labels[k];
    return k.charAt(0).toUpperCase() + k.slice(1);
  }

  function categoryColor(key) {
    var c = FD.ui && FD.ui.theme ? FD.ui.theme.categoryColor(key) : '#94A3B8';
    return FD.ui && FD.ui.charts ? FD.ui.charts.safeColor(c) : c;
  }

  function themeColor(name) {
    var c = FD.ui && FD.ui.theme ? FD.ui.theme.colors()[name] : null;
    return FD.ui && FD.ui.charts ? FD.ui.charts.safeColor(c) : c;
  }

  function categories(data) {
    var list = data && Array.isArray(data.categories) && data.categories.length ? data.categories
      : (FD.CONFIG && FD.CONFIG.categories && FD.CONFIG.categories.order) || [];
    return list.map(String);
  }

  /* One undo per drawer row (spec §7, R22), from Luke's own decisions on
     the row. A userCategory has no undo: decide category only accepts a
     category key, so it cannot clear one. Fee lines are derived. */
  function undoFor(r) {
    if (!r || String(r.id).slice(0, 4) === 'fee:') return null;
    if (r.excluded || r.kind === 'excluded') return { label: 'Include again', body: { type: 'exclude', txId: r.id, excluded: false }, ok: 'Included again.' };
    if (r.sortState === 'income' || r.sortState === 'ignored' || r.sortState === 'linked') {
      return { label: 'Back to To sort', body: { type: 'sort', txId: r.id, action: 'undo' }, ok: 'Moved back to To sort.' };
    }
    return null;
  }

  /* Where a Fig lives in the dashboard body, so the drawer can re-find it
     in a fresh body after an undo. Array items are matched by their key
     field (category, month, merchant, …), never by position. */
  var ARRAY_KEYS = ['category', 'month', 'weekStart', 'merchant', 'name', 'streamId', 'accountId'];
  function segFor(x, i) {
    if (x && typeof x === 'object') {
      for (var j = 0; j < ARRAY_KEYS.length; j++) {
        var v = x[ARRAY_KEYS[j]];
        if (v != null && typeof v !== 'object') return { k: ARRAY_KEYS[j], v: v };
      }
    }
    return { i: i };
  }
  function pathTo(root, target) {
    if (!target) return null;
    function walk(node, path) {
      if (node === target) return path;
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) { var r = walk(node[i], path.concat([segFor(node[i], i)])); if (r) return r; }
        return null;
      }
      for (var k in node) {
        if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
        if (k === 'txIds' && node[k] !== target) continue;
        var found = walk(node[k], path.concat([k]));
        if (found) return found;
      }
      return null;
    }
    return walk(root, []);
  }
  function resolvePath(root, path) {
    var node = root;
    for (var i = 0; i < path.length && node != null; i++) {
      var seg = path[i];
      if (typeof seg === 'string') node = node[seg];
      else if (seg.k) node = Array.isArray(node) ? node.filter(function (x) { return x && x[seg.k] === seg.v; })[0] : undefined;
      else node = Array.isArray(node) ? node[seg.i] : undefined;
    }
    return node;
  }

  var drawerSpec = null;

  function show(data, spec, f) {
    var ix = indexes(data);
    var noTotal = spec.opts.noTotal || !f || f.total == null;
    return FD.ui.drawer.open({
      title: spec.title,
      total: noTotal ? null : f.total,
      rows: rowsFor(f, ix.rows, { accounts: ix.accounts, signed: !!spec.opts.signed, actionFor: drawerAction })
    });
  }

  function drawerAction(r) {
    var u = undoFor(r);
    if (!u) return null;
    return {
      label: u.label,
      run: function () {
        return decide(u.body, u.ok).then(refreshDrawer, function (e) {
          FD.ui.toast(errText(e), 'error');
          throw e;
        });
      }
    };
  }

  /* After an undo (and its re-fetch, R7), re-open the same drawer from the fresh body. */
  function refreshDrawer() {
    var spec = drawerSpec;
    var data = FD.app && FD.app.state && FD.app.state.data;
    if (!spec || !data || !(FD.ui.drawer.isOpen && FD.ui.drawer.isOpen())) return;
    var f;
    if (spec.tx) f = { total: null, txIds: [spec.tx] };
    else if (spec.path) {
      f = resolvePath(data.dashboard, spec.path);
      if (!f || !Array.isArray(f.txIds)) f = { total: 0, txIds: [] };
    } else if (spec.arrPath) {
      var arr = resolvePath(data.dashboard, spec.arrPath);
      f = { total: null, txIds: Array.isArray(arr) ? arr : [] };
    } else f = { total: spec.fig ? spec.fig.total : null, txIds: spec.fig ? spec.fig.txIds : [] };
    show(data, spec, f);
  }

  /* Open the drawer for a Fig. opts.noTotal: the list has no single figure
     (subscriptions); opts.signed: the savings goal. */
  function openFig(data, title, fig, opts) {
    opts = opts || {};
    var d = data && data.dashboard;
    var spec = { title: title, opts: opts, fig: fig, path: pathTo(d, fig), arrPath: null };
    if (!spec.path && fig && Array.isArray(fig.txIds) && fig.txIds.length) spec.arrPath = pathTo(d, fig.txIds);
    drawerSpec = spec;
    return show(data, spec, fig);
  }

  /* One transaction's drawer (opened from the Ledger), with its undo. */
  function openTx(data, id, title) {
    var spec = { title: title || 'Transaction', opts: { noTotal: true }, tx: id };
    drawerSpec = spec;
    return show(data, spec, { total: null, txIds: [id] });
  }

  /* A clickable figure. Marked data-fig so tests can click every one. */
  function figButton(text, onOpen, cls, label) {
    return FD.ui.el('button', {
      type: 'button', class: 'fig-btn' + (cls ? ' ' + cls : ''), 'data-fig': '1',
      'aria-label': label ? label + ': ' + text + '. Show transactions' : null, onclick: onOpen
    }, text);
  }

  /* Error text for a failed decision. The server sends `remaining` with every
     link rejection, so the reason is checked first; `remaining` is only the
     message for too_much (or an old body with no reason). */
  function errText(e) {
    var ui = FD.ui;
    if (!e) return 'Something went wrong.';
    if (e.status === 422) {
      if (e.reason === 'charge_not_found') return 'That charge is no longer there — refresh.';
      if (e.reason === 'not_a_charge') return "That row can't be linked: it is not a charge.";
      if (e.reason === 'not_to_sort') return 'That deposit has already been sorted.';
      if (e.reason === 'not_a_deposit') return 'Only money in can be sorted or named.';
      if (e.reason === 'too_much' || (!e.reason && e.remaining != null)) return 'Only ' + ui.money(e.remaining || 0) + ' left on that charge';
      return e.message || 'The server refused that change.';
    }
    if (e.status === 404) return 'That transaction is no longer here.';
    if (e.status === 409) return 'That was already resolved.';
    if (e.status === 0) return 'Network error. Check your connection.';
    return (e.message || 'Request failed') + (e.status ? ' (' + e.status + ')' : '');
  }

  /* Every decision: POST, then re-fetch /api/data and re-render everything
     (R7). Rejects with the ApiError so callers can show it inline. */
  function decide(body, okText) {
    return FD.api.post('/api/decide', body).then(function () {
      if (okText) FD.ui.toast(okText);
      return FD.app.reload();
    }, function (e) {
      if (e && (e.status === 404 || e.status === 409)) FD.app.reload();
      throw e;
    });
  }

  function stateMessage(ctx) {
    var text = ctx.error ? 'Could not load your data. Try Refresh.' : ctx.syncing ? 'Syncing your accounts…' : 'Loading…';
    return FD.ui.components.emptyState(text);
  }

  function segmented(options, current, onPick, label) {
    var el = FD.ui.el;
    return el('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(function (o) {
      return el('button', {
        type: 'button', class: 'nav-tab', 'aria-pressed': String(o[0] === current),
        'aria-current': o[0] === current ? 'page' : null, onclick: function () { onPick(o[0]); }
      }, o[1]);
    }));
  }

  FD.finance.rowsFor = rowsFor;
  FD.finance.util = {
    cents: cents, indexRows: indexRows, indexAccounts: indexAccounts, indexes: indexes,
    accountLabel: accountLabel, merchantOf: merchantOf, categoryLabel: categoryLabel,
    categoryColor: categoryColor, themeColor: themeColor, categories: categories,
    openFig: openFig, openTx: openTx, undoFor: undoFor, refreshDrawer: refreshDrawer, figButton: figButton, errText: errText, decide: decide,
    stateMessage: stateMessage, segmented: segmented
  };

  /* ============================================================ dashboard */

  var view = { trend: 'monthly', merchants: 'month', merchantsAll: false };

  var EMPTY = { total: 0, txIds: [] };
  function fig(f) { return f && Array.isArray(f.txIds) ? f : EMPTY; }

  function section(id, title, children) {
    var el = FD.ui.el;
    return el('section', { class: 'fin-section', id: 'fin-' + id, 'aria-labelledby': 'fin-' + id + '-title' }, [
      el('div', { class: 'fin-section-head' }, el('h2', { id: 'fin-' + id + '-title' }, title)),
      el('div', { class: 'fin-grid' }, children)
    ]);
  }

  function tile(label, f, title, kind, data) {
    var t = FD.ui.components.statTile(label, fig(f).total, function () { openFig(data, title, fig(f)); }, kind);
    t.setAttribute('data-fig', '1');
    return t;
  }

  /* ---------------------------------------------------------------- income */

  function incomeSection(d, data, month) {
    var ui = FD.ui, el = ui.el, c = ui.components;
    var inc = d.income || {};
    var year = month.slice(0, 4);
    var monthName = ui.monthLabel(month);

    var sources = (inc.bySource || []).filter(function (s) { return s && s.fig; });
    var list = sources.length
      ? el('ul', { class: 'fig-list' }, sources.map(function (s) {
          var name = String(s.name || 'Other income');
          var total = fig(s.fig).total;
          return el('li', null, el('button', {
            type: 'button', class: 'fig-btn fig-row', 'data-fig': '1',
            'aria-label': name + ': ' + ui.money(total) + '. Show transactions',
            onclick: function () { openFig(data, name + ' · ' + year + ' to date', fig(s.fig)); }
          }, [el('span', { class: 'fig-row-name' }, name), el('span', { class: 'fig-row-value income' }, ui.money(total))]));
        }))
      : c.emptyState('No income yet this year.');

    var barsHost = el('div', { class: 'fin-chart' });
    ui.charts.bars(barsHost, (inc.byMonth || []).map(function (m) {
      return { key: m.month, label: ui.monthShort(m.month), value: fig(m.fig).total, fig: fig(m.fig) };
    }), {
      color: themeColor('income'),
      emptyText: 'No income yet this year.',
      onSelect: function (x) { openFig(data, 'Income · ' + ui.monthLabel(x.key), x.fig); }
    });

    return section('income', 'Income', [
      tile('Income · ' + monthName, inc.month, 'Income · ' + monthName, 'income', data),
      tile('Income · ' + year + ' to date', inc.ytd, 'Income · ' + year + ' to date', 'income', data),
      c.card('By source · ' + year, list),
      c.card('By month · ' + year, barsHost)
    ]);
  }

  /* -------------------------------------------------------------- spending */

  function drawTrend(host, sp, data) {
    var ui = FD.ui;
    var weekly = view.trend === 'weekly';
    var points = (weekly ? sp.weekly : sp.monthly) || [];
    var keys = points.map(function (p) { return weekly ? p.weekStart : p.month; });
    var byKey = Object.create(null);
    points.forEach(function (p, i) { byKey[keys[i]] = fig(p.fig); });
    ui.charts.lines(host, {
      months: keys,
      series: [{ key: 'spending', label: 'Spending', color: themeColor('spending'), values: points.map(function (p) { return fig(p.fig).total; }) }],
      ariaLabel: weekly ? 'Spending per week, last 26 weeks' : 'Spending per month, last 12 months',
      emptyText: 'No spending history yet.',
      onSelect: function (k) {
        openFig(data, weekly ? 'Spending · week of ' + ui.charts.formatX(k) : 'Spending · ' + ui.monthLabel(k), byKey[k] || EMPTY);
      }
    });
  }

  function pctText(curC, prevC) {
    if (!prevC) return '—';
    var p = Math.round(((curC - prevC) / Math.abs(prevC)) * 100);
    return (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%';
  }

  function vsTable(vs, data, month) {
    var ui = FD.ui, el = ui.el;
    var prevMonth = (function () {
      var y = +month.slice(0, 4), m = +month.slice(5, 7) - 1;
      if (m === 0) { y -= 1; m = 12; }
      return y + '-' + (m < 10 ? '0' : '') + m;
    })();
    var lines = [{ key: 'total', label: 'Total', cur: fig(vs.total && vs.total.cur), prev: fig(vs.total && vs.total.prev) }]
      .concat((vs.byCategory || []).map(function (c) {
        return { key: c.category, label: categoryLabel(c.category), cur: fig(c.cur), prev: fig(c.prev) };
      }));
    var head = el('thead', null, el('tr', null, [
      el('th', { scope: 'col' }, 'Category'),
      el('th', { scope: 'col', class: 'cell-amount' }, ui.monthShort(month)),
      el('th', { scope: 'col', class: 'cell-amount' }, ui.monthShort(prevMonth)),
      el('th', { scope: 'col', class: 'cell-amount' }, 'Δ $'),
      el('th', { scope: 'col', class: 'cell-amount' }, 'Δ %')
    ]));
    var body = el('tbody', null, lines.map(function (l) {
      var dc = cents(l.cur.total) - cents(l.prev.total);
      var cls = dc > 0 ? 'delta-up' : dc < 0 ? 'delta-down' : 'delta-flat';
      return el('tr', { class: l.key === 'total' ? 'is-total' : null }, [
        el('th', { scope: 'row' }, [
          l.key === 'total' ? null : el('i', { class: 'cat-dot', style: '--c:' + categoryColor(l.key), 'aria-hidden': 'true' }),
          ' ' + l.label
        ]),
        el('td', { class: 'cell-amount' }, figButton(ui.money(l.cur.total), function () { openFig(data, l.label + ' · ' + ui.monthLabel(month), l.cur); }, null, l.label + ' ' + ui.monthShort(month))),
        el('td', { class: 'cell-amount' }, figButton(ui.money(l.prev.total), function () { openFig(data, l.label + ' · ' + ui.monthLabel(prevMonth), l.prev); }, null, l.label + ' ' + ui.monthShort(prevMonth))),
        el('td', { class: 'cell-amount ' + cls }, ui.signedMoney(dc / 100)),
        el('td', { class: 'cell-amount ' + cls }, pctText(cents(l.cur.total), cents(l.prev.total)))
      ]);
    }));
    return el('div', { class: 'table-scroll' }, el('table', { class: 'ledger vs-table' }, [head, body]));
  }

  function spendingSection(d, data, month) {
    var ui = FD.ui, el = ui.el, c = ui.components;
    var sp = d.spending || {};
    var vs = sp.vsLast || {};
    var monthName = ui.monthLabel(month);

    var trendHost = el('div', { class: 'fin-chart' });
    var toggleHost = el('div', { class: 'card-tools' });
    function drawToggle() {
      toggleHost.textContent = '';
      toggleHost.appendChild(segmented([['weekly', 'Weekly'], ['monthly', 'Monthly']], view.trend, function (v) {
        view.trend = v;
        drawToggle();
        drawTrend(trendHost, sp, data);
      }, 'Spending trend period'));
    }
    drawToggle();
    drawTrend(trendHost, sp, data);

    var donutHost = el('div', { class: 'fin-chart' });
    ui.charts.donut(donutHost, (sp.byCategory || []).map(function (x) {
      return { key: x.category, label: categoryLabel(x.category), value: fig(x.fig).total, color: categoryColor(x.category), fig: fig(x.fig) };
    }), {
      centerLabel: 'Spending', ariaLabel: 'Spending by category, ' + monthName,
      emptyText: 'No spending this month.',
      onSelect: function (x) { openFig(data, x.label + ' · ' + monthName, x.fig); }
    });

    return section('spending', 'Spending', [
      tile('Spending · ' + monthName, vs.total && vs.total.cur, 'Spending · ' + monthName, 'spending', data),
      el('div', { class: 'fin-span' }, c.card('Over time', [toggleHost, trendHost])),
      c.card('By category · ' + monthName, donutHost),
      c.card('This month vs last month', vsTable(vs, data, month))
    ]);
  }

  /* --------------------------------------------------------- where it goes */

  var MERCHANT_LIMIT = 10;

  function merchantColor(m, ix) {
    var count = Object.create(null), best = 'other', n = 0;
    (fig(m.fig).txIds || []).forEach(function (id) {
      var r = ix.rows[id];
      var k = r && r.category ? String(r.category) : 'other';
      count[k] = (count[k] || 0) + 1;
      if (count[k] > n) { n = count[k]; best = k; }
    });
    return categoryColor(best);
  }

  function merchantList(host, d, data, month) {
    var ui = FD.ui, el = ui.el;
    host.textContent = '';
    var ix = indexes(data);
    var ms = ((d.merchants || {})[view.merchants] || []).filter(function (m) { return m && m.fig; });
    if (!ms.length) { host.appendChild(ui.components.emptyState(view.merchants === 'year' ? 'No spending this year.' : 'No spending this month.')); return; }
    var max = Math.max.apply(null, ms.map(function (m) { return fig(m.fig).total; }).concat([0]));
    var shown = view.merchantsAll ? ms : ms.slice(0, MERCHANT_LIMIT);
    var scope = view.merchants === 'year' ? month.slice(0, 4) + ' to date' : ui.monthLabel(month);
    host.appendChild(el('ol', { class: 'bars merchant-list' }, shown.map(function (m) {
      var name = String(m.merchant || 'Unknown');
      var total = fig(m.fig).total;
      var pct = max > 0 && total > 0 ? Math.max(1.5, (total / max) * 100) : 0;
      var visits = Number(m.visits) || 0;
      return el('li', null, el('button', {
        type: 'button', class: 'bar-row merchant-row is-clickable', 'data-fig': '1',
        'aria-label': name + ': ' + ui.money(total) + ', ' + visits + ' visit' + (visits === 1 ? '' : 's') + '. Show transactions',
        onclick: function () { openFig(data, name + ' · ' + scope, fig(m.fig)); }
      }, [
        el('span', { class: 'bar-name' }, [el('span', { class: 'merchant-name' }, name),
          el('span', { class: 'merchant-visits' }, visits + ' visit' + (visits === 1 ? '' : 's'))]),
        el('span', { class: 'bar-track', style: '--c:' + merchantColor(m, ix) }, el('span', { class: 'bar-fill', style: 'width:' + pct.toFixed(2) + '%' })),
        el('span', { class: 'bar-value' }, ui.money(total))
      ]));
    })));
    if (ms.length > MERCHANT_LIMIT) {
      host.appendChild(el('button', { type: 'button', class: 'link-btn', onclick: function () {
        view.merchantsAll = !view.merchantsAll;
        merchantList(host, d, data, month);
      } }, view.merchantsAll ? 'Show top ' + MERCHANT_LIMIT : 'Show all ' + ms.length));
    }
  }

  function subscriptionsStrip(d, data) {
    var ui = FD.ui, el = ui.el;
    var subs = d.subscriptions || {};
    var items = (subs.items || []).filter(Boolean);
    if (!items.length) return ui.components.emptyState('No subscriptions detected yet.');
    var all = [];
    var cards = items.map(function (s) {
      var name = String(s.name || 'Subscription');
      var f = { total: null, txIds: Array.isArray(s.txIds) ? s.txIds : [] };
      all = all.concat(f.txIds);
      return el('button', {
        type: 'button', class: 'sub-card', 'data-fig': '1',
        'aria-label': name + ': ' + ui.money(s.monthly) + ' a month. Show its charges',
        onclick: function () { openFig(data, name + ' · charges', f, { noTotal: true }); }
      }, [
        el('span', { class: 'sub-name' }, name),
        el('span', { class: 'sub-cost' }, ui.money(s.monthly) + '/mo'),
        el('span', { class: 'sub-next' }, s.nextDate ? 'Next ' + String(s.nextDate) : 'Next date unknown')
      ]);
    });
    cards.push(el('button', {
      type: 'button', class: 'sub-card sub-total', 'data-fig': '1',
      onclick: function () { openFig(data, 'All subscription charges', { total: null, txIds: all }, { noTotal: true }); }
    }, [
      el('span', { class: 'label' }, 'Total'),
      el('span', { class: 'sub-cost' }, ui.money(subs.totalMonthly) + '/mo'),
      el('span', { class: 'sub-next' }, items.length + ' subscription' + (items.length === 1 ? '' : 's'))
    ]));
    return el('div', null, [
      el('div', { class: 'sub-strip' }, cards),
      subs.source === 'fallback' ? el('p', { class: 'card-meta' }, 'Detected from repeating charges (Plaid recurring data is not available).') : null
    ]);
  }

  function goesSection(d, data, month) {
    var ui = FD.ui, el = ui.el, c = ui.components;
    var listHost = el('div');
    var toggleHost = el('div', { class: 'card-tools' });
    function drawToggle() {
      toggleHost.textContent = '';
      toggleHost.appendChild(segmented([['month', 'This month'], ['year', 'This year']], view.merchants, function (v) {
        view.merchants = v;
        view.merchantsAll = false;
        drawToggle();
        merchantList(listHost, d, data, month);
      }, 'Merchants period'));
    }
    drawToggle();
    merchantList(listHost, d, data, month);
    return section('goes', 'Where it goes', [
      c.card('Merchants', [toggleHost, listHost]),
      el('div', { class: 'fin-span' }, c.card('Subscriptions', subscriptionsStrip(d, data)))
    ]);
  }

  /* --------------------------------------------------------- where I stand */

  function balanceText(b) {
    var ui = FD.ui;
    if (b.current == null) return '—';
    var v = Number(b.current) || 0;
    if (b.role === 'credit') return v < 0 ? ui.money(-v) + ' credit' : ui.money(v) + ' owed';
    return ui.money(v);
  }

  function balances(d) {
    var ui = FD.ui, el = ui.el;
    var list = (d.balances || []).filter(Boolean);
    if (!list.length) return ui.components.emptyState('No accounts linked yet. Link one in Settings.');
    return el('ul', { class: 'balance-list' }, list.map(function (b) {
      return el('li', { class: 'balance-row' }, [
        el('span', { class: 'balance-main' }, [
          el('span', { class: 'balance-name' }, accountLabel({ name: b.name, mask: b.mask })),
          el('span', { class: 'card-meta' }, b.asOf ? 'as of ' + ui.ago(b.asOf) : 'not updated yet')
        ]),
        el('span', { class: 'balance-value' + (b.role === 'credit' ? ' is-owed' : '') }, balanceText(b))
      ]);
    }));
  }

  function goalCard(d, data) {
    var ui = FD.ui, el = ui.el, c = ui.components;
    var g = d.goal;
    if (!g) {
      return c.card('Savings goal', el('div', { class: 'goal-empty' }, [
        el('p', { class: 'card-meta' }, 'Track progress toward one savings target.'),
        el('a', { class: 'btn', href: '#/settings' }, 'Set a savings goal')
      ]));
    }
    var saved = fig(g.saved);
    var pct = Math.max(0, Math.min(100, Number(g.pct) || 0));
    var negative = cents(saved.total) < 0;
    var name = String(g.name || 'Savings goal');
    return c.card('Savings goal', el('div', { class: 'goal' }, [
      el('div', { class: 'goal-head' }, [
        el('span', { class: 'goal-name' }, name),
        figButton(ui.money(saved.total), function () { openFig(data, name + ' · saved since ' + String(g.startDate || ''), saved, { signed: true }); }, 'goal-saved', 'Saved')
      ]),
      el('span', { class: 'bar-track goal-track', style: '--c:' + themeColor('income'), role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': name + ' progress' },
        el('span', { class: 'bar-fill', style: 'width:' + pct + '%' })),
      el('p', { class: 'card-meta' }, negative
        ? '0% of ' + ui.money(g.target) + ' · ' + ui.money(-saved.total) + ' more spent than earned since ' + String(g.startDate || '')
        : pct + '% of ' + ui.money(g.target) + ' · since ' + String(g.startDate || ''))
    ]));
  }

  function standSection(d, data) {
    var c = FD.ui.components;
    return section('stand', 'Where I stand', [
      c.card('Balances', balances(d)),
      goalCard(d, data)
    ]);
  }

  /* ----------------------------------------------------------------- page */

  FD.finance.pages.dashboard = function (host, ctx) {
    if (!ctx.data) { host.appendChild(stateMessage(ctx)); return; }
    var data = ctx.data;
    var d = data.dashboard || {};
    var month = String(ctx.month || '');
    host.appendChild(incomeSection(d, data, month));
    host.appendChild(spendingSection(d, data, month));
    host.appendChild(goesSection(d, data, month));
    host.appendChild(standSection(d, data));
  };

  FD.finance.dashboardView = view;
})(window);
