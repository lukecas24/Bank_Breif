/* ===========================================================================
   finance/section.js — registers Finance (Dashboard · Ledger · To sort)
   with FD.router. Each tab shows the §9.5 browser-migration banner (only
   while old browser data exists) above its page from FD.finance.pages.
   =========================================================================== */
(function (global) {
  'use strict';

  var FD = global.FD;

  function count(ctx) {
    var d = ctx && ctx.data;
    return d ? (d.toSort || []).length + (d.csvReview || []).length : 0;
  }

  function tab(id) {
    return function (host, ctx) {
      var b = FD.finance.migration && FD.finance.migration.banner(ctx);
      if (b) host.appendChild(b);
      FD.finance.pages[id](host, ctx);
    };
  }

  FD.router.register({
    id: 'finance',
    label: 'Finance',
    tabs: [
      { id: 'dashboard', label: 'Dashboard', render: tab('dashboard') },
      { id: 'ledger', label: 'Ledger', render: tab('ledger') },
      { id: 'to-sort', label: 'To sort', render: tab('to-sort'), badge: count }
    ]
  });
})(window);
