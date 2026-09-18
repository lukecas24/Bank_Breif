/* ===========================================================================
   charts.js — hand-rolled SVG. No chart library, no CDN, works offline.

   donut(el, data, opts)  — spending by category
   bars(el, data, opts)   — top merchants, one hue, no value-ramp

   Both take data as [{ key, label, value, color? }] and are re-rendered from
   scratch on every state change, so filtering never repaints an entity's hue.
   =========================================================================== */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  function el(name, attrs) {
    var n = document.createElementNS(NS, name);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }

  function money(v) {
    return '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function moneyShort(v) {
    var a = Math.abs(v);
    if (a >= 1000) return '$' + (a / 1000).toFixed(a >= 10000 ? 0 : 1) + 'k';
    return '$' + a.toFixed(0);
  }

  /* --------------------------------------------------------------- tooltip */

  var tip;
  function tooltip() {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'viz-tip';
      tip.setAttribute('role', 'status');
      document.body.appendChild(tip);
    }
    return tip;
  }

  function showTip(html, evt) {
    var t = tooltip();
    t.innerHTML = html;
    t.classList.add('is-on');
    moveTip(evt);
  }

  function moveTip(evt) {
    if (!tip) return;
    var pad = 14;
    var x = evt.clientX + pad;
    var y = evt.clientY + pad;
    var r = tip.getBoundingClientRect();
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
    tip.style.transform = 'translate(' + Math.max(8, x) + 'px,' + Math.max(8, y) + 'px)';
  }

  function hideTip() { if (tip) tip.classList.remove('is-on'); }

  /* ------------------------------------------------------------------ donut */

  function arcPath(cx, cy, rOuter, rInner, a0, a1) {
    var large = (a1 - a0) > Math.PI ? 1 : 0;
    var x0 = cx + rOuter * Math.cos(a0), y0 = cy + rOuter * Math.sin(a0);
    var x1 = cx + rOuter * Math.cos(a1), y1 = cy + rOuter * Math.sin(a1);
    var x2 = cx + rInner * Math.cos(a1), y2 = cy + rInner * Math.sin(a1);
    var x3 = cx + rInner * Math.cos(a0), y3 = cy + rInner * Math.sin(a0);
    return 'M' + x0 + ',' + y0 +
           'A' + rOuter + ',' + rOuter + ' 0 ' + large + ' 1 ' + x1 + ',' + y1 +
           'L' + x2 + ',' + y2 +
           'A' + rInner + ',' + rInner + ' 0 ' + large + ' 0 ' + x3 + ',' + y3 + 'Z';
  }

  function donut(container, data, opts) {
    opts = opts || {};
    container.innerHTML = '';

    var items = (data || []).filter(function (d) { return d.value > 0; });
    var total = items.reduce(function (a, d) { return a + d.value; }, 0);

    if (!total) {
      container.appendChild(emptyState(opts.emptyText || 'Nothing to chart for this month.'));
      return;
    }

    var size = opts.size || 260;
    var cx = size / 2, cy = size / 2;
    var rOuter = size / 2 - 6;
    var rInner = rOuter - (opts.thickness || 30);
    var gapPx = 2;                                    // surface gap between fills
    var gapAngle = gapPx / rOuter;

    var wrap = document.createElement('div');
    wrap.className = 'donut-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + size + ' ' + size,
      width: size, height: size,
      class: 'donut', role: 'img',
      'aria-label': opts.ariaLabel || 'Spending by category'
    });

    var angle = -Math.PI / 2;
    items.forEach(function (d) {
      var sweep = (d.value / total) * Math.PI * 2;
      var a0 = angle + (items.length > 1 ? gapAngle / 2 : 0);
      var a1 = angle + sweep - (items.length > 1 ? gapAngle / 2 : 0);
      angle += sweep;
      if (a1 <= a0) a1 = a0 + 0.001;

      var p = el('path', {
        d: arcPath(cx, cy, rOuter, rInner, a0, a1),
        fill: d.color,
        class: 'donut-seg',
        tabindex: '0',
        role: 'listitem',
        'aria-label': d.label + ', ' + money(d.value) + ', ' + Math.round(d.value / total * 100) + ' percent'
      });

      var body = function (e) {
        showTip('<span class="tip-key"><i style="background:' + d.color + '"></i>' + escapeHTML(d.label) + '</span>' +
                '<span class="tip-val">' + money(d.value) + '</span>' +
                '<span class="tip-sub">' + (d.value / total * 100).toFixed(1) + '% of spending</span>', e);
      };
      p.addEventListener('mouseenter', body);
      p.addEventListener('mousemove', moveTip);
      p.addEventListener('mouseleave', hideTip);
      p.addEventListener('focus', function () {
        var r = p.getBoundingClientRect();
        body({ clientX: r.left + r.width / 2, clientY: r.top });
      });
      p.addEventListener('blur', hideTip);
      if (opts.onSelect) p.addEventListener('click', function () { opts.onSelect(d); });

      svg.appendChild(p);
    });

    var center = document.createElement('div');
    center.className = 'donut-center';
    center.innerHTML = '<span class="donut-center-label">' + escapeHTML(opts.centerLabel || 'Spending') + '</span>' +
                       '<span class="donut-center-value">' + money(total) + '</span>';

    var ring = document.createElement('div');
    ring.className = 'donut-ring';
    ring.appendChild(svg);
    ring.appendChild(center);
    wrap.appendChild(ring);

    /* Legend is always present (>= 2 series), and doubles as the direct labels. */
    var legend = document.createElement('ul');
    legend.className = 'legend';
    items.forEach(function (d) {
      var li = document.createElement('li');
      li.className = 'legend-item';
      li.innerHTML =
        '<i class="legend-swatch" style="background:' + d.color + '"></i>' +
        '<span class="legend-label">' + escapeHTML(d.label) + '</span>' +
        '<span class="legend-value">' + money(d.value) + '</span>' +
        '<span class="legend-pct">' + Math.round(d.value / total * 100) + '%</span>';
      legend.appendChild(li);
    });
    wrap.appendChild(legend);

    container.appendChild(wrap);
  }

  /* ------------------------------------------------------------------- bars */

  function bars(container, data, opts) {
    opts = opts || {};
    container.innerHTML = '';

    var items = (data || []).filter(function (d) { return d.value > 0; });
    if (!items.length) {
      container.appendChild(emptyState(opts.emptyText || 'No merchants this month.'));
      return;
    }

    var max = Math.max.apply(null, items.map(function (d) { return d.value; }));
    var color = opts.color || '#2f86ee';

    var list = document.createElement('ol');
    list.className = 'bars';

    items.forEach(function (d) {
      var li = document.createElement('li');
      li.className = 'bar-row';
      li.tabIndex = 0;

      var pct = Math.max(1.5, (d.value / max) * 100);
      li.innerHTML =
        '<span class="bar-name" title="' + escapeHTML(d.label) + '">' + escapeHTML(d.label) + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + pct + '%;background:' + (d.color || color) + '"></span></span>' +
        '<span class="bar-value">' + money(d.value) + '</span>';

      var body = function (e) {
        showTip('<span class="tip-key">' + escapeHTML(d.label) + '</span>' +
                '<span class="tip-val">' + money(d.value) + '</span>' +
                (d.count ? '<span class="tip-sub">' + d.count + ' transaction' + (d.count > 1 ? 's' : '') + '</span>' : ''), e);
      };
      li.addEventListener('mouseenter', body);
      li.addEventListener('mousemove', moveTip);
      li.addEventListener('mouseleave', hideTip);
      li.addEventListener('focus', function () {
        var r = li.getBoundingClientRect();
        body({ clientX: r.left + 40, clientY: r.top });
      });
      li.addEventListener('blur', hideTip);

      list.appendChild(li);
    });

    container.appendChild(list);
  }

  /* ----------------------------------------------------------------- shared */

  function emptyState(text) {
    var d = document.createElement('p');
    d.className = 'viz-empty';
    d.textContent = text;
    return d;
  }

  function escapeHTML(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  global.FD = global.FD || {};
  global.FD.charts = { donut: donut, bars: bars, money: money, moneyShort: moneyShort, escapeHTML: escapeHTML, hideTip: hideTip };
})(window);
