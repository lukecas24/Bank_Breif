# Bank Brief: live Plaid connection and 4-section dashboard (design)

Date: 2026-12-19
Status: draft for approval

## 1. Intent

Bank Brief is Luke's personal finance app, deployed at
`bank-brief-three.vercel.app`. Today it is a static site: CSVs are uploaded by hand,
parsed in the browser and kept in localStorage. Luke wants it connected live to
his checking account, credit card and Venmo through Plaid, with the interface
rebuilt as one scrolling dashboard of four sections (Income, Spending, Where it
goes, Where I stand). It is for one user only.

**Bigger picture (added 2026-12-19):** Bank Brief is becoming Luke's personal
finance **and health** app. A Health section (WHOOP data and habits) comes later
and is **not built now**, but this build must leave room for it (section 13).

The point is a **correct** picture of where his money goes. Correctness beats
looks. The biggest risk is double counting money that only moved between his own
accounts, and counting Venmo reimbursements from friends as income.

## 2. Goals, non-goals, anti-goals

**Goals**
- Every page and every API route requires an app login, as a second layer on top
  of Vercel Authentication (which Luke enables himself, "All Deployments").
- Plaid Link for checking, credit card and Venmo. Transactions via
  `/transactions/sync` with a stored cursor, recurring via
  `/transactions/recurring/get`, balances.
- Sandbox first. Switching to Production is an env var change only.
- Postgres storage (Supabase). Sync on page load when stale, plus a Refresh button.
- Money rules in section 6, implemented as pure, tested functions.
- "To sort" list for incoming Venmos and possible CSV duplicates.
- Named income sources that auto-apply to future deposits.
- The 4-section dashboard (section 8). Every number opens the transactions behind it.
- Settings: linked accounts, link, unlink, re-login (update mode), CSV upload.
- CSV upload keeps working as a fallback.

**Non-goals (do not build):** budgets, alerts, notifications, multi-user support,
investment accounts, moving money. Also no Plaid webhooks (see 5.5). No WHOOP
page, integration, dependencies, env vars or tables. Only the placeholder Health
page and the seams in section 13.

**Anti-goals (failure even if it "works")**
- Any Plaid access token, Plaid secret or Supabase secret key reaching the
  browser, a network response, a log line or git.
- Any page, script or data reachable without the app session.
- A transfer between own accounts changing income or spending.
- Silently dropping a CSV row.
- Drifting from Luke's Claude Design theme, "Palette A" (§8.1): its colours,
  type and building blocks are the look. Changing one of its colours without
  asking also counts.
- Paid services added without asking. Plaid Production use must stay on the free
  Trial plan (10 Items, removal does not free a slot) unless Luke says otherwise.

## 3. Constraints

- **Keep the existing stack.** The frontend stays plain HTML/CSS/JS with classic
  `<script>` tags and no build step. Server code goes in Vercel Node functions
  under `/api`. Server dependencies (`plaid`, `@supabase/supabase-js`) go in a root
  `package.json`. The frontend gets no dependencies and no CDN, except Plaid Link's
  script, which Plaid requires to load from `cdn.plaid.com`.
- **The GitHub repo `lukecas24/Bank_Breif` is public.** Nothing secret is ever
  committed. All secrets are Vercel env vars, and locally `.env` (gitignored).
- **Deployment** is Vercel's GitHub integration: pushing `main` deploys.
  Decided by Luke:
  - **Access:** Luke runs `npx vercel login` once. The builder then links the
    project and uses the Vercel CLI to set env vars and read function logs.
  - **Password:** `scripts/set-password.js` prompts for it without echo, hashes
    it and pipes the hash straight into `vercel env add APP_PASSWORD_HASH`. The
    builder never sees the password.
  - **Building:** work happens on a feature branch. The builder may push that
    branch freely and test on Vercel Preview deployments (covered by Vercel
    Authentication, All Deployments).
  - **Release:** `main` moves once, at the end, with Luke's go-ahead.
  - **Browser:** browser checks run in Luke's Chrome via Claude in Chrome.
- **Vercel Authentication sits in front of everything.** Anything external that
  must reach the app (Plaid webhooks) cannot, so nothing may depend on inbound
  calls from third parties. Vercel Cron is the exception; see 5.5.
- **Supabase free tier** pauses after ~7 days with no activity. A daily cron sync
  keeps it active.
- **Plaid Trial plan:** Balance is billed per request on paid plans. Balances come
  from `/accounts/get`, which is included with Transactions and refreshed on each
  sync. `/accounts/balance/get` is not used.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Keep the static frontend. Add Vercel serverless functions in `/api`, a root Routing Middleware that gates every path, and Supabase Postgres reached only from the server. | Smallest change, keeps the look and the existing tested parser and rules. The routing and auth glue is hand-written. |
| B | Rewrite in Next.js (App Router, server components, middleware). | First-class auth middleware and server rendering. Throws away a working vanilla UI and goes against "use the existing stack". |
| C | Supabase Edge Functions plus Supabase Auth, with the static site calling them directly. | No Vercel functions. But it splits hosting across two platforms, Vercel Authentication doesn't cover the Supabase endpoints, and the "single password in an env var" model doesn't fit Supabase Auth. |

Luke approved A. **Database: Supabase**, because the project `PersonalFinApp`
already exists (restored 2026-12-19), it is free, and it can be managed from this
environment. Vercel Postgres (Neon) was the alternative. It does not pause, but it
would be a new account and integration for no gain once the daily cron keeps
Supabase awake.

## 5. Architecture

### 5.1 Files (new and changed)

```
middleware.js              Vercel Routing Middleware: session gate for every path
package.json               server deps only (plaid, @supabase/supabase-js)
vercel.json                headers/CSP updated, cron added
login.html                 the only page served without a session
api/
  login.js  logout.js      session issue / clear
  link-token.js            create Link token (new link or update mode)
  exchange.js              public_token → encrypted access token, first sync
  sync.js                  POST: sync all items now; GET: last-sync status
  data.js                  GET: accounts, transactions, decisions, computed totals
  items.js                 GET list / DELETE unlink (calls /item/remove)
  decide.js                POST: sort decisions, links, categories, income names, goal
  csv.js                   POST: normalised CSV rows → dedupe → store / flag
  cron/sync.js             daily sync, authorised by CRON_SECRET
lib/                       server-only modules (never served)
  session.js  crypto.js  db.js  log.js
  sources/index.js         data-source registry (section 13)
  sources/plaid/           plaid client + sync for this source
  money.js                 pure money rules, shared by api/data and tests
js/ ...                    existing frontend; store.js becomes the API client
js/ui/                     shared charts + components (section 13)
supabase/migrations/*.sql  schema (replaces root schema.sql)
test/                      existing 69 checks + money-rule + auth + crypto tests
```

`js/supabase.config.js` and the browser-side Supabase adapter and sign-in panel
are **removed**. The browser never talks to Supabase again, and the Supabase
origin leaves the CSP.

`lib/` must not be publicly reachable. The middleware denies `/lib/*`,
`/supabase/*`, `/test/*`, `/docs/*`, `/plaid-sandbox/*` and dotfiles outright
(404), even with a session.

### 5.2 Authentication (layer 2)

- **Password:** a single password. The env var `APP_PASSWORD_HASH` holds a scrypt
  hash in the form `scrypt$N$r$p$saltB64$hashB64`. A small local script
  (`node scripts/hash-password.js`, prompts without echo) produces it. The
  plaintext is never stored.
- **Session:** a cookie `bb_session` = base64url(JSON `{iat, exp}`) + `.` +
  HMAC-SHA256 with `SESSION_SECRET`. Flags: `HttpOnly; Secure; SameSite=Lax;
  Path=/`.
  - **Why Lax, not Strict:** an OAuth bank in Production (Chase) and later WHOOP
    send the browser back to the app by a cross-site top-level redirect. A Strict
    cookie isn't sent on that redirect, so the return page would bounce to
    `/login` and break the flow.
  - Lax still withholds the cookie from cross-site POST, fetch and iframe
    requests. The Origin check below protects every mutating route. Lifetime 14 days *(builder's call)*. Verified with a constant-time
  compare. Rotating `SESSION_SECRET` logs out every session.
- **Middleware** runs on every request:
  - `/login`, `/api/login` and the login page's own CSS are allowed without a session.
  - `/api/cron/*` requires `Authorization: Bearer ${CRON_SECRET}` and no session.
  - Any other `/api/*` without a valid session gets **401** JSON
    `{"error":"unauthorized"}`.
  - Any other path without a valid session gets **302 to `/login`**. This covers
    `/`, `/index.html`, every `/js/*` and `/css/*` file.
  - Each API handler re-checks the session itself (defense in depth if the
    middleware matcher ever misses a path).
- **Login throttling:** failed attempts are recorded in `login_attempts`. More
  than 10 failures in 15 minutes locks login for 15 minutes. Every failure waits ~1 s.
- **CSRF:** SameSite=Lax, plus every mutating route requires
  `Content-Type: application/json` and an `Origin` header matching the host.

### 5.3 Secrets and token handling

Env vars (Vercel, Production and Preview; also local `.env`):
`PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` (`sandbox` | `production`),
`PLAID_REDIRECT_URI` (needed for OAuth institutions such as Chase in Production),
`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `APP_PASSWORD_HASH`, `SESSION_SECRET`,
`TOKEN_ENC_KEY` (32 random bytes, base64), `CRON_SECRET`.

- **Access tokens** are encrypted with AES-256-GCM (random 12-byte IV) and stored
  as `v1:ivB64:tagB64:ctB64`. The `v1` prefix allows future key rotation. They
  are decrypted only inside `lib/plaid.js` at call time.
- **API responses** are built from explicit field allowlists, never by spreading DB
  rows. `plaid_items.access_token_enc` is never selected by any route that returns
  data to the browser.
- **Logging** goes through `lib/log.js`, which logs only allowlisted fields. For
  Plaid errors that means `error_type`, `error_code`, `request_id` and
  `item_id`. Axios-style error objects (which include request headers with the
  secret) are never logged whole.
- **Supabase tables** have RLS enabled with **no policies** and no grants to
  `anon` or `authenticated`. The publishable key can read nothing. The server uses
  the secret key.
- **The Plaid secret already appeared in a chat transcript.** Luke rotates it in
  the Plaid dashboard before Production use.

### 5.4 Data model (Postgres)

**Naming (section 13):** the finance tables below are created as `fin_<name>`
(for example `fin_plaid_items`, `fin_transactions`). `app_state` and
`login_attempts` are app-wide: `app_state` and `app_login_attempts`.

Internal sign convention, as the existing app: **amount > 0 is money in, < 0 is
money out**. Plaid's sign is flipped on ingest.

- **`plaid_items`:** `item_id` pk, `institution_id`, `institution_name`,
  `access_token_enc`, `cursor`, `status` (`ok` | `login_required` | `error`),
  `error_code`, `last_synced_at`, `created_at`, `removed_at`.
- **`accounts`:** `id` pk (Plaid `account_id`, or `csv:<slug>`), `item_id` fk
  nullable, `name`, `official_name`, `mask`, `type`, `subtype`, `role`
  (`checking` | `credit` | `venmo` | `other`), `current_balance`,
  `available_balance`, `iso_currency`, `balance_as_of`, `hidden`. `role` is
  inferred at link time (credit type → `credit`; institution `ins_132083`
  "Venmo - Personal", or the name containing "venmo" → `venmo`; depository
  checking → `checking`) and is editable in Settings. Editing it is how a Sandbox
  account stands in for Venmo.
- **`transactions`** (raw facts only, nothing derived):
  - `id` pk (Plaid `transaction_id`, or `csv:<dedupeKey>`), `account_id`,
    `source` (`plaid` | `csv`)
  - `date`, `authorized_date`, `name`, `merchant_name`, `original_description`
    (Plaid option `include_original_description: true`; this is where Venmo memos
    are expected; see 11)
  - `amount`, `pfc_primary`, `pfc_detailed`, `pfc_confidence`, `pending`,
    `pending_transaction_id`, `counterparty_name`, `payment_channel`
  - `updated_at`
  - Removed transactions are **deleted** (they do not exist anymore).
- **`decisions`** (everything Luke decides, keyed by transaction id):
  - `tx_id` pk
  - `sort_state`: null | `income` | `ignored` | `linked`
  - `user_category`, `income_source_id`, `excluded` (bool, the existing feature)
  - `dup_of` (for a CSV possible duplicate resolved as "is a duplicate")
- **`reimbursements`:** `venmo_tx_id` pk, `charge_tx_id`, `created_at`. The
  amount is always the full Venmo amount (one Venmo links to exactly one charge;
  one charge can have many Venmos).
- **`income_sources`:** `id`, `name`, `payer_key` (normalised merchant or name),
  `account_id`, `amount_min`, `amount_max`, `created_at`.
- **`csv_review`:** possible duplicates waiting in To sort. `id`, the normalised
  CSV row (jsonb), `candidate_tx_id`, `created_at`, `resolved` (`kept` |
  `duplicate` | null).
- **`savings_goal`:** single row. `name`, `target`, `start_date`.
- **`app_state`:** key/value, for example `last_sync_at`.
- **`login_attempts`:** `at`, `ok`.

**Classification is computed at read time** in `lib/money.js` from raw
transactions plus decisions. Nothing derived is stored, so Plaid
modified/removed updates and rule changes are reflected automatically. One user
and a few thousand rows make this cheap.

### 5.5 Plaid flows

- **Link:** `POST /api/link-token` creates a token with `products: ['transactions']`,
  `optional_products: ['recurring_transactions']` *(exact product name to confirm
  against current Plaid docs)*, `transactions: { days_requested: 730 }`.
  730 days is **the maximum Plaid allows**, confirmed in Plaid's
  `/link/token/create` and `/transactions/sync` docs on 2026-12-19 (minimum 1,
  default 90). It's fixed at link time and can only be extended by removing the
  Item and relinking. It also clears Plaid's ≥180-day recommendation for
  Recurring Transactions. Also:
  `country_codes: ['US']`, `language: 'en'`, `user.client_user_id: 'owner'`,
  and `redirect_uri` when set. The frontend opens Link
  (`cdn.plaid.com/link/v2/stable/link-initialize.js`). On success,
  `POST /api/exchange {public_token, institution}` exchanges the token, encrypts
  and stores the access token, stores accounts and runs the first sync.
  `/oauth-return.html` (session-gated) reinitialises Link with
  `receivedRedirectUri` for OAuth banks. *(Note: with `cleanUrls` it is served
  at `/oauth-return`; `PLAID_REDIRECT_URI` must be `https://<prod-domain>/oauth-return`.)*
- **Update mode:** when sync gets `ITEM_LOGIN_REQUIRED` (or
  `PENDING_EXPIRATION`), the item is marked `login_required`. Settings shows
  "Re-login needed". The button requests a link token with `access_token` set
  (server-side; the token itself never leaves the server) and opens Link. On
  success the item goes back to `ok` and syncs. **No re-exchange** in update mode.
- **Unlink:** `/item/remove`, then delete the item's accounts and transactions, and
  any decisions, reimbursements or income-source references that point at them.
  The UI warns that on the Trial plan this does not free one of the 10 slots.
- **Sync (`lib/sync.js`)**, per item:
  1. Page `/transactions/sync` from the stored cursor (`count: 500`,
     `options.include_original_description: true`) until `has_more` is false,
     collecting added/modified/removed in memory.
  2. On `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`, restart the loop from the
     original cursor.
  3. Apply in order: upsert added+modified, then delete removed.
  4. **Pending → posted:** when an added transaction has `pending_transaction_id`
     that has decisions or reimbursements, move them to the new id before deleting
     the pending one.
  5. Save the new cursor only after step 3 succeeds. Upserts are idempotent, so a
     crash before the cursor save just re-applies.
  6. `/accounts/get` to refresh balances and `balance_as_of`.
  7. `/transactions/recurring/get` for subscriptions, stored as a jsonb snapshot
     in `app_state` per item.
  8. A fresh item may return no transactions yet (`TRANSACTIONS_SYNC` not ready);
     that is normal and the next sync picks them up.
- **When sync runs:**
  - On page load, `GET /api/sync` returns `last_sync_at`. If it's more than **4
    hours** old *(builder's call)*, the client calls `POST /api/sync`, then reloads data.
  - The Refresh button calls `POST /api/sync`. A sync already running (an
    `app_state` lock with a 2-minute expiry) returns 409 and the client waits.
  - Vercel Cron runs `/api/cron/sync` daily (Hobby allows one daily run) with
    `CRON_SECRET`. The builder must verify that Vercel Cron requests get through
    Vercel Authentication (deployment protection). If they don't, Luke enables
    "Protection Bypass for Automation" or the cron is dropped and the 4-hour
    on-load sync carries it.
  - `/transactions/refresh` (a paid add-on) is not used.
- **Sandbox test data:** Plaid's custom Sandbox user (`user_custom`, config JSON as
  password, via `sandboxPublicTokenCreate` overrides or Link) defines accounts and
  transactions. Two items:
  - **"Bank":** checking plus credit card.
  - **"Venmo":** a depository account named "Venmo", role `venmo`.
  - The fixtures cover every Done-when scenario (section 10).
  - Both config files live in `test/fixtures/`.

## 6. Money rules (`lib/money.js`, pure)

Input: transactions, accounts (with role), decisions, reimbursements, income
sources. Output per transaction: `kind` ∈ {`income`, `spending`, `refund`,
`transfer`, `to_sort`, `ignored`, `excluded`, `pending_dup`}, `category`,
`income_source`, `net` (contribution to its total), and `reason` (a short string
shown in the drawer so every classification is explainable).

Rules, applied in this order:

1. **Excluded** (Luke's ✕) → `excluded`. Counts as nothing.
2. **CSV row under review** (in `csv_review`, unresolved) → `pending_dup`. Counts
   as nothing until resolved.
3. **Card payments are transfers.** `pfc_detailed = LOAN_PAYMENTS_CREDIT_CARD_PAYMENT`
   on either side, or the existing `config.transfer.cardPaymentPatterns`.
   - Checking side: the debit is a transfer whether or not the card is linked.
   - Card side: the credit ("Payment thank you") is a transfer.
4. **Pairing across own accounts.** Candidates are transactions with a transfer
   signal:
   - `pfc_primary` ∈ {TRANSFER_IN, TRANSFER_OUT}, or
   - the description matches the Venmo/transfer patterns in config ("VENMO",
     "cashout", "transfer to bank", "standard transfer", "instant transfer"), or
   - the account role is `venmo` and the counterparty is the bank.

   A pair is two candidates on **different accounts** with opposite signs and
   dates within **3 days**, and amounts equal to the cent. When a Venmo account
   is on one side, amounts may differ by up to **2%** (Venmo's instant-transfer
   fee) *(my call)*. Matching is greedy by smallest date gap, then smallest amount
   gap, and each transaction pairs at most once. Both sides → `transfer`.
   **Fee** *(Luke's rule)*: when a Venmo pair's amounts differ, the difference
   (outflow side minus inflow side, in absolute terms) is recorded as **spending
   in the "Fees" category**.
   - It's a derived line with id `fee:<outflowTxId>`, dated on the inflow side's
     date, merchant "Venmo instant transfer fee".
   - It appears in the drawer, the Ledger and the Fees category like any other
     spending, so totals stay traceable.
   - Exact-amount pairs produce no fee line.
5. **Unpaired Venmo-related movements on checking.**
   - Credit described as a Venmo cashout → `transfer`. Money leaving Venmo for the
     bank is never income; the original incoming Venmos are what get sorted.
   - **Same-sign funding match** *(my call, from the builder check)*: a checking
     debit described as Venmo plus a Venmo-account outflow to a person, equal
     amount, within 3 days. This is a Venmo payment the bank paid for: the
     checking side → `transfer`, the Venmo side → `spending`. If Venmo instead
     shows a funding credit from the bank, rule 4 pairs the credit with the
     checking debit, and the payment out stays spending.
   - Debit described as Venmo with no Venmo-side match → `spending`, category
     "other", reason "Venmo payment, no matching Venmo record". If a later sync
     brings the Venmo side, the funding match makes the Venmo-side record
     (which has the person and memo) the spending.
   - Venmo instant-transfer fees: see rule 4. The difference is spending in "Fees".
6. **Venmo account, money in from a person** (positive, not paired, not from bank)
   → depends on `sort_state`:
   - null → `to_sort` (counts as nothing)
   - `income` → `income`
   - `ignored` → `ignored`
   - `linked` → `ignored` for income purposes. Its amount instead reduces the
     linked charge (rule 10).
7. **Venmo account, money out to a person** → `spending`, category
   `user_category` or "other". Luke can categorize it.
8. **Credit account, positive, not a payment** → `refund`: negative spending in
   the category it maps to. It reduces spending in the month it posts and is
   never income.
9. **Checking (or other), positive** *(my call, refined after the builder
   check)*, first match wins:
   - matches an income source (rule 11) or `pfc_primary = INCOME` → `income`
   - `pfc_primary` is a spending category (FOOD_AND_DRINK, GENERAL_MERCHANDISE,
     TRANSPORTATION, …) → `refund`, the same as rule 8. A debit-card refund is
     never income.
   - anything else (unpaired TRANSFER_IN, Zelle from someone, cash deposits,
     unknown) → `to_sort`. An unrecognised deposit never silently counts as
     income; marking it Income in To sort (optionally naming a source) settles it
     and future similar deposits.
10. **Negative, not covered above** → `spending`. Category, first match wins:
    `user_category` → Plaid PFC mapped onto the canonical categories (above) through
    `lib/finance/rules.js` → existing keyword `merchantMap` → "other". Net
    spending of a charge = |amount| − sum of linked reimbursements, **floored at
    0**. The UI refuses a link that would push the net below 0 and shows the
    remaining amount.
11. **Income sources.**
    - A deposit gets `decisions.income_source_id` if Luke set it.
    - Otherwise it gets the first `income_sources` row whose `payer_key` equals the
      deposit's normalised merchant/name, whose `account_id` matches (if set) and
      whose amount is within `[amount_min, amount_max]`.
    - Otherwise it gets "Other income".
    - Naming a deposit creates a source with `payer_key` from that deposit and an
      amount band of ±25% around it *(my call)*.
    - Relabelling a single deposit sets only that deposit's override. "Apply to
      similar" offers to update the source's band instead.
12. **Pending transactions** are counted and marked "pending" in lists.

**Categories (from Luke's design, 2026-12-20):**
- Keys, in order: `food`, `shopping`, `groceries`, `transport`, `entertainment`,
  `subscriptions`, `travel`, `other`, plus **`fees`**. Fees isn't in the design;
  it's kept for the Venmo fee rule, and Plaid `BANK_FEES` also maps there.
- The old `personal` and `food & drink` keys are retired:
  - `food & drink` → `food`
  - `personal` (and Plaid PERSONAL_CARE) → `other`
- Plaid mapping as in the design's `categories.ts`, detailed category first:
  - FOOD_AND_DRINK_GROCERIES → groceries
  - FOOD_AND_DRINK → food
  - GENERAL_MERCHANDISE → shopping
  - TRANSPORTATION → transport
  - ENTERTAINMENT → entertainment
  - TRAVEL → travel
  - subscription-type detailed codes → subscriptions (exact codes confirmed
    against Plaid's PFC list)
  - BANK_FEES → fees
  - everything else → other
- The browser CSV classifier in `js/config.js` moves to the same keys. Card
  categories "Travel" and "Airlines" → travel; "Entertainment" → entertainment.
- Old Supabase rows are remapped on import.
- Adding a category stays the README's documented config edit.

**Totals helpers** return `{ total, txIds }`, never a bare number, so every figure
on the page can open its rows.

## 7. "To sort"

A page (and a count badge in the top bar) listing, newest first:

- **Incoming Venmos (rule 6) and unknown incoming transfers (rule 9).** Each shows
  amount, person, memo, date, and a **suggested charge**:
  - Candidates: spending transactions on any non-Venmo account, dated within the
    7 days before the deposit (inclusive), with |amount| greater than the deposit
    and enough net left to absorb it.
  - Ranking: memo token overlap with merchant name/description first, then date
    closeness, then the smallest qualifying charge.
  - Buttons (one tap each):
    - **Link to [suggestion]**
    - **Pick another charge** (searchable list, any date)
    - **Income**
    - **Ignore**
  - Every action can be undone from the transaction's drawer.
- **Possible CSV duplicates** (section 9.3). Each shows the CSV row next to the
  candidate. Buttons: **Duplicate (drop CSV row)** / **Keep both**.

## 8. Dashboard (one scrolling page)

The top bar keeps the existing brand. Navigation has two levels so Health can be
added beside Finance later without reworking the layout:

- **Top level (sections):** **Finance · Health**, plus a Settings gear.
  - Health is a placeholder page behind the same login, saying it's coming later.
- **Second level (Finance tabs):** **Dashboard · Ledger · To sort**.
  - The Trends page's charts move into the dashboard.
- **Routes** are hash-based: `#/finance/dashboard`, `#/finance/ledger`,
  `#/finance/to-sort`, `#/health`, `#/settings`. Each section registers its own
  tabs and render functions in a small router, and adding a section is one
  registration.
- **Settings** is app-wide, with a **Connections** area grouped by data source
  (Plaid now, WHOOP later) and a **Finance** area (savings goal, income sources).
  Sign out lives here. A month
selector at the top (default current month) drives "this month" everywhere;
"year" means the calendar year of that month, through that month. A "Last synced
… · Refresh" control sits in the top bar.

Every number and every chart segment/bar/point opens a **drawer** listing the
transactions behind it: date, merchant, account, amount, its contribution (net
after reimbursements), and the rule `reason`. The drawer's sum equals the figure
clicked.

1. **Income** (first on the page)
   - Big numbers: income this month, income year-to-date.
   - Breakdown by named source (incl. "Other income"), each clickable.
   - Small month-by-month bar chart for the year (existing `charts.bars`).
2. **Spending**
   - Line chart of spending over time with a Weekly / Monthly toggle. Monthly shows
     the last 12 months; weekly shows the last 26 Monday-start weeks *(my call)*.
     Uses the existing `charts.lines`.
   - Donut of spending by category for the selected month (existing `charts.donut`).
   - This month vs last month: total and per category, with change in $ and %.
3. **Where it goes**
   - Ranked merchants by net spent with visit counts, toggle This month / This year.
     Merchant = Plaid `merchant_name`, else the existing merchant cleanup. A Venmo
     payment to a person ranks under that person's name.
   - **Subscriptions strip** from Plaid recurring outflow streams that are active
     and MATURE/EARLY_DETECTION. Each shows merchant, monthly cost and next
     expected date. Monthly cost is normalised by frequency: weekly ×52/12,
     biweekly ×26/12, semi-monthly ×2, monthly ×1, annually ÷12. A total monthly
     subscription cost sits at the end. Clicking one opens the stream's
     transactions.
   - If recurring data is unavailable (product not enabled), a fallback detector
     runs: same merchant, ≥3 charges, amounts within 10%, intervals 25–35 days.
4. **Where I stand**
   - Current balance per linked account, with "as of" time; credit balances shown
     as owed.
   - One optional savings goal: name, target, start date (the day it's created).
   - Progress = cumulative (income − spending) since start date, using the same
     money rules, shown as a bar.
   - A negative surplus shows as 0% with the negative amount stated.
   - Clicking it opens the months behind it.

### 8.1 Visual style: Luke's Claude Design theme, "Palette A"

Luke designed the look in Claude Design (`docs/design/theme.css` + `categories.ts`,
2026-12-20). It **replaces** the old matte-black styling. The 4-section layout
above is unchanged; the theme supplies tokens and building blocks, not page
layouts.

- **Tokens, used as written:**
  - surfaces: `--bg #1A1A1A`, `--card #242424`, `--border #303030`, `--pill`,
    `--track`, `--grid`, `--hover`
  - text: `--text #F5F5F5`, `--muted #9C9C9C`
  - buttons: white `--btn-bg` with dark text
  - money: `--brand #4C8DFF`, `--income #2DD4BF`, `--spending #A78BFA`, plus glows
  - categories: the `--cat-*` colours
  - shape and type: `--radius-card 16px`, `--radius-control 10px`, `--font Inter`
  - the light-mode overrides
- **Building blocks:** `.card`, `.label` (11px uppercase), `.hero-number` (46px/800,
  `.income`/`.spending` with glow), `.nav-tab[aria-current="page"]`,
  `.btn-primary`, and `.bar-track`/`.bar-fill` (category gradient via `--c`).
  - The income and spending big numbers use `.hero-number`.
  - Merchant ranks and drill-down bars use `.bar-track`/`.bar-fill`.
  - Section and top-level tabs use `.nav-tab`.
- **Charts:** the existing hand-drawn SVG charts are kept (no charting library)
  and restyled to the design's recipe:
  - lines get stroke width 3 with a vertical gradient area fill (0.32 → 0 opacity)
    in the series colour
  - the donut gets inner radius 72%, ~1.5° gaps between slices and no stroke
  - gridlines use `--grid`
  - chart code reads real hex values from config (mirroring the design's
    `CATEGORY_COLORS`/`CHART_COLORS`), because SVG attributes can't use CSS vars
    across themes reliably. Both themes' values live in config.
- **Font:** Inter is **self-hosted** (`/fonts/`, variable woff2 from the official
  rsms/inter release, with its OFL licence). The Google Fonts `@import` is
  dropped so the CSP stays `font-src 'self'`.
- **Light mode** *(my call, Luke OK'd 2026-12-20)*: dark is the default. A
  Dark/Light switch in Settings sets `data-theme="light"` on `<html>`,
  remembered in localStorage. That's a UI preference only, never data.
- **Colour check, flag only:**
  - Run the design's colours (category + income/spending, both themes) through the
    README's palette rules: lightness band, chroma floor, ≥3:1 against `--card`,
    adjacent-pair colour-blind separation.
  - **No colour is changed without Luke's approval.** Failing pairs are reported
    to him with suggested fixes. Expected flags: `food #5EEAD4` vs
    `income #2DD4BF`, and `subscriptions #C4B5FD` vs `spending #A78BFA` and
    `shopping #818CF8`.
  - `fees` needs a new colour. A candidate that passes the same check is proposed
    to Luke.
- **New components** (drawer, To sort cards, Settings rows, subscription strip,
  login page) are built from these tokens only.

## 9. Settings and CSV fallback

### 9.1 Settings
- **Connections → Plaid:** linked items grouped by institution: status (OK / Re-login needed / Error), last
  sync, accounts with role selector and mask.
- **Link a new account**, **Re-login** (update mode), and **Unlink** (with
  confirmation and the Trial-slot note).
- Savings goal editor. Income sources list (rename, delete, adjust band).
- **Appearance:** Dark / Light (§8.1).
- **Sign out.**

### 9.2 CSV upload
The existing parser runs in the browser as today. The upload dialog adds an
**account picker**: a linked account, or "CSV-only account: <name>". Normalised
rows go to `POST /api/csv`.

### 9.3 CSV duplicate handling (Luke's rule)
For each CSV row, against existing transactions on the **same account**:

- **Full match:** same amount (to the cent), same date (the transaction's `date`
  or `authorized_date`), and the merchant matches. Merchant match means the
  normalised merchant names are equal, or one contains the other, or they share a
  significant token. The row is not inserted and appears in the import report
  under "Already present (N)" with each row listed.
- **Partial match:** same amount, and either (date within 3 days but merchant
  doesn't match) or (merchant matches but date 1–3 days apart). The row goes into
  `csv_review` and appears in **To sort**. It counts as nothing until resolved.
- **No match:** inserted.
- **CSV vs CSV:** re-importing the same CSV keeps the existing `dedupeKey`
  behaviour, and those rows are also listed in the report.
- **Never silently drop a row.** Every row ends up inserted, listed as already
  present, or in To sort.

### 9.4 Old Supabase data (decided by Luke)
Once the project is up, count rows in `fd_transactions` / `fd_exclusions`. If
there are any:
1. Show Luke the counts.
2. Import the rows through the CSV path (same dedupe rules, partial matches go to
   To sort), carrying exclusions over as `decisions.excluded`.
3. Then drop both tables and delete the old Supabase Auth user.

Dropping can't be undone, so it happens only after the import is verified.

### 9.5 Moving existing browser data
On first load after login, if localStorage still holds transactions from the old
version, a banner offers "Move N transactions from this browser into Bank Brief".
This goes through the CSV path into a CSV-only account (the dedupe rules apply),
then clears localStorage.

## 10. Verification (Done-when → evidence)

| Done when | Evidence |
|---|---|
| Logged out, everything blocked | **Layer 1:** from a browser not signed into Vercel, the live URL shows Vercel's login wall; also `curl -sI` shows Vercel's 401. **Layer 2:** in a browser signed into Vercel but not the app, `/` redirects to `/login`, `/js/app.js` redirects, and every `/api/*` route returns 401 (captured via browser `fetch` and the network panel, shown with status codes). If Luke creates a Protection Bypass token, also `curl` with `x-vercel-protection-bypass` against every route. Plus automated tests calling each handler without a cookie. |
| Sandbox links, syncs, dashboard renders | Link both custom Sandbox items through the real Link UI on the live URL. Screenshot each dashboard section, and show DB row counts matching the fixtures. |
| Card payment and Venmo↔checking transfer don't change totals | (a) Unit tests: totals with and without the transfer pairs are identical. (b) Sandbox fixtures contain both. Show the drawer listing them as `transfer` with reason, and income/spending totals equal to the hand-computed expected values from the fixture. |
| Incoming Venmo → To sort → link reduces charge | Fixture: $60 pizza charge, then a $20 incoming Venmo with memo "pizza" 2 days later. Show it in To sort with the pizza charge suggested, link it, then show the charge's net = $40 and spending total down by $20. |
| No token or secret leaks | (1) `grep` of every file served to the browser and the full git history for `access-sandbox-`, `access-production-`, the Plaid secret, client id and Supabase secret key → no hits. (2) Capture all network responses during a full session (Link, sync, data, settings) and search the bodies for the same patterns → no hits. (3) Search Vercel function logs for the same patterns → no hits. (4) Direct DB check that `access_token_enc` values start with `v1:` and contain no `access-`. |
| Deployed and working live | Push to `main` (with Luke's go-ahead). Show the Vercel deployment succeeds and repeat the checks above on `bank-brief-three.vercel.app`. |

The existing 69 parser checks must still pass. New tests cover `lib/money.js` (every
rule in 6), session sign/verify/expiry/tamper, AES-GCM round-trip and tamper
rejection, the CSV dedupe classes, and middleware routing decisions.

## 11. Risks and items to confirm during build

- **Venmo memo location in Plaid data.** It's expected in `original_description`
  or `name`. Unknown until a real Venmo item is linked in Production. The memo
  only improves suggestion ranking; matching still works by amount and date
  without it.
- **Venmo's real transaction shape** (how bank-funded payments and cashouts appear
  on both sides) can only be confirmed with real data. Rules 4–5 hold the
  assumptions. Expect to tune the description patterns in config after the first
  Production link.
- **Recurring transactions in Trial/Production.** If the product isn't available,
  the fallback detector is used.
- **Vercel Cron vs Vercel Authentication** (see 5.5).
- **Routing Middleware on a non-Next.js project:** confirm the current Vercel API
  (file name, `config.matcher`, Web `Request`/`Response`) against current docs
  before writing it.
- **CSP for Plaid Link:** take the exact `script-src`, `frame-src` and
  `connect-src` origins from Plaid's current docs.

## 12. Left to the builder

File-level structure inside `api/` and `lib/`, the migration layout, test harness
details, drawer and To sort markup (within the existing style), exact config
patterns, and the session lifetime and stale-sync threshold. These are marked as
builder's calls above and can be changed.

## 13. Room for Health (designed for, not built)

Luke's direction: Finance comes first. Health (WHOOP plus habits) gets its own
design later. This build only leaves the seams below. **No WHOOP dependencies, env
vars or tables are added now.**

- **Navigation:** the two-level router and section registration in section 8.
  Health is a placeholder page, already behind the login (it's just another path
  the middleware gates).
- **Data sources as modules.** Each external source lives in
  `lib/sources/<name>/`:
  - **Plaid now:** `lib/sources/plaid/`, holding what section 5.1 calls
    `lib/plaid.js` and `lib/sync.js`.
  - **Interface:** each source exports `{ id, domain, sync(), disconnect() }`
    plus its own connect routes.
  - **Registry:** `lib/sources/index.js` lists the sources.
  - **Cron:** `/api/cron/sync` and `POST /api/sync` loop over the registry. Each
    source has its own sync lock and `last_sync_at` key in `app_state`, and a
    failure in one source never blocks another.
  - **WHOOP later:** `lib/sources/whoop/` with OAuth routes `api/whoop/connect.js`
    (state + PKCE) and `api/whoop/callback.js`, both session-gated (the Lax
    cookie in 5.2 is what makes the callback work).
  - **WHOOP tokens:** it would store its access *and refresh* tokens encrypted with
    the same `lib/crypto.js` (`v1:` format) in its own table. Its refresh-token
    rotation is handled inside its module.
- **Tables kept apart by domain prefix:**
  - Finance: `fin_*`, including `fin_plaid_items`, `fin_accounts`,
    `fin_transactions` and the rest of 5.4.
  - App-wide: `app_*` (`app_state`, `app_login_attempts`).
  - Health later: `health_*`, for example `health_whoop_connections`,
    `health_recovery`, `health_sleep`, `health_habits`.
  - **Section 5.4's table names take these prefixes when built.** Health never
    reads finance tables, and the reverse.
- **Security is identical** for health data: server-side only, the same
  session gate and 401s, encrypted tokens, the same allowlisted responses and
  `lib/log.js` rules, and no health data in localStorage.
- **Env vars later** (named here only): `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET`,
  `WHOOP_REDIRECT_URI`. The CSP would add WHOOP's API origin only to server-side
  calls; the browser never talks to WHOOP.
- **Shared UI:**
  - **Charts:** `js/ui/charts.js` (moved from `js/charts.js`) takes its formatters
    as options and doesn't reach into finance code. Today it calls
    `FD.trends.monthLabel` directly; that coupling is removed.
  - **Components:** cards, stat tiles, the transactions drawer (generalised to
    "rows behind this number"), the month/period selector and empty states move
    to `js/ui/`.
  - **Styling:** tokens and component CSS stay in `css/styles.css`, with
    finance-only rules in `css/finance.css`.
  - The Health dashboard will use the same pieces.

