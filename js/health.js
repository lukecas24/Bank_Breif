/* ===========================================================================
   health.js — the Health section seam (spec §13). One placeholder card.
   A future WHOOP / habits section replaces this with one
   FD.router.register({ id: 'health', label: 'Health', tabs: [...] }) call.
   =========================================================================== */
(function (global) {
  'use strict';

  var ui = global.FD.ui;

  global.FD.router.register({
    id: 'health',
    label: 'Health',
    tabs: null,
    render: function (el) {
      el.appendChild(ui.components.card('Health', ui.el('p', { class: 'health-note' }, [
        ui.el('strong', null, 'Health — coming later.'),
        ' WHOOP and habits will live here.'
      ])));
    }
  });
})(window);
