# Ledger — a personal finance dashboard

Upload bank CSV exports, merge them into one ledger, see where the month went.
Pure client-side: plain HTML, CSS and JavaScript with no build step, no
dependencies, no CDN, and **no AI or LLM calls anywhere**. Every parsing and
categorisation decision is a rule you can read and edit in
[`js/config.js`](js/config.js).

## Run it

Open `index.html`. That's it — no install, no server, no account.

The scripts are classic `<script>` tags rather than ES modules precisely so
that `file://` works. If you prefer a server:

```sh
npx http-server -p 8099 .      # then open http://localhost:8099
```

Two real-shaped exports are in [`sample/`](sample) if you want to try it before
pointing it at your own data.

## What it does

**CSV parsing** handles arbitrary exports, not one fixed schema:

- Finds the header row even when the file opens with a preamble.
- Maps columns by fuzzy-matching names to date / description / amount /
  category / type, then sanity-checks the mapping against the data — which is
  how Chase checking's `Details` column (`DEBIT` / `CREDIT`) is recognised as a
  direction flag rather than a description.
- Handles both sign conventions: a single signed amount column, a separate
  debit/credit pair, a direction column, or an unsigned column whose direction
  is inferred from the wording.
- Sniffs the delimiter (`,` `;` tab `|`), reads quoted fields with embedded
  commas and newlines, and parses `$1,234.56`, `1.234,56`, `(18.75)` and
  `84.20 DR`.
- Infers date format from the whole column: any day > 12 means day-first,
  otherwise month-first.

Both Chase shapes work out of the box:

| Export | Columns |
|---|---|
| Chase checking | `Details, Posting Date, Description, Amount, Type, Balance, Check or Slip #` |
| Chase credit card | `Transaction Date, Post Date, Description, Category, Type, Amount, Memo` |

**De-duplication** is on normalised description + amount + date. Exports
overlap heavily, so uploading the same range twice adds nothing. Two genuinely
identical purchases on one day both survive — the key carries an occurrence
index, so it stays stable across re-imports without collapsing real repeats.

**Classification** is rule-based and ordered:

1. **Transfer** — card payments and self-transfers, matched on type codes
   (`LOAN_PMT`, `ACCT_XFER`) and description patterns (`Payment Thank You`,
   `Payment to Chase card`, `Transfer from/to`). These are neither income nor
   spending.
2. **Income** — anything left with a positive amount.
3. **Spending** — everything else. Uses the card's own `Category` column when
   present, otherwise a keyword merchant map: groceries, food & drink,
   transport, subscriptions, personal, shopping, other.

## Pages

**Dashboard** — month selector (defaults to the current month), the three
numbers (income, spending, net), a donut of spending by category and the top
merchants for the month. Everything recalculates the moment a transaction is
excluded.

**Ledger** — every transaction, newest first: date, merchant, amount, category,
account. The `✕` on each row excludes it; the row stays where it is, greys out
and strikes through, and the button becomes `↺` to put it back. Card payments
appear inline as distinct markers — `Paid card — $937.01` — so you can see when
you paid between real purchases, without them counting as spending.
**Reset all changes** restores everything to the original import; exclusions are
stored per transaction id and survive a reload.

## Editing the rules

Everything behavioural lives in one object in [`js/config.js`](js/config.js):

- `columns` — header synonyms and their weights (this is how
  `Transaction Date` beats `Post Date`)
- `transfer.typeCodes` / `transfer.patterns` — what counts as moving your own
  money; `cardPaymentPatterns` is the subset drawn as a ledger marker
- `income.patterns` — payroll and deposit wording
- `categories.order` / `labels` — the canonical spending categories
- `cardCategoryMap` — the card's own categories mapped onto yours
- `merchantMap` — the keyword fallback, scanned in key order, first match wins
- `merchantAliases` / `merchantNoise` — how `AMZN Mktp US*2K84L9DM3` becomes
  `Amazon`
- `colors` — the chart palette

The first edit most people want: rent and mortgage land in `other`, because the
canonical category list has no housing bucket. Add one to `categories.order`,
`categories.labels`, `colors.categories` and `merchantMap` and it flows through
the whole app.

## Storage

All reads and writes go through **[`js/store.js`](js/store.js)** and nowhere
else. The interface is small and fully async, so a network backend drops in
without touching the UI:

```js
Store.init()                    // pick a backend, report status
Store.getTransactions()
Store.saveTransactions(list)
Store.getExclusions()
Store.saveExclusions(ids)
Store.reset()                   // clear exclusions, keep the ledger
Store.clearAll()                // wipe everything
```

Two adapters implement it: `LocalAdapter` (browser storage, the default) and
`SupabaseAdapter` (PostgREST over `fetch` — no SDK, no bundler).

### Turning on Supabase

Credentials live in [`js/supabase.config.js`](js/supabase.config.js) and
nowhere else. The publishable (anon) key is designed to be visible in client
code; what protects the data is Row Level Security, not the key. Never put a
`service_role` key in that file.

1. Run [`schema.sql`](schema.sql) in the Supabase SQL editor. It creates
   `fd_transactions` and `fd_exclusions`, both scoped to `auth.uid()` with RLS
   enabled.
2. Click the storage pill in the top right of the app and sign in (or create an
   account). The pill turns green and the ledger moves to Supabase.

`mode: 'auto'` in the config means the app uses Supabase when it is reachable
*and* you are signed in, and falls back to browser storage otherwise — so it
never breaks if the table isn't there yet. Set `mode: 'local'` to ignore
Supabase entirely, or `'supabase'` to surface an error instead of falling back.

## Setup and release (Plaid)

The Plaid dashboard runs on Vercel (`api/*.js` functions, Supabase server-side
only). Before the first Production deploy:

- **Redirect URI.** `vercel.json` sets `cleanUrls: true`, so the OAuth return
  page is served at `/oauth-return`, **not** `/oauth-return.html`. Set
  `PLAID_REDIRECT_URI=https://<prod-domain>/oauth-return` exactly (no `.html`,
  no trailing slash) and register the same string under *Allowed redirect URIs*
  in the Plaid dashboard. `api/link-token` logs
  `redirect_uri_path_mismatch` once if the path is anything else.
- **OAuth banks only work on that domain.** Preview deployments get their own
  hostnames, which are not registered, so OAuth institutions (e.g. Chase) fail
  there. Test OAuth on the Production domain only.
- **Rotate the Plaid secret before Production.** The secret used during
  development and Sandbox testing must not carry over: rotate it in the Plaid
  dashboard and update `PLAID_SECRET` in Vercel.
- **Trial plan: 10 Items.** Plaid's Trial plan caps the account at 10 linked
  Items (bank connections).
- **Unlink does not free a Trial slot.** `/item/remove` deletes the connection,
  but on the Trial plan the slot stays used. Link only what you need.
- **Function duration.** `vercel.json` pins `maxDuration: 60` for
  `api/**/*.js` (cron included). The sync lock TTL (120 s, `lib/sources/run.js`)
  must stay >= that value.
- **Sync status.** A sync that fails for an item marks it `error` (with Plaid's
  error code) and Settings shows "Sync error"; `last_sync_at` only advances when
  at least one item synced. The daily cron returns 500 when every item failed.

## Deploying

The app is static — any static host works. For Vercel:

Import this repo, leave the framework preset as *Other*, and deploy. There is
no build command, no install step and no environment variables — `index.html`
is at the root and Vercel serves the files as they are.

`vercel.json` sets `cleanUrls` and the response headers: `nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a `Permissions-Policy`
that turns off geolocation/camera/microphone, and a Content Security Policy
that allows scripts and styles from the app itself plus `connect-src` to the
Supabase project only. If you point the app at a different Supabase project,
update that origin in both `js/supabase.config.js` and the CSP.

## Tests

```sh
npm test
```

69 checks over the real parsing pipeline: both Chase shapes, column mapping,
sign conventions, date-format inference, merchant cleanup, de-duplication
across overlapping imports, month totals, and four other export shapes
(preamble + debit/credit pair, semicolon + comma-decimal, parenthesised
negatives, currency symbols).

## Design notes

Matte black: `#1a1917` ground, `#262624` cards, `#faf9f5` text, muted borders,
tight sans, tabular figures. The chart palette is the only saturated colour on
the page, and it was checked rather than eyeballed — all seven category hues
sit inside the dark lightness band, clear the chroma floor, hold ≥ 3:1 contrast
against the card surface, and keep adjacent-pair separation above the
colour-blindness threshold (worst adjacent pair ΔE 9.6 protan, 18.9
normal-vision). Category colours are bound to the category, not to rank, so
filtering never repaints the survivors.

## Files

```
index.html                 markup only
css/styles.css             all styling
js/config.js               ← the rules: columns, transfers, categories, colours
js/supabase.config.js      ← credentials, the only place they appear
js/csv.js                  RFC 4180 tokeniser + delimiter sniffing
js/parse.js                header detection, column mapping, normalisation, de-dupe
js/classify.js             transfer / income / spending rules
js/store.js                ← the storage seam: local + Supabase adapters
js/charts.js               hand-rolled SVG donut and bars
js/app.js                  UI and state
schema.sql                 Supabase tables, indexes and RLS policies
sample/                    two realistic Chase exports
test/run.js                headless pipeline tests
```
