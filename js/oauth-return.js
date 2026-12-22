/* ===========================================================================
   oauth-return.js — Plaid OAuth redirect target (PLAID_REDIRECT_URI → /oauth-return).

   Plaid Link web opens bank OAuth in a pop-up on desktop browsers, so the
   normal flow finishes inside the original page. A full-page redirect here
   (mobile browsers) can only resume Link with the SAME link_token, which
   would have to be kept in browser storage across the hop. Storage is
   limited to the theme preference, so this page does not resume: it
   explains and sends the user back to Settings to link again.
   =========================================================================== */
(function (global) {
  'use strict';
  var msg = global.document.getElementById('oauth-msg');
  var q = new URLSearchParams(global.location.search);
  if (msg) {
    msg.textContent = q.has('oauth_state_id')
      ? 'Your bank sent you back here. If the connection did not finish in the original tab, open Settings and choose “Link a new account” again.'
      : 'Nothing to finish here.';
  }
})(window);
