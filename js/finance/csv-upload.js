/* ===========================================================================
   finance/csv-upload.js — the CSV upload dialog (spec §9.2–9.3) and the
   one-time move of old browser data (spec §9.5).

   Dialog: drop zone + account picker (a linked account, or "New CSV-only
   account: <name>"). Files are parsed in the browser by the existing
   pipeline (FD.parse.parseFile + FD.classify), then each file is posted
   on its own to POST /api/csv as
     { accountId | newAccountName, rows: [{ date, description, merchant,
       amount, kind, category, isCardPayment, dedupeKey, incomeHint }] }
   A file over 10,000 rows is refused with a message, never truncated.
   The report lists "Already present (N)" row by row and "Sent to To sort
   (N)". Then /api/data is re-fetched (R7).

   Migration: localStorage['fd.transactions.v1'] (old tx objects) and
   'fd.exclusions.v1' (old tx ids) are read once, here and nowhere else.
   "Move N transactions from this browser into Bank Brief" posts them
   through /api/csv into the CSV-only account "Imported from browser",
   then carries each old exclusion over as decide { type: 'exclude' } on
   its new id csv:<accountId>:<dedupeKey> (accountId csv:imported-from-
   browser), but only for ids the fresh /api/data actually holds. Rows that
   did not land under that id (sent to To sort) are listed, not guessed.
   The fd.* keys are cleared only after every call succeeded. Nothing new
   is stored.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD;
  FD.finance = FD.finance || {};

  var MAX_ROWS = 10000;
  var NEW = '__new';
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function U() { return FD.finance.util; }

  function incomeHint(description) {
    var pats = (FD.CONFIG && FD.CONFIG.income && FD.CONFIG.income.patterns) || [];
    var s = String(description || '');
    for (var i = 0; i < pats.length; i++) { pats[i].lastIndex = 0; if (pats[i].test(s)) return true; }
    return false;
  }

  /* One parsed/old transaction → the row shape api/csv.js validates. */
  function toRow(t) {
    var description = String(t.description || '').trim() || '(no description)';
    var c = FD.classify.classify({
      date: t.date, description: description, amount: Number(t.amount),
      rawCategory: t.rawCategory || '', type: t.type || ''
    });
    var merchant = typeof t.merchant === 'string' && t.merchant ? t.merchant : FD.parse.cleanMerchant(description);
    return {
      date: String(t.date), description: description, merchant: String(merchant || ''),
      amount: Math.round(Number(t.amount) * 100) / 100,
      kind: c.kind, category: c.category || null, isCardPayment: !!c.isCardPayment,
      dedupeKey: String(t.dedupeKey), incomeHint: incomeHint(description)
    };
  }

  function validOld(t) {
    return !!t && typeof t === 'object' && DATE_RE.test(String(t.date || '')) && isFinite(Number(t.amount)) &&
      t.amount !== null && t.amount !== '' && typeof t.dedupeKey === 'string' && t.dedupeKey !== '';
  }

  function slug(name) {
    return String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
  }

  /* ================================================================ dialog */

  var dlg = null;

  function close() {
    if (!dlg) return;
    var d = dlg;
    dlg = null;
    global.document.removeEventListener('keydown', d.onKey, true);
    d.node.remove();
    if (d.prev && d.prev.focus) d.prev.focus();
  }

  function readFile(f) {
    if (f && typeof f.text === 'function') return Promise.resolve(f.text());
    return new Promise(function (resolve, reject) {
      if (typeof global.FileReader !== 'function') { reject(new Error('Cannot read files in this browser.')); return; }
      var r = new global.FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(new Error('Could not read the file.')); };
      r.readAsText(f);
    });
  }

  function target(d) {
    if (d.select.value === NEW) {
      var n = String(d.newName.value || '').trim();
      if (!n) return { error: 'Name the new CSV-only account first.' };
      if (n.length > 100) return { error: 'Keep the account name under 100 characters.' };
      return { body: { newAccountName: n }, label: n };
    }
    var a = U().indexes(FD.app.state.data).accounts[d.select.value];
    return { body: { accountId: d.select.value }, label: U().accountLabel(a) };
  }

  /* importTexts([{ name, text }]) → Promise<[report]>; one POST per file. */
  function importTexts(files) {
    var d = dlg;
    if (!d) return Promise.resolve([]);
    var t = target(d);
    if (t.error) { showReport(d, [{ file: '', error: t.error }]); return Promise.resolve([]); }
    var reports = [];
    var chain = Promise.resolve();
    setBusy(d, true);
    files.forEach(function (f) {
      chain = chain.then(function () {
        if (f.error) { reports.push({ file: f.name, error: f.error }); return; }
        var res = FD.parse.parseFile(f.text, f.name);
        if (res.errors && res.errors.length) { reports.push({ file: f.name, error: res.errors.join(' ') }); return; }
        var txs = res.transactions || [];
        if (txs.length > MAX_ROWS) {
          reports.push({ file: f.name, error: 'This file has ' + txs.length.toLocaleString('en-US') + ' rows; the limit is ' + MAX_ROWS.toLocaleString('en-US') + ' per upload. Nothing was sent. Split it into smaller files and upload each.' });
          return;
        }
        if (!txs.length) { reports.push({ file: f.name, error: 'No transactions found in this file.', notes: res.meta && res.meta.notes }); return; }
        var body = { rows: txs.map(toRow) };
        Object.keys(t.body).forEach(function (k) { body[k] = t.body[k]; });
        return FD.api.post('/api/csv', body).then(function (out) {
          reports.push({ file: f.name, parsed: txs.length, inserted: out.inserted || 0, present: out.present || [], review: out.review || 0, notes: res.meta && res.meta.notes });
        }, function (e) {
          reports.push({ file: f.name, error: 'Upload failed: ' + U().errText(e) + '. Nothing from this file was saved.' });
        });
      });
    });
    return chain.then(function () {
      setBusy(d, false);
      showReport(d, reports, t.label);
      var sent = reports.some(function (r) { return !r.error; });
      return (sent ? FD.app.reload() : Promise.resolve()).then(function () {
        if (sent && dlg === d) refreshAccounts(d);
        return reports;
      });
    });
  }

  function handleFiles(list) {
    var files = Array.prototype.slice.call(list || []);
    if (!files.length) return Promise.resolve([]);
    return Promise.all(files.map(function (f) {
      return readFile(f).then(function (text) { return { name: f.name, text: text }; }, function (e) { return { name: f.name, error: e.message }; });
    })).then(importTexts);
  }

  function setBusy(d, on) {
    [d.select, d.newName, d.drop].forEach(function (n) { n.disabled = on; });
    d.status.textContent = on ? 'Uploading…' : '';
  }

  function showReport(d, reports, label) {
    var ui = FD.ui, el = ui.el;
    d.report.textContent = '';
    reports.forEach(function (r) {
      if (r.error) {
        d.report.appendChild(el('div', { class: 'csv-report-file is-error', role: 'alert' }, [
          r.file ? el('strong', null, r.file) : null, el('p', null, r.error)
        ]));
        return;
      }
      var present = r.present || [];
      d.report.appendChild(el('div', { class: 'csv-report-file' }, [
        el('strong', null, r.file + (label ? ' → ' + label : '')),
        el('p', null, r.inserted + ' added · Already present (' + present.length + ') · Sent to To sort (' + r.review + ')'),
        present.length ? el('details', { class: 'csv-present' }, [
          el('summary', null, 'Already present (' + present.length + ')'),
          el('ul', null, present.map(function (p) {
            return el('li', null, String(p.date || '') + ' · ' + String(p.description || '') + ' · ' + ui.signedMoney(p.amount));
          }))
        ]) : null,
        r.review ? el('p', null, [el('a', { href: '#/finance/to-sort', class: 'link-btn', onclick: close }, 'Sent to To sort (' + r.review + ')'), ' — check these possible duplicates.']) : null,
        r.notes && r.notes.length ? el('p', { class: 'card-meta' }, r.notes.join(' ')) : null
      ]));
    });
  }

  function refreshAccounts(d) {
    var keep = d.select.value;
    var data = FD.app.state.data;
    var accts = ((data && data.accounts) || []).filter(function (a) { return !a.hidden; });
    d.select.textContent = '';
    accts.forEach(function (a) { d.select.appendChild(FD.ui.el('option', { value: a.id }, U().accountLabel(a) + (String(a.id).slice(0, 4) === 'csv:' ? ' (CSV)' : ''))); });
    d.select.appendChild(FD.ui.el('option', { value: NEW }, 'New CSV-only account…'));
    var created = keep === NEW && accts.filter(function (a) { return a.id === 'csv:' + slug(d.newName.value || ''); })[0];
    d.select.value = created ? created.id : (accts.some(function (a) { return a.id === keep; }) || keep === NEW ? keep : (accts[0] ? accts[0].id : NEW));
    d.newWrap.hidden = d.select.value !== NEW;
  }

  function open() {
    var ui = FD.ui, el = ui.el, doc = global.document;
    close();
    var select = el('select', { id: 'csv-account', 'aria-label': 'Account for these rows' });
    var newName = el('input', { type: 'text', maxlength: '100', placeholder: 'e.g. Chase Freedom', 'aria-label': 'New CSV-only account name' });
    var newWrap = el('label', { class: 'field' }, [el('span', { class: 'label' }, 'New CSV-only account: name'), newName]);
    var input = el('input', { type: 'file', accept: '.csv,text/csv,text/plain', multiple: true, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
    var drop = el('button', { type: 'button', class: 'drop-area' }, [
      el('span', { class: 'drop-title' }, 'Drag and drop CSV files here'),
      el('span', { class: 'drop-sub' }, 'or choose from your computer')
    ]);
    var status = el('p', { class: 'card-meta', 'aria-live': 'polite' });
    var report = el('div', { class: 'csv-report', 'aria-live': 'polite' });
    var closeBtn = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕');

    var card = el('div', { class: 'modal-card card csv-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'csv-title' }, [
      el('header', { class: 'csv-dialog-head' }, [el('h2', { id: 'csv-title', class: 'modal-title' }, 'Upload CSV'), closeBtn]),
      el('label', { class: 'field' }, [el('span', { class: 'label' }, 'Account'), select]),
      newWrap,
      drop, input, status,
      el('p', { class: 'modal-note' }, 'Rows already in that account are listed, not added again. Possible duplicates go to To sort. Up to 10,000 rows per file.'),
      report
    ]);
    var node = el('div', { class: 'modal' }, [el('div', { class: 'modal-backdrop', onclick: close }), card]);

    var d = { node: node, select: select, newName: newName, newWrap: newWrap, drop: drop, status: status, report: report, prev: doc.activeElement };
    d.onKey = function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    dlg = d;
    refreshAccounts(d);

    select.addEventListener('change', function () { newWrap.hidden = select.value !== NEW; if (!newWrap.hidden) newName.focus(); });
    drop.addEventListener('click', function () { if (input.click) input.click(); });
    input.addEventListener('change', function () { handleFiles(input.files); input.value = ''; });
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('is-over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('is-over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      drop.classList.remove('is-over');
      handleFiles(e.dataTransfer && e.dataTransfer.files);
    });

    doc.body.appendChild(node);
    doc.addEventListener('keydown', d.onKey, true);
    select.focus();
    return d;
  }

  FD.finance.csvUpload = { open: open, close: close, importTexts: importTexts, handleFiles: handleFiles, toRow: toRow, MAX_ROWS: MAX_ROWS };

  /* ============================================================= migration */

  var OLD_TX = 'fd.transactions.v1', OLD_EX = 'fd.exclusions.v1', OLD_KEYS = [OLD_TX, OLD_EX, 'fd.session.v1'];
  var ACCOUNT_NAME = 'Imported from browser';
  var ACCOUNT_ID = 'csv:' + slug(ACCOUNT_NAME);
  var mig = { read: false, txs: [], excl: [], dismissed: false, running: false, done: null, error: null };

  function readJSON(ls, key) {
    try { var raw = ls.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }

  /* The only read of old storage, once per page load. */
  function readOld() {
    if (mig.read) return;
    mig.read = true;
    var ls;
    try { ls = global.localStorage; } catch (e) { ls = null; }
    if (!ls) return;
    var txs = readJSON(ls, OLD_TX);
    var ex = readJSON(ls, OLD_EX);
    mig.txs = Array.isArray(txs) ? txs : [];
    mig.excl = Array.isArray(ex) ? ex.map(String) : [];
  }

  function clearOld() {
    var ls = global.localStorage;
    var keys = OLD_KEYS.slice();
    if (typeof ls.key === 'function' && typeof ls.length === 'number') {
      for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (k && k.slice(0, 3) === 'fd.' && keys.indexOf(k) === -1) keys.push(k); }
    }
    keys.forEach(function (k) { ls.removeItem(k); });
  }

  function newId(dedupeKey) { return 'csv:' + ACCOUNT_ID + ':' + dedupeKey; }

  function runMigration() {
    if (mig.running) return Promise.resolve(mig.done);
    readOld();
    var valid = mig.txs.filter(validOld);
    var invalid = mig.txs.length - valid.length;
    mig.error = null;
    if (valid.length > MAX_ROWS) {
      mig.error = 'There are ' + valid.length.toLocaleString('en-US') + ' transactions here; the limit is ' + MAX_ROWS.toLocaleString('en-US') + ' per move. Nothing was moved. Export them to CSV files and upload those instead.';
      FD.router.render();
      return Promise.resolve(null);
    }
    mig.running = true;
    FD.router.render();
    var result = { inserted: 0, present: 0, review: 0, excluded: 0, unmapped: [], stale: 0, invalid: invalid };
    var p = valid.length
      ? FD.api.post('/api/csv', { newAccountName: ACCOUNT_NAME, rows: valid.map(toRow) })
      : Promise.resolve({ inserted: 0, present: [], review: 0 });
    return p.then(function (out) {
      result.inserted = out.inserted || 0;
      result.present = (out.present || []).length;
      result.review = out.review || 0;
      return FD.app.reload();
    }).then(function () {
      var st = FD.app.state;
      if (!st.data || st.error) throw st.error || new Error('Could not reload your data.');
      var rows = U().indexes(st.data).rows;
      var byOld = Object.create(null);
      valid.forEach(function (t) { if (t.id != null) byOld[String(t.id)] = t; });
      var todo = [];
      mig.excl.forEach(function (oldId) {
        var t = byOld[oldId];
        if (!t) { result.stale += 1; return; }
        var r = rows[newId(t.dedupeKey)];
        if (!r) { result.unmapped.push(t); return; }
        if (r.kind !== 'excluded') todo.push(r.id);
      });
      var chain = Promise.resolve();
      todo.forEach(function (id) {
        chain = chain.then(function () { return FD.api.post('/api/decide', { type: 'exclude', txId: id, excluded: true }); })
          .then(function () { result.excluded += 1; });
      });
      return chain.then(function () { return todo.length; });
    }).then(function (n) {
      if (!invalid) clearOld();
      mig.done = result;
      mig.running = false;
      return (n ? FD.app.reload() : FD.router.render()) || null;
    }).then(function () { return result; }, function (e) {
      mig.running = false;
      mig.error = 'The move stopped: ' + U().errText(e) + '. Your old data is still in this browser; try again.';
      FD.app.reload();
      return null;
    });
  }

  function banner() {
    var ui = FD.ui, el = ui.el;
    readOld();
    if (mig.done) {
      var r = mig.done;
      return el('div', { class: 'banner card', role: 'status' }, [
        el('p', null, 'Moved from this browser: ' + r.inserted + ' added, ' + r.present + ' already present, ' + r.review + ' sent to To sort. ' +
          r.excluded + ' excluded mark' + (r.excluded === 1 ? '' : 's') + ' carried over.'),
        r.unmapped.length ? el('div', null, [
          el('p', null, r.unmapped.length + ' excluded transaction' + (r.unmapped.length === 1 ? '' : 's') + ' did not land as a new row (they are in To sort). Exclude them again from the Ledger after sorting:'),
          el('ul', { class: 'banner-list' }, r.unmapped.map(function (t) { return el('li', null, String(t.date) + ' · ' + String(t.description || '') + ' · ' + ui.signedMoney(t.amount)); }))
        ]) : null,
        r.invalid ? el('p', null, r.invalid + ' old row' + (r.invalid === 1 ? '' : 's') + ' could not be read, so the old data was kept in this browser.') : null,
        el('button', { type: 'button', class: 'btn btn-quiet', onclick: function () { mig.done = null; mig.txs = []; FD.router.render(); } }, 'Dismiss')
      ]);
    }
    if (mig.dismissed || !mig.txs.length) return null;
    var n = mig.txs.length;
    var go = el('button', { type: 'button', class: 'btn-primary', disabled: mig.running, onclick: function () { runMigration(); } }, mig.running ? 'Moving…' : 'Move them');
    return el('div', { class: 'banner card' }, [
      el('p', null, 'Move ' + n + ' transaction' + (n === 1 ? '' : 's') + ' from this browser into Bank Brief'),
      el('p', { class: 'card-meta' }, 'They go into a CSV-only account named “' + ACCOUNT_NAME + '”. Rows already there are skipped; possible duplicates go to To sort. The old copy in this browser is cleared once everything is saved.'),
      el('p', { class: 'card-meta banner-warn' }, 'That account is separate from your linked banks, so months that overlap a linked bank may show twice. Exclude the extra rows in the Ledger.'),
      mig.error ? el('p', { class: 'sort-alert', role: 'alert' }, mig.error) : null,
      el('div', { class: 'sort-actions' }, [go,
        el('button', { type: 'button', class: 'btn btn-quiet', disabled: mig.running, onclick: function () { mig.dismissed = true; FD.router.render(); } }, 'Not now')])
    ]);
  }

  FD.finance.migration = { banner: banner, run: runMigration, state: mig, ACCOUNT_ID: ACCOUNT_ID, newId: newId };
})(window);
