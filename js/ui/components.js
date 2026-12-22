/* ===========================================================================
   ui/components.js — small DOM building blocks on the Palette A classes.

   Everything server-provided goes in through textContent (el() children
   that are strings become text nodes) or esc(). Merchant names and memos
   are untrusted; nothing here builds HTML from them.

   FD.ui.components: statTile(label, value, onClick), card(title, bodyEl),
                     emptyState(text)
   FD.ui:            el, esc, money, signedMoney, monthLabel, monthShort,
                     ago, toast, confirm
   =========================================================================== */
(function (global) {
  'use strict';

  var doc = global.document;

  /* el('div', { class: 'x', onclick: fn, 'aria-label': 'y' }, ['text', node]) */
  function el(tag, attrs, children) {
    var n = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'hidden' || k === 'disabled' || k === 'checked' || k === 'selected') n[k] = !!v;
      else if (k === 'value') n.value = v;
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    append(n, children);
    return n;
  }

  function append(n, children) {
    if (children == null) return n;
    (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c == null || c === false) return;
      n.appendChild(typeof c === 'string' || typeof c === 'number' ? doc.createTextNode(String(c)) : c);
    });
    return n;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function money(v) {
    var n = Number(v) || 0;
    return (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function signedMoney(v) {
    var n = Number(v) || 0;
    return (n > 0 ? '+' : n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  /* 'YYYY-MM' → 'December 2026' (string maths; never a local Date). */
  function monthLabel(m) {
    var p = /^(\d{4})-(\d{2})/.exec(String(m || ''));
    return p ? MONTHS_LONG[+p[2] - 1] + ' ' + p[1] : String(m || '');
  }

  function monthShort(m, withYear) {
    var p = /^(\d{4})-(\d{2})/.exec(String(m || ''));
    return p ? MONTHS[+p[2] - 1] + (withYear ? ' ’' + p[1].slice(2) : '') : String(m || '');
  }

  /* ISO timestamp → '2h ago'. */
  function ago(iso, nowMs) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return 'never';
    var s = Math.max(0, Math.round(((nowMs == null ? Date.now() : nowMs) - t) / 1000));
    if (s < 60) return 'just now';
    var m = Math.round(s / 60);
    if (m < 60) return m + 'm ago';
    var h = Math.round(m / 60);
    if (h < 48) return h + 'h ago';
    return Math.round(h / 24) + 'd ago';
  }

  /* ---------------------------------------------------------------- toast */

  var toastTimer;
  function toast(text, kind) {
    var t = doc.getElementById('toast');
    if (!t) return;
    t.textContent = String(text || '');
    t.className = 'toast is-on' + (kind === 'error' ? ' toast--error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, kind === 'error' ? 6000 : 3500);
  }

  /* -------------------------------------------------------------- confirm */

  /* confirm({ title, body: string|string[], confirmLabel, cancelLabel }) → Promise<boolean> */
  function confirm(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var prev = doc.activeElement;
      var done = function (v) {
        doc.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (prev && prev.focus) prev.focus();
        resolve(v);
      };
      var onKey = function (e) { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
      var body = (Array.isArray(opts.body) ? opts.body : [opts.body]).filter(Boolean).map(function (p) { return el('p', { class: 'modal-note' }, p); });
      var ok = el('button', { type: 'button', class: 'btn-primary', onclick: function () { done(true); } }, opts.confirmLabel || 'Confirm');
      var cancel = el('button', { type: 'button', class: 'btn', onclick: function () { done(false); } }, opts.cancelLabel || 'Cancel');
      var overlay = el('div', { class: 'modal' }, [
        el('div', { class: 'modal-backdrop', onclick: function () { done(false); } }),
        el('div', { class: 'modal-card card', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'confirm-title' }, [
          el('h2', { id: 'confirm-title', class: 'modal-title' }, opts.title || 'Are you sure?'),
          el('div', null, body),
          el('div', { class: 'modal-actions' }, [cancel, ok])
        ])
      ]);
      doc.body.appendChild(overlay);
      doc.addEventListener('keydown', onKey, true);
      cancel.focus();
    });
  }

  /* ----------------------------------------------------------- components */

  /* A clickable figure: .card.stat-tile with .label and .hero-number. */
  function statTile(label, value, onClick, kind) {
    var text = typeof value === 'number' ? money(value) : String(value == null ? '' : value);
    var inner = [
      el('span', { class: 'label' }, label),
      el('span', { class: 'hero-number' + (kind ? ' ' + kind : '') }, text)
    ];
    if (typeof onClick === 'function') {
      return el('button', { type: 'button', class: 'card stat-tile is-clickable', onclick: onClick, 'aria-label': label + ': ' + text + '. Show transactions' }, inner);
    }
    return el('div', { class: 'card stat-tile' }, inner);
  }

  function card(title, bodyEl) {
    var head = title ? el('header', { class: 'card-head' }, el('h2', { class: 'label' }, title)) : null;
    return el('section', { class: 'card' }, [head, el('div', { class: 'card-body' }, bodyEl || null)]);
  }

  function emptyState(text) {
    return el('p', { class: 'viz-empty' }, text);
  }

  global.FD = global.FD || {};
  global.FD.ui = global.FD.ui || {};
  var ui = global.FD.ui;
  ui.el = el; ui.append = append; ui.esc = esc;
  ui.money = money; ui.signedMoney = signedMoney;
  ui.monthLabel = monthLabel; ui.monthShort = monthShort; ui.ago = ago;
  ui.toast = toast; ui.confirm = confirm;
  ui.components = { statTile: statTile, card: card, emptyState: emptyState };
})(window);
