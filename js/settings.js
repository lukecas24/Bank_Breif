/* ===========================================================================
   settings.js — app-wide Settings (spec §9.1), behind the gear: #/settings.

   Connections → Plaid   items (GET /api/items), status, last sync, accounts
                         with a role select (decide accountRole), Link new,
                         Re-login (login_required or an ITEM_* error), Unlink (DELETE /api/items)
   Finance               savings goal (decide goal), income sources
                         (decide incomeSource: rename, band, delete)
   Appearance            Dark / Light (FD.ui.theme)
   Sign out              POST /api/logout

   Every server string goes in through textContent (FD.ui.el). Every write
   waits for the server; a failure shows a toast and re-renders from the
   server's state, so the page never claims a change that did not happen.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD, ui = FD.ui, el = ui.el, api = FD.api;
  var ROLES = [['checking', 'Checking'], ['credit', 'Credit card'], ['venmo', 'Venmo'], ['other', 'Other']];
  var TRIAL_NOTE = "On Plaid's Trial plan this does not free one of your 10 connection slots.";

  function errText(e) {
    if (!e) return 'Something went wrong.';
    if (e.status === 409) return 'A sync is running. Try again in a minute.';
    if (e.status === 0) return 'Network error. Check your connection.';
    return (e.message || 'Request failed') + (e.status ? ' (' + e.status + ')' : '');
  }

  function fail(e) { ui.toast(errText(e), 'error'); }

  function rerender() { FD.router.render(); }

  /* A form with unsaved edits. app.js skips background re-renders of this
     page while it is set, so a reload never wipes half-typed input. */
  var dirty = false;
  function watch(inputs) {
    inputs.forEach(function (i) {
      i.addEventListener('input', function () { dirty = true; });
      i.addEventListener('change', function () { dirty = true; });
    });
  }
  function saved() { dirty = false; return FD.app.reload(); }

  function busy(btn, on) { if (btn) { btn.disabled = on; btn.classList.toggle('is-busy', on); } }

  function section(title, children, id) {
    return el('section', { class: 'card settings-card', id: id || null }, [
      el('header', { class: 'card-head' }, el('h2', { class: 'label' }, title)),
      el('div', { class: 'card-body settings-body' }, children)
    ]);
  }

  /* --------------------------------------------------------- connections */

  function statusPill(item) {
    var map = { ok: ['OK', 'ok'], login_required: ['Re-login needed', 'warn'], error: ['Sync error', 'err'] };
    var m = map[item.status] || ['Error', 'err'];
    var text = m[0];
    if (item.status === 'error' && item.errorCode) text += ' · ' + item.errorCode;
    return el('span', { class: 'status-pill status-' + m[1], title: item.errorCode || null }, text);
  }

  /* Update mode fixes login_required and the ITEM_* errors (the Item itself,
     not Plaid or the bank, is what needs attention). */
  function needsRelogin(item) {
    return item.status === 'login_required' ||
      (item.status === 'error' && /^ITEM_/.test(String(item.errorCode || '')));
  }

  function roleSelect(acc) {
    var sel = el('select', { 'aria-label': 'Role for ' + (acc.name || 'account') },
      ROLES.map(function (r) { return el('option', { value: r[0], selected: r[0] === acc.role }, r[1]); }));
    sel.addEventListener('change', function () {
      var next = sel.value;
      sel.disabled = true;
      api.post('/api/decide', { type: 'accountRole', accountId: acc.id, role: next })
        .then(function () {
          ui.toast('Role saved.');
          acc.role = next;
          return FD.app.reload();
        })
        .catch(function (e) { sel.value = acc.role; fail(e); })
        .then(function () { sel.disabled = false; });
    });
    return sel;
  }

  function itemCard(item) {
    var name = item.institutionName || 'Bank';
    var actions = [];
    if (needsRelogin(item)) {
      var relog = el('button', { type: 'button', class: 'btn-primary' }, 'Re-login');
      relog.addEventListener('click', function () {
        busy(relog, true);
        FD.plaidLink.open({ itemId: item.itemId }).catch(fail).then(function () { busy(relog, false); rerender(); });
      });
      actions.push(relog);
    }
    var unlink = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Unlink');
    unlink.addEventListener('click', function () {
      ui.confirm({
        title: 'Unlink ' + name + '?',
        body: [
          'This removes the connection and deletes its accounts and transactions from Bank Brief. Links, decisions and income sources that point at them are cleaned up.',
          TRIAL_NOTE
        ],
        confirmLabel: 'Unlink'
      }).then(function (ok) {
        if (!ok) return;
        busy(unlink, true);
        return api.del('/api/items', { itemId: item.itemId })
          .then(function () { ui.toast('Unlinked ' + name + '.'); return FD.app.reload(); })
          .catch(fail)
          .then(function () { busy(unlink, false); rerender(); });
      });
    });
    actions.push(unlink);

    var accounts = (item.accounts || []).map(function (a) {
      return el('li', { class: 'settings-row' }, [
        el('span', { class: 'settings-row-main' }, [
          el('span', { class: 'settings-row-title' }, a.name || 'Account'),
          a.mask ? el('span', { class: 'settings-row-sub' }, '••' + a.mask) : null
        ]),
        roleSelect(a)
      ]);
    });

    return el('div', { class: 'conn-item' }, [
      el('div', { class: 'conn-head' }, [
        el('div', null, [
          el('span', { class: 'conn-name' }, name),
          el('span', { class: 'settings-row-sub' }, 'Last sync ' + ui.ago(item.lastSyncedAt))
        ]),
        statusPill(item)
      ]),
      accounts.length ? el('ul', { class: 'settings-list' }, accounts) : ui.components.emptyState('No accounts yet.'),
      el('div', { class: 'settings-actions' }, actions)
    ]);
  }

  function connections(host) {
    var linkBtn = el('button', { type: 'button', class: 'btn-primary' }, 'Link a new account');
    linkBtn.addEventListener('click', function () {
      busy(linkBtn, true);
      FD.plaidLink.open({}).catch(fail).then(function () { busy(linkBtn, false); rerender(); });
    });
    var list = el('div', { class: 'conn-list' }, el('p', { class: 'settings-row-sub' }, 'Loading connections…'));
    host.appendChild(section('Connections', [
      el('h3', { class: 'settings-sub' }, 'Plaid'),
      list,
      el('div', { class: 'settings-actions' }, linkBtn),
      el('p', { class: 'settings-row-sub' }, 'WHOOP and other sources will appear here later.')
    ], 'settings-connections'));

    api.get('/api/items').then(function (items) {
      list.textContent = '';
      if (!items || !items.length) { list.appendChild(ui.components.emptyState('No banks linked yet.')); return; }
      items.forEach(function (it) { list.appendChild(itemCard(it)); });
    }).catch(function (e) {
      list.textContent = '';
      list.appendChild(ui.components.emptyState('Could not load connections: ' + errText(e)));
    });
  }

  /* -------------------------------------------------------------- finance */

  function goalForm(goal) {
    var name = el('input', { type: 'text', maxlength: '100', value: goal ? goal.name : '', placeholder: 'e.g. Emergency fund', 'aria-label': 'Goal name' });
    var target = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: goal ? String(goal.target) : '', placeholder: '5000', 'aria-label': 'Goal target in dollars' });
    var save = el('button', { type: 'submit', class: 'btn-primary' }, goal ? 'Save goal' : 'Set goal');
    var remove = goal ? el('button', { type: 'button', class: 'btn btn-quiet' }, 'Remove goal') : null;

    watch([name, target]);
    var form = el('form', { class: 'settings-form' }, [
      el('label', { class: 'field' }, [el('span', { class: 'label' }, 'Name'), name]),
      el('label', { class: 'field' }, [el('span', { class: 'label' }, 'Target ($)'), target]),
      el('div', { class: 'settings-actions' }, [save, remove]),
      goal ? el('p', { class: 'settings-row-sub' }, 'Counting since ' + goal.startDate + ' (the day it was created).') : null
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var t = Number(target.value);
      if (!name.value.trim() || !(t > 0)) { ui.toast('Give the goal a name and a target above $0.', 'error'); return; }
      busy(save, true);
      api.post('/api/decide', { type: 'goal', goal: { name: name.value.trim(), target: t } })
        .then(function () { ui.toast('Goal saved.'); return saved(); })
        .catch(fail).then(function () { busy(save, false); rerender(); });
    });
    if (remove) remove.addEventListener('click', function () {
      ui.confirm({ title: 'Remove the savings goal?', body: 'Progress is computed from your transactions, so nothing else is lost.', confirmLabel: 'Remove' })
        .then(function (ok) {
          if (!ok) return;
          busy(remove, true);
          return api.post('/api/decide', { type: 'goal', goal: null })
            .then(function () { ui.toast('Goal removed.'); return FD.app.reload(); })
            .catch(fail).then(function () { rerender(); });
        });
    });
    return form;
  }

  function numOrNull(v) { return v === '' ? null : Number(v); }

  function sourceRow(s) {
    var name = el('input', { type: 'text', maxlength: '100', value: s.name, 'aria-label': 'Income source name' });
    var min = el('input', { type: 'number', step: '0.01', value: s.amountMin == null ? '' : String(s.amountMin), placeholder: 'min', 'aria-label': 'Lowest amount' });
    var max = el('input', { type: 'number', step: '0.01', value: s.amountMax == null ? '' : String(s.amountMax), placeholder: 'max', 'aria-label': 'Highest amount' });
    var save = el('button', { type: 'submit', class: 'btn' }, 'Save');
    var del = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Delete');
    watch([name, min, max]);
    var form = el('form', { class: 'settings-row source-row' }, [
      el('span', { class: 'settings-row-main' }, [name, s.payerKey ? el('span', { class: 'settings-row-sub' }, 'Matches “' + s.payerKey + '”') : null]),
      el('span', { class: 'source-band' }, [min, el('span', { class: 'settings-row-sub' }, 'to'), max]),
      el('span', { class: 'settings-actions' }, [save, del])
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var lo = numOrNull(min.value), hi = numOrNull(max.value);
      if (!name.value.trim()) { ui.toast('A source needs a name.', 'error'); return; }
      if ((lo != null && !isFinite(lo)) || (hi != null && !isFinite(hi)) || (lo != null && hi != null && lo > hi)) {
        ui.toast('The band needs min ≤ max.', 'error'); return;
      }
      busy(save, true);
      api.post('/api/decide', { type: 'incomeSource', id: s.id, name: name.value.trim(), amountMin: lo, amountMax: hi })
        .then(function () { ui.toast('Income source saved.'); return saved(); })
        .catch(fail).then(function () { busy(save, false); rerender(); });
    });
    del.addEventListener('click', function () {
      ui.confirm({ title: 'Delete “' + s.name + '”?', body: 'Deposits it named go back to “Other income”.', confirmLabel: 'Delete' })
        .then(function (ok) {
          if (!ok) return;
          return api.post('/api/decide', { type: 'incomeSource', id: s.id, delete: true })
            .then(function () { ui.toast('Income source deleted.'); return FD.app.reload(); })
            .catch(fail).then(rerender);
        });
    });
    return form;
  }

  function finance(host, ctx) {
    var data = ctx.data;
    if (!data) {
      host.appendChild(section('Finance', ui.components.emptyState(ctx.error ? 'Could not load finance data.' : 'Loading…'), 'settings-finance'));
      return;
    }
    var goal = data.dashboard && data.dashboard.goal;
    var sources = data.incomeSources || [];
    host.appendChild(section('Finance', [
      el('h3', { class: 'settings-sub' }, 'Savings goal'),
      goalForm(goal),
      el('h3', { class: 'settings-sub' }, 'Income sources'),
      sources.length
        ? el('div', { class: 'settings-list' }, sources.map(sourceRow))
        : ui.components.emptyState('No income sources yet. Name a deposit in To sort to create one.'),
      el('p', { class: 'settings-row-sub' }, 'The band is the range of amounts a source matches (it starts at ±25%).')
    ], 'settings-finance'));
  }

  /* ----------------------------------------------------------- appearance */

  function appearance(host) {
    var cur = ui.theme.get();
    var group = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Theme' },
      [['dark', 'Dark'], ['light', 'Light']].map(function (t) {
        var b = el('button', { type: 'button', class: 'nav-tab', role: 'radio', 'aria-checked': String(t[0] === cur), 'aria-current': t[0] === cur ? 'page' : null }, t[1]);
        b.addEventListener('click', function () { ui.theme.set(t[0]); });
        return b;
      }));
    host.appendChild(section('Appearance', [group, el('p', { class: 'settings-row-sub' }, 'Remembered in this browser. It is the only thing Bank Brief stores here.')], 'settings-appearance'));
  }

  function signOut(host) {
    var btn = el('button', { type: 'button', class: 'btn' }, 'Sign out');
    btn.addEventListener('click', function () {
      busy(btn, true);
      api.post('/api/logout').then(function () { global.location.assign('/login'); })
        .catch(function (e) { busy(btn, false); fail(e); });
    });
    host.appendChild(section('Account', btn, 'settings-signout'));
  }

  FD.settings = { isDirty: function () { return dirty; } };

  FD.router.register({
    id: 'settings',
    label: 'Settings',
    tabs: null,
    nav: false,
    render: function (host, ctx) {
      dirty = false;              // a fresh render shows the server's values
      var grid = el('div', { class: 'settings-grid' });
      host.appendChild(el('h1', { class: 'page-title' }, 'Settings'));
      host.appendChild(grid);
      connections(grid);
      finance(grid, ctx || {});
      appearance(grid);
      signOut(grid);
    }
  });
})(window);
