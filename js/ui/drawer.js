/* ===========================================================================
   ui/drawer.js — the transactions behind any figure (spec §8).

   FD.ui.drawer.open({ title, total, rows: [{ date, merchant, account, amount,
                                             net, reason, kind }] })
   A row may carry action: { label, run() → Promise } (one undo per row,
   R22); the drawer then shows an action column and disables the button
   while it runs.
   The footer shows Σ net (summed in cents). It must equal `total`; if it
   ever does not, the drawer says so instead of hiding it.
   All row fields are untrusted and go in via textContent.
   =========================================================================== */
(function (global) {
  'use strict';

  var ui = global.FD.ui;
  var el = ui.el;
  var current = null;

  var KIND_LABEL = {
    income: 'Income', spending: 'Spending', refund: 'Refund', transfer: 'Transfer',
    to_sort: 'To sort', ignored: 'Ignored', excluded: 'Excluded', fee: 'Fee', fees: 'Fee'
  };

  function cents(n) { return Math.round((Number(n) || 0) * 100); }

  function sumNet(rows) {
    return (rows || []).reduce(function (a, r) { return a + cents(r.net); }, 0) / 100;
  }

  function close() {
    if (!current) return;
    var c = current;
    current = null;
    global.document.removeEventListener('keydown', c.onKey, true);
    c.node.remove();
    global.document.body.classList.remove('has-drawer');
    if (c.prev && c.prev.focus) c.prev.focus();
  }

  function actionCell(r) {
    var a = r.action;
    if (!a || typeof a.run !== 'function') return el('td', { class: 'cell-action' });
    var b = el('button', { type: 'button', class: 'btn btn-sm drawer-undo' }, String(a.label || 'Undo'));
    b.addEventListener('click', function () {
      b.disabled = true;
      Promise.resolve().then(a.run).catch(function () { b.disabled = false; });
    });
    return el('td', { class: 'cell-action' }, b);
  }

  function row(r, withActions) {
    var amount = Number(r.amount) || 0;
    var net = Number(r.net) || 0;
    var kind = String(r.kind || '');
    return el('tr', null, [
      el('td', { class: 'cell-date' }, String(r.date || '')),
      el('td', { class: 'cell-merchant' }, [
        el('span', { class: 'drawer-merchant' }, String(r.merchant || '—')),
        r.reason ? el('span', { class: 'drawer-reason' }, String(r.reason)) : null
      ]),
      el('td', { class: 'cell-account' }, String(r.account || '')),
      el('td', { class: 'cell-kind' }, kind ? el('span', { class: 'kind-chip kind-' + kind.replace(/[^a-z_]/g, '') }, KIND_LABEL[kind] || kind) : null),
      el('td', { class: 'cell-amount' }, ui.signedMoney(amount)),
      el('td', { class: 'cell-amount cell-net' }, ui.money(net)),
      withActions ? actionCell(r) : null
    ]);
  }

  function open(opts) {
    opts = opts || {};
    close();
    var rows = (opts.rows || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    });
    var sum = sumNet(rows);
    var withActions = rows.some(function (r) { return r.action; });
    var hasTotal = opts.total != null && isFinite(Number(opts.total));
    var mismatch = hasTotal && cents(sum) !== cents(opts.total);
    if (mismatch && global.console) global.console.warn('drawer: Σ net', sum, '≠ total', opts.total);

    var closeBtn = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕');

    var body = rows.length
      ? el('div', { class: 'table-scroll' }, el('table', { class: 'ledger drawer-table' }, [
          el('thead', null, el('tr', null, [
            el('th', { scope: 'col', class: 'cell-date' }, 'Date'),
            el('th', { scope: 'col' }, 'Merchant · rule'),
            el('th', { scope: 'col' }, 'Account'),
            el('th', { scope: 'col' }, 'Kind'),
            el('th', { scope: 'col', class: 'cell-amount' }, 'Amount'),
            el('th', { scope: 'col', class: 'cell-amount' }, 'Counts'),
            withActions ? el('th', { scope: 'col', class: 'cell-action' }, el('span', { class: 'sr-only' }, 'Undo')) : null
          ])),
          el('tbody', null, rows.map(function (r) { return row(r, withActions); }))
        ]))
      : ui.components.emptyState('No transactions behind this figure.');

    var foot = el('footer', { class: 'drawer-foot' }, [
      el('span', { class: 'label' }, rows.length + ' transaction' + (rows.length === 1 ? '' : 's') + ' · Σ net'),
      el('span', { class: 'drawer-sum' }, ui.money(sum)),
      mismatch ? el('p', { class: 'drawer-warn', role: 'alert' }, 'Does not match the figure clicked (' + ui.money(opts.total) + ').') : null
    ]);

    var panel = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'drawer-title' }, [
      el('header', { class: 'drawer-head' }, [
        el('div', null, [
          el('h2', { id: 'drawer-title', class: 'drawer-title' }, String(opts.title || 'Transactions')),
          hasTotal ? el('span', { class: 'drawer-total' }, ui.money(opts.total)) : null
        ]),
        closeBtn
      ]),
      el('div', { class: 'drawer-body' }, body),
      foot
    ]);

    var node = el('div', { class: 'drawer-layer' }, [el('div', { class: 'drawer-backdrop', onclick: close }), panel]);

    var onKey = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key === 'Tab') {                      // keep focus inside the drawer
        var f = panel.querySelectorAll('button, [href], input, select, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && global.document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && global.document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };

    current = { node: node, onKey: onKey, prev: global.document.activeElement };
    global.document.body.appendChild(node);
    global.document.body.classList.add('has-drawer');
    global.document.addEventListener('keydown', onKey, true);
    closeBtn.focus();
    return { close: close, sum: sum, mismatch: mismatch };
  }

  global.FD.ui.drawer = { open: open, close: close, sumNet: sumNet, isOpen: function () { return !!current; } };
})(window);
