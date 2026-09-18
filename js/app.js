/* ===========================================================================
   app.js — UI and state. Reads and writes data only through FD.Store.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = global.FD.CONFIG;
  var Store = global.FD.Store;
  var charts = global.FD.charts;
  var esc = charts.escapeHTML;
  var money = charts.money;

  var state = {
    transactions: [],
    excluded: {},           // id → true
    month: null,            // 'YYYY-MM'
    page: 'dashboard',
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
      });
    }).catch(function (e) {
      setBusy(false);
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
        $('#page-ledger').hidden = state.page !== 'ledger';
        charts.hideTip();
      });
    });

    // Upload
    var input = $('#file-input');
    $('#btn-upload').addEventListener('click', function () { input.click(); });
    $('#btn-upload-empty').addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { handleFiles(input.files); input.value = ''; });

    // Drag and drop anywhere on the page; the overlay is purely visual.
    var dz = $('#drop-zone');
    var dragDepth = 0;
    window.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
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
