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

  /* ------------------------------------------------------------ axis scale */

  /* A domain that ends on a round number, so the gridline labels read
     $0 / $500 / $1,000 rather than $0 / $437 / $874. */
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

  /* Axis labels shed the year once it is already established to the left. */
  function axisLabels(months) {
    var T = global.FD.trends;
    return months.map(function (m, i) {
      var newYear = i === 0 || m.slice(0, 4) !== months[i - 1].slice(0, 4);
      return T.monthShort(m, newYear);
    });
  }

  /* ------------------------------------------------------------------ lines */

  /* lines(el, { months, series:[{key,label,color,values}] })
     One line per series over the same month axis. Hovering a month band
     reads out every series at once — the comparison is the whole point, so
     there is no per-line hit target to hunt for. */
  function lines(container, opts) {
    opts = opts || {};
    container.innerHTML = '';

    var months = opts.months || [];
    var series = (opts.series || []).filter(function (s) { return s.values && s.values.length; });

    if (!months.length || !series.length) {
      container.appendChild(emptyState(opts.emptyText || 'Not enough history to chart yet.'));
      return;
    }

    var W = 680, H = opts.height || 268;
    var padL = 58, padR = 16, padT = 16, padB = 30;
    var innerW = W - padL - padR, innerH = H - padT - padB;

    var all = [];
    series.forEach(function (s) { s.values.forEach(function (v) { all.push(v); }); });
    var scale = niceScale(Math.min.apply(null, all), Math.max.apply(null, all), 4);

    var yOf = function (v) { return padT + innerH - ((v - scale.min) / (scale.max - scale.min)) * innerH; };
    var band = innerW / months.length;
    var xOf = function (i) { return padL + band * (i + 0.5); };

    var wrap = document.createElement('div');
    wrap.className = 'plot-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      class: 'plot', role: 'img',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-label': opts.ariaLabel || 'Monthly trend'
    });

    // Gridlines and money labels
    scale.ticks.forEach(function (t) {
      var y = yOf(t);
      svg.appendChild(el('line', {
        x1: padL, x2: W - padR, y1: y, y2: y,
        class: 'grid-line' + (t === 0 ? ' grid-line--zero' : '')
      }));
      var label = el('text', { x: padL - 10, y: y + 3.5, class: 'axis-text', 'text-anchor': 'end' });
      label.textContent = moneyShort(t);
      svg.appendChild(label);
    });

    // Month labels — thinned so they never collide
    var every = Math.ceil(months.length / 12);
    axisLabels(months).forEach(function (text, i) {
      if (i % every !== 0 && i !== months.length - 1) return;
      var label = el('text', { x: xOf(i), y: H - 10, class: 'axis-text', 'text-anchor': 'middle' });
      label.textContent = text;
      svg.appendChild(label);
    });

    // A guide that follows the hovered month
    var guide = el('line', { y1: padT, y2: padT + innerH, class: 'plot-guide', x1: 0, x2: 0 });
    svg.appendChild(guide);

    // Series: line first, then its dots, so dots sit on top of every line
    series.forEach(function (s) {
      var d = s.values.map(function (v, i) { return (i ? 'L' : 'M') + xOf(i) + ',' + yOf(v); }).join(' ');
      svg.appendChild(el('path', { d: d, fill: 'none', stroke: s.color, class: 'plot-line' }));
    });

    var dots = series.map(function (s) {
      return s.values.map(function (v, i) {
        var c = el('circle', { cx: xOf(i), cy: yOf(v), r: months.length > 18 ? 0 : 3, fill: s.color, class: 'plot-dot' });
        svg.appendChild(c);
        return c;
      });
    });

    // One hit band per month
    months.forEach(function (m, i) {
      var hit = el('rect', {
        x: padL + band * i, y: padT, width: band, height: innerH,
        fill: 'transparent', class: 'plot-hit', tabindex: '0', role: 'listitem',
        'aria-label': global.FD.trends.monthLabel(m) + ': ' + series.map(function (s) {
          return s.label + ' ' + money(s.values[i]);
        }).join(', ')
      });

      var body = function (e) {
        guide.setAttribute('x1', xOf(i));
        guide.setAttribute('x2', xOf(i));
        guide.classList.add('is-on');
        dots.forEach(function (row) { row.forEach(function (c, j) { c.classList.toggle('is-hot', j === i); }); });
        showTip('<span class="tip-key">' + escapeHTML(global.FD.trends.monthLabel(m)) + '</span>' +
          series.map(function (s) {
            var v = s.values[i];
            return '<span class="tip-row"><i style="background:' + s.color + '"></i>' +
              '<span class="tip-row-label">' + escapeHTML(s.label) + '</span>' +
              '<span class="tip-row-value">' + (s.signed && v > 0 ? '+' : (s.signed && v < 0 ? '−' : '')) + money(v) + '</span></span>';
          }).join(''), e);
      };

      var off = function () {
        guide.classList.remove('is-on');
        dots.forEach(function (row) { row.forEach(function (c) { c.classList.remove('is-hot'); }); });
        hideTip();
      };

      hit.addEventListener('mouseenter', body);
      hit.addEventListener('mousemove', moveTip);
      hit.addEventListener('mouseleave', off);
      hit.addEventListener('focus', function () {
        var r = hit.getBoundingClientRect();
        body({ clientX: r.left + r.width / 2, clientY: r.top + 20 });
      });
      hit.addEventListener('blur', off);
      if (opts.onSelect) hit.addEventListener('click', function () { opts.onSelect(m); });

      svg.appendChild(hit);
    });

    wrap.appendChild(svg);
    wrap.appendChild(seriesLegend(series));
    container.appendChild(wrap);
  }

  function seriesLegend(series) {
    var ul = document.createElement('ul');
    ul.className = 'plot-legend';
    series.forEach(function (s) {
      var li = document.createElement('li');
      li.innerHTML = '<i style="background:' + s.color + '"></i>' + escapeHTML(s.label);
      ul.appendChild(li);
    });
    return ul;
  }

  /* ------------------------------------------------------------------ stack */

  /* stack(el, { rows:[{ month, total, parts:[{key,label,color,value}] }] })
     Stacked columns: each month's bar is the same category order bottom-up,
     so a band's thickness is comparable straight down the row. */
  function stack(container, opts) {
    opts = opts || {};
    container.innerHTML = '';

    var rows = (opts.rows || []);
    var max = rows.reduce(function (a, r) { return Math.max(a, r.total); }, 0);

    if (!rows.length || !max) {
      container.appendChild(emptyState(opts.emptyText || 'No spending in this range.'));
      return;
    }

    var W = 680, H = opts.height || 268;
    var padL = 58, padR = 16, padT = 16, padB = 30;
    var innerW = W - padL - padR, innerH = H - padT - padB;

    var scale = niceScale(0, max, 4);
    var yOf = function (v) { return padT + innerH - (v / scale.max) * innerH; };
    var band = innerW / rows.length;
    var colW = Math.min(46, band * 0.64);

    var wrap = document.createElement('div');
    wrap.className = 'plot-wrap';

    var svg = el('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      class: 'plot', role: 'img',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-label': opts.ariaLabel || 'Spending by category per month'
    });

    scale.ticks.forEach(function (t) {
      var y = yOf(t);
      svg.appendChild(el('line', { x1: padL, x2: W - padR, y1: y, y2: y, class: 'grid-line' + (t === 0 ? ' grid-line--zero' : '') }));
      var label = el('text', { x: padL - 10, y: y + 3.5, class: 'axis-text', 'text-anchor': 'end' });
      label.textContent = moneyShort(t);
      svg.appendChild(label);
    });

    var every = Math.ceil(rows.length / 12);
    axisLabels(rows.map(function (r) { return r.month; })).forEach(function (text, i) {
      if (i % every !== 0 && i !== rows.length - 1) return;
      var label = el('text', { x: padL + band * (i + 0.5), y: H - 10, class: 'axis-text', 'text-anchor': 'middle' });
      label.textContent = text;
      svg.appendChild(label);
    });

    rows.forEach(function (r, i) {
      var x = padL + band * (i + 0.5) - colW / 2;
      var cursor = 0;

      r.parts.forEach(function (p) {
        if (p.value <= 0) return;
        var y0 = yOf(cursor + p.value);
        var y1 = yOf(cursor);
        cursor += p.value;

        var h = Math.max(1, y1 - y0 - (r.parts.length > 1 ? 1 : 0));   // hairline between bands
        var seg = el('rect', {
          x: x, y: y0, width: colW, height: h, fill: p.color,
          class: 'stack-seg', tabindex: '0', role: 'listitem',
          'aria-label': global.FD.trends.monthLabel(r.month) + ', ' + p.label + ', ' + money(p.value)
        });

        var body = function (e) {
          showTip('<span class="tip-key"><i style="background:' + p.color + '"></i>' + escapeHTML(p.label) + '</span>' +
            '<span class="tip-val">' + money(p.value) + '</span>' +
            '<span class="tip-sub">' + escapeHTML(global.FD.trends.monthLabel(r.month)) + ' · ' +
            Math.round(p.value / r.total * 100) + '% of ' + money(r.total) + '</span>', e);
        };

        seg.addEventListener('mouseenter', body);
        seg.addEventListener('mousemove', moveTip);
        seg.addEventListener('mouseleave', hideTip);
        seg.addEventListener('focus', function () {
          var b = seg.getBoundingClientRect();
          body({ clientX: b.left + b.width / 2, clientY: b.top });
        });
        seg.addEventListener('blur', hideTip);

        svg.appendChild(seg);
      });

      // Running total above the column, when there is room for it
      if (band > 44) {
        var cap = el('text', {
          x: padL + band * (i + 0.5), y: yOf(r.total) - 6,
          class: 'stack-cap', 'text-anchor': 'middle'
        });
        cap.textContent = moneyShort(r.total);
        svg.appendChild(cap);
      }
    });

    wrap.appendChild(svg);
    container.appendChild(wrap);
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
  global.FD.charts = {
    donut: donut, bars: bars, lines: lines, stack: stack,
    money: money, moneyShort: moneyShort, escapeHTML: escapeHTML,
    hideTip: hideTip, niceScale: niceScale
  };
})(window);
