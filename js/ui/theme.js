/* ===========================================================================
   ui/theme.js — Dark (default) / Light (spec §8.1).

   Loaded synchronously in <head> so the saved theme applies before first
   paint (the CSP forbids inline scripts). The theme name is the ONLY value
   this app keeps in browser storage; it is a UI preference, never data.
   =========================================================================== */
(function (global) {
  'use strict';

  var KEY = 'bb-theme';
  var listeners = [];

  function read() {
    try { return global.localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  }

  function apply(name) {
    var root = global.document && global.document.documentElement;
    if (root) root.setAttribute('data-theme', name);
  }

  var currentName = read();
  apply(currentName);

  function get() { return currentName; }

  function set(name) {
    name = name === 'light' ? 'light' : 'dark';
    if (name === currentName) return;
    currentName = name;
    try { global.localStorage.setItem(KEY, name); } catch (e) { /* private mode: theme just won't persist */ }
    apply(name);
    listeners.forEach(function (fn) { try { fn(name); } catch (e) { if (global.console) global.console.error(e); } });
  }

  /* Hex values for SVG charts, for the active theme (js/config.js colors). */
  function colors() {
    var c = global.FD && global.FD.CONFIG && global.FD.CONFIG.colors;
    return c ? c[currentName] : {};
  }

  function categoryColor(key) {
    var cats = colors().categories || {};
    return cats[key] || cats.other || '#94A3B8';
  }

  function onChange(fn) { listeners.push(fn); }

  global.FD = global.FD || {};
  global.FD.ui = global.FD.ui || {};
  global.FD.ui.theme = { get: get, set: set, colors: colors, categoryColor: categoryColor, onChange: onChange };
})(window);
