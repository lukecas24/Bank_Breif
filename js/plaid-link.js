/* ===========================================================================
   plaid-link.js — Plaid Link v2 (browser).

   FD.plaidLink.open({ itemId? }) → Promise<{ status: 'linked'|'updated'|'exit'|'cancelled', itemId? }>
     - loads https://cdn.plaid.com/link/v2/stable/link-initialize.js once
     - POST /api/link-token ({ itemId } for update mode / Re-login)
     - on success: new item → duplicate check, then POST /api/exchange;
                   update mode → POST /api/sync
     - then FD.app.reload()

   Duplicate check (Task 5 carry): /api/items does not expose institution_id,
   so an existing item matches when its institution NAME equals
   metadata.institution.name (case/space-insensitive) and at least one
   account mask overlaps (or either side has no masks). The user confirms
   before linking it again. If GET /api/items fails, the public token is
   kept and the user is asked whether to link without the check.

   FD.plaidLink.resume(receivedRedirectUri) is the OAuth-return path: the last
   link token is kept server-side (app_state 'link_token:last', R18).

   Nothing from Link is stored in the browser. The link token and the public
   token are never put in localStorage/sessionStorage and never logged.
   =========================================================================== */
(function (global) {
  'use strict';

  var SRC = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
  var scriptPromise = null;

  function loadScript() {
    if (global.Plaid && global.Plaid.create) return Promise.resolve(global.Plaid);
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise(function (resolve, reject) {
      var s = global.document.createElement('script');
      s.src = SRC;
      s.async = true;
      s.onload = function () {
        if (global.Plaid && global.Plaid.create) resolve(global.Plaid);
        else { scriptPromise = null; reject(new Error('Plaid Link did not load')); }
      };
      s.onerror = function () { scriptPromise = null; s.remove(); reject(new Error('Could not load Plaid Link')); };
      global.document.head.appendChild(s);
    });
    return scriptPromise;
  }

  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' '); }

  /* Pure: the first existing item that looks like the institution just linked, or null. */
  function findDuplicate(items, metadata) {
    var inst = metadata && metadata.institution;
    var name = norm(inst && inst.name);
    if (!name) return null;
    var newMasks = ((metadata && metadata.accounts) || []).map(function (a) { return norm(a && a.mask); }).filter(Boolean);
    for (var i = 0; i < (items || []).length; i++) {
      var it = items[i];
      if (norm(it && it.institutionName) !== name) continue;
      var oldMasks = ((it && it.accounts) || []).map(function (a) { return norm(a && a.mask); }).filter(Boolean);
      if (!newMasks.length || !oldMasks.length) return it;
      for (var j = 0; j < newMasks.length; j++) if (oldMasks.indexOf(newMasks[j]) > -1) return it;
    }
    return null;
  }

  function reload() {
    return global.FD.app && global.FD.app.reload ? global.FD.app.reload() : Promise.resolve();
  }

  function afterSuccess(itemId, publicToken, metadata) {
    var api = global.FD.api, ui = global.FD.ui;
    if (itemId) {
      return api.post('/api/sync').catch(function (e) {
        if (e.status === 409) { ui.toast('A sync is already running; your data will refresh shortly.'); return null; }
        throw e;
      }).then(function () {
        ui.toast('Reconnected.');
        return reload();
      }).then(function () { return { status: 'updated', itemId: itemId }; });
    }
    return api.get('/api/items').then(function (items) {
      var dup = findDuplicate(items, metadata);
      if (!dup) return true;
      var masks = (dup.accounts || []).map(function (a) { return a.mask ? '••' + a.mask : null; }).filter(Boolean).join(', ');
      return ui.confirm({
        title: 'Link this bank again?',
        body: [
          (dup.institutionName || 'This bank') + ' is already linked' + (masks ? ' (' + masks + ')' : '') + '.',
          'Linking it again creates a second connection to the same accounts and uses another of your Plaid connection slots. To fix a broken connection, use Re-login instead.'
        ],
        confirmLabel: 'Link anyway',
        cancelLabel: 'Don’t link'
      });
    }, function () {
      /* The list could not be fetched. Keep the public token (Link will not
         hand it out again) and let the user decide, in the same dialog,
         whether to go ahead without the duplicate check. */
      return ui.confirm({
        title: 'Link without the duplicate check?',
        body: [
          'Bank Brief could not load your existing connections, so it cannot check whether this bank is already linked.',
          'Linking a bank twice creates a second connection and uses another of your Plaid connection slots.'
        ],
        confirmLabel: 'Link anyway',
        cancelLabel: 'Don’t link'
      });
    }).then(function (go) {
      if (!go) return { status: 'cancelled' };
      ui.toast('Linking… the first sync can take a minute.');
      return api.post('/api/exchange', { public_token: publicToken }).then(function (out) {
        ui.toast('Linked ' + ((metadata && metadata.institution && metadata.institution.name) || 'account') + '.');
        return reload().then(function () { return { status: 'linked', itemId: out && out.itemId }; });
      });
    });
  }

  /* Create and open Link with a token; resolves after onSuccess handling or exit. */
  function launch(Plaid, token, itemId, receivedRedirectUri) {
    return new Promise(function (resolve, reject) {
      var config = {
        token: token,
        onSuccess: function (publicToken, metadata) {
          afterSuccess(itemId, publicToken, metadata).then(resolve, reject);
          try { handler.destroy(); } catch (e) { /* already gone */ }
        },
        onExit: function (err) {
          try { handler.destroy(); } catch (e) { /* already gone */ }
          if (err && global.FD.ui) global.FD.ui.toast('Plaid Link closed: ' + String(err.display_message || err.error_message || err.error_code || 'error'), 'error');
          resolve({ status: 'exit' });
        }
      };
      if (receivedRedirectUri) config.receivedRedirectUri = receivedRedirectUri;
      var handler = Plaid.create(config);
      handler.open();
    });
  }

  function open(opts) {
    opts = opts || {};
    var itemId = typeof opts.itemId === 'string' && opts.itemId ? opts.itemId : null;
    return Promise.all([loadScript(), global.FD.api.post('/api/link-token', itemId ? { itemId: itemId } : {})])
      .then(function (res) {
        var token = res[1] && res[1].link_token;
        if (!token) throw new Error('No link token');
        return launch(res[0], token, itemId, null);
      });
  }

  /* OAuth return (ruling R18): re-open Link with the SAME token, fetched from the
     server (GET /api/link-token?resume=1), and receivedRedirectUri = this URL.
     onSuccess then follows the normal exchange / update-mode sync path. */
  function resume(receivedRedirectUri) {
    return Promise.all([loadScript(), global.FD.api.get('/api/link-token?resume=1')])
      .then(function (res) {
        var r = res[1] || {};
        if (typeof r.linkToken !== 'string' || !r.linkToken) throw new Error('No link session to resume');
        return launch(res[0], r.linkToken, typeof r.itemId === 'string' && r.itemId ? r.itemId : null, receivedRedirectUri);
      });
  }

  global.FD = global.FD || {};
  global.FD.plaidLink = { open: open, resume: resume, findDuplicate: findDuplicate, SRC: SRC };
})(window);
