/* ===========================================================================
   finance/to-sort.js — the To sort page (spec §7).

   Money in to sort (Venmo from a person, unknown deposits), newest first:
     amount, person, memo, date, account, the suggested charge, and one-tap
     Link to [suggestion] · Pick another charge · Income · Ignore
     (decide sort link|income|ignore; Income with a name → decide incomeName).
   Possible CSV duplicates: the CSV row next to the candidate,
     Duplicate (drop CSV row) · Keep both (decide csvReview).

   A rejected link (422) shows "Only $X left on that charge" on the card and
   changes nothing. Every accepted decision re-fetches /api/data (R7).
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD;
  FD.finance = FD.finance || {};
  FD.finance.pages = FD.finance.pages || {};

  var PICK_LIMIT = 40;

  function U() { return FD.finance.util; }

  function byDateDesc(a, b) {
    var da = String(a.date || ''), db = String(b.date || '');
    return da < db ? 1 : da > db ? -1 : (String(a.id) < String(b.id) ? -1 : 1);
  }

  /* Charges a deposit can be linked to: spending on a non-Venmo account,
     with net left. Fee lines are derived and cannot be linked. */
  function chargeRows(data) {
    return (data.rows || []).filter(function (r) {
      return r.kind === 'spending' && r.memo == null && String(r.id).slice(0, 4) !== 'fee:' && U().cents(r.net) > 0;
    });
  }

  function chargeLabel(r) {
    return U().merchantOf(r) + ' · ' + FD.ui.money(Math.abs(Number(r.amount) || 0)) + ' · ' + String(r.date || '');
  }

  function cardShell(kind) {
    return FD.ui.el('article', { class: 'card sort-card sort-card--' + kind });
  }

  function alertBox() { return FD.ui.el('p', { class: 'sort-alert', role: 'alert', hidden: true }); }

  function showAlert(box, text) { box.textContent = text; box.hidden = false; }

  function lockAll(card, on) {
    (card._buttons || []).forEach(function (b) { b.disabled = on; });
  }

  function act(card, box, body, okText) {
    box.hidden = true;
    lockAll(card, true);
    return U().decide(body, okText).catch(function (e) {
      lockAll(card, false);
      showAlert(box, U().errText(e));
      FD.ui.toast(U().errText(e), 'error');
    });
  }

  /* -------------------------------------------------------- money in */

  function pickPanel(item, data, card, box) {
    var ui = FD.ui, el = ui.el;
    var ix = U().indexes(data);
    var suggested = (item.suggestions || []).map(function (s) { return s.txId; });
    var rank = Object.create(null);
    suggested.forEach(function (id, i) { rank[id] = i; });
    var all = chargeRows(data).sort(function (a, b) {
      var ra = a.id in rank ? rank[a.id] : 1e9, rb = b.id in rank ? rank[b.id] : 1e9;
      return ra - rb || byDateDesc(a, b);
    });

    var search = el('input', { type: 'search', placeholder: 'Search charges by merchant, amount or date', 'aria-label': 'Search charges' });
    var list = el('ul', { class: 'pick-list' });
    var note = el('p', { class: 'card-meta' });
    function draw() {
      var q = String(search.value || '').trim().toLowerCase();
      var hits = all.filter(function (r) {
        if (!q) return true;
        var hay = [r.merchantName, r.name, r.date, Math.abs(Number(r.amount) || 0).toFixed(2), U().accountLabel(ix.accounts[r.accountId])].join(' ').toLowerCase();
        return hay.indexOf(q) > -1;
      });
      list.textContent = '';
      hits.slice(0, PICK_LIMIT).forEach(function (r) {
        var b = el('button', { type: 'button', class: 'pick-row' }, [
          el('span', { class: 'pick-name' }, chargeLabel(r)),
          el('span', { class: 'card-meta' }, U().accountLabel(ix.accounts[r.accountId]) + ' · ' + ui.money(r.net) + ' left' + (r.id in rank ? ' · suggested' : ''))
        ]);
        b.addEventListener('click', function () {
          act(card, box, { type: 'sort', txId: item.id, action: 'link', chargeTxId: r.id }, 'Linked to ' + U().merchantOf(r) + '.');
        });
        card._buttons.push(b);
        list.appendChild(el('li', null, b));
      });
      note.textContent = !hits.length ? 'No charges match.' : hits.length > PICK_LIMIT ? 'Showing ' + PICK_LIMIT + ' of ' + hits.length + '. Refine the search.' : '';
    }
    search.addEventListener('input', draw);
    draw();
    return el('div', { class: 'pick-panel' }, [search, list, note]);
  }

  function moneyInCard(item, data) {
    var ui = FD.ui, el = ui.el, u = U();
    var ix = u.indexes(data);
    var card = cardShell('in');
    card._buttons = [];
    var box = alertBox();
    var person = String(item.counterpartyName || item.merchantName || item.name || 'Unknown');
    var memo = item.memo != null ? String(item.memo) : (item.name && item.name !== person ? String(item.name) : '');

    var top = el('div', { class: 'sort-head' }, [
      el('div', { class: 'sort-who' }, [
        el('span', { class: 'sort-person' }, person),
        memo ? el('span', { class: 'sort-memo' }, '“' + memo + '”') : null,
        el('span', { class: 'card-meta' }, String(item.date || '') + ' · ' + u.accountLabel(ix.accounts[item.accountId]) + (item.pending ? ' · pending' : ''))
      ]),
      el('span', { class: 'sort-amount amount-in' }, ui.signedMoney(item.amount))
    ]);

    var sug = (item.suggestions || [])[0];
    var charge = sug ? ix.rows[sug.txId] : null;
    var actions = el('div', { class: 'sort-actions' });
    if (charge) {
      var link = el('button', { type: 'button', class: 'btn-primary' }, 'Link to ' + chargeLabel(charge));
      link.addEventListener('click', function () {
        act(card, box, { type: 'sort', txId: item.id, action: 'link', chargeTxId: charge.id }, 'Linked to ' + u.merchantOf(charge) + '.');
      });
      card._buttons.push(link);
      actions.appendChild(link);
    }
    var pickHost = el('div');
    var pick = el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false' }, 'Pick another charge');
    pick.addEventListener('click', function () {
      var open = pick.getAttribute('aria-expanded') === 'true';
      pick.setAttribute('aria-expanded', String(!open));
      pickHost.textContent = '';
      if (!open) pickHost.appendChild(pickPanel(item, data, card, box));
    });
    var name = el('input', { type: 'text', maxlength: '100', placeholder: 'Source name (optional)', 'aria-label': 'Income source name (optional)' });
    var income = el('button', { type: 'button', class: 'btn' }, 'Income');
    income.addEventListener('click', function () {
      var n = String(name.value || '').trim();
      act(card, box, n ? { type: 'incomeName', txId: item.id, name: n } : { type: 'sort', txId: item.id, action: 'income' }, 'Counted as income.');
    });
    var ignore = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Ignore');
    ignore.addEventListener('click', function () {
      act(card, box, { type: 'sort', txId: item.id, action: 'ignore' }, 'Ignored.');
    });
    card._buttons.push(pick, income, ignore, name);
    actions.appendChild(pick);
    actions.appendChild(el('span', { class: 'sort-income' }, [name, income]));
    actions.appendChild(ignore);

    card.appendChild(top);
    card.appendChild(el('p', { class: 'sort-suggest card-meta' }, charge
      ? 'Suggested: ' + u.merchantOf(charge) + ' on ' + String(charge.date || '') + ', ' + ui.money(sug.remaining) + ' left on it.'
      : 'No charge in the 7 days before this looks like a match.'));
    card.appendChild(actions);
    card.appendChild(pickHost);
    card.appendChild(box);
    return card;
  }

  /* ------------------------------------------------------ CSV review */

  function side(title, lines) {
    var el = FD.ui.el;
    return el('div', { class: 'csv-side' }, [el('span', { class: 'label' }, title)].concat(lines));
  }

  function csvCard(entry, data) {
    var ui = FD.ui, el = ui.el, u = U();
    var ix = u.indexes(data);
    var card = cardShell('csv');
    card._buttons = [];
    var box = alertBox();
    var row = entry.row || {};
    var cand = entry.candidateTxId ? ix.rows[entry.candidateTxId] : null;
    var mine = side('From your CSV', [
      el('span', { class: 'sort-person' }, String(row.merchant || row.description || '—')),
      row.description && row.description !== row.merchant ? el('span', { class: 'merchant-raw' }, String(row.description)) : null,
      el('span', { class: 'card-meta' }, String(row.date || '') + (row.newAccountName ? ' · ' + String(row.newAccountName) : (ix.accounts[row.accountId] ? ' · ' + u.accountLabel(ix.accounts[row.accountId]) : ''))),
      el('span', { class: 'sort-amount' }, ui.signedMoney(row.amount))
    ]);
    var theirs = cand ? side('Already in Bank Brief', [
      el('span', { class: 'sort-person' }, u.merchantOf(cand)),
      cand.name && cand.name !== u.merchantOf(cand) ? el('span', { class: 'merchant-raw' }, String(cand.name)) : null,
      el('span', { class: 'card-meta' }, String(cand.date || '') + ' · ' + u.accountLabel(ix.accounts[cand.accountId])),
      el('span', { class: 'sort-amount' }, ui.signedMoney(cand.amount))
    ]) : side('Already in Bank Brief', [el('span', { class: 'card-meta' }, 'The matching transaction is no longer here.')]);

    var dup = el('button', { type: 'button', class: 'btn-primary' }, 'Duplicate (drop CSV row)');
    dup.addEventListener('click', function () { act(card, box, { type: 'csvReview', id: entry.id, resolution: 'duplicate' }, 'CSV row dropped.'); });
    var keep = el('button', { type: 'button', class: 'btn' }, 'Keep both');
    keep.addEventListener('click', function () { act(card, box, { type: 'csvReview', id: entry.id, resolution: 'kept' }, 'Kept both.'); });
    card._buttons.push(dup, keep);

    card.appendChild(el('div', { class: 'csv-pair' }, [mine, theirs]));
    card.appendChild(el('div', { class: 'sort-actions' }, [dup, keep]));
    card.appendChild(box);
    return card;
  }

  /* ------------------------------------------------------------- page */

  FD.finance.pages['to-sort'] = function (host, ctx) {
    var ui = FD.ui, el = ui.el, c = ui.components;
    host.appendChild(el('h1', { class: 'page-title' }, 'To sort'));
    if (!ctx.data) { host.appendChild(U().stateMessage(ctx)); return; }
    var data = ctx.data;
    var items = (data.toSort || []).filter(Boolean).slice().sort(byDateDesc);
    var review = (data.csvReview || []).filter(Boolean).slice().sort(function (a, b) {
      return byDateDesc({ date: a.row && a.row.date, id: a.id }, { date: b.row && b.row.date, id: b.id });
    });
    if (!items.length && !review.length) {
      host.appendChild(c.card(null, c.emptyState('Nothing to sort. Every deposit is accounted for.')));
      return;
    }
    if (items.length) {
      host.appendChild(el('section', { class: 'fin-section', 'aria-labelledby': 'sort-in-title' }, [
        el('div', { class: 'fin-section-head' }, [el('h2', { id: 'sort-in-title' }, 'Money in'), el('span', { class: 'card-meta' }, items.length + ' to sort')]),
        el('div', { class: 'sort-list' }, items.map(function (it) { return moneyInCard(it, data); }))
      ]));
    }
    if (review.length) {
      host.appendChild(el('section', { class: 'fin-section', 'aria-labelledby': 'sort-csv-title' }, [
        el('div', { class: 'fin-section-head' }, [el('h2', { id: 'sort-csv-title' }, 'Possible CSV duplicates'), el('span', { class: 'card-meta' }, review.length + ' to check')]),
        el('div', { class: 'sort-list' }, review.map(function (e) { return csvCard(e, data); }))
      ]));
    }
  };
})(window);
