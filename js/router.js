/* ===========================================================================
   router.js — two-level hash router (spec §8, §13).

   A section is one registration:
     FD.router.register({ id, label, tabs: [{ id, label, render(el, ctx) }] | null,
                          render?(el, ctx), nav?: false, order?: number })
   Sections with tabs render the active tab; tabless sections render
   themselves. `nav: false` keeps a section out of the top-level tabs
   (Settings lives behind the gear). Registering an id again replaces it,
   which is how a later script swaps a placeholder for the real page.

   Routes: #/<section>[/<tab>]. Anything unknown → #/finance/dashboard.
   parse/format/register are DOM-free (test/router.test.js runs them in vm);
   only start() and render() touch the document.
   =========================================================================== */
(function (global) {
  'use strict';

  var DEFAULT = { section: 'finance', tab: 'dashboard' };
  var ID_RE = /^[a-z][a-z0-9-]*$/;

  var order = [];            // section ids, in first-registration order
  var byId = {};             // own-property map, guarded with hasOwn
  var mounts = null;         // { nav, subnav, main } set by start()
  var ctxFn = function () { return {}; };
  var listeners = [];

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function checkTab(t) {
    if (!t || typeof t.id !== 'string' || !ID_RE.test(t.id)) throw new Error('router: bad tab id');
    if (typeof t.render !== 'function') throw new Error('router: tab ' + t.id + ' needs render');
  }

  function register(section) {
    if (!section || typeof section.id !== 'string' || !ID_RE.test(section.id)) throw new Error('router: bad section id');
    var tabs = section.tabs == null ? null : section.tabs;
    if (tabs) {
      if (!Array.isArray(tabs) || !tabs.length) throw new Error('router: tabs must be a non-empty array or null');
      tabs.forEach(checkTab);
    } else if (typeof section.render !== 'function') {
      throw new Error('router: section ' + section.id + ' needs render or tabs');
    }
    var s = {
      id: section.id,
      label: String(section.label || section.id),
      tabs: tabs ? tabs.map(function (t) { return { id: t.id, label: String(t.label || t.id), render: t.render, badge: t.badge }; }) : null,
      render: section.render || null,
      nav: section.nav !== false,
      order: typeof section.order === 'number' ? section.order : (section.id === DEFAULT.section ? 0 : 100)
    };
    if (!hasOwn(byId, s.id)) order.push(s.id);
    byId[s.id] = s;
    if (mounts) render();
    return s;
  }

  function get(id) { return hasOwn(byId, id) ? byId[id] : null; }

  /* Top-level sections shown as tabs (nav !== false): the default section
     first, then by `order` (default 100), then registration order. */
  function sections() {
    return order.map(function (id, i) { return { s: get(id), i: i }; })
      .filter(function (x) { return x.s && x.s.nav; })
      .sort(function (a, b) { return (a.s.order - b.s.order) || (a.i - b.i); })
      .map(function (x) { return x.s; });
  }

  function tabOf(s, id) {
    for (var i = 0; i < s.tabs.length; i++) if (s.tabs[i].id === id) return s.tabs[i];
    return null;
  }

  function fallback() {
    var s = get(DEFAULT.section);
    if (s && s.tabs) return { section: s.id, tab: tabOf(s, DEFAULT.tab) ? DEFAULT.tab : s.tabs[0].id };
    return { section: DEFAULT.section, tab: DEFAULT.tab };
  }

  function parse(hash) {
    var raw = String(hash == null ? '' : hash).replace(/^#/, '').replace(/^\/+/, '');
    var segs = raw.split('/').filter(Boolean).map(function (x) { return x.toLowerCase(); });
    if (!segs.length) return fallback();
    var s = get(segs[0]);
    if (!s) return fallback();
    if (!s.tabs) return { section: s.id };
    if (segs.length < 2) return { section: s.id, tab: s.tabs[0].id };
    var t = tabOf(s, segs[1]);
    return t ? { section: s.id, tab: t.id } : fallback();
  }

  function format(route) {
    return '#/' + route.section + (route.tab ? '/' + route.tab : '');
  }

  function current() { return parse(global.location ? global.location.hash : ''); }

  function go(route) {
    var h = typeof route === 'string' ? route : format(route);
    if (global.location.hash === h) render(); else global.location.hash = h;
  }

  function onRoute(fn) { listeners.push(fn); }

  /* ------------------------------------------------------------ rendering */

  function navButton(doc, label, href, active) {
    var a = doc.createElement('a');
    a.className = 'nav-tab';
    a.href = href;
    a.textContent = label;
    if (active) a.setAttribute('aria-current', 'page');
    return a;
  }

  function render() {
    if (!mounts) return;
    var doc = global.document;
    var route = current();
    var canonical = format(route);
    if (global.location.hash !== canonical && global.history && global.history.replaceState) {
      global.history.replaceState(null, '', canonical);
    }
    var s = get(route.section);
    var ctx = ctxFn(route);

    if (mounts.nav) {
      mounts.nav.textContent = '';
      sections().forEach(function (sec) {
        var href = format(sec.tabs ? { section: sec.id, tab: sec.tabs[0].id } : { section: sec.id });
        mounts.nav.appendChild(navButton(doc, sec.label, href, sec.id === route.section));
      });
    }

    if (mounts.subnav) {
      mounts.subnav.textContent = '';
      mounts.subnav.hidden = !(s && s.tabs);
      if (s && s.tabs) {
        var bar = doc.createElement('nav');
        bar.className = 'subnav-tabs';
        bar.setAttribute('aria-label', s.label);
        s.tabs.forEach(function (t) {
          var a = navButton(doc, t.label, format({ section: s.id, tab: t.id }), t.id === route.tab);
          var n = typeof t.badge === 'function' ? t.badge(ctx) : 0;
          if (n > 0) {
            var b = doc.createElement('span');
            b.className = 'badge';
            b.textContent = String(n);
            b.setAttribute('aria-label', n + ' to sort');
            a.appendChild(b);
          }
          bar.appendChild(a);
        });
        mounts.subnav.appendChild(bar);
        if (mounts.subnavExtra) mounts.subnavExtra(mounts.subnav, route, ctx);
      }
    }

    var main = mounts.main;
    main.textContent = '';
    var page = doc.createElement('div');
    page.className = 'page page--' + route.section + (route.tab ? ' page--' + route.tab : '');
    main.appendChild(page);
    var fn = !s ? null : s.tabs ? tabOf(s, route.tab).render : s.render;
    try {
      if (fn) fn(page, ctx);
    } catch (err) {
      if (global.console) global.console.error(err);
      page.textContent = 'This page failed to render.';
    }
    listeners.forEach(function (l) { try { l(route); } catch (e) { /* listener errors never block rendering */ } });
  }

  /* start({ nav, subnav, main, ctx(route) → object, subnavExtra?(el, route, ctx) }) */
  function start(opts) {
    mounts = { nav: opts.nav || null, subnav: opts.subnav || null, main: opts.main, subnavExtra: opts.subnavExtra || null };
    if (typeof opts.ctx === 'function') ctxFn = opts.ctx;
    global.addEventListener('hashchange', render);
    render();
  }

  global.FD = global.FD || {};
  global.FD.router = {
    register: register, get: get, sections: sections,
    parse: parse, format: format, current: current,
    go: go, start: start, render: render, onRoute: onRoute,
    DEFAULT: DEFAULT
  };
})(window);
