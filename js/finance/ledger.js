/* ===========================================================================
   finance/ledger.js — every row from GET /api/data, newest first (spec §8).

   Per row: kind badge, pending marker, the rule `reason` on hover, a
   category select for spending/refund rows (decide category), ✕/↺
   (decide exclude), "Name this income" on income rows (decide incomeName),
   and "Back to To sort" on rows whose sortState is income, ignored or
   linked (decide sort undo). The merchant name opens the row's drawer,
   which carries the same undo (R22).
   Transfers keep the old "Paid card — $X" marker style.

   Fee rows (id fee:<id>) are derived on the server and cannot be decided
   on, so they get no controls. Every decision re-fetches /api/data (R7).
   Filters live in memory only.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD;
  FD.finance = FD.finance || {};
  FD.finance.pages = FD.finance.pages || {};

  var KIND_LABEL = {
    income: 'Income', spending: 'Spending', refund: 'Refund', transfer: 'Transfer',
    to_sort: 'To sort', ignored: 'Ignored', excluded: 'Excluded', pending_dup: 'Checking'
  };
  var PAGE = 300;

  var filters = { q: '', account: 'all', kind: 'all', scope: 'month', limit: PAGE };

  function U() { return FD.finance.util; }

  function isFee(r) { return String(r.id).slice(0, 4) === 'fee:'; }

  function sortedRows(data) {
    return (data.rows || []).slice().sort(function (a, b) {
      var da = String(a.date || ''), db = String(b.date || '');
      if (da !== db) return da < db ? 1 : -1;
      return Math.abs(Number(b.amount) || 0) - Math.abs(Number(a.amount) || 0) || (String(a.id) < String(b.id) ? -1 : 1);
    });
  }

  function matches(r, month, accounts) {
    if (filters.scope === 'month' && String(r.date || '').slice(0, 7) !== month) return false;
    if (filters.account !== 'all' && r.accountId !== filters.account) return false;
    if (filters.kind !== 'all' && r.kind !== filters.kind) return false;
    var q = filters.q.trim().toLowerCase();
    if (q) {
      var hay = [r.name, r.merchantName, r.counterpartyName, r.memo, r.category, r.reason, r.incomeSourceName,
        U().accountLabel(accounts[r.accountId]), String(Math.abs(Number(r.amount) || 0).toFixed(2))].join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  /* ---------------------------------------------------------- controls */

  function busy(nodes, on) { nodes.forEach(function (n) { if (n) n.disabled = on; }); }

  function fail(e) { FD.ui.toast(U().errText(e), 'error'); }

  function excludeButton(r) {
    var ui = FD.ui;
    var off = r.kind === 'excluded';
    var who = U().merchantOf(r);
    var b = ui.el('button', {
      type: 'button', class: 'x-btn', 'aria-pressed': String(off),
      title: off ? 'Include again' : 'Exclude from totals',
      'aria-label': (off ? 'Include ' : 'Exclude ') + who
    }, off ? '↺' : '✕');
    b.addEventListener('click', function () {
      busy([b], true);
      U().decide({ type: 'exclude', txId: r.id, excluded: !off }, off ? 'Included again.' : 'Excluded from totals.')
        .catch(function (e) { busy([b], false); fail(e); });
    });
    return b;
  }

  function categorySelect(r, data) {
    var ui = FD.ui, u = U();
    var cur = String(r.category || 'other');
    var sel = ui.el('select', { class: 'cat-select', 'aria-label': 'Category for ' + u.merchantOf(r) },
      u.categories(data).map(function (k) { return ui.el('option', { value: k, selected: k === cur }, u.categoryLabel(k)); }));
    sel.addEventListener('change', function () {
      var next = sel.value;
      sel.disabled = true;
      u.decide({ type: 'category', txId: r.id, category: next }, 'Category saved.')
        .catch(function (e) { sel.value = cur; sel.disabled = false; fail(e); });
    });
    return sel;
  }

  function nameIncome(cell, r) {
    var ui = FD.ui, el = ui.el;
    var open = el('button', { type: 'button', class: 'link-btn' }, r.incomeSourceName && r.incomeSourceName !== 'Other income' ? 'Rename source' : 'Name this income');
    open.addEventListener('click', function () {
      open.hidden = true;
      var input = el('input', { type: 'text', maxlength: '100', placeholder: 'e.g. Acme payroll', 'aria-label': 'Income source name', value: r.incomeSourceName && r.incomeSourceName !== 'Other income' ? r.incomeSourceName : '' });
      var similar = el('input', { type: 'checkbox', 'aria-label': 'Apply to similar deposits' });
      var save = el('button', { type: 'submit', class: 'btn-primary btn-sm' }, 'Save');
      var cancel = el('button', { type: 'button', class: 'btn btn-quiet btn-sm' }, 'Cancel');
      var form = el('form', { class: 'inline-form' }, [input,
        el('label', { class: 'check' }, [similar, ' Apply to similar deposits']), save, cancel]);
      cancel.addEventListener('click', function () { form.remove(); open.hidden = false; });
      form.addEventListener('submit', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var name = String(input.value || '').trim();
        if (!name) { ui.toast('Give the income a name.', 'error'); return; }
        busy([input, similar, save, cancel], true);
        U().decide({ type: 'incomeName', txId: r.id, name: name, applyToSimilar: !!similar.checked }, 'Income named.')
          .catch(function (e2) { busy([input, similar, save, cancel], false); fail(e2); });
      });
      cell.appendChild(form);
      input.focus();
    });
    return open;
  }

  function canUndoSort(r) {
    return r.sortState === 'income' || r.sortState === 'ignored' || r.sortState === 'linked';
  }

  function undoSort(r) {
    var b = FD.ui.el('button', { type: 'button', class: 'link-btn' }, 'Back to To sort');
    b.addEventListener('click', function () {
      busy([b], true);
      U().decide({ type: 'sort', txId: r.id, action: 'undo' }, 'Moved back to To sort.').catch(function (e) { busy([b], false); fail(e); });
    });
    return b;
  }

  /* ---------------------------------------------------------------- rows */

  function kindChip(kind) {
    var k = String(kind || '');
    return FD.ui.el('span', { class: 'kind-chip kind-' + k.replace(/[^a-z_]/g, '') }, KIND_LABEL[k] || k);
  }

  function amountCell(r) {
    var a = Number(r.amount) || 0;
    return FD.ui.el('td', { class: 'cell-amount ' + (a > 0 ? 'amount-in' : 'amount-out') }, FD.ui.signedMoney(a));
  }

  function netCell(r) {
    var counts = r.kind === 'income' || r.kind === 'spending' || r.kind === 'refund';
    return FD.ui.el('td', { class: 'cell-amount cell-net' }, counts ? FD.ui.money(r.net) : '—');
  }

  function pendingChip(r) { return r.pending ? FD.ui.el('span', { class: 'pending-chip' }, 'Pending') : null; }

  function actionCell(r) {
    if (isFee(r)) return FD.ui.el('td', { class: 'cell-action', title: 'Derived from a Venmo transfer; exclude the transfer instead' });
    return FD.ui.el('td', { class: 'cell-action' }, excludeButton(r));
  }

  function transferRow(r, accounts) {
    var ui = FD.ui, el = ui.el;
    var card = /^Card payment/.test(String(r.reason || ''));
    var off = r.kind === 'excluded';
    return el('tr', { class: 'row-marker' + (off ? ' is-off' : ''), 'data-id': r.id, title: r.reason || null }, [
      el('td', { class: 'cell-date' }, String(r.date || '')),
      el('td', { class: 'cell-merchant', colspan: '3' }, [
        el('span', { class: 'marker-chip' }, (card ? 'Paid card — ' : 'Transfer — ') + ui.money(Math.abs(Number(r.amount) || 0))),
        el('span', { class: 'marker-desc' }, String(r.name || '')),
        pendingChip(r)
      ]),
      el('td', { class: 'cell-account' }, U().accountLabel(accounts[r.accountId])),
      amountCell(r),
      netCell(r),
      actionCell(r)
    ]);
  }

  function row(r, data, accounts) {
    var ui = FD.ui, el = ui.el, u = U();
    if (r.kind === 'transfer') return transferRow(r, accounts);
    var off = r.kind === 'excluded';

    var merchant = el('td', { class: 'cell-merchant', title: r.reason || null }, [
      el('button', { type: 'button', class: 'merchant-name link-btn tx-open', 'aria-label': 'Show ' + u.merchantOf(r) + ' in a drawer',
        onclick: function () { u.openTx(data, r.id, u.merchantOf(r)); } }, u.merchantOf(r)),
      r.memo != null && r.memo !== '' ? el('span', { class: 'merchant-raw' }, '“' + String(r.memo) + '”') : (r.name && r.name !== u.merchantOf(r) ? el('span', { class: 'merchant-raw' }, String(r.name)) : null),
      el('span', { class: 'row-reason' }, String(r.reason || '')),
      pendingChip(r)
    ]);

    var cat;
    if ((r.kind === 'spending' || r.kind === 'refund') && !isFee(r)) {
      cat = el('td', { class: 'cell-category' }, [el('i', { class: 'cat-dot', style: '--c:' + u.categoryColor(r.category || 'other'), 'aria-hidden': 'true' }), categorySelect(r, data)]);
    } else if (r.kind === 'spending' || r.kind === 'refund') {
      cat = el('td', { class: 'cell-category' }, [el('i', { class: 'cat-dot', style: '--c:' + u.categoryColor(r.category || 'other'), 'aria-hidden': 'true' }), ' ' + u.categoryLabel(r.category)]);
    } else if (r.kind === 'income') {
      cat = el('td', { class: 'cell-category' });
      cat.appendChild(el('span', { class: 'income-source' }, String(r.incomeSourceName || 'Other income')));
      cat.appendChild(nameIncome(cat, r));
      if (canUndoSort(r)) cat.appendChild(undoSort(r));
    } else if (r.kind === 'to_sort') {
      cat = el('td', { class: 'cell-category' }, el('a', { class: 'link-btn', href: '#/finance/to-sort' }, 'Sort it'));
    } else if (canUndoSort(r)) {
      cat = el('td', { class: 'cell-category' }, undoSort(r));
    } else {
      cat = el('td', { class: 'cell-category' }, '—');
    }

    return el('tr', { class: off ? 'is-off' : null, 'data-id': r.id }, [
      el('td', { class: 'cell-date' }, String(r.date || '')),
      merchant,
      el('td', { class: 'cell-kind' }, kindChip(r.kind)),
      cat,
      el('td', { class: 'cell-account' }, u.accountLabel(accounts[r.accountId])),
      amountCell(r),
      netCell(r),
      actionCell(r)
    ]);
  }

  function drawBody(tbody, foot, data, month) {
    var ui = FD.ui, el = ui.el;
    var accounts = U().indexes(data).accounts;
    var list = sortedRows(data).filter(function (r) { return matches(r, month, accounts); });
    tbody.textContent = '';
    foot.textContent = '';
    if (!list.length) {
      tbody.appendChild(el('tr', { class: 'ledger-empty' }, el('td', { colspan: '8' }, 'No transactions match these filters.')));
      return;
    }
    list.slice(0, filters.limit).forEach(function (r) { tbody.appendChild(row(r, data, accounts)); });
    foot.appendChild(el('span', { class: 'card-meta' }, 'Showing ' + Math.min(list.length, filters.limit) + ' of ' + list.length));
    if (list.length > filters.limit) {
      foot.appendChild(el('button', { type: 'button', class: 'btn', onclick: function () {
        filters.limit += PAGE;
        drawBody(tbody, foot, data, month);
      } }, 'Show more'));
    }
  }

  FD.finance.pages.ledger = function (host, ctx) {
    var ui = FD.ui, el = ui.el;
    var head = el('div', { class: 'fin-page-head' }, [
      el('h1', { class: 'page-title' }, 'Ledger'),
      el('button', { type: 'button', class: 'btn-primary', onclick: function () { FD.finance.csvUpload.open(); } }, 'Upload CSV')
    ]);
    host.appendChild(head);
    if (!ctx.data) { host.appendChild(U().stateMessage(ctx)); return; }
    var data = ctx.data;
    var month = String(ctx.month || '');

    var tbody = el('tbody');
    var foot = el('div', { class: 'ledger-foot' });
    var redraw = function () { filters.limit = PAGE; drawBody(tbody, foot, data, month); };

    var search = el('input', { type: 'search', placeholder: 'Search merchant, memo, amount…', 'aria-label': 'Search transactions', value: filters.q });
    search.addEventListener('input', function () { filters.q = search.value; redraw(); });

    var account = el('select', { 'aria-label': 'Account' }, [el('option', { value: 'all', selected: filters.account === 'all' }, 'All accounts')]
      .concat((data.accounts || []).map(function (a) { return el('option', { value: a.id, selected: filters.account === a.id }, U().accountLabel(a)); })));
    account.addEventListener('change', function () { filters.account = account.value; redraw(); });

    var kind = el('select', { 'aria-label': 'Kind' }, [el('option', { value: 'all', selected: filters.kind === 'all' }, 'All kinds')]
      .concat(Object.keys(KIND_LABEL).map(function (k) { return el('option', { value: k, selected: filters.kind === k }, KIND_LABEL[k]); })));
    kind.addEventListener('change', function () { filters.kind = kind.value; redraw(); });

    var scope = U().segmented([['month', ui.monthLabel(month)], ['all', 'All dates']], filters.scope, function (v) {
      filters.scope = v;
      FD.router.render();
    }, 'Date range');

    host.appendChild(el('section', { class: 'card' }, [
      el('div', { class: 'ledger-tools' }, [search, account, kind, scope]),
      el('div', { class: 'table-scroll' }, el('table', { class: 'ledger ledger-main' }, [
        el('thead', null, el('tr', null, [
          el('th', { scope: 'col', class: 'cell-date' }, 'Date'),
          el('th', { scope: 'col' }, 'Merchant'),
          el('th', { scope: 'col' }, 'Kind'),
          el('th', { scope: 'col' }, 'Category'),
          el('th', { scope: 'col' }, 'Account'),
          el('th', { scope: 'col', class: 'cell-amount' }, 'Amount'),
          el('th', { scope: 'col', class: 'cell-amount' }, 'Counts'),
          el('th', { scope: 'col', class: 'cell-action' }, el('span', { class: 'sr-only' }, 'Exclude'))
        ])),
        tbody
      ])),
      foot
    ]));
    drawBody(tbody, foot, data, month);
  };

  FD.finance.ledgerFilters = filters;
})(window);
