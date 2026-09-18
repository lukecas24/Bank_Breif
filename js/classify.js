/* ===========================================================================
   classify.js — deterministic, rule-based classification.
   Every transaction gets exactly one `kind`:
     'transfer'  money between your own accounts, including card payments
     'income'    money in
     'spending'  everything else
   Spending also gets a `category` from the canonical set in config.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = global.FD.CONFIG;

  function matchesAny(patterns, text) {
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].test(text)) return true;
    }
    return false;
  }

  function isTransfer(tx) {
    var type = String(tx.type || '').trim().toUpperCase();
    if (type && CONFIG.transfer.typeCodes.some(function (c) { return c.toUpperCase() === type; })) return true;
    return matchesAny(CONFIG.transfer.patterns, tx.description || '');
  }

  function isCardPayment(tx) {
    var type = String(tx.type || '').trim().toUpperCase();
    if (type === 'LOAN_PMT' || type === 'CREDIT_CARD_PMT') return true;
    return matchesAny(CONFIG.transfer.cardPaymentPatterns, tx.description || '');
  }

  /* Map the card's own Category column onto the canonical set. */
  function fromCardCategory(raw) {
    if (!raw) return null;
    var key = String(raw).trim().toLowerCase();
    if (CONFIG.cardCategoryMap[key]) return CONFIG.cardCategoryMap[key];
    // A card category we do not know about but that already matches one of ours.
    if (CONFIG.categories.order.indexOf(key) > -1) return key;
    return null;
  }

  /* Keyword merchant map. Matched against a whitespace-normalised, lowercased
     description so that "AMZN MKTP US*2X4" hits "amzn". */
  function fromKeywords(tx) {
    var hay = ' ' + String(tx.description || '')
      .toLowerCase()
      .replace(/[^a-z0-9&*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() + ' ';

    var cats = Object.keys(CONFIG.merchantMap);
    for (var i = 0; i < cats.length; i++) {
      var words = CONFIG.merchantMap[cats[i]];
      for (var j = 0; j < words.length; j++) {
        var w = String(words[j]).toLowerCase().replace(/[^a-z0-9&*]+/g, ' ').trim();
        if (!w) continue;
        if (hay.indexOf(' ' + w) > -1 || hay.indexOf(w + ' ') > -1) return cats[i];
      }
    }
    return null;
  }

  /**
   * classify(tx) → the same object with kind / category / isCardPayment set.
   * Pure: given the same row and the same config it always returns the same
   * answer.
   */
  function classify(tx) {
    var t = tx;

    if (isTransfer(t)) {
      t.kind = 'transfer';
      t.category = null;
      t.isCardPayment = isCardPayment(t);
      return t;
    }

    if (t.amount > 0) {
      t.kind = 'income';
      t.category = null;
      t.isCardPayment = false;
      return t;
    }

    t.kind = 'spending';
    t.isCardPayment = false;
    t.category = fromCardCategory(t.rawCategory) ||
                 fromKeywords(t) ||
                 CONFIG.categories.fallback;
    return t;
  }

  function classifyAll(list) {
    return list.map(classify);
  }

  global.FD = global.FD || {};
  global.FD.classify = {
    classify: classify,
    classifyAll: classifyAll,
    isTransfer: isTransfer,
    isCardPayment: isCardPayment
  };
})(window);
