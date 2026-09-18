/* ===========================================================================
   csv.js — a small RFC 4180 tokeniser with delimiter sniffing.
   Returns a rectangular-ish array of string arrays. No trimming of cell
   contents beyond surrounding whitespace outside quotes.
   =========================================================================== */
(function (global) {
  'use strict';

  var DELIMS = [',', ';', '\t', '|'];

  /* Count delimiters outside quotes on the first few lines; the delimiter with
     the most consistent per-line count wins. */
  function sniffDelimiter(text) {
    var sample = text.slice(0, 64 * 1024);
    var best = ',', bestScore = -1;

    DELIMS.forEach(function (d) {
      var counts = [], inQuotes = false, count = 0, lines = 0;
      for (var i = 0; i < sample.length && lines < 12; i++) {
        var ch = sample[i];
        if (ch === '"') {
          if (inQuotes && sample[i + 1] === '"') { i++; } else { inQuotes = !inQuotes; }
        } else if (!inQuotes && ch === d) {
          count++;
        } else if (!inQuotes && ch === '\n') {
          counts.push(count); count = 0; lines++;
        }
      }
      if (count > 0) counts.push(count);
      var nonEmpty = counts.filter(function (c) { return c > 0; });
      if (!nonEmpty.length) return;
      // Reward a high, stable count.
      var mode = {}, modeVal = 0, modeCount = 0;
      nonEmpty.forEach(function (c) {
        mode[c] = (mode[c] || 0) + 1;
        if (mode[c] > modeCount) { modeCount = mode[c]; modeVal = c; }
      });
      var score = modeVal * (modeCount / nonEmpty.length);
      if (score > bestScore) { bestScore = score; best = d; }
    });

    return best;
  }

  function parse(text, delimiter) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);   // strip BOM
    var delim = delimiter || sniffDelimiter(text);

    var rows = [], row = [], field = '', inQuotes = false, i = 0;
    var len = text.length;

    while (i < len) {
      var ch = text[i];

      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }

      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') {
        row.push(field); rows.push(row);
        row = []; field = ''; i++; continue;
      }
      field += ch; i++;
    }

    if (field.length || row.length) { row.push(field); rows.push(row); }

    // Trim each cell's outer whitespace. Blank lines are KEPT so that a
    // reported header-row number matches the line number in the real file;
    // callers skip them when building rows.
    rows = rows.map(function (r) {
      return r.map(function (c) { return String(c).trim(); });
    });
    while (rows.length && !rows[rows.length - 1].some(function (c) { return c !== ''; })) rows.pop();

    return { rows: rows, delimiter: delim };
  }

  global.FD = global.FD || {};
  global.FD.csv = { parse: parse, sniffDelimiter: sniffDelimiter };
})(window);
