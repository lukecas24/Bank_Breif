// Pure constants for the money rules. No DB, env or network.

export const CATEGORY_ORDER = ['food', 'shopping', 'groceries', 'transport', 'entertainment', 'subscriptions', 'travel', 'other', 'fees'];

// Retired keys, remapped wherever they appear.
export const LEGACY_CATEGORY_MAP = { 'food & drink': 'food', personal: 'other' };

// Copies of patterns in js/config.js (a classic browser script, so it can't be imported).
// Rule 3 (card payment -> transfer): config.transfer.cardPaymentPatterns minus the bare
// /\bautopay\b/ (utility autopay is spending), plus the card-specific entries of
// config.transfer.patterns. A test asserts this derived set.
export const CARD_PAYMENT_PATTERNS = [
  /payment\s+thank\s*-?\s*you/i,
  /payment\s+to\s+chase\s+card/i,
  /\bcredit\s+cr?d\s+(epay|autopay|payment)/i,
  /\bcredit\s+card\s+(payment|epay|autopay)/i,
  /\bcard\s+payment\b/i,
  /\bepay\b/i,
  /\bthank\s+you\s*[-–]\s*(web|mobile|phone|auto)/i,
  /\bchase\s+credit\s+c?rd\b.*\b(epay|autopay|payment)\b/i,
  /\b(card|loan|mortgage|visa|mastercard|amex)\b.*\bauto\s*pay\b/i,
  /\bauto\s*pay\b.*\b(card|loan|mortgage|visa|mastercard|amex)\b/i,
  /\bcredit\s+card\s+payment\b/i,
  /\bpayment\s*-?\s*(received|posted)\b/i,
];

// Generic transfer wording from config.transfer.patterns. Rule 4 pairing signals only;
// unpaired, these fall through to the later rules.
export const TRANSFER_SIGNAL_PATTERNS = [
  /\btransfer\s+(from|to)\b/i,
  /\bonline\s+transfer\b/i,
  /\btransfer\s+to\s+savings?\b/i,
  /\bfrom\s+savings?\b/i,
  /\binternal\s+transfer\b/i,
  /\bzelle\b.*\b(to|from)\s+(self|myself)\b/i,
  /\bwire\s+transfer\b/i,
  /\bmobile\s+deposit\s+transfer\b/i,
];

export const VENMO = /\bvenmo\b/i;
export const VENMO_CASHOUT = /cash\s*-?out|transfer\s+to\s+bank|standard\s+transfer|instant\s+transfer/i;
export const VENMO_FROM_BANK = /transfer\s+from\s+bank|add(ed)?\s+(money|funds)|top\s*-?\s*up/i;

// Plaid PFC (detailed or primary) -> canonical category. Detailed wins.
// Plaid's taxonomy (pfc-taxonomy-all.csv) has no dedicated "subscription" code. The two
// streaming-service detailed codes are the closest: both describe streaming services
// (they also cover theatres/venues, which the user can recategorise).
export const PFC_CATEGORY_MAP = {
  FOOD_AND_DRINK_GROCERIES: 'groceries',
  ENTERTAINMENT_MUSIC_AND_AUDIO: 'subscriptions',
  ENTERTAINMENT_TV_AND_MOVIES: 'subscriptions',
  FOOD_AND_DRINK: 'food',
  GENERAL_MERCHANDISE: 'shopping',
  TRANSPORTATION: 'transport',
  ENTERTAINMENT: 'entertainment',
  TRAVEL: 'travel',
  BANK_FEES: 'fees',
};

// A positive amount with one of these primaries is a refund of spending, never income.
export const SPENDING_PFC_PRIMARIES = [
  'FOOD_AND_DRINK',
  'GENERAL_MERCHANDISE',
  'TRANSPORTATION',
  'ENTERTAINMENT',
  'TRAVEL',
  'PERSONAL_CARE',
  'RENT_AND_UTILITIES',
];

export const PFC_CARD_PAYMENT = 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT';
export const TRANSFER_WINDOW_DAYS = 3;
export const VENMO_TOLERANCE = 0.02;
export const OTHER_INCOME = 'Other income';

// Canonical category key for any user/hint/legacy string; null when empty.
export function normalizeCategory(value) {
  if (value == null) return null;
  const key = String(value).trim().toLowerCase();
  if (!key) return null;
  if (CATEGORY_ORDER.includes(key)) return key;
  return LEGACY_CATEGORY_MAP[key] || 'other';
}

// Mapped category for a PFC pair, or null when it falls to the default.
export function pfcCategory(pfcPrimary, pfcDetailed) {
  return PFC_CATEGORY_MAP[pfcDetailed] || PFC_CATEGORY_MAP[pfcPrimary] || null;
}

// Lowercase, punctuation to single spaces; used to compare payer names.
export function normalizePayer(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
