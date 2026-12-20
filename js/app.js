/* ===========================================================================
   app.js — UI and state. Reads and writes data only through FD.Store.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = global.FD.CONFIG;
  var Store = global.FD.Store;
  var charts = global.FD.charts;
  var trends = global.FD.trends;
  var esc = charts.escapeHTML;
  var money = charts.money;

  var state = {
    transactions: [],
    excluded: {},           // id → true
    month: null,            // 'YYYY-MM'
    page: 'dashboard',
    trendRange: '12',       // '6' | '12' | 'all'
    ledgerMonth: 'all',
    ledgerQuery: '',
    ledgerAccount: 'all',
    lastImport: null
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ------------------------------------------------------------------ boot */

  function boot() {
    wireChrome();
    Store.init()
      .then(function (status) { renderBackendStatus(status); return load(); })
      .catch(function (e) { console.error(e); return load(); });
  }

  function load() {
    return Promise.all([Store.getTransactions(), Store.getExclusions()])
      .then(function (res) {
        state.transactions = (res[0] || []).map(global.FD.classify.classify);
        state.excluded = {};
        (res[1] || []).forEach(function (id) { state.excluded[id] = true; });
        state.month = defaultMonth();
        renderAll();
      });
  }

  function defaultMonth() {
    var now = new Date();
    var current = now.getFullYear() + '-' + pad(now.getMonth() + 1);
    var months = monthsPresent();
    if (months.indexOf(current) > -1 || !months.length) return current;
    return months[0];                       // newest month with data
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function monthsPresent() {
    var set = {};
    state.transactions.forEach(function (t) { set[t.date.slice(0, 7)] = true; });
    return Object.keys(set).sort().reverse();
  }

  /* ------------------------------------------------------------- selectors */

  function isExcluded(t) { return !!state.excluded[t.id]; }

  function activeFor(month) {
    return state.transactions.filter(function (t) {
      if (isExcluded(t)) return false;
      if (month && month !== 'all' && t.date.slice(0, 7) !== month) return false;
      return true;
    });
  }

  function metrics(month) {
    var rows = activeFor(month);
    var income = 0, spending = 0, transfers = 0, cardPaid = 0;
    rows.forEach(function (t) {
      if (t.kind === 'income') income += t.amount;
      else if (t.kind === 'spending') spending += Math.abs(t.amount);
      else {
        transfers += Math.abs(t.amount);
        if (t.isCardPayment && t.amount < 0) cardPaid += Math.abs(t.amount);
      }
    });
    return {
      income: income,
      spending: spending,
      net: income - spending,
      transfers: transfers,
      cardPaid: cardPaid,
      count: rows.length
    };
  }

  function byCategory(month) {
    var totals = {};
    activeFor(month).forEach(function (t) {
      if (t.kind !== 'spending') return;
      var c = t.category || CONFIG.categories.fallback;
      totals[c] = (totals[c] || 0) + Math.abs(t.amount);
    });
    // Fixed slot order — a category keeps its colour whatever else is on screen.
    return CONFIG.categories.order
      .filter(function (c) { return totals[c] > 0; })
      .map(function (c) {
        return {
          key: c,
          label: CONFIG.categories.labels[c] || c,
          value: Math.round(totals[c] * 100) / 100,
          color: CONFIG.colors.categories[c]
        };
      });
  }

  function topMerchants(month, limit) {
    var totals = {};
    activeFor(month).forEach(function (t) {
      if (t.kind !== 'spending') return;
      var m = t.merchant || t.description;
      if (!totals[m]) totals[m] = { value: 0, count: 0 };
      totals[m].value += Math.abs(t.amount);
      totals[m].count++;
    });
    return Object.keys(totals)
      .map(function (m) {
        return { key: m, label: m, value: Math.round(totals[m].value * 100) / 100, count: totals[m].count };
      })
      .sort(function (a, b) { return b.value - a.value; })
      .slice(0, limit || 8);
  }

  /* ------------------------------------------------------------- rendering */

  function renderAll() {
    renderMonthSelect();
    renderDashboard();
    renderTrends();
    renderLedger();
    renderCounts();
    $('#empty-state').hidden = state.transactions.length > 0;
    $('#app-body').hidden = state.transactions.length === 0;
  }

  function renderCounts() {
    var excludedCount = state.transactions.filter(isExcluded).length;
    $('#ledger-count').textContent =
      state.transactions.length + ' transaction' + (state.transactions.length === 1 ? '' : 's') +
      (excludedCount ? ' · ' + excludedCount + ' excluded' : '');
    $('#btn-reset').disabled = excludedCount === 0;
  }

  function renderMonthSelect() {
    var sel = $('#month-select');
    var months = monthsPresent();
    if (state.month && months.indexOf(state.month) === -1) months.unshift(state.month);
    sel.innerHTML = months.map(function (m) {
      return '<option value="' + m + '"' + (m === state.month ? ' selected' : '') + '>' + monthLabel(m) + '</option>';
    }).join('');

    var lsel = $('#ledger-month');
    lsel.innerHTML = '<option value="all">All months</option>' + monthsPresent().map(function (m) {
      return '<option value="' + m + '"' + (m === state.ledgerMonth ? ' selected' : '') + '>' + monthLabel(m) + '</option>';
    }).join('');

    var accounts = {};
    state.transactions.forEach(function (t) { if (t.account) accounts[t.account] = true; });
    var asel = $('#ledger-account');
    asel.innerHTML = '<option value="all">All accounts</option>' + Object.keys(accounts).sort().map(function (a) {
      return '<option value="' + esc(a) + '"' + (a === state.ledgerAccount ? ' selected' : '') + '>' + esc(a) + '</option>';
    }).join('');
  }

  function monthLabel(m) {
    var parts = String(m).split('-');
    var d = new Date(+parts[0], +parts[1] - 1, 1);
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  function renderDashboard() {
    var m = metrics(state.month);

    setStat('#stat-income', m.income, 'income');
    setStat('#stat-spending', m.spending, 'spending');
    setStat('#stat-net', m.net, 'net');

    $('#net-note').textContent = m.transfers
      ? money(m.transfers) + ' moved between accounts (not counted)'
      : 'No transfers this month';

    charts.donut($('#chart-categories'), byCategory(state.month), {
      size: 248,
      thickness: 30,
      centerLabel: 'Spent',
      ariaLabel: 'Spending by category for ' + monthLabel(state.month),
      emptyText: 'No spending recorded for ' + monthLabel(state.month) + '.'
    });

    charts.bars($('#chart-merchants'), topMerchants(state.month, 8), {
      color: CONFIG.colors.bar,
      emptyText: 'No merchants for ' + monthLabel(state.month) + '.'
    });

    var cats = byCategory(state.month);
    $('#category-count').textContent = cats.length ? cats.length + ' categories' : '';
    var merchants = topMerchants(state.month, 8);
    $('#merchant-count').textContent = merchants.length ? 'Top ' + merchants.length : '';
  }

  function setStat(sel, value, kind) {
    var node = $(sel);
    var v = node.querySelector('.stat-value');
    var sign = '';
    if (kind === 'net') sign = value > 0 ? '+' : (value < 0 ? '−' : '');
    v.textContent = sign + money(value);
    node.classList.toggle('is-negative', kind === 'net' && value < 0);
    node.classList.toggle('is-positive', kind === 'net' && value > 0);
  }

  /* ---------------------------------------------------------------- trends */

  function trendData() {
    var limit = state.trendRange === 'all' ? null : +state.trendRange;
    var months = trends.windowOf(state.transactions, limit);
    var rows = trends.monthly(state.transactions, isExcluded, months);
    var cats = trends.byCategory(state.transactions, isExcluded, months);
    return {
      months: months,
      rows: rows,
      cats: cats,
      summary: trends.summary(rows),
      change: trends.change(rows)
    };
  }

  function signed(v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + money(v); }

  function pctText(p) {
    if (p == null || !isFinite(p)) return '';
    return (p > 0 ? '+' : '−') + Math.round(Math.abs(p) * 100) + '%';
  }

  function renderTrends() {
    var d = trendData();
    var s = d.summary;

    $('#trend-span').textContent = d.months.length
      ? s.months + ' month' + (s.months === 1 ? '' : 's') + ' with data · ' +
        trends.monthLabel(d.months[0]) + ' – ' + trends.monthLabel(d.months[d.months.length - 1])
      : 'No history yet.';

    setStat('#trend-stat-income', s.avgIncome, 'income');
    setStat('#trend-stat-spending', s.avgSpending, 'spending');
    setStat('#trend-stat-net', s.avgNet, 'net');

    $('#trend-stat-net .stat-note').textContent = s.savedShare == null
      ? 'No income recorded in this range'
      : (s.savedShare >= 0
          ? 'Keeping ' + Math.round(s.savedShare * 100) + '% of income'
          : 'Spending ' + Math.round(Math.abs(s.savedShare) * 100) + '% more than income');

    /* Headline change: the latest month's spending against the one before. */
    var c = d.change;
    $('#trend-change').textContent = c
      ? trends.monthShort(c.month, true) + ' spending ' + signed(c.spending.delta) +
        (c.spending.pct == null ? '' : ' (' + pctText(c.spending.pct) + ')') +
        ' vs ' + trends.monthShort(c.previousMonth, true)
      : '';

    charts.lines($('#chart-trend-lines'), {
      months: d.months,
      height: 290,
      ariaLabel: 'Income, spending and net by month',
      emptyText: 'Upload a CSV to start building a history.',
      series: [
        { key: 'income', label: 'Income', color: CONFIG.colors.income, values: d.rows.map(function (r) { return r.income; }) },
        { key: 'spending', label: 'Spending', color: CONFIG.colors.spending, values: d.rows.map(function (r) { return r.spending; }) },
        { key: 'net', label: 'Net', color: CONFIG.colors.net, signed: true, values: d.rows.map(function (r) { return r.net; }) }
      ]
    });

    charts.stack($('#chart-trend-stack'), {
      rows: d.cats.rows,
      height: 268,
      ariaLabel: 'Spending by category for each month',
      emptyText: 'No spending in this range.'
    });

    $('#trend-stack-meta').textContent = d.cats.keys.length
      ? d.cats.keys.length + ' categories' : '';

    renderMovers(trends.movers(d.cats, 7), d.cats);
    renderTrendTable(d.rows);
  }

  function renderMovers(list, cats) {
    var host = $('#trend-movers');
    var live = (cats.rows || []).filter(function (r) { return r.total > 0; });

    if (!list.length) {
      host.innerHTML = '<p class="viz-empty">' + (live.length < 2
        ? 'Two months of spending are needed before anything can be compared.'
        : 'Nothing moved in this range.') + '</p>';
      $('#trend-movers-meta').textContent = '';
      return;
    }

    var latest = live[live.length - 1];
    $('#trend-movers-meta').textContent = trends.monthShort(latest.month, true) + ' vs average';

    host.innerHTML = '<ul class="movers">' + list.map(function (m) {
      var dir = m.delta > 0 ? 'up' : m.delta < 0 ? 'down' : 'flat';
      return '<li class="mover">' +
        '<i class="legend-swatch" style="background:' + m.color + '"></i>' +
        '<span class="mover-label">' + esc(m.label) + '</span>' +
        '<span class="mover-value">' + money(m.value) + '</span>' +
        '<span class="mover-delta is-' + dir + '">' +
          (dir === 'flat' ? '—' : signed(m.delta)) +
        '</span>' +
        '<span class="mover-base">avg ' + money(m.baseline) + '</span>' +
      '</li>';
    }).join('') + '</ul>';
  }

  function renderTrendTable(rows) {
    var body = $('#trend-table-body');

    if (!rows.length) {
      body.innerHTML = '<tr class="ledger-empty"><td colspan="6">Nothing imported yet.</td></tr>';
      $('#trend-table-meta').textContent = '';
      return;
    }

    /* Newest first to read, but "vs prior" still means the month before it. */
    var prior = {};
    rows.forEach(function (r, i) { prior[r.month] = i > 0 ? rows[i - 1] : null; });

    $('#trend-table-meta').textContent = rows.length + ' month' + (rows.length === 1 ? '' : 's');

    body.innerHTML = rows.slice().reverse().map(function (r) {
      var p = prior[r.month];
      var delta = p ? r.net - p.net : null;
      var deltaCell = delta == null ? '<span class="delta-none">—</span>'
        : '<span class="delta is-' + (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat') + '">' + signed(delta) + '</span>';

      return '<tr' + (r.count ? '' : ' class="is-off"') + '>' +
        '<td class="cell-month">' + esc(trends.monthLabel(r.month)) + '</td>' +
        '<td class="cell-amount amount-in">' + (r.income ? money(r.income) : '—') + '</td>' +
        '<td class="cell-amount">' + (r.spending ? money(r.spending) : '—') + '</td>' +
        '<td class="cell-amount ' + (r.net < 0 ? 'amount-neg' : 'amount-in') + '">' + signed(r.net) + '</td>' +
        '<td class="cell-amount">' + deltaCell + '</td>' +
        '<td class="cell-count">' + r.count + '</td>' +
      '</tr>';
    }).join('');
  }

  /* ---------------------------------------------------------------- ledger */

  function ledgerRows() {
    var q = state.ledgerQuery.trim().toLowerCase();
    return state.transactions
      .filter(function (t) {
        if (state.ledgerMonth !== 'all' && t.date.slice(0, 7) !== state.ledgerMonth) return false;
        if (state.ledgerAccount !== 'all' && t.account !== state.ledgerAccount) return false;
        if (q) {
          var hay = (t.merchant + ' ' + t.description + ' ' + (t.category || '') + ' ' + t.account).toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      })
      .sort(function (a, b) {
        if (a.date === b.date) return Math.abs(b.amount) - Math.abs(a.amount);
        return a.date < b.date ? 1 : -1;
      });
  }

  function renderLedger() {
    var rows = ledgerRows();
    var body = $('#ledger-body');

    if (!rows.length) {
      body.innerHTML = '<tr class="ledger-empty"><td colspan="6">No transactions match these filters.</td></tr>';
      return;
    }

    body.innerHTML = rows.map(function (t) {
      var off = isExcluded(t);

      /* Card payments are markers, not spending — visually distinct, inline. */
      if (t.isCardPayment) {
        return '<tr class="row-marker' + (off ? ' is-off' : '') + '" data-id="' + t.id + '">' +
          '<td class="cell-date">' + dayLabel(t.date) + '</td>' +
          '<td class="cell-merchant" colspan="3">' +
            '<span class="marker-chip">Paid card — ' + money(t.amount) + '</span>' +
            '<span class="marker-desc">' + esc(t.description) + '</span>' +
          '</td>' +
          '<td class="cell-account">' + esc(t.account) + '</td>' +
          '<td class="cell-action">' + excludeButton(t, off) + '</td>' +
        '</tr>';
      }

      var amountClass = t.amount > 0 ? 'amount-in' : 'amount-out';
      var catLabel = t.kind === 'income' ? 'Income'
                   : t.kind === 'transfer' ? 'Transfer'
                   : (CONFIG.categories.labels[t.category] || t.category || 'Other');
      var dot = t.kind === 'spending'
        ? '<i class="cat-dot" style="background:' + CONFIG.colors.categories[t.category] + '"></i>'
        : '<i class="cat-dot cat-dot--muted"></i>';

      return '<tr class="' + (off ? 'is-off' : '') + '" data-id="' + t.id + '">' +
        '<td class="cell-date">' + dayLabel(t.date) + '</td>' +
        '<td class="cell-merchant"><span class="merchant-name">' + esc(t.merchant) + '</span>' +
          '<span class="merchant-raw">' + esc(t.description) + '</span></td>' +
        '<td class="cell-amount ' + amountClass + '">' + (t.amount > 0 ? '+' : '−') + money(t.amount) + '</td>' +
        '<td class="cell-category">' + dot + '<span>' + esc(catLabel) + '</span></td>' +
        '<td class="cell-account">' + esc(t.account) + '</td>' +
        '<td class="cell-action">' + excludeButton(t, off) + '</td>' +
      '</tr>';
    }).join('');
  }

  function excludeButton(t, off) {
    return '<button class="x-btn" data-action="toggle" data-id="' + t.id + '" ' +
      'aria-pressed="' + (off ? 'true' : 'false') + '" ' +
      'title="' + (off ? 'Include again' : 'Exclude from totals') + '" ' +
      'aria-label="' + (off ? 'Include' : 'Exclude') + ' ' + esc(t.merchant) + '">' +
      (off ? '↺' : '✕') + '</button>';
  }

  function dayLabel(iso) {
    var p = iso.split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return '<span class="d-day">' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + '</span>' +
           '<span class="d-year">' + p[0] + '</span>';
  }

  /* ----------------------------------------------------------- interaction */

  function toggleExclude(id) {
    if (state.excluded[id]) delete state.excluded[id];
    else state.excluded[id] = true;
    persistExclusions();

    // Repaint the one row in place, then the numbers — the row never moves.
    var tx = state.transactions.filter(function (t) { return t.id === id; })[0];
    var tr = $('#ledger-body tr[data-id="' + id + '"]');
    if (tr && tx) {
      var off = isExcluded(tx);
      tr.classList.toggle('is-off', off);
      var btn = tr.querySelector('.x-btn');
      btn.textContent = off ? '↺' : '✕';
      btn.setAttribute('aria-pressed', off ? 'true' : 'false');
      btn.setAttribute('title', off ? 'Include again' : 'Exclude from totals');
    }
    renderDashboard();
    renderCounts();
  }

  function persistExclusions() {
    Store.saveExclusions(Object.keys(state.excluded))
      .catch(function (e) { toast('Could not save exclusions: ' + e.message, 'error'); });
  }

  function resetAll() {
    state.excluded = {};
    Store.reset().catch(function (e) { toast('Reset failed: ' + e.message, 'error'); });
    renderAll();
    toast('All changes reset — every transaction is back in the totals.');
  }

  /* -------------------------------------------------------------- importing */

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    if (isUploadOpen()) renderQueue(files);

    var readers = files.map(function (f) {
      return new Promise(function (resolve) {
        var r = new FileReader();
        r.onload = function () { resolve({ name: f.name, text: String(r.result) }); };
        r.onerror = function () { resolve({ name: f.name, text: '', error: 'Could not read the file.' }); };
        r.readAsText(f);
      });
    });

    setBusy(true);
    Promise.all(readers).then(function (loaded) {
      var reports = [];
      var ledger = state.transactions.slice();

      loaded.forEach(function (f) {
        if (f.error) { reports.push({ file: f.name, errors: [f.error] }); return; }
        var res = global.FD.parse.parseFile(f.text, f.name);
        if (res.errors.length) {
          reports.push({ file: f.name, errors: res.errors, meta: res.meta });
          return;
        }
        var classified = global.FD.classify.classifyAll(res.transactions);
        var merged = global.FD.parse.merge(ledger, classified);
        ledger = merged.transactions;
        reports.push({
          file: f.name, meta: res.meta, added: merged.added,
          duplicates: merged.duplicates, errors: []
        });
      });

      state.transactions = ledger;
      state.lastImport = reports;
      if (!state.month || monthsPresent().indexOf(state.month) === -1) state.month = defaultMonth();

      return Store.saveTransactions(ledger).then(function () {
        renderAll();
        renderImportReport(reports);
        setBusy(false);
        closeUpload();                    // the report behind it is the answer now
      });
    }).catch(function (e) {
      setBusy(false);
      closeUpload();
      toast('Import failed: ' + e.message, 'error');
    });
  }

  function renderImportReport(reports) {
    var panel = $('#import-report');
    var added = reports.reduce(function (a, r) { return a + (r.added || 0); }, 0);
    var dupes = reports.reduce(function (a, r) { return a + (r.duplicates || 0); }, 0);
    var failed = reports.filter(function (r) { return r.errors && r.errors.length; }).length;

    var detail = reports.map(function (r) {
      if (r.errors && r.errors.length) {
        return '<div class="report-file report-file--error">' +
          '<span class="report-name">' + esc(r.file) + '</span>' +
          '<span class="report-detail">' + esc(r.errors.join(' ')) + '</span></div>';
      }
      var m = r.meta || {};
      var cols = m.columns || {};
      var colText = Object.keys(cols).map(function (k) { return k + ' ← "' + cols[k] + '"'; }).join(' · ');
      return '<div class="report-file">' +
        '<span class="report-name">' + esc(r.file) + ' — ' + r.added + ' added, ' + r.duplicates + ' duplicate' +
          (r.duplicates === 1 ? '' : 's') + '</span>' +
        '<span class="report-detail">' +
          'header row ' + m.headerRow + ' · ' + m.rowsParsed + ' rows · ' + esc(String(m.signConvention || '')) +
          ' · ' + esc(String(m.dateFormat || '')) +
          (m.notes && m.notes.length ? ' · ' + esc(m.notes.join(' ')) : '') +
        '</span>' +
        '<span class="report-cols">' + esc(colText) + '</span>' +
      '</div>';
    }).join('');

    panel.innerHTML =
      '<div class="report-head">' +
        '<strong>' + added + ' new transaction' + (added === 1 ? '' : 's') + '</strong>' +
        (dupes ? '<span class="report-dupe">' + dupes + ' duplicate' + (dupes === 1 ? '' : 's') + ' skipped</span>' : '') +
        (failed ? '<span class="report-dupe">' + failed + ' file' + (failed === 1 ? '' : 's') + ' could not be read</span>' : '') +
        '<button class="ghost-btn report-toggle" data-action="toggle-report" aria-expanded="false">How it was read</button>' +
        '<button class="ghost-btn" data-action="close-report" aria-label="Dismiss import report">Dismiss</button>' +
      '</div>' +
      '<div class="report-files" hidden>' + detail + '</div>';

    panel.hidden = false;
  }

  function setBusy(on) {
    $('#drop-zone').classList.toggle('is-busy', !!on);
    $('#upload-modal').classList.toggle('is-busy', !!on);
  }

  /* --------------------------------------------------------- upload dialog */

  var lastFocus = null;

  function isUploadOpen() { return !$('#upload-modal').hidden; }

  function openUpload() {
    if (isUploadOpen()) return;
    lastFocus = document.activeElement;
    var queue = $('#upload-queue');
    queue.innerHTML = '';
    queue.hidden = true;
    $('#upload-modal').hidden = false;
    document.body.classList.add('is-modal');
    $('#upload-drop').focus();
  }

  function closeUpload() {
    if (!isUploadOpen()) return;
    $('#upload-modal').hidden = true;
    $('#upload-drop').classList.remove('is-over');
    document.body.classList.remove('is-modal');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    lastFocus = null;
  }

  function fileSize(bytes) {
    if (typeof bytes !== 'number') return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function renderQueue(files) {
    var ul = $('#upload-queue');
    ul.innerHTML = files.map(function (f) {
      return '<li class="upload-item">' +
        '<span class="upload-name">' + esc(f.name) + '</span>' +
        '<span class="upload-size">' + fileSize(f.size) + '</span></li>';
    }).join('');
    ul.hidden = !files.length;
  }

  function wireUpload() {
    var modal = $('#upload-modal');
    var drop = $('#upload-drop');
    var input = $('#file-input');

    modal.addEventListener('click', function (e) {
      if (e.target.closest('[data-action="close-upload"]')) closeUpload();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isUploadOpen()) closeUpload();
    });

    /* The whole panel is one button, so Enter and Space open the picker too. */
    drop.addEventListener('click', function () { input.click(); });

    var depth = 0;
    drop.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      depth++;
      drop.classList.add('is-over');
    });
    drop.addEventListener('dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    });
    drop.addEventListener('dragleave', function (e) {
      e.stopPropagation();
      depth = Math.max(0, depth - 1);
      if (!depth) drop.classList.remove('is-over');
    });
    drop.addEventListener('drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();               // the window handler must not read it twice
      depth = 0;
      drop.classList.remove('is-over');
      handleFiles(e.dataTransfer.files);
    });
  }

  /* -------------------------------------------------------------- chrome */

  function hasFiles(e) {
    var dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.types) {
      for (var i = 0; i < dt.types.length; i++) if (dt.types[i] === 'Files') return true;
      return false;
    }
    return true;
  }

  function wireChrome() {
    // Pages
    $$('[data-page]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.page = btn.getAttribute('data-page');
        $$('[data-page]').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
          b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
        });
        $('#page-dashboard').hidden = state.page !== 'dashboard';
        $('#page-trends').hidden = state.page !== 'trends';
        $('#page-ledger').hidden = state.page !== 'ledger';
        charts.hideTip();
      });
    });

    // Upload — the button opens a dialog that takes a click or a drop
    var input = $('#file-input');
    $('#btn-upload').addEventListener('click', openUpload);
    $('#btn-upload-empty').addEventListener('click', openUpload);
    input.addEventListener('change', function () { handleFiles(input.files); input.value = ''; });
    wireUpload();

    // Drag and drop anywhere on the page; the overlay is purely visual.
    var dz = $('#drop-zone');
    var dragDepth = 0;
    window.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (isUploadOpen()) return;        // the dialog is already showing a target
      dragDepth++;
      dz.classList.add('is-over');
    });
    window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) dz.classList.remove('is-over');
    });
    window.addEventListener('drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      dz.classList.remove('is-over');
      handleFiles(e.dataTransfer.files);
    });

    // Month
    $('#month-select').addEventListener('change', function (e) {
      state.month = e.target.value;
      renderDashboard();
    });

    // Trend range
    $('#trend-range').addEventListener('change', function (e) {
      state.trendRange = e.target.value;
      charts.hideTip();
      renderTrends();
    });

    // Ledger filters
    $('#ledger-month').addEventListener('change', function (e) { state.ledgerMonth = e.target.value; renderLedger(); });
    $('#ledger-account').addEventListener('change', function (e) { state.ledgerAccount = e.target.value; renderLedger(); });
    $('#ledger-search').addEventListener('input', function (e) { state.ledgerQuery = e.target.value; renderLedger(); });

    // Row exclude / include
    $('#ledger-body').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="toggle"]');
      if (!btn) return;
      toggleExclude(btn.getAttribute('data-id'));
    });

    // Reset
    $('#btn-reset').addEventListener('click', function () {
      if (!Object.keys(state.excluded).length) return;
      resetAll();
    });

    // Clear everything
    $('#btn-clear').addEventListener('click', function () {
      if (!confirm('Remove every imported transaction from storage? This cannot be undone.')) return;
      Store.clearAll().then(function () {
        state.transactions = []; state.excluded = {}; state.lastImport = null;
        $('#import-report').hidden = true;
        renderAll();
        toast('Ledger cleared.');
      });
    });

    // Import report dismiss
    $('#import-report').addEventListener('click', function (e) {
      if (e.target.closest('[data-action="close-report"]')) { $('#import-report').hidden = true; return; }
      var t = e.target.closest('[data-action="toggle-report"]');
      if (!t) return;
      var files = $('.report-files', $('#import-report'));
      var open = files.hidden;
      files.hidden = !open;
      t.setAttribute('aria-expanded', open ? 'true' : 'false');
      t.textContent = open ? 'Hide details' : 'How it was read';
    });

    // Cloud sync panel
    $('#btn-backend').addEventListener('click', function () {
      var p = $('#backend-panel');
      p.hidden = !p.hidden;
    });
    $('#backend-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var email = $('#backend-email').value.trim();
      var password = $('#backend-password').value;
      var mode = e.submitter && e.submitter.getAttribute('data-mode') === 'signup' ? 'signUp' : 'signIn';
      $('#backend-message').textContent = 'Connecting…';
      Store[mode](email, password)
        .then(function (status) {
          renderBackendStatus(status);
          $('#backend-message').textContent = status.backend === 'supabase'
            ? 'Connected. Loading your ledger…'
            : (status.detail || 'Could not connect.');
          if (status.backend === 'supabase') return load();
        })
        .catch(function (err) { $('#backend-message').textContent = err.message; });
    });
    $('#btn-signout').addEventListener('click', function () {
      Store.signOut().then(function (status) {
        renderBackendStatus(status);
        $('#backend-message').textContent = 'Signed out — back to browser storage.';
        return load();
      });
    });
  }

  function renderBackendStatus(status) {
    var pill = $('#btn-backend');
    pill.querySelector('.pill-label').textContent = status.label;
    pill.classList.toggle('is-cloud', status.backend === 'supabase');
    $('#backend-detail').textContent = status.detail || '';
    $('#backend-form').hidden = status.backend === 'supabase';
    $('#btn-signout').hidden = status.backend !== 'supabase';
  }

  /* ---------------------------------------------------------------- toast */

  var toastTimer;
  function toast(msg, kind) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast is-on' + (kind === 'error' ? ' is-error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 4200);
  }

  /* ----------------------------------------------------------------- load */

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  global.FD.app = { state: state, reload: load };
})(window);
