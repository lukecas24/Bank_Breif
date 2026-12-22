/* ===========================================================================
   ui/charts.js — hand-rolled SVG. No chart library, no CDN, works offline.
   Restyled to Palette A (spec §8.1):
     lines  — stroke 3, vertical gradient area 0.32 → 0 in the series colour
     donut  — inner radius 72%, 1.5° gaps, no stroke
     grid   — the active theme's --grid value
   SVG attributes take real hex values from FD.ui.theme.colors(), so callers
   re-render on a theme switch (app.js does this for the current route).

   donut(el, data, opts)  — data [{ key, label, value, color? }]
   bars(el, data, opts)   — data [{ key, label, value, color?, count? }]
   lines(el, opts)        — { months: [key], series: [{ key, label, color, values }] }
   stack(el, opts)        — { rows: [{ month, total, parts: [{ key, label, color, value }] }] }

   Every chart accepts opts.onSelect(datum) (click / Enter) and opts.formatX(key)
   for axis and tooltip labels of the x keys (default: 'YYYY-MM' → 'Dec ’26',
   'YYYY-MM-DD' → 'Dec 7'). Labels are untrusted and always escaped.
   =========================================================================== */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var uid = 0;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function el(name, attrs) {
    var n = document.createElementNS(NS, name);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }

  function theme() {
    var t = global.FD && global.FD.ui && global.FD.ui.theme;
    return (t && t.colors()) || {};
  }

  /* Colours go into style/attribute strings, so only hex is accepted. */
  function safeColor(c, fallback) {
    return /^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : (fallback || '#94A3B8');
  }

  function money(v) {
    return '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function moneyShort(v) {
    var a = Math.abs(v);
    var s = a >= 1000 ? '$' + (a / 1000).toFixed(a >= 10000 ? 0 : 1) + 'k' : '$' + a.toFixed(0);
    return v < 0 ? '−' + s : s;
  }

  /* Default x-key formatter: string maths only, never a local Date. */
  function defaultFormatX(key, withYear) {
    var s = String(key == null ? '' : key);
    var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (d) return MONTHS[+d[2] - 1] + ' ' + (+d[3]);
    var m = /^(\d{4})-(\d{2})$/.exec(s);
    if (m) return MONTHS[+m[2] - 1] + (withYear ? ' ’' + m[1].slice(2) : '');
    return s;
  }

  function formatter(opts) {
    if (typeof opts.formatX === 'function') return function (k) { return String(opts.formatX(k)); };
    return function (k) { return defaultFormatX(k, true); };
  }

  /* Axis labels shed the year once it is established to the left (default formatter only). */
  function axisLabels(keys, opts) {
    if (typeof opts.formatX === 'function') return keys.map(function (k) { return String(opts.formatX(k)); });
    return keys.map(function (k, i) {
      var newYear = i === 0 || String(k).slice(0, 4) !== String(keys[i - 1]).slice(0, 4);
      return defaultFormatX(k, newYear);
    });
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

  /* html is built here from escaped strings and validated colours only. */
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
    if (x + r.width > global.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > global.innerHeight - 8) y = evt.clientY - r.height - pad;
    tip.style.transform = 'translate(' + Math.max(8, x) + 'px,' + Math.max(8, y) + 'px)';
  }

  function hideTip() { if (tip) tip.classList.remove('is-on'); }

  function swatch(color) { return '<i style="background:' + safeColor(color) + '"></i>'; }

  /* Hover, focus, click and Enter/Space wiring shared by every mark. */
  function interactive(node, show, onSelect, datum, off) {
    node.addEventListener('mouseenter', show);
    node.addEventListener('mousemove', moveTip);
    node.addEventListener('mouseleave', off || hideTip);
    node.addEventListener('focus', function () {
      var r = node.getBoundingClientRect();
      show({ clientX: r.left + r.width / 2, clientY: r.top });
    });
    node.addEventListener('blur', off || hideTip);
    if (onSelect) {
      node.classList.add('is-clickable');
      node.addEventListener('click', function () { hideTip(); onSelect(datum); });
      node.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hideTip(); onSelect(datum); }
      });
    }
  }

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
    container.textContent = '';

    var items = (data || []).filter(function (d) { return d.value > 0; });
    var total = items.reduce(function (a, d) { return a + d.value; }, 0);

    if (!total) {
      container.appendChild(emptyState(opts.emptyText || 'Nothing to chart for this month.'));
      return;
    }

    var size = opts.size || 240;
    var cx = size / 2, cy = size / 2;
    var rOuter = size / 2 - 2;
    var rInner = rOuter * 0.72;                       // design: innerRadius 72%
    var gapAngle = 1.5 * Math.PI / 180;               // design: paddingAngle 1.5°

    var wrap = document.createElement('div');
    wrap.className = 'donut-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + size + ' ' + size,
      width: size, height: size,
      class: 'donut', role: 'list',
      'aria-label': opts.ariaLabel || 'Spending by category'
    });

    if (items.length === 1) {
      svg.appendChild(el('circle', { cx: cx, cy: cy, r: (rOuter + rInner) / 2, fill: 'none', stroke: theme().track || '#2E2E2E', 'stroke-width': rOuter - rInner }));
    }

    var angle = -Math.PI / 2;
    items.forEach(function (d) {
      var color = safeColor(d.color);
      var sweep = (d.value / total) * Math.PI * 2;
      var gap = items.length > 1 ? gapAngle / 2 : 0;
      var a0 = angle + gap;
      var a1 = angle + sweep - gap;
      angle += sweep;
      if (a1 <= a0) a1 = a0 + 0.001;
      if (items.length === 1) a1 = a0 + Math.PI * 2 - 0.0001;

      var p = el('path', {
        d: arcPath(cx, cy, rOuter, rInner, a0, a1),
        fill: color, stroke: 'none',
        class: 'donut-seg', tabindex: '0', role: 'listitem',
        'aria-label': d.label + ', ' + money(d.value) + ', ' + Math.round(d.value / total * 100) + ' percent'
      });

      interactive(p, function (e) {
        showTip('<span class="tip-key">' + swatch(color) + esc(d.label) + '</span>' +
                '<span class="tip-val">' + money(d.value) + '</span>' +
                '<span class="tip-sub">' + (d.value / total * 100).toFixed(1) + '% of ' + esc(opts.centerLabel || 'spending').toLowerCase() + '</span>', e);
      }, opts.onSelect, d);

      svg.appendChild(p);
    });

    var center = document.createElement('div');
    center.className = 'donut-center';
    var cl = document.createElement('span'); cl.className = 'label'; cl.textContent = opts.centerLabel || 'Spending';
    var cv = document.createElement('span'); cv.className = 'donut-center-value'; cv.textContent = money(total);
    center.appendChild(cl); center.appendChild(cv);

    var ring = document.createElement('div');
    ring.className = 'donut-ring';
    ring.style.width = size + 'px';
    ring.style.height = size + 'px';
    ring.appendChild(svg);
    ring.appendChild(center);
    wrap.appendChild(ring);

    /* Legend is always present, and doubles as the direct labels. */
    var legend = document.createElement('ul');
    legend.className = 'legend';
    items.forEach(function (d) {
      var li = document.createElement('li');
      li.className = 'legend-item';
      li.innerHTML =
        '<i class="legend-swatch" style="background:' + safeColor(d.color) + '"></i>' +
        '<span class="legend-label">' + esc(d.label) + '</span>' +
        '<span class="legend-value">' + money(d.value) + '</span>' +
        '<span class="legend-pct">' + Math.round(d.value / total * 100) + '%</span>';
      if (opts.onSelect) {
        li.tabIndex = 0;
        li.classList.add('is-clickable');
        li.addEventListener('click', function () { opts.onSelect(d); });
        li.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onSelect(d); } });
      }
      legend.appendChild(li);
    });
    wrap.appendChild(legend);

    container.appendChild(wrap);
  }

  /* ------------------------------------------------------------------- bars */

  /* Ranked horizontal bars on the design's .bar-track/.bar-fill (gradient via --c). */
  function bars(container, data, opts) {
    opts = opts || {};
    container.textContent = '';

    var items = (data || []).filter(function (d) { return d.value > 0; });
    if (!items.length) {
      container.appendChild(emptyState(opts.emptyText || 'No merchants this month.'));
      return;
    }

    var max = Math.max.apply(null, items.map(function (d) { return d.value; }));
    var color = safeColor(opts.color, theme().spending);

    var list = document.createElement('ol');
    list.className = 'bars';

    items.forEach(function (d) {
      var li = document.createElement('li');
      li.className = 'bar-row';
      li.tabIndex = 0;

      var pct = Math.max(1.5, (d.value / max) * 100);
      var c = safeColor(d.color, color);
      li.innerHTML =
        '<span class="bar-name" title="' + esc(d.label) + '">' + esc(d.label) + '</span>' +
        '<span class="bar-track" style="--c:' + c + '"><span class="bar-fill" style="width:' + pct.toFixed(2) + '%"></span></span>' +
        '<span class="bar-value">' + money(d.value) + '</span>';

      interactive(li, function (e) {
        showTip('<span class="tip-key">' + esc(d.label) + '</span>' +
                '<span class="tip-val">' + money(d.value) + '</span>' +
                (d.count ? '<span class="tip-sub">' + (+d.count) + ' transaction' + (d.count > 1 ? 's' : '') + '</span>' : ''), e);
      }, opts.onSelect, d);

      list.appendChild(li);
    });

    container.appendChild(list);
  }

  /* ------------------------------------------------------------ axis scale */

  function niceScale(lo, hi, wanted) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
    if (hi === lo) hi = lo + 1;

    var raw = (hi - lo) / (wanted || 4);
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag;
    var step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;

    var min = Math.floor(lo / step) * step;
    var max = Math.ceil(hi / step) * step;

    var ticks = [];
    for (var v = min; v <= max + step / 1000; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
    return { min: min, max: max, step: step, ticks: ticks };
  }

  function gridAndY(svg, scale, yOf, padL, right) {
    var grid = theme().grid || '#2C2C2C';
    scale.ticks.forEach(function (t) {
      var y = yOf(t);
      svg.appendChild(el('line', {
        x1: padL, x2: right, y1: y, y2: y, stroke: grid,
        class: 'grid-line' + (t === 0 ? ' grid-line--zero' : '')
      }));
      var label = el('text', { x: padL - 10, y: y + 3.5, class: 'axis-text', 'text-anchor': 'end' });
      label.textContent = moneyShort(t);
      svg.appendChild(label);
    });
  }

  function xLabels(svg, keys, opts, xOf, y) {
    var every = Math.ceil(keys.length / (opts.maxXLabels || 12));
    axisLabels(keys, opts).forEach(function (text, i) {
      if (i % every !== 0 && i !== keys.length - 1) return;
      var label = el('text', { x: xOf(i), y: y, class: 'axis-text', 'text-anchor': 'middle' });
      label.textContent = text;
      svg.appendChild(label);
    });
  }

  /* ------------------------------------------------------------------ lines */

  function lines(container, opts) {
    opts = opts || {};
    container.textContent = '';
    var fx = formatter(opts);

    var keys = opts.months || [];
    var series = (opts.series || []).filter(function (s) { return s.values && s.values.length; });

    if (!keys.length || !series.length) {
      container.appendChild(emptyState(opts.emptyText || 'Not enough history to chart yet.'));
      return;
    }

    var W = 680, H = opts.height || 268;
    var padL = 58, padR = 16, padT = 16, padB = 30;
    var innerW = W - padL - padR, innerH = H - padT - padB;

    var all = [];
    series.forEach(function (s) { s.values.forEach(function (v) { all.push(+v || 0); }); });
    var scale = niceScale(Math.min.apply(null, all), Math.max.apply(null, all), 4);

    var yOf = function (v) { return padT + innerH - (((+v || 0) - scale.min) / (scale.max - scale.min)) * innerH; };
    var band = innerW / keys.length;
    var xOf = function (i) { return padL + band * (i + 0.5); };

    var wrap = document.createElement('div');
    wrap.className = 'plot-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      class: 'plot', role: 'list',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-label': opts.ariaLabel || 'Trend'
    });

    gridAndY(svg, scale, yOf, padL, W - padR);
    xLabels(svg, keys, opts, xOf, H - 10);

    var guide = el('line', { y1: padT, y2: padT + innerH, class: 'plot-guide', x1: 0, x2: 0 });
    svg.appendChild(guide);

    var defs = el('defs', {});
    svg.appendChild(defs);
    var baseY = yOf(Math.max(scale.min, Math.min(0, scale.max)));

    series.forEach(function (s) {
      var color = safeColor(s.color, theme().brand);
      var id = 'bb-area-' + (++uid);
      var g = el('linearGradient', { id: id, x1: '0', y1: '0', x2: '0', y2: '1' });
      g.appendChild(el('stop', { offset: '0', 'stop-color': color, 'stop-opacity': '0.32' }));
      g.appendChild(el('stop', { offset: '1', 'stop-color': color, 'stop-opacity': '0' }));
      defs.appendChild(g);

      var pts = s.values.map(function (v, i) { return xOf(i) + ',' + yOf(v); });
      if (opts.area !== false) {
        var area = 'M' + xOf(0) + ',' + baseY + ' L' + pts.join(' L') + ' L' + xOf(s.values.length - 1) + ',' + baseY + ' Z';
        svg.appendChild(el('path', { d: area, fill: 'url(#' + id + ')', stroke: 'none', class: 'plot-area' }));
      }
      svg.appendChild(el('path', {
        d: 'M' + pts.join(' L'), fill: 'none', stroke: color, 'stroke-width': '3',
        'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'plot-line'
      }));
    });

    var dots = series.map(function (s) {
      var color = safeColor(s.color, theme().brand);
      return s.values.map(function (v, i) {
        var c = el('circle', { cx: xOf(i), cy: yOf(v), r: 4, fill: color, class: 'plot-dot' });
        svg.appendChild(c);
        return c;
      });
    });

    keys.forEach(function (k, i) {
      var label = fx(k);
      var hit = el('rect', {
        x: padL + band * i, y: padT, width: band, height: innerH,
        fill: 'transparent', class: 'plot-hit', tabindex: '0', role: 'listitem',
        'aria-label': label + ': ' + series.map(function (s) { return s.label + ' ' + money(+s.values[i] || 0); }).join(', ')
      });

      var off = function () {
        guide.classList.remove('is-on');
        dots.forEach(function (row) { row.forEach(function (c) { c.classList.remove('is-hot'); }); });
        hideTip();
      };

      interactive(hit, function (e) {
        guide.setAttribute('x1', xOf(i));
        guide.setAttribute('x2', xOf(i));
        guide.classList.add('is-on');
        dots.forEach(function (row) { row.forEach(function (c, j) { c.classList.toggle('is-hot', j === i); }); });
        showTip('<span class="tip-key">' + esc(label) + '</span>' +
          series.map(function (s) {
            var v = +s.values[i] || 0;
            return '<span class="tip-row">' + swatch(s.color) +
              '<span class="tip-row-label">' + esc(s.label) + '</span>' +
              '<span class="tip-row-value">' + (s.signed && v > 0 ? '+' : (s.signed && v < 0 ? '−' : '')) + money(v) + '</span></span>';
          }).join(''), e);
      }, opts.onSelect, k, off);

      svg.appendChild(hit);
    });

    wrap.appendChild(svg);
    if (series.length > 1) wrap.appendChild(seriesLegend(series));
    container.appendChild(wrap);
  }

  function seriesLegend(series) {
    var ul = document.createElement('ul');
    ul.className = 'plot-legend';
    series.forEach(function (s) {
      var li = document.createElement('li');
      li.innerHTML = swatch(s.color) + esc(s.label);
      ul.appendChild(li);
    });
    return ul;
  }

  /* ------------------------------------------------------------------ stack */

  /* Stacked (or single-part) columns per x key. onSelect gets { row, part }. */
  function stack(container, opts) {
    opts = opts || {};
    container.textContent = '';
    var fx = formatter(opts);

    var rows = (opts.rows || []);
    var max = rows.reduce(function (a, r) { return Math.max(a, +r.total || 0); }, 0);

    if (!rows.length || !max) {
      container.appendChild(emptyState(opts.emptyText || 'Nothing in this range.'));
      return;
    }

    var W = 680, H = opts.height || 268;
    var padL = 58, padR = 16, padT = 16, padB = 30;
    var innerW = W - padL - padR, innerH = H - padT - padB;

    var scale = niceScale(0, max, 4);
    var yOf = function (v) { return padT + innerH - (v / scale.max) * innerH; };
    var band = innerW / rows.length;
    var colW = Math.min(46, band * 0.64);
    var xOf = function (i) { return padL + band * (i + 0.5); };

    var wrap = document.createElement('div');
    wrap.className = 'plot-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      class: 'plot', role: 'list',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-label': opts.ariaLabel || 'Totals per period'
    });

    gridAndY(svg, scale, yOf, padL, W - padR);
    xLabels(svg, rows.map(function (r) { return r.month; }), opts, xOf, H - 10);

    rows.forEach(function (r, i) {
      var x = xOf(i) - colW / 2;
      var cursor = 0;
      var parts = (r.parts || []).filter(function (p) { return p.value > 0; });
      var label = fx(r.month);

      parts.forEach(function (p, j) {
        var y0 = yOf(cursor + p.value);
        var y1 = yOf(cursor);
        cursor += p.value;
        var color = safeColor(p.color, theme().brand);
        var h = Math.max(1, y1 - y0 - (j < parts.length - 1 ? 2 : 0));   // 2px surface gap between bands
        var top = j === parts.length - 1;
        var seg = el(top ? 'path' : 'rect', top ? {
          d: roundedTop(x, y0, colW, h, Math.min(4, h, colW / 2)), fill: color,
          class: 'stack-seg', tabindex: '0', role: 'listitem',
          'aria-label': label + ', ' + p.label + ', ' + money(p.value)
        } : {
          x: x, y: y0 + 2, width: colW, height: Math.max(1, h), fill: color,
          class: 'stack-seg', tabindex: '0', role: 'listitem',
          'aria-label': label + ', ' + p.label + ', ' + money(p.value)
        });

        interactive(seg, function (e) {
          showTip('<span class="tip-key">' + swatch(color) + esc(p.label) + '</span>' +
            '<span class="tip-val">' + money(p.value) + '</span>' +
            '<span class="tip-sub">' + esc(label) + (parts.length > 1 ? ' · ' + Math.round(p.value / r.total * 100) + '% of ' + money(r.total) : '') + '</span>', e);
        }, opts.onSelect, { row: r, part: p });

        svg.appendChild(seg);
      });

      if (band > 44 && opts.caps !== false) {
        var cap = el('text', { x: xOf(i), y: yOf(r.total) - 6, class: 'stack-cap', 'text-anchor': 'middle' });
        cap.textContent = moneyShort(r.total);
        svg.appendChild(cap);
      }
    });

    wrap.appendChild(svg);
    container.appendChild(wrap);
  }

  /* A column with 4px rounded top corners, square at the baseline. */
  function roundedTop(x, y, w, h, r) {
    return 'M' + x + ',' + (y + h) + ' L' + x + ',' + (y + r) +
      ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
      ' L' + (x + w - r) + ',' + y +
      ' Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) +
      ' L' + (x + w) + ',' + (y + h) + ' Z';
  }

  /* ----------------------------------------------------------------- shared */

  function emptyState(text) {
    var d = document.createElement('p');
    d.className = 'viz-empty';
    d.textContent = text;
    return d;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  global.FD = global.FD || {};
  global.FD.ui = global.FD.ui || {};
  global.FD.ui.charts = {
    donut: donut, bars: bars, lines: lines, stack: stack,
    money: money, moneyShort: moneyShort, escapeHTML: esc,
    hideTip: hideTip, niceScale: niceScale, formatX: defaultFormatX, safeColor: safeColor
  };
})(window);
