/* ===========================================================================
   oauth-return.js — Plaid OAuth redirect target (PLAID_REDIRECT_URI → /oauth-return).

   After a full-page bank OAuth redirect, Link must be re-opened with the SAME
   link token and receivedRedirectUri = this page's URL (Plaid OAuth guide).
   The token comes from the server (GET /api/link-token?resume=1, ruling R18);
   it is never kept in browser storage. onSuccess follows the normal path
   (exchange for a new item, sync in update mode), then returns to Settings.
   =========================================================================== */
(function (global) {
  'use strict';

  var msg = global.document.getElementById('oauth-msg');
  function say(t) { if (msg) msg.textContent = t; }

  var q = new URLSearchParams(global.location.search);
  if (!q.has('oauth_state_id')) {
    say('Nothing to finish here.');
    return;
  }

  say('Finishing your bank sign-in…');
  global.FD.plaidLink.resume(global.location.href).then(function (r) {
    if (r && (r.status === 'linked' || r.status === 'updated')) {
      say('Done. Taking you back to Settings…');
      global.location.assign('/#/settings');
    } else if (r && r.status === 'cancelled') {
      say('Not linked. You can go back to Settings.');
    } else {
      say('Bank sign-in was closed. You can try again from Settings.');
    }
  }, function (e) {
    say(e && e.status === 404
      ? 'This bank sign-in has expired. Open Settings and choose “Link a new account” again.'
      : 'Could not finish the bank sign-in: ' + String((e && e.message) || 'error') + '.');
  });
})(window);
