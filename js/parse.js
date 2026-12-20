/* ===========================================================================
   parse.js — turn arbitrary bank CSV rows into a normalised ledger.

   Pipeline:
     detectHeaderRow → mapColumns → inferSignConvention → inferDateFormat
     → buildTransactions → dedupe

   Every decision is reported back in `meta` so an import can be audited.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = global.FD.CONFIG;

  /* ------------------------------------------------------------------ utils */

  function normHeader(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function looksNumeric(s) {
    if (s == null) return false;
    var t = String(s).trim();
    if (!t) return false;
    return /^[\s($+-]*[\d][\d,.\s']*\)?\s*(cr|dr)?$/i.test(t);
  }

  var DATE_RE = /^\s*(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{1,4})\s*$/;
  var MONTHS = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12 };
  var TEXT_DATE_RE = /^\s*(\d{1,2})?\s*[-\s]?\s*([a-z]{3,9})[-\s,]+\s*(\d{1,2})?[,\s]*(\d{2,4})\s*$/i;

  function looksLikeDate(s) {
    if (!s) return false;
    var t = String(s).trim();
    if (DATE_RE.test(t)) return true;
    if (/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(t)) return true;
    var m = t.match(TEXT_DATE_RE);
    if (m && MONTHS[String(m[2]).slice(0, 3).toLowerCase()]) return true;
    return false;
  }

  /* --------------------------------------------------------- number parsing */

  function parseAmount(raw) {
    if (raw == null) return null;
    var s = String(raw).trim();
    if (!s) return null;

    var negative = false;

    if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
    if (/(^|[\d\s)])dr$/i.test(s)) { negative = true; }
    if (/(^|[\d\s)])cr$/i.test(s)) { negative = false; }
    s = s.replace(/\s*(cr|dr)\s*$/i, '');

    s = s.replace(/[^\d,.\-+]/g, '');           // drop currency symbols, spaces
    if (s.indexOf('-') > -1) { negative = true; }
    s = s.replace(/[+\-]/g, '');

    if (!s) return null;

    // Decide which separator is the decimal point.
    var lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
    if (lastComma > -1 && lastDot > -1) {
      if (lastComma > lastDot) {                 // 1.234,56 → European
        s = s.replace(/\./g, '').replace(',', '.');
      } else {                                   // 1,234.56 → US
        s = s.replace(/,/g, '');
      }
    } else if (lastComma > -1) {
      var afterComma = s.length - lastComma - 1;
      if (afterComma === 2 && s.split(',').length === 2) s = s.replace(',', '.');
      else s = s.replace(/,/g, '');
    }

    var n = parseFloat(s);
    if (!isFinite(n)) return null;
    return negative ? -n : n;
  }

  /* ----------------------------------------------------------- date parsing */

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }

  function toISO(y, m, d) {
    if (y < 100) y += (y < 70 ? 2000 : 1900);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    if (d > [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }

  /* dayFirst: true → DD/MM, false → MM/DD. Ignored for ISO and textual dates. */
  function parseDate(raw, dayFirst) {
    if (!raw) return null;
    var s = String(raw).trim();

    var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return toISO(+iso[1], +iso[2], +iso[3]);

    var m = s.match(DATE_RE);
    if (m) {
      var a = +m[1], b = +m[2], c = +m[3];
      if (m[1].length === 4) return toISO(a, b, c);            // YYYY/MM/DD
      if (a > 12 && b <= 12) return toISO(c, b, a);            // unambiguous DD/MM
      if (b > 12 && a <= 12) return toISO(c, a, b);            // unambiguous MM/DD
      return dayFirst ? toISO(c, b, a) : toISO(c, a, b);
    }

    var t = s.match(TEXT_DATE_RE);
    if (t) {
      var mon = MONTHS[String(t[2]).slice(0, 3).toLowerCase()];
      if (mon) {
        var day = t[1] ? +t[1] : (t[3] ? +t[3] : NaN);
        var yr = +t[4];
        if (!isNaN(day)) return toISO(yr, mon, day);
      }
    }

    var d = new Date(s);
    if (!isNaN(d.getTime())) return toISO(d.getFullYear(), d.getMonth() + 1, d.getDate());
    return null;
  }

  /* Scan a column of raw date strings: if any has a first part > 12 it must be
     day-first; otherwise assume month-first (the US bank default). */
  function inferDayFirst(values) {
    var dayFirstEvidence = 0, monthFirstEvidence = 0;
    values.forEach(function (v) {
      var m = String(v || '').trim().match(DATE_RE);
      if (!m || m[1].length === 4) return;
      var a = +m[1], b = +m[2];
      if (a > 12 && b <= 12) dayFirstEvidence++;
      if (b > 12 && a <= 12) monthFirstEvidence++;
    });
    if (dayFirstEvidence > monthFirstEvidence) return true;
    return false;
  }

  /* -------------------------------------------------------- header location */

  var ALL_HEADER_WORDS = (function () {
    var set = {};
    Object.keys(CONFIG.columns).forEach(function (field) {
      CONFIG.columns[field].forEach(function (c) { set[c.name] = true; });
    });
    return set;
  })();

  function headerScore(row) {
    if (!row || row.length < 2) return -Infinity;
    var filled = row.filter(function (c) { return c !== ''; });
    if (filled.length < 2) return -Infinity;

    var score = 0;
    filled.forEach(function (cell) {
      var n = normHeader(cell);
      if (!n) return;
      if (ALL_HEADER_WORDS[n]) { score += 10; return; }
      // partial credit for a header that contains a known word
      var hit = Object.keys(ALL_HEADER_WORDS).some(function (w) {
        return w.length > 3 && n.indexOf(w) > -1;
      });
      if (hit) score += 6;
      if (looksNumeric(cell)) score -= 6;
      if (looksLikeDate(cell)) score -= 8;
    });
    return score;
  }

  function detectHeaderRow(rows) {
    var limit = Math.min(rows.length, 25);
    var best = -1, bestScore = 0;
    for (var i = 0; i < limit; i++) {
      var s = headerScore(rows[i]);
      // Prefer the earliest row that clears the bar.
      if (s > bestScore) { bestScore = s; best = i; }
    }
    if (best > -1) return best;

    // Nothing matched by name — a non-English or unusual export. Fall back to
    // shape: the first row whose cells are all text, followed by a row of the
    // same width that carries at least one number or date.
    for (var j = 0; j < limit; j++) {
      var row = rows[j];
      if (!row || row.length < 2) continue;
      var cells = row.filter(function (c) { return c !== ''; });
      if (cells.length < 2) continue;
      if (cells.some(function (c) { return looksNumeric(c) || looksLikeDate(c); })) continue;
      var next = rows[j + 1];
      if (!next || next.length !== row.length) continue;
      var hasData = next.some(function (c) { return looksNumeric(c) || looksLikeDate(c); });
      if (hasData) return j;
    }
    return -1;
  }

  /* -------------------------------------------------------- column matching */

  function matchField(field, headers) {
    var candidates = CONFIG.columns[field] || [];
    var best = null;
    headers.forEach(function (h, idx) {
      if (!h.norm) return;
      candidates.forEach(function (c) {
        var score = 0;
        if (h.norm === c.name) score = c.weight + 50;
        else if (h.norm.indexOf(c.name) > -1 && c.name.length > 2) score = c.weight + 12;
        // Reverse containment only when the candidate *starts* with the header
        // ("date" → "date posted"), never mid-string, or "Amount" would match
        // the "debit amount" candidate and invent a debit/credit pair.
        else if (h.norm.length >= 4 && c.name.indexOf(h.norm) === 0) score = c.weight - 5;
        else {
          // token overlap
          var ht = h.norm.split(' '), ct = c.name.split(' ');
          var shared = ct.filter(function (t) { return ht.indexOf(t) > -1; }).length;
          if (shared && shared === ct.length) score = c.weight - 10;
        }
        if (score > 0 && (!best || score > best.score)) {
          best = { index: idx, score: score, header: h.raw, matched: c.name };
        }
      });
    });
    return best;
  }

  /* Does a column hold DEBIT/CREDIT style direction words? */
  function directionProfile(values) {
    var out = 0, into = 0, total = 0;
    values.forEach(function (v) {
      var t = String(v || '').trim().toLowerCase();
      if (!t) return;
      total++;
      if (CONFIG.directionValues.out.indexOf(t) > -1) out++;
      else if (CONFIG.directionValues.in.indexOf(t) > -1) into++;
    });
    if (!total) return null;
    var ratio = (out + into) / total;
    return ratio >= 0.7 ? { ratio: ratio } : null;
  }

  function column(rows, idx) {
    if (idx == null || idx < 0) return [];
    return rows.map(function (r) { return r[idx]; });
  }

  function mapColumns(headerCells, dataRows) {
    var headers = headerCells.map(function (h) {
      return { raw: h, norm: normHeader(h) };
    });

    var map = {};
    ['date', 'description', 'amount', 'debit', 'credit', 'category', 'type', 'balance', 'account']
      .forEach(function (f) { map[f] = matchField(f, headers); });

    // A "balance" column must never be mistaken for the amount.
    if (map.amount && map.balance && map.amount.index === map.balance.index) map.amount = null;

    // A debit/credit pair is only real when it is two distinct columns that are
    // not the single amount column.
    if (map.debit && map.credit && map.debit.index === map.credit.index) { map.debit = null; map.credit = null; }
    // "Debit Amount" / "Credit Amount" also match the amount field; when the
    // pair is real, the pair wins and the stray amount match is dropped.
    if (map.amount && map.debit && map.credit &&
        (map.amount.index === map.debit.index || map.amount.index === map.credit.index)) map.amount = null;
    if (map.amount && map.debit && map.debit.index === map.amount.index) map.debit = null;
    if (map.amount && map.credit && map.credit.index === map.amount.index) map.credit = null;
    if (!(map.debit && map.credit)) { map.debit = null; map.credit = null; }

    // Chase checking: "Details" is a direction flag, not a description.
    var direction = null;
    if (map.description) {
      var prof = directionProfile(column(dataRows, map.description.index));
      if (prof) {
        direction = { index: map.description.index, header: headers[map.description.index].raw };
        map.description = null;
      }
    }
    if (!direction) {
      // Look for a direction column anywhere else.
      for (var i = 0; i < headers.length; i++) {
        if (map.amount && i === map.amount.index) continue;
        if (map.date && i === map.date.index) continue;
        var p = directionProfile(column(dataRows, i));
        if (p) { direction = { index: i, header: headers[i].raw }; break; }
      }
    }

    // No description matched by name → take the widest mostly-textual column.
    if (!map.description) {
      var bestIdx = -1, bestLen = 0;
      headers.forEach(function (h, i) {
        if (direction && i === direction.index) return;
        if (map.date && i === map.date.index) return;
        if (map.amount && i === map.amount.index) return;
        if (map.category && i === map.category.index) return;
        if (map.type && i === map.type.index) return;
        if (map.balance && i === map.balance.index) return;
        var vals = column(dataRows, i);
        var textual = vals.filter(function (v) { return v && !looksNumeric(v) && !looksLikeDate(v); });
        if (textual.length < vals.length * 0.5) return;
        var avg = textual.reduce(function (a, v) { return a + String(v).length; }, 0) / (textual.length || 1);
        if (avg > bestLen) { bestLen = avg; bestIdx = i; }
      });
      if (bestIdx > -1) map.description = { index: bestIdx, header: headers[bestIdx].raw, matched: 'longest text column' };
    }

    // Date: if several date-ish columns matched, prefer the one the config ranks
    // highest — matchField already did that via weights.
    if (!map.date) {
      for (var j = 0; j < headers.length; j++) {
        var vals2 = column(dataRows, j).filter(Boolean);
        if (vals2.length && vals2.filter(looksLikeDate).length >= vals2.length * 0.8) {
          map.date = { index: j, header: headers[j].raw, matched: 'date-shaped values' };
          break;
        }
      }
    }

    // Amount: if nothing matched and there is no debit/credit pair, take the
    // numeric column that is not the balance.
    if (!map.amount && !(map.debit && map.credit)) {
      var taken = {};
      ['date', 'description', 'category', 'type', 'balance'].forEach(function (f) {
        if (map[f]) taken[map[f].index] = true;
      });
      if (direction) taken[direction.index] = true;
      for (var k = 0; k < headers.length; k++) {
        if (taken[k]) continue;
        var vals3 = column(dataRows, k).filter(function (v) { return v !== ''; });
        if (!vals3.length) continue;
        // A date column is numeric-looking too — never let it become the amount.
        if (vals3.filter(looksLikeDate).length >= vals3.length * 0.5) continue;
        if (vals3.filter(looksNumeric).length >= vals3.length * 0.9) {
          map.amount = { index: k, header: headers[k].raw, matched: 'numeric column' };
          break;
        }
      }
    }

    map.direction = direction;
    return { map: map, headers: headers };
  }

  /* --------------------------------------------------------- normalisation */

  function normalizeDescription(desc) {
    return String(desc || '')
      .toUpperCase()
      .replace(/[^A-Z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* Short, stable, non-cryptographic id: FNV-1a over the dedupe key. */
  function hashId(key) {
    var h = 0x811c9dc5;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    var h2 = 0x01000193;
    for (var j = key.length - 1; j >= 0; j--) {
      h2 ^= key.charCodeAt(j);
      h2 = (h2 * 16777619) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
  }

  function dedupeKey(t, explicitAccount) {
    return t.date + '|' + normalizeDescription(t.description) + '|' + t.amount.toFixed(2) +
      (explicitAccount ? '|' + explicitAccount : '');
  }

  /* --------------------------------------------------------------- merchant */

  function cleanMerchant(desc) {
    var raw = String(desc || '').trim();
    var s = raw;

    for (var i = 0; i < CONFIG.merchantAliases.length; i++) {
      var a = CONFIG.merchantAliases[i];
      if (a.match.test(s)) {
        if (a.name) return a.name;
        if (a.strip) { s = s.replace(a.match, '').trim(); }
      }
    }

    CONFIG.merchantNoise.forEach(function (re) { s = s.replace(re, ' '); });
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(CONFIG.merchantCutAt, '');
    s = s.replace(CONFIG.merchantTrailingWords, '');
    s = s.replace(/\s+/g, ' ').replace(CONFIG.merchantTrailingJunk, '').trim();

    if (!s) {
      // Everything was noise — fall back to the first few words of the original.
      s = raw.split(/\s+/).slice(0, 3).join(' ').replace(CONFIG.merchantTrailingJunk, '');
      if (!s) return 'Unknown';
    }

    // Title-case shouty bank text, leave mixed case alone.
    if (s === s.toUpperCase()) {
      s = s.toLowerCase().replace(/\b([a-z])/g, function (m0) { return m0.toUpperCase(); });
      s = s.replace(/[A-Za-z&]+/g, function (word) {
        var up = word.toUpperCase();
        return CONFIG.merchantAcronyms.indexOf(up) > -1 ? up : word;
      });
    }
    return s;
  }

  /* ---------------------------------------------------------------- parsing */

  /**
   * parseFile(text, fileName) → { transactions, meta, errors }
   * Transactions carry no exclusion state; that lives in the store.
   */
  function parseFile(text, fileName) {
    var parsed = global.FD.csv.parse(text);
    var rows = parsed.rows;
    var meta = {
      file: fileName || 'upload.csv',
      delimiter: parsed.delimiter === '\t' ? 'tab' : parsed.delimiter,
      rowsRead: rows.length,
      notes: []
    };
    var errors = [];

    if (!rows.length) {
      errors.push('The file is empty.');
      return { transactions: [], meta: meta, errors: errors };
    }

    var headerIdx = detectHeaderRow(rows);
    if (headerIdx < 0) {
      errors.push('No header row could be identified.');
      return { transactions: [], meta: meta, errors: errors };
    }
    meta.headerRow = headerIdx + 1;
    if (headerIdx > 0) meta.notes.push('Skipped ' + headerIdx + ' preamble row' + (headerIdx > 1 ? 's' : '') + ' above the header.');

    var headerCells = rows[headerIdx];
    var dataRows = rows.slice(headerIdx + 1).filter(function (r) {
      return r.some(function (c) { return c !== ''; });
    });

    var mapped = mapColumns(headerCells, dataRows);
    var map = mapped.map;

    if (!map.date) errors.push('No date column found.');
    if (!map.description) errors.push('No description column found.');
    if (!map.amount && !(map.debit || map.credit)) errors.push('No amount column (or debit/credit pair) found.');
    if (errors.length) {
      meta.columns = describeMap(map, mapped.headers);
      return { transactions: [], meta: meta, errors: errors };
    }

    meta.columns = describeMap(map, mapped.headers);

    var dateValues = column(dataRows, map.date.index);
    var dayFirst = inferDayFirst(dateValues);
    meta.dateFormat = dayFirst ? 'day-first (DD/MM/YYYY)' : 'month-first (MM/DD/YYYY)';

    /* --- sign convention ------------------------------------------------- */
    var signMode;
    if (map.debit && map.credit) {
      signMode = 'debit-credit-columns';
    } else if (map.direction) {
      signMode = 'direction-column';
    } else {
      var amounts = column(dataRows, map.amount.index).map(parseAmount).filter(function (v) { return v != null; });
      var anyNeg = amounts.some(function (v) { return v < 0; });
      signMode = anyNeg ? 'signed-amount' : 'all-positive';
    }
    meta.signConvention = {
      'debit-credit-columns': 'separate debit / credit columns',
      'direction-column': 'a single amount column signed by the "' + (map.direction ? map.direction.header : '') + '" column',
      'signed-amount': 'a single signed amount column (negative = money out)',
      'all-positive': 'a single unsigned amount column — direction inferred from wording'
    }[signMode];

    /* --- rows ------------------------------------------------------------ */
    var transactions = [];
    var skipped = 0;
    var seenInFile = {};
    var account = accountLabel(fileName, map, dataRows);

    dataRows.forEach(function (r, rowNo) {
      var dateRaw = r[map.date.index];
      var date = parseDate(dateRaw, dayFirst);
      if (!date) { skipped++; return; }

      var amount = null;
      if (signMode === 'debit-credit-columns') {
        var d = parseAmount(r[map.debit.index]);
        var c = parseAmount(r[map.credit.index]);
        if (d != null && d !== 0) amount = -Math.abs(d);
        else if (c != null && c !== 0) amount = Math.abs(c);
        else amount = 0;
      } else {
        amount = parseAmount(r[map.amount.index]);
        if (amount == null) { skipped++; return; }
        if (signMode === 'direction-column') {
          var dir = String(r[map.direction.index] || '').trim().toLowerCase();
          if (CONFIG.directionValues.out.indexOf(dir) > -1) amount = -Math.abs(amount);
          else if (CONFIG.directionValues.in.indexOf(dir) > -1) amount = Math.abs(amount);
        } else if (signMode === 'all-positive') {
          var desc0 = String(r[map.description.index] || '');
          var type0 = map.type ? String(r[map.type.index] || '') : '';
          var looksIncoming =
            CONFIG.income.patterns.some(function (re) { return re.test(desc0); }) ||
            CONFIG.income.typeCodes.indexOf(type0.toUpperCase()) > -1;
          amount = looksIncoming ? Math.abs(amount) : -Math.abs(amount);
        }
      }

      // An explicit CR / DR marker on the amount overrides any inferred sign.
      if (signMode !== 'debit-credit-columns') {
        var marker = String(r[map.amount.index] || '').trim().match(/(?:^|[\d\s)])(cr|dr)$/i);
        if (marker) amount = marker[1].toLowerCase() === 'cr' ? Math.abs(amount) : -Math.abs(amount);
      }

      if (amount == null || !isFinite(amount)) { skipped++; return; }

      var description = String(r[map.description.index] || '').trim();
      if (!description) description = '(no description)';

      var tx = {
        date: date,
        description: description,
        merchant: cleanMerchant(description),
        amount: Math.round(amount * 100) / 100,
        rawCategory: map.category ? String(r[map.category.index] || '').trim() : '',
        type: map.type ? String(r[map.type.index] || '').trim() : '',
        account: map.account ? (String(r[map.account.index] || '').trim() || account) : account,
        source: meta.file,
        sourceRow: headerIdx + 2 + rowNo
      };

      var key = dedupeKey(tx, map.account ? String(r[map.account.index] || '').trim().toLowerCase() : '');
      var occurrence = seenInFile[key] = (seenInFile[key] == null ? 0 : seenInFile[key] + 1);
      tx.dedupeKey = key + '#' + occurrence;
      tx.id = hashId(tx.dedupeKey);

      transactions.push(tx);
    });

    meta.rowsParsed = transactions.length;
    meta.rowsSkipped = skipped;
    if (skipped) meta.notes.push(skipped + ' row' + (skipped > 1 ? 's' : '') + ' skipped (unreadable date or amount).');

    return { transactions: transactions, meta: meta, errors: errors };
  }

  function describeMap(map, headers) {
    var out = {};
    ['date', 'description', 'amount', 'debit', 'credit', 'category', 'type', 'balance', 'account']
      .forEach(function (f) { if (map[f]) out[f] = map[f].header; });
    if (map.direction) out.direction = map.direction.header;
    return out;
  }

  /* A human label for where a row came from: the account column if the file has
     one, else a name derived from the filename and the column shape. */
  function accountLabel(fileName, map, dataRows) {
    var base = String(fileName || '').replace(/\.csv$/i, '').replace(/[_-]+/g, ' ').trim()
      .replace(/\b([a-z])/g, function (m) { return m.toUpperCase(); });
    if (map.balance) {
      return base ? base : 'Checking';
    }
    return base ? base : 'Card';
  }

  /* -------------------------------------------------------------- de-duping */

  /**
   * Merge new transactions into an existing ledger, dropping any whose
   * normalised description + amount + date (+ occurrence) is already present.
   */
  function merge(existing, incoming) {
    var seen = {};
    existing.forEach(function (t) { seen[t.dedupeKey] = true; });

    var added = [], duplicates = 0;
    incoming.forEach(function (t) {
      if (seen[t.dedupeKey]) { duplicates++; return; }
      seen[t.dedupeKey] = true;
      added.push(t);
    });

    return { transactions: existing.concat(added), added: added.length, duplicates: duplicates };
  }

  global.FD = global.FD || {};
  global.FD.parse = {
    parseFile: parseFile,
    merge: merge,
    // exported for tests / reuse
    parseAmount: parseAmount,
    parseDate: parseDate,
    detectHeaderRow: detectHeaderRow,
    normalizeDescription: normalizeDescription,
    cleanMerchant: cleanMerchant,
    hashId: hashId
  };
})(window);
