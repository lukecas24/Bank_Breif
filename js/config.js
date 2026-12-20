/* ===========================================================================
   config.js — the single editable rules object.
   Everything about how a row is understood lives here: how columns are
   recognised, what counts as a transfer, what counts as income, and how a
   merchant string becomes a category. No AI, no network, no heuristics that
   are not written down below.
   =========================================================================== */
(function (global) {
  'use strict';

  var CONFIG = {

    /* ---------------------------------------------------------------------
       1. COLUMN RECOGNITION
       Each field lists candidate header names. Matching is fuzzy: the header
       is normalised (lowercased, punctuation stripped) and scored against
       these. `weight` breaks ties when several columns match the same field
       (e.g. a card export with both "Transaction Date" and "Post Date").
       --------------------------------------------------------------------- */
    columns: {
      date: [
        { name: 'transaction date', weight: 100 },
        { name: 'trans date', weight: 98 },
        { name: 'purchase date', weight: 96 },
        { name: 'date', weight: 90 },
        { name: 'posting date', weight: 80 },
        { name: 'post date', weight: 78 },
        { name: 'posted date', weight: 78 },
        { name: 'date posted', weight: 78 },
        { name: 'effective date', weight: 70 },
        { name: 'value date', weight: 68 },
        { name: 'booking date', weight: 66 }
      ],
      description: [
        { name: 'description', weight: 100 },
        { name: 'transaction description', weight: 100 },
        { name: 'merchant', weight: 98 },
        { name: 'merchant name', weight: 98 },
        { name: 'payee', weight: 95 },
        { name: 'name', weight: 80 },
        { name: 'narrative', weight: 80 },
        { name: 'particulars', weight: 75 },
        { name: 'reference', weight: 55 },
        { name: 'memo', weight: 50 },
        { name: 'details', weight: 40 }   // Chase checking uses "Details" for DEBIT/CREDIT
      ],
      amount: [
        { name: 'amount', weight: 100 },
        { name: 'transaction amount', weight: 100 },
        { name: 'amt', weight: 90 },
        { name: 'value', weight: 70 }
      ],
      debit: [
        { name: 'debit', weight: 100 },
        { name: 'debit amount', weight: 100 },
        { name: 'withdrawal', weight: 95 },
        { name: 'withdrawals', weight: 95 },
        { name: 'money out', weight: 90 },
        { name: 'paid out', weight: 90 },
        { name: 'charge', weight: 80 },
        { name: 'charges', weight: 80 }
      ],
      credit: [
        { name: 'credit', weight: 100 },
        { name: 'credit amount', weight: 100 },
        { name: 'deposit', weight: 95 },
        { name: 'deposits', weight: 95 },
        { name: 'money in', weight: 90 },
        { name: 'paid in', weight: 90 }
      ],
      category: [
        { name: 'category', weight: 100 },
        { name: 'transaction category', weight: 100 },
        { name: 'classification', weight: 80 }
      ],
      type: [
        { name: 'type', weight: 100 },
        { name: 'transaction type', weight: 100 },
        { name: 'trans type', weight: 95 }
      ],
      balance: [
        { name: 'balance', weight: 100 },
        { name: 'running balance', weight: 100 },
        { name: 'ledger balance', weight: 90 }
      ],
      account: [
        { name: 'account', weight: 100 },
        { name: 'account name', weight: 100 },
        { name: 'account number', weight: 85 },
        { name: 'card', weight: 80 },
        { name: 'card no', weight: 80 }
      ]
    },

    /* Values that mark a column as a direction flag rather than a description.
       Chase checking's "Details" column is DEBIT / CREDIT / DSLIP / CHECK. */
    directionValues: {
      out: ['debit', 'dr', 'withdrawal', 'w', 'd'],
      in: ['credit', 'cr', 'deposit', 'dslip', 'c']
    },

    /* ---------------------------------------------------------------------
       2. TRANSFERS — money moving between your own accounts, including card
       payments. These are never income and never spending.
       --------------------------------------------------------------------- */
    transfer: {
      /* Bank `Type` column codes that always mean a transfer. */
      typeCodes: ['LOAN_PMT', 'ACCT_XFER', 'ACCT_TRAN', 'CREDIT_CARD_PMT', 'TRANSFER', 'Payment'],
      /* Description patterns. Case-insensitive, matched against the raw
         description. Add your own bank's wording here. */
      patterns: [
        /payment\s+thank\s*-?\s*you/i,
        /\bthank\s+you\s*[-–]\s*(web|mobile|phone|auto)/i,
        /payment\s+to\s+chase\s+card/i,
        /\bchase\s+credit\s+c?rd\b.*\b(epay|autopay|payment)\b/i,
        /\bepay\b/i,
        /\b(card|loan|mortgage|visa|mastercard|amex)\b.*\bauto\s*pay\b/i,
        /\bauto\s*pay\b.*\b(card|loan|mortgage|visa|mastercard|amex)\b/i,
        /\bcard\s+payment\b/i,
        /\bcredit\s+card\s+payment\b/i,
        /\bpayment\s*-?\s*(received|posted)\b/i,
        /\btransfer\s+(from|to)\b/i,
        /\bonline\s+transfer\b/i,
        /\btransfer\s+to\s+savings?\b/i,
        /\bfrom\s+savings?\b/i,
        /\binternal\s+transfer\b/i,
        /\bzelle\b.*\b(to|from)\s+(self|myself)\b/i,
        /\bwire\s+transfer\b/i,
        /\bmobile\s+deposit\s+transfer\b/i
      ],
      /* A transfer that reduces a checking balance and pays a card is shown in
         the ledger as its own marker rather than as a row of spending. */
      cardPaymentPatterns: [
        /payment\s+thank\s*-?\s*you/i,
        /payment\s+to\s+chase\s+card/i,
        /\bcredit\s+cr?d\s+(epay|autopay|payment)/i,
        /\bcredit\s+card\s+(payment|epay|autopay)/i,
        /\bcard\s+payment\b/i,
        /\bepay\b/i,
        /\bautopay\b/i
      ]
    },

    /* ---------------------------------------------------------------------
       3. INCOME — positive amounts are income by default; these patterns are
       only used to label the *source* and to rescue income that a bank
       exported as a positive number in a debit-shaped file.
       --------------------------------------------------------------------- */
    income: {
      typeCodes: ['ACH_CREDIT', 'DEPOSIT', 'DIRECTDEP', 'DIRECT_DEPOSIT'],
      patterns: [
        /\bpayroll\b/i,
        /\bdirect\s*dep\b/i,
        /\bdir\s*dep\b/i,
        /\bsalary\b/i,
        /\bdeposit\b/i,
        /\bach\s+credit\b/i,
        /\binterest\s+(payment|paid|earned)\b/i,
        /\brefund\b/i,
        /\breimbursement\b/i,
        /\bcashback\s+bonus\b/i,
        /\bredemption\b/i
      ]
    },

    /* ---------------------------------------------------------------------
       4. SPENDING CATEGORIES
       `order` fixes the colour slots — a category always keeps its hue, even
       when it is filtered out of a month.
       --------------------------------------------------------------------- */
    categories: {
      order: ['groceries', 'food & drink', 'transport', 'subscriptions', 'personal', 'shopping', 'other'],
      labels: {
        'groceries': 'Groceries',
        'food & drink': 'Food & Drink',
        'transport': 'Transport',
        'subscriptions': 'Subscriptions',
        'personal': 'Personal',
        'shopping': 'Shopping',
        'other': 'Other'
      },
      fallback: 'other'
    },

    /* The card's own Category column, mapped onto the canonical set above.
       Keys are normalised (lowercase) card category names. */
    cardCategoryMap: {
      'groceries': 'groceries',
      'food & drink': 'food & drink',
      'food and drink': 'food & drink',
      'restaurants': 'food & drink',
      'dining': 'food & drink',
      'bars & nightlife': 'food & drink',
      'gas': 'transport',
      'gasoline': 'transport',
      'automotive': 'transport',
      'travel': 'transport',
      'transportation': 'transport',
      'parking': 'transport',
      'bills & utilities': 'subscriptions',
      'utilities': 'subscriptions',
      'entertainment': 'subscriptions',
      'personal': 'personal',
      'health & wellness': 'personal',
      'education': 'personal',
      'professional services': 'personal',
      'shopping': 'shopping',
      'home': 'shopping',
      'home improvement': 'shopping',
      'gifts & donations': 'shopping',
      'fees & adjustments': 'other',
      'miscellaneous': 'other'
    },

    /* Keyword merchant map — used when the export has no category column.
       First match wins, scanned in `categories.order`… no: scanned in the
       order keys appear here, so put the specific ones first. */
    merchantMap: {
      'groceries': [
        'whole foods', 'trader joe', 'safeway', 'kroger', 'albertsons', 'publix',
        'wegmans', 'aldi', 'sprouts', 'h-e-b', 'heb ', 'ralphs', 'vons',
        'food lion', 'giant food', 'stop & shop', 'harris teeter', 'meijer',
        'fresh market', 'grocery', 'supermarket', 'costco', 'sam s club',
        'bj s wholesale', 'instacart', 'fresh direct'
      ],
      'food & drink': [
        'starbucks', 'dunkin', 'peet', 'blue bottle', 'philz', 'coffee', 'cafe',
        'caffe', 'espresso', 'chipotle', 'sweetgreen', 'cava', 'panera',
        'mcdonald', 'burger king', 'wendy', 'taco bell', 'subway', 'chick-fil-a',
        'popeyes', 'shake shack', 'five guys', 'in-n-out', 'domino', 'pizza',
        'papa john', 'kfc', 'panda express', 'noodles', 'ramen', 'sushi',
        'restaurant', 'bistro', 'kitchen', 'grill', 'tavern', 'brewing',
        'brewery', 'bar & ', 'pub ', 'doordash', 'grubhub', 'uber eats',
        'ubereats', 'postmates', 'seamless', 'caviar', 'toast', 'tst*', 'sq *',
        'bakery', 'deli', 'juice', 'smoothie', 'boba', 'tea house'
      ],
      'transport': [
        'uber', 'lyft', 'taxi', 'curb', 'shell', 'chevron', 'exxon',
        'mobil', 'bp ', 'arco', 'valero', 'sunoco', 'citgo', 'texaco',
        'gas station', 'fuel', 'parking', 'parkmobile', 'spothero', 'garage',
        'metro', 'mta', 'bart', 'caltrain', 'amtrak', 'transit', 'clipper',
        'toll', 'fastrak', 'e-zpass', 'ezpass', 'airlines', 'airline', 'air lines',
        'united air', 'delta air', 'american air', 'southwest', 'jetblue',
        'alaska air', 'frontier air', 'spirit air', 'hertz', 'avis', 'enterprise rent',
        'zipcar', 'turo', 'revel', 'lime', 'bird ', 'citi bike', 'car wash',
        'jiffy lube', 'autozone', 'o reilly auto', 'tire', 'dmv'
      ],
      'subscriptions': [
        'netflix', 'spotify', 'hulu', 'disney', 'hbo', 'max.com', 'paramount',
        'peacock', 'apple.com/bill', 'apple services', 'itunes', 'icloud',
        'google storage', 'google one', 'youtube', 'amazon prime', 'prime video',
        'audible', 'kindle unlimited', 'patreon', 'substack', 'medium',
        'new york times', 'nytimes', 'wall street journal', 'washington post',
        'the athletic', 'adobe', 'microsoft 365', 'office 365', 'dropbox',
        'notion', 'figma', 'slack', 'zoom.us', 'github', 'openai', 'anthropic',
        'chatgpt', 'claude.ai', 'linkedin premium', 'strava', 'peloton',
        'masterclass', 'duolingo', 'crunchyroll', 'playstation', 'xbox',
        'nintendo', 'steam', 'twitch', 'comcast', 'xfinity', 'verizon', 'at&t',
        't-mobile', 'spectrum', 'internet', 'wireless', 'electric', 'pg&e',
        'con edison', 'water dept', 'utility', 'insurance', 'geico', 'progressive',
        'state farm', 'renters ins'
      ],
      'personal': [
        'gym', 'fitness', 'equinox', 'planet fit', 'lifetime', 'crossfit',
        'yoga', 'pilates', 'barry s', 'soulcycle', 'salon', 'barber',
        'haircut', 'supercuts', 'great clips', 'spa', 'nails', 'massage',
        'dermatology', 'dental', 'dentist', 'doctor', 'clinic', 'medical',
        'hospital', 'pharmacy', 'cvs', 'walgreens', 'rite aid', 'optometry',
        'vision', 'therapy', 'therapist', 'laundry', 'dry clean', 'cleaners',
        'usps', 'post office', 'shipping', 'fedex', 'ups store'
      ],
      'shopping': [
        'amazon', 'amzn', 'target', 'walmart', 'best buy', 'apple store',
        'home depot', 'lowe s', 'ikea', 'wayfair', 'etsy', 'ebay', 'nordstrom',
        'macy', 'bloomingdale', 'zara', 'h&m', 'uniqlo', 'gap ', 'old navy',
        'banana republic', 'j crew', 'madewell', 'lululemon', 'nike', 'adidas',
        'rei ', 'patagonia', 'north face', 'sephora', 'ulta', 'bath & body',
        'michaels', 'staples', 'office depot', 'petco', 'petsmart', 'chewy',
        'container store', 'crate & barrel', 'west elm', 'cb2', 'dick s sporting',
        'marshalls', 'tj maxx', 'ross stores', 'nordstrom rack', 'shein', 'temu'
      ]
    },

    /* Display-name cleanup: raw processor prefixes → the merchant you know.
       Applied after the generic cleaner. */
    merchantAliases: [
      { match: /^amzn\s*mktp/i, name: 'Amazon' },
      { match: /^amazon(\.com)?\b/i, name: 'Amazon' },
      { match: /^amzn\b/i, name: 'Amazon' },
      { match: /^sq\s*\*/i, strip: true },
      { match: /^tst\s*\*/i, strip: true },
      { match: /^py\s*\*/i, strip: true },
      { match: /^paypal\s*\*/i, strip: true },
      { match: /^sp\s+/i, strip: true },
      { match: /^dd\s*\*/i, name: 'DoorDash' },
      { match: /^doordash/i, name: 'DoorDash' },
      { match: /^uber\s*eats/i, name: 'Uber Eats' },
      { match: /^uber\s*\*?\s*eats/i, name: 'Uber Eats' },
      { match: /^uber\b(?!\s*eats)/i, name: 'Uber' },
      { match: /^lyft\b/i, name: 'Lyft' },
      { match: /^netflix/i, name: 'Netflix' },
      { match: /^spotify/i, name: 'Spotify' },
      { match: /^apple\.com\/bill/i, name: 'Apple' },
      { match: /^starbucks/i, name: 'Starbucks' },
      { match: /^whole\s*foods/i, name: 'Whole Foods' },
      { match: /^trader\s*joe/i, name: "Trader Joe's" },
      { match: /^tj\s*maxx/i, name: 'TJ Maxx' },
      { match: /^chick-?fil-?a/i, name: 'Chick-fil-A' }
    ],

    /* Noise stripped from a description before it is shown as a merchant.
       Longest alternatives first — "ppd id" must win over "id". */
    merchantNoise: [
      /\b(ppd id|web id|arc id|ccd id|trace|conf|auth|ref|inv|id)\s*:?\s*[\w-]+\b/gi,
      /\b[a-z]{2}\s*\d{5}(-\d{4})?\b/gi,         // state + zip
      /\bx{2,}\d+\b/gi,                            // masked card numbers
      /\b\d{2}\/\d{2}(\/\d{2,4})?\b/g,             // embedded dates
      /\b(debit card|card purchase|purchase|recurring|withdrawal|pos)\b/gi,
      /\*+/g
    ],

    /* Bank descriptors run "MERCHANT <store no> <CITY> <ST>". Once a run of
       four or more digits appears, everything from there on is location and
       reference noise, so the name is cut at that point. */
    merchantCutAt: /\s+#?\s*\d{4,}\b[\s\S]*$/,

    /* Payment-rail words that trail a merchant name and carry no meaning. */
    merchantTrailingWords: /(\s+\b(web|online|pmt|payment|des|ppd|ach|dda|ckcd|pur|inc|llc|ca|us|usa)\b)+\s*$/i,

    /* Acronyms that must survive title-casing. */
    merchantAcronyms: [
      'PG&E', 'AT&T', 'H&M', 'CVS', 'UPS', 'USPS', 'DMV', 'MTA', 'BART', 'KFC',
      'IKEA', 'REI', 'ATM', 'USA', 'NYC', 'TJ', 'BP', 'SFMTA'
    ],

    /* Suffixes worth keeping off the end of a merchant name. */
    merchantTrailingJunk: /[\s,.#*\-]+$/,

    /* ---------------------------------------------------------------------
       5. CHART COLOURS — validated for the dark surface (#262624) against the
       lightness band, chroma floor, CVD separation and WCAG contrast.
       Slot order is fixed; a category keeps its colour when others drop out.
       --------------------------------------------------------------------- */
    colors: {
      categories: {
        'groceries': '#2f86ee',
        'food & drink': '#e4622a',
        'transport': '#0aa377',
        'subscriptions': '#c08400',
        'personal': '#e8458c',
        'shopping': '#8c78ef',
        'other': '#ea4f4e'
      },
      income: '#0aa377',
      spending: '#e4622a',
      net: '#2f86ee',
      bar: '#2f86ee'
    },

    /* Rows whose absolute amount is below this are still imported but are
       easy to spot in the ledger. Set to 0 to disable. */
    smallAmountThreshold: 0
  };

  global.FD = global.FD || {};
  global.FD.CONFIG = CONFIG;
})(window);
