/* Headless check of the parsing + classification pipeline.
   Run with:  node test/run.js                                              */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var root = path.join(__dirname, '..');
var sandbox = { window: {}, console: console, document: undefined, fetch: undefined };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);

['js/config.js', 'js/csv.js', 'js/parse.js', 'js/classify.js'].forEach(function (f) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
});

var FD = sandbox.window.FD;

var failures = 0, checks = 0;
function eq(actual, expected, label) {
  checks++;
  var ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failures++; console.log('  FAIL  ' + label + '\n        expected ' + JSON.stringify(expected) + '\n        got      ' + JSON.stringify(actual)); }
  else console.log('  ok    ' + label + '  → ' + JSON.stringify(actual));
}
function near(actual, expected, label, tol) {
  checks++;
  var ok = Math.abs(actual - expected) <= (tol == null ? 0.005 : tol);
  if (!ok) { failures++; console.log('  FAIL  ' + label + '\n        expected ' + expected + '\n        got      ' + actual); }
  else console.log('  ok    ' + label + '  → ' + actual);
}
function section(t) { console.log('\n' + t); }

function load(name) {
  var text = fs.readFileSync(path.join(root, 'sample', name), 'utf8');
  var res = FD.parse.parseFile(text, name);
  res.transactions = FD.classify.classifyAll(res.transactions);
  return res;
}

/* ------------------------------------------------ 1. Chase checking export */
section('Chase checking — Details, Posting Date, Description, Amount, Type, Balance, Check or Slip #');
var chk = load('chase-checking.csv');
eq(chk.errors, [], 'no parse errors');
eq(chk.meta.columns.date, 'Posting Date', 'date column');
eq(chk.meta.columns.description, 'Description', 'description column');
eq(chk.meta.columns.amount, 'Amount', 'amount column');
eq(chk.meta.columns.direction, 'Details', 'Details recognised as a direction column, not a description');
eq(chk.meta.columns.balance, 'Balance', 'balance column kept out of the amount slot');
eq(chk.meta.rowsParsed, 19, 'rows parsed');

var payroll = chk.transactions.filter(function (t) { return /PAYROLL/.test(t.description); });
eq(payroll.length, 2, 'two payroll rows');
eq(payroll[0].kind, 'income', 'payroll classified as income');
near(payroll[0].amount, 4182.55, 'payroll amount is positive');

var xfers = chk.transactions.filter(function (t) { return t.kind === 'transfer'; });
eq(xfers.length, 4, 'transfers: 2 card payments + savings transfer + CRD EPAY');
eq(xfers.filter(function (t) { return t.isCardPayment; }).length, 3, 'card payments flagged');

var rent = chk.transactions.filter(function (t) { return /PROPERTY MGMT/.test(t.description); })[0];
eq(rent.kind, 'spending', 'rent is spending');
near(rent.amount, -2850, 'rent is an outflow');

var pge = chk.transactions.filter(function (t) { return /PG&E/.test(t.description); })[0];
eq(pge.category, 'subscriptions', 'PG&E → subscriptions (keyword map, no category column)');
eq(chk.transactions.filter(function (t) { return /WHOLE FOODS/.test(t.description); })[0].category, 'groceries', 'Whole Foods → groceries');
eq(chk.transactions.filter(function (t) { return /UBER/.test(t.description); })[0].category, 'transport', 'Uber trip → transport');
eq(chk.transactions.filter(function (t) { return /EQUINOX/.test(t.description); })[0].category, 'personal', 'Equinox → personal');

/* -------------------------------------------- 2. Chase credit card export */
section('Chase credit card — Transaction Date, Post Date, Description, Category, Type, Amount, Memo');
var card = load('chase-credit-card.csv');
eq(card.errors, [], 'no parse errors');
eq(card.meta.columns.date, 'Transaction Date', 'transaction date beats post date');
eq(card.meta.columns.category, 'Category', 'category column found');
eq(card.meta.columns.type, 'Type', 'type column found');
eq(card.meta.signConvention, 'a single signed amount column (negative = money out)', 'sign convention');
eq(card.meta.rowsParsed, 26, 'rows parsed');

var pay = card.transactions.filter(function (t) { return /Payment Thank You/.test(t.description); });
eq(pay.length, 2, 'two "Payment Thank You" rows');
eq(pay[0].kind, 'transfer', 'Payment Thank You is a transfer, not income');
eq(pay[0].isCardPayment, true, 'Payment Thank You flagged as a card payment');

eq(card.transactions.filter(function (t) { return /NETFLIX/.test(t.description); })[0].category, 'subscriptions', 'Netflix (card category "Bills & Utilities") → subscriptions');
eq(card.transactions.filter(function (t) { return /CHEVRON/.test(t.description); })[0].category, 'transport', 'Chevron (card category "Gas") → transport');
eq(card.transactions.filter(function (t) { return /DELTA AIR/.test(t.description); })[0].category, 'transport', 'Delta (card category "Travel") → transport');
eq(card.transactions.filter(function (t) { return /WALGREENS/.test(t.description); })[0].category, 'personal', 'Walgreens (card category "Health & Wellness") → personal');
eq(card.transactions.filter(function (t) { return /HOME DEPOT/.test(t.description); })[0].category, 'shopping', 'Home Depot (card category "Home") → shopping');

eq(card.transactions.filter(function (t) { return /AMZN Mktp/.test(t.description); })[0].merchant, 'Amazon', 'AMZN Mktp US*2K84L9DM3 → "Amazon"');
eq(card.transactions.filter(function (t) { return /BLUE BOTTLE/.test(t.description); })[0].merchant, 'Blue Bottle Coffee', 'SQ *BLUE BOTTLE COFFEE → "Blue Bottle Coffee"');
eq(card.transactions.filter(function (t) { return /UBER   \*EATS/.test(t.description); })[0].merchant, 'Uber Eats', 'UBER   *EATS → "Uber Eats"');

section('Merchant names');
var names = {};
chk.transactions.concat(card.transactions).forEach(function (t) { names[t.description] = t.merchant; });
eq(names['WHOLE FOODS MKT #10238 SAN FRANCISCO CA 94110'], 'Whole Foods', 'store number + city + state stripped');
eq(names['SHELL OIL 57445301 SAN BRUNO CA'], 'Shell Oil', 'cut at the store number');
eq(names['PG&E WEB ONLINE PMT PPD ID: 1234567890'], 'PG&E', 'PPD ID and payment-rail words stripped, acronym preserved');
eq(names['ORION LABS INC PAYROLL PPD ID: 9384756102'], 'Orion Labs Inc Payroll', 'payroll descriptor');
eq(names['BAY AREA PROPERTY MGMT RENT PPD ID: 4455667788'], 'Bay Area Property Mgmt Rent', 'rent descriptor');
eq(names['TST* NOPA RESTAURANT'], 'Nopa Restaurant', 'Toast prefix stripped');
eq(names['CHEVRON 0097841'], 'Chevron', 'trailing pump number stripped');
eq(names['STARBUCKS STORE 08812'], 'Starbucks', 'alias wins over the store descriptor');

/* ------------------------------------------------------------ 3. de-dupe */
section('Merging overlapping exports');
var merged1 = FD.parse.merge([], chk.transactions);
eq(merged1.added, 19, 'first import adds every row');
var merged2 = FD.parse.merge(merged1.transactions, card.transactions);
eq(merged2.added, 26, 'the card export adds its own rows');
var merged3 = FD.parse.merge(merged2.transactions, load('chase-checking.csv').transactions);
eq(merged3.added, 0, 're-uploading the same checking export adds nothing');
eq(merged3.duplicates, 19, 'all 19 rows recognised as duplicates');
eq(merged3.transactions.length, 45, 'ledger still holds 45 transactions');

var ids = {};
merged3.transactions.forEach(function (t) { ids[t.id] = (ids[t.id] || 0) + 1; });
eq(Object.keys(ids).length, 45, 'every transaction id is unique');

/* Two genuinely identical purchases on one day must both survive. */
var twice = FD.parse.parseFile(
  'Date,Description,Amount\n09/09/2026,SQ *PHILZ COFFEE,-5.25\n09/09/2026,SQ *PHILZ COFFEE,-5.25\n', 'twice.csv');
eq(twice.transactions.length, 2, 'two identical same-day rows are kept');
eq(twice.transactions[0].id !== twice.transactions[1].id, true, '…with distinct ids');
eq(FD.parse.merge(twice.transactions, twice.transactions).added, 0, '…and still de-dupe on re-upload');

/* ------------------------------------------------ 4. month totals (Sept) */
section('September 2026 totals');
var sept = merged3.transactions.filter(function (t) { return t.date.slice(0, 7) === '2026-09'; });
var income = 0, spending = 0, transfers = 0;
sept.forEach(function (t) {
  if (t.kind === 'income') income += t.amount;
  else if (t.kind === 'spending') spending += Math.abs(t.amount);
  else transfers += Math.abs(t.amount);
});
near(income, 4362.55, 'income  (payroll 4182.55 + Zelle 180.00)');
near(spending, 3854.17, 'spending (transfers and card payments excluded)');
near(transfers, 3074.02, 'transfers (937.01 out + 937.01 card credit + 1200.00 to savings)');
near(income - spending, 508.38, 'net');

/* ------------------------------------- 5. other shapes the parser must eat */
section('Other export shapes');

var withPreamble = FD.parse.parseFile(
  'Account: Everyday Checking 8812\nExported 2026-09-18\n\n' +
  'Date,Narrative,Debit,Credit,Balance\n' +
  '18/09/2026,COLES SUPERMARKET 4412,84.20,,1200.00\n' +
  '17/09/2026,SALARY ACME PTY LTD,,3200.00,1284.20\n', 'au-bank.csv');
eq(withPreamble.errors, [], 'preamble + debit/credit columns parse cleanly');
eq(withPreamble.meta.headerRow, 4, 'header row located below the preamble');
eq(withPreamble.meta.signConvention, 'separate debit / credit columns', 'debit/credit pair detected');
eq(withPreamble.meta.dateFormat, 'day-first (DD/MM/YYYY)', 'day-first dates inferred from 18/09');
eq(withPreamble.transactions.map(function (t) { return t.date; }), ['2026-09-18', '2026-09-17'], 'dates');
near(withPreamble.transactions[0].amount, -84.20, 'debit becomes negative');
near(withPreamble.transactions[1].amount, 3200.00, 'credit becomes positive');

var euro = FD.parse.parseFile(
  'Buchungstag;Beschreibung;Betrag\n03.09.2026;REWE MARKT GMBH;-42,15\n02.09.2026;GEHALT;2.450,00\n', 'euro.csv');
eq(euro.errors, [], 'semicolon + comma-decimal file parses');
near(euro.transactions[0].amount, -42.15, 'European decimal comma');
near(euro.transactions[1].amount, 2450.00, 'European thousands separator');

var parens = FD.parse.parseFile(
  'Posted,Merchant,Amount\n2026-09-04,"CORNER STORE, THE",(18.75)\n2026-09-03,REFUND,12.00\n', 'parens.csv');
near(parens.transactions[0].amount, -18.75, 'parentheses mean negative');
eq(parens.transactions[0].description, 'CORNER STORE, THE', 'quoted comma preserved');

var currency = FD.parse.parseFile(
  'Date,Description,Amount\n09/07/2026,CAFE ZOE,"$1,234.56"\n', 'currency.csv');
near(currency.transactions[0].amount, -1234.56, 'currency symbol + thousands separator, unsigned file → outflow');

/* ------------------------------------------------------------------ done */
console.log('\n' + (failures ? failures + ' of ' + checks + ' checks FAILED' : 'all ' + checks + ' checks passed'));
process.exit(failures ? 1 : 0);
