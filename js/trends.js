/* ===========================================================================
   trends.js — month-over-month aggregation. Pure: no DOM, no network, no
   storage. Everything here is a function of (transactions, isExcluded), so
   the Trends page and the headless tests see exactly the same numbers.

   Months are ISO 'YYYY-MM'. Gaps are filled: a month with no rows between
   two months that have them still appears, at zero, so a trend line never
   silently skips time.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = global.FD.CONFIG;

  /* ----------------------------------------------------------- month maths */

  function monthOf(t) { return String(t.date).slice(0, 7); }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function addMonths(m, n) {
    var p = String(m).split('-');
    var y = +p[0], mo = +p[1] - 1 + n;
    y += Math.floor(mo / 12);
    mo = ((mo % 12) + 12) % 12;
    return y + '-' + pad(mo + 1);
  }

  function monthsPresent(transactions) {
    var set = {};
    (transactions || []).forEach(function (t) { set[monthOf(t)] = true; });
    return Object.keys(set).sort();
  }

  /* Every month from the first with data to the last, inclusive. */
  function monthSpan(transactions) {
    var present = monthsPresent(transactions);
    if (!present.length) return [];
    var out = [], m = present[0], last = present[present.length - 1];
    var guard = 0;
    while (m <= last && guard++ < 1200) { out.push(m); m = addMonths(m, 1); }
    return out;
  }

  /* The last `limit` months of the span. limit falsy or 'all' → the lot. */
  function windowOf(transactions, limit) {
    var months = monthSpan(transactions);
    var n = +limit;
    if (!n || !isFinite(n) || months.length <= n) return months;
    return months.slice(months.length - n);
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  /* -------------------------------------------------------- monthly totals */

  /* → [{ month, income, spending, net, transfers, count }] oldest first. */
  function monthly(transactions, isExcluded, months) {
    months = months || monthSpan(transactions);
    var bucket = {};
    months.forEach(function (m) {
      bucket[m] = { month: m, income: 0, spending: 0, net: 0, transfers: 0, count: 0 };
    });

    (transactions || []).forEach(function (t) {
      if (isExcluded && isExcluded(t)) return;
      var b = bucket[monthOf(t)];
      if (!b) return;                                   // outside the window
      if (t.kind === 'income') b.income += t.amount;
      else if (t.kind === 'spending') b.spending += Math.abs(t.amount);
      else b.transfers += Math.abs(t.amount);
      b.count++;
    });

    return months.map(function (m) {
      var b = bucket[m];
      b.income = round2(b.income);
      b.spending = round2(b.spending);
      b.transfers = round2(b.transfers);
      b.net = round2(b.income - b.spending);
      return b;
    });
  }

  /* --------------------------------------------------- spending by category */

  /* → { keys: [cat…], rows: [{ month, total, parts: [{key,label,color,value}] }] }
     Category slot order is CONFIG.categories.order, so a category keeps its
     colour and its position in the stack from month to month. */
  function byCategory(transactions, isExcluded, months) {
    months = months || monthSpan(transactions);
    var inWindow = {};
    months.forEach(function (m) { inWindow[m] = true; });

    var totals = {};                                    // month → cat → value
    months.forEach(function (m) { totals[m] = {}; });
    var seen = {};

    (transactions || []).forEach(function (t) {
      if (isExcluded && isExcluded(t)) return;
      if (t.kind !== 'spending') return;
      var m = monthOf(t);
      if (!inWindow[m]) return;
      var c = t.category || CONFIG.categories.fallback;
      totals[m][c] = (totals[m][c] || 0) + Math.abs(t.amount);
      seen[c] = true;
    });

    var keys = CONFIG.categories.order.filter(function (c) { return seen[c]; });

    var rows = months.map(function (m) {
      var parts = keys.map(function (c) {
        return {
          key: c,
          label: CONFIG.categories.labels[c] || c,
          color: CONFIG.colors.categories[c],
          value: round2(totals[m][c] || 0)
        };
      });
      return {
        month: m,
        parts: parts,
        total: round2(parts.reduce(function (a, p) { return a + p.value; }, 0))
      };
    });

    return { keys: keys, rows: rows };
  }

  /* ---------------------------------------------------------------- summary */

  /* Averages ignore empty months — a range that reaches back before your
     first export would otherwise report an average dragged towards zero. */
  function summary(rows) {
    var live = (rows || []).filter(function (r) { return r.count > 0; });
    var n = live.length;

    var sum = function (f) { return live.reduce(function (a, r) { return a + f(r); }, 0); };
    var avg = function (f) { return n ? round2(sum(f) / n) : 0; };

    var high = null, low = null;
    live.forEach(function (r) {
      if (!high || r.spending > high.spending) high = r;
      if (!low || r.spending < low.spending) low = r;
    });

    var totalIncome = round2(sum(function (r) { return r.income; }));
    var totalSpending = round2(sum(function (r) { return r.spending; }));

    return {
      months: n,
      totalIncome: totalIncome,
      totalSpending: totalSpending,
      totalNet: round2(totalIncome - totalSpending),
      avgIncome: avg(function (r) { return r.income; }),
      avgSpending: avg(function (r) { return r.spending; }),
      avgNet: avg(function (r) { return r.net; }),
      /* Share of income kept. Undefined without income — not zero, which
         would read as "you saved nothing". */
      savedShare: totalIncome > 0 ? (totalIncome - totalSpending) / totalIncome : null,
      high: high,
      low: low,
      latest: live.length ? live[live.length - 1] : null,
      previous: live.length > 1 ? live[live.length - 2] : null
    };
  }

  /* Change from the previous month with data to the latest one. */
  function change(rows) {
    var s = summary(rows);
    if (!s.latest || !s.previous) return null;
    var delta = function (a, b) {
      return {
        from: b, to: a,
        delta: round2(a - b),
        pct: b !== 0 ? (a - b) / Math.abs(b) : null
      };
    };
    return {
      month: s.latest.month,
      previousMonth: s.previous.month,
      income: delta(s.latest.income, s.previous.income),
      spending: delta(s.latest.spending, s.previous.spending),
      net: delta(s.latest.net, s.previous.net)
    };
  }

  /* --------------------------------------------------------------- movers */

  /* Latest month's spend per category against the average of the months
     before it. Sorted by the size of the move, biggest first. */
  function movers(cats, limit) {
    var rows = (cats && cats.rows) || [];
    var live = rows.filter(function (r) { return r.total > 0; });
    if (live.length < 2) return [];

    var latest = live[live.length - 1];
    var prior = live.slice(0, live.length - 1);

    var out = latest.parts.map(function (p, i) {
      var baseline = prior.reduce(function (a, r) { return a + (r.parts[i] ? r.parts[i].value : 0); }, 0) / prior.length;
      baseline = round2(baseline);
      return {
        key: p.key,
        label: p.label,
        color: p.color,
        value: p.value,
        baseline: baseline,
        delta: round2(p.value - baseline),
        pct: baseline !== 0 ? (p.value - baseline) / baseline : null,
        months: prior.length
      };
    }).filter(function (d) { return d.value > 0 || d.baseline > 0; });

    out.sort(function (a, b) { return Math.abs(b.delta) - Math.abs(a.delta); });
    return limit ? out.slice(0, limit) : out;
  }

  /* ---------------------------------------------------------------- labels */

  function monthLabel(m) {
    var p = String(m).split('-');
    return new Date(+p[0], +p[1] - 1, 1)
      .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  /* Axis form: "Sep" within one year, "Sep ’25" when the year turns. */
  function monthShort(m, withYear) {
    var p = String(m).split('-');
    var d = new Date(+p[0], +p[1] - 1, 1);
    var mo = d.toLocaleDateString('en-US', { month: 'short' });
    return withYear ? mo + ' ’' + p[0].slice(2) : mo;
  }

  global.FD = global.FD || {};
  global.FD.trends = {
    monthOf: monthOf,
    addMonths: addMonths,
    monthsPresent: monthsPresent,
    monthSpan: monthSpan,
    windowOf: windowOf,
    monthly: monthly,
    byCategory: byCategory,
    summary: summary,
    change: change,
    movers: movers,
    monthLabel: monthLabel,
    monthShort: monthShort
  };
})(window);
