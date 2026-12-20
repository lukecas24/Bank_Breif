# Bank Brief: Plaid + 4-Section Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put Bank Brief behind a login, connect it live to checking, credit card
and Venmo through Plaid (Sandbox first), store data in Supabase Postgres, apply
the money rules, and rebuild the UI as a 4-section Finance dashboard with To sort,
Ledger, Settings and a Health placeholder.

**Architecture:**
- The static vanilla-JS frontend stays as is.
- Added beside it:
  - Vercel Node functions in `api/`
  - server-only modules in `lib/`
  - a root `middleware.js` that gates every path
- Supabase is reached only from the server, with the secret key.
- All money logic is pure functions in `lib/finance/`, run on the server at read
  time. The browser receives computed, allowlisted JSON.

**Tech Stack:**
- Node 24, ESM
- `plaid` v53 (new `PlaidClient` API)
- `@supabase/supabase-js` v2
- `node:test`
- Vercel Routing Middleware, Functions and Cron
- Plaid Link v2 (browser)

**Spec:** `docs/superpowers/specs/2026-12-19-plaid-dashboard-design.md`. Read it
before any task. Section numbers below (§) refer to it.

## Global Constraints

- **Frontend:** no build step, no npm dependencies, classic `<script>` tags. The
  only external script is `https://cdn.plaid.com/link/v2/stable/link-initialize.js`.
- **Server dependencies:** only `plaid` and `@supabase/supabase-js`. Crypto uses
  `node:crypto`. Middleware uses Web `Request`/`Response` (no `@vercel/functions`).
- **Sign convention everywhere in our code:** `amount > 0` is money in. Plaid's sign
  is flipped once, on ingest.
- **Secrets:** env vars only.
  - Names: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `PLAID_REDIRECT_URI`,
    `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `APP_PASSWORD_HASH`, `SESSION_SECRET`,
    `TOKEN_ENC_KEY`, `CRON_SECRET`.
  - Never committed: the repo `lukecas24/Bank_Breif` is **public**.
  - Never logged, never in a response body.
- **Tables:**
  - Finance tables are `fin_*`.
  - App-wide tables are `app_state` and `app_login_attempts`.
  - Every table has RLS enabled, no policies, and no grants to `anon` or `authenticated`.
  - No `health_*` tables now.
- **No WHOOP code, dependencies or env vars.**
- **Session cookie:** `bb_session`; `HttpOnly; Secure; SameSite=Lax; Path=/`; 14-day lifetime.
- **Unauthenticated requests:**
  - `/api/*` (except `/api/login` and `/api/cron/*`) → `401 {"error":"unauthorized"}`.
  - Any other path → `302 /login`.
  - `/lib/*`, `/supabase/*`, `/test/*`, `/docs/*`, `/scripts/*`, `/plaid-sandbox/*`
    and dotfiles → 404 always.
- **Plaid Link token:**
  - `products: ['transactions']`
  - `optional_products: ['recurring_transactions']`, after confirming the exact
    product string in Task 5 step 1
  - `transactions.days_requested: 730`
  - `country_codes: ['US']`
  - `client_user_id: 'owner'`
- **Plaid calls:** never call `/accounts/balance/get` or `/transactions/refresh`.
- **Sync:**
  - Stale after 4 hours.
  - Lock expires after 2 minutes; a sync already running returns 409.
  - Cron once daily at `0 11 * * *`.
- **Money-rule constants:**
  - Transfer pairing window: 3 days.
  - Venmo amount tolerance: 2%.
  - Reimbursement suggestion window: the 7 days before the deposit, inclusive.
  - Income source band: ±25%.
  - Subscription fallback: ≥3 charges, amounts within 10%, intervals 25–35 days.
  - Dashboard: weekly view shows 26 Monday-start weeks; monthly shows 12 months.
- **Categories (Luke's design, spec §6 + §8.1):**
  - `order`: `['food','shopping','groceries','transport','entertainment','subscriptions','travel','other','fees']`.
  - Old keys are remapped wherever they appear (CSV classifier, old Supabase
    rows): `food & drink` → `food`, `personal` → `other`.
- **Look:** Luke's "Palette A" theme (spec §8.1).
  - Tokens and colours are copied exactly from his `theme.css`/`categories.ts`
    (Downloads, also uploaded in chat).
  - **No design colour changes without Luke's approval.**
  - Inter is self-hosted; there is no Google Fonts request.
  - Dark is the default, with a light-mode switch in Settings.
- **Git and deploys:**
  - Work on branch `feature/plaid-dashboard`. Pushing that branch is allowed at
    any time (Preview deploys).
  - Merging or pushing `main` needs Luke's explicit go-ahead (Task 16).
- **Tests:** `npm test` runs the legacy parser checks plus `node --test`, with
  `TZ=America/Los_Angeles`. All must pass before every commit.

## Review Focus

1. **Two identical charges on one day** (two $4.33 Starbucks). Pairing, CSV dedupe
   and reimbursement suggestions must each use a transaction once. A CSV file with
   both rows against one Plaid row gives one full match, and the second row goes
   to To sort; it is never dropped. Tests are in Tasks 7 and 10.
2. **Pending → posted with a changed amount** (a tip added) while a Venmo is
   linked. The link moves to the posted id, and the charge's net is recomputed
   and floored at 0. Tests are in Tasks 6 and 8.
3. **Dates near month and week boundaries in a US time zone.** `'2026-03-01'`
   buckets into March and into the week of Mon 2026-02-23 whatever `TZ` is.
   Dates stay `YYYY-MM-DD` strings and are never parsed as local `Date`.
   Tests are in Task 9.
4. **Empty or fresh data:** no linked accounts, an item with zero transactions
   yet, no income sources, no goal, no recurring data. Every figure is 0 or empty,
   never `NaN`, `undefined` or a thrown error. Tests are in Task 9.
5. **Unlink while data references it:** reimbursements, decisions and income
   sources pointing at removed transactions or accounts are cleaned up. The
   dashboard doesn't break on dangling ids. Tests are in Tasks 8 and 11.

---

## File map

```
package.json                   type:module; deps plaid, @supabase/supabase-js; scripts test/dev
middleware.js                  calls lib/gate.js, returns Response or undefined
vercel.json                    CSP + cron + functions includeFiles
login.html  css/login.css      login page (allowed without session)
oauth-return.html              Plaid OAuth return (gated)
api/login.js api/logout.js api/link-token.js api/exchange.js api/sync.js
api/data.js api/items.js api/decide.js api/csv.js api/cron/sync.js
lib/crypto.js                  AES-256-GCM token encryption
lib/session.js                 scrypt password verify, cookie sign/verify
lib/gate.js                    pure routing decision for middleware
lib/http.js                    json(), requireSession(), requireMutation()
lib/log.js                     allowlisted logging
lib/db.js                      supabase client (secret key)
lib/sources/index.js           registry: [plaidSource]
lib/sources/plaid/client.js    PlaidClient from env
lib/sources/plaid/sync.js      syncItem(), syncAll()
lib/finance/repo.js            all fin_* reads/writes (only file that queries fin_*)
lib/finance/rules.js           patterns, pfcCategoryMap
lib/finance/classify.js        classify() — rules §6
lib/finance/sort.js            suggestCharges(), validateLink()
lib/finance/dashboard.js       buildDashboard() — §8
lib/finance/csv-import.js      matchCsvRows() + importCsv()
supabase/migrations/20261219000000_init.sql
scripts/set-env.js             prompt/generate secrets → .env + vercel env
scripts/sandbox-seed.js        create custom Sandbox items from fixtures
scripts/migrate-old-supabase.js
scripts/leak-scan.js
js/ui/charts.js js/ui/drawer.js js/ui/components.js js/router.js
js/api.js (replaces js/store.js)  js/finance/*.js  js/health.js js/settings.js
test/run.cjs (renamed)  test/*.test.js  test/fixtures/*.json
```

---

### Task 1: Branch, server package, test runner

**Files:**
- Create: `package.json`, `.env` (gitignored; copy values from `plaid-sandbox/.env`)
- Rename: `test/run.js` → `test/run.cjs`
- Modify: `.gitignore` (already has `.env` lines, uncommitted), `README.md` (test command)
- Delete: `plaid-sandbox/` (after copying its `.env` values)
- Test: `test/smoke.test.js`

**Interfaces:**
- Produces: `npm test` = `node test/run.cjs && TZ=America/Los_Angeles node --test "test/**/*.test.js"`.

- [ ] **Step 1:** `git switch -c feature/plaid-dashboard`.
- [ ] **Step 2:** Create `package.json`:
  - `"type":"module"`, `"private":true`, `"engines":{"node":">=20"}`
  - deps: `plaid@^53`, `@supabase/supabase-js@^2`
  - scripts: `test` (as above), `dev` = `vercel dev`
  - Then `npm install`.
- [ ] **Step 3:** `git mv test/run.js test/run.cjs`. Add `test/smoke.test.js`
  asserting `import('plaid')` exposes `PlaidClient`. Run `npm test`. Expected:
  `all 69 checks passed` plus `# pass 1`.
- [ ] **Step 4:** Move `plaid-sandbox/.env` values into root `.env`, then
  `rm -rf plaid-sandbox`. Confirm with
  `git check-ignore .env && git status --short`: `.env` is ignored.
- [ ] **Step 5:** Commit `package.json package-lock.json .gitignore test/ README.md`.

### Task 2: Database schema and repo

**Files:**
- Create: `supabase/migrations/20261219000000_init.sql`, `lib/db.js`, `lib/finance/repo.js`
- Delete: `schema.sql` (superseded; old tables are handled in Task 10)
- Test: `test/schema.test.js`

**Interfaces:**
- Produces: `db()` → a cached `SupabaseClient` built from `SUPABASE_URL` and
  `SUPABASE_SECRET_KEY`, with `auth: { persistSession: false }`.
- Produces: `repo` with these async functions. Rows are camelCase; no other file
  touches `fin_*`.
  - **Items:**
    - `getItems()` → `Item[]`, **without** `accessTokenEnc`
    - `getItemSecret(itemId)` → `{ accessTokenEnc, cursor }`
    - `saveItem(item)`, `setItemStatus(itemId, status, errorCode)`, `saveCursor(itemId, cursor)`
    - `deleteItemCascade(itemId)`: accounts, transactions, decisions,
      reimbursements on either side, income sources by account, recurring snapshot
  - **Accounts and transactions:**
    - `upsertAccounts(Account[])`, `getAccounts()`, `setAccountRole(id, role)`
    - `upsertTransactions(Tx[])`, `deleteTransactions(ids)`, `getTransactions()`
  - **Decisions and links:**
    - `moveTxReferences(fromId, toId)`: decisions plus both reimbursement columns
    - `getDecisions()` → `Map<txId, Decision>`, `setDecision(txId, patch)`
    - `getReimbursements()`, `addReimbursement(venmoTxId, chargeTxId)`, `removeReimbursement(venmoTxId)`
    - `getIncomeSources()`, `saveIncomeSource(src)`, `deleteIncomeSource(id)`
  - **CSV review and goal:**
    - `getCsvReview(unresolvedOnly)`, `addCsvReview(row, candidateTxId)`, `resolveCsvReview(id, resolved)`
    - `getGoal()`, `saveGoal(goal|null)`
  - **App state:**
    - `getState(key)`, `setState(key, value)`
    - `tryLock(key, ttlMs)` → `boolean`, `unlock(key)`
    - `recordLogin(ok)`, `recentFailures(sinceIso)` → `number`
- Types (§5.4, camelCase):
  - `Tx = {id, accountId, source, date, authorizedDate, name, merchantName, originalDescription, amount, pfcPrimary, pfcDetailed, pending, pendingTransactionId, counterpartyName, hintCategory}`
  - `Account = {id, itemId, name, officialName, mask, type, subtype, role, currentBalance, availableBalance, isoCurrency, balanceAsOf, hidden}`
  - `Decision = {txId, sortState, userCategory, incomeSourceId, excluded}`

- [ ] **Step 1: Write the migration.**
  - Tables `fin_plaid_items`, `fin_accounts`, `fin_transactions`, `fin_decisions`,
    `fin_reimbursements`, `fin_income_sources`, `fin_csv_review`,
    `fin_savings_goal`, `app_state`, `app_login_attempts`, with the columns of
    §5.4 plus `fin_transactions.hint_category text`.
  - `fin_reimbursements.venmo_tx_id` is the primary key.
  - For every table: `enable row level security` and
    `revoke all ... from anon, authenticated`.
- [ ] **Step 2: Check what's in the old tables.**
  - Check the Supabase project `vkrtjpxltnupxuaczzpq` is `ACTIVE_HEALTHY` (MCP
    `get_project`).
  - Run `select count(*) from fd_transactions` and the same for `fd_exclusions`
    (MCP `execute_sql`). Record the counts for Task 10.
  - Apply the migration (MCP `apply_migration`).
- [ ] **Step 3: Write `test/schema.test.js`.**
  - It parses the SQL file.
  - Assert every `create table` name matches `/^(fin_|app_)/`.
  - Assert each table has a matching `enable row level security` and a revoke line.
  - Run: PASS.
- [ ] **Step 4: Supabase secret key.**
  - Luke runs `node scripts/set-env.js SUPABASE_SECRET_KEY`. This is a stub in
    this task: it prompts without echo and writes to `.env` only. Task 3 extends it.
  - `SUPABASE_URL` is `https://vkrtjpxltnupxuaczzpq.supabase.co`.
- [ ] **Step 5: Smoke test against the real database.**
  - Add `test/repo.int.test.js`, skipped unless `SUPABASE_SECRET_KEY` is set.
  - It round-trips `setState('t', {a:1})`, `getState('t')` and `tryLock` twice
    (true, then false).
  - Run: PASS.
- [ ] **Step 6:** Commit.

### Task 3: Crypto, sessions, secrets script

**Files:**
- Create: `lib/crypto.js`, `lib/session.js`, `scripts/set-env.js` (full)
- Test: `test/crypto.test.js`, `test/session.test.js`

**Interfaces:**
- Produces: `encrypt(plain: string) → 'v1:iv:tag:ct'` and `decrypt(enc) → string`.
  Both use base64 parts and the `TOKEN_ENC_KEY` env var (32 bytes base64). They
  throw on a wrong key, a tampered value, or an unknown version.
- Produces: `hashPassword(pw) → 'scrypt$N$r$p$salt$hash'` (N=32768, r=8, p=1,
  64-byte key) and `verifyPassword(pw, stored) → boolean` (constant-time).
- Produces: `signSession(nowMs) → cookieValue`, `verifySession(cookieValue, nowMs) → boolean`
  (HMAC-SHA256 over the base64url payload `{iat, exp}`, exp = iat + 14 days),
  `sessionCookie(value)` and `clearCookie()`. The last two return `Set-Cookie`
  strings with the flags from Global Constraints (`Max-Age=1209600` / `Max-Age=0`).
- Produces: `scripts/set-env.js NAME [--hash] [--generate]`:
  - prompts without echo, or with `--generate` makes 32 random bytes base64
  - with `--hash`, stores `hashPassword(input)`
  - writes to `.env` and pipes the value into `vercel env add NAME production`
    and `... preview`
  - never prints the value

- [ ] **Step 1: Write the failing tests.**
  - `decrypt(encrypt('access-sandbox-abc')) === 'access-sandbox-abc'`
  - two encrypts of the same plaintext differ
  - flipping one ciphertext char throws
  - decrypting under a different key throws
  - output starts with `v1:` and doesn't contain `access-`
  - `verifyPassword('pw', hashPassword('pw'))` is true, and false for `'pw2'`
  - `verifySession(signSession(t), t + 1000)` is true
  - false at `t + 14d + 1`
  - false when one payload char is altered or the signature comes from another `SESSION_SECRET`
  - `sessionCookie(v)` contains `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`
- [ ] **Step 2:** Run → FAIL (modules missing).
- [ ] **Step 3:** Implement with `node:crypto` (`createCipheriv('aes-256-gcm')`,
  `scryptSync`, `createHmac`, `timingSafeEqual`).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Set up Vercel access and secrets.** Needs Luke:
  - He runs `npx vercel login` once, then `npx vercel link`
    (project bank-brief-three).
  - Then `node scripts/set-env.js SESSION_SECRET --generate`, the same for
    `TOKEN_ENC_KEY` and `CRON_SECRET`, `APP_PASSWORD_HASH --hash` (Luke types the
    password), and `SUPABASE_SECRET_KEY`.
  - Plaid keys go in from `.env` with the same script. `PLAID_ENV=sandbox`.
  - Verify: `npx vercel env ls` lists all ten names for Production and Preview.
- [ ] **Step 6:** Commit the code (not `.env`).

### Task 4: Gate, middleware, login

**Files:**
- Create: `lib/gate.js`, `middleware.js`, `lib/http.js`, `api/login.js`,
  `api/logout.js`, `login.html`, `css/login.css`
- Modify: `vercel.json` (add `"functions":{"api/**/*.js":{"includeFiles":"lib/**"}}`
  if bundling misses `lib/`; check in step 6)
- Test: `test/gate.test.js`, `test/login.test.js`

**Interfaces:**
- Produces: `decide({pathname, method, cookie, authorization, now})` →
  `{action:'allow'} | {action:'deny404'} | {action:'unauthorized'} | {action:'redirect', location:'/login'}`.
  It is pure; `cookie` is the raw `bb_session` value or null.
- Produces (`lib/http.js`) for Node handlers `(req, res)`:
  - `json(res, status, body)`
  - `requireSession(req, res) → boolean`: sends 401 itself when false
  - `requireMutation(req, res) → boolean`: checks method POST/DELETE,
    `content-type: application/json`, and `Origin` host equal to the `Host` header;
    sends 403 when not
  - `readJson(req) → object`
- `middleware.js` runs on `matcher: '/:path*'`:
  - `allow` → return `undefined`
  - `unauthorized` → `new Response('{"error":"unauthorized"}', {status:401, headers:{'content-type':'application/json'}})`
  - `redirect` → `Response.redirect(new URL('/login', req.url), 302)`
  - `deny404` → 404

- [ ] **Step 1: Write the failing gate tests.**
  - No cookie:
    - `/` → redirect; `/index.html`, `/js/app.js`, `/css/styles.css` → redirect
    - `/api/data`, `/api/sync` (GET and POST), `/api/items`, `/api/csv`,
      `/api/decide`, `/api/link-token`, `/api/exchange` → unauthorized
    - `/login`, `/api/login`, `/css/login.css` → allow
  - `/api/cron/sync`: wrong or absent bearer → unauthorized; correct → allow.
  - Valid cookie: all of the above → allow.
  - Always 404, valid cookie or not: `/lib/session.js`, `/supabase/x.sql`,
    `/test/run.cjs`, `/docs/a.md`, `/scripts/set-env.js`, `/.env`, `/plaid-sandbox/x`.
  - An expired cookie behaves like no cookie.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `decide`, `middleware.js` and `lib/http.js`.
- [ ] **Step 4: Write `api/login.js` and its tests.**
  - It calls `requireMutation`, then refuses with 429
    `{"error":"locked"}` when `recentFailures(now − 15 min) ≥ 10`.
  - It verifies the password. On failure it waits ~1 s, calls
    `recordLogin(false)` and returns 401 `{"error":"wrong password"}`.
  - On success it calls `recordLogin(true)` and returns 204 with `Set-Cookie`.
  - `api/logout.js` → 204 with `clearCookie()`.
  - `login.html`: one password field and a submit button, styled with the existing
    tokens copied into `css/login.css`. It posts JSON and redirects to `/` on 204.
  - `test/login.test.js` drives the handler with a fake `repo`: 429 path, 401
    path, 204 path with the cookie header.
- [ ] **Step 5:** Run → PASS.
- [ ] **Step 6: Deploy a Preview and probe it.**
  - Push the branch.
  - From Luke's Chrome (signed into Vercel, not the app):
    - `fetch('/api/data')` → 401
    - opening `/` → lands on `/login`
    - `/lib/session.js` → 404
  - Log in → the app loads.
  - Check the Vercel function logs once for a sample error to confirm `lib/` is
    bundled.
- [ ] **Step 7:** Commit.

### Task 5: Logging, Plaid client, Link + exchange

**Files:**
- Create: `lib/log.js`, `lib/sources/plaid/client.js`, `api/link-token.js`, `api/exchange.js`
- Test: `test/log.test.js`, `test/exchange.test.js`

**Interfaces:**
- Produces: `log.info(msg, fields)` and `log.error(msg, err, fields)`.
  - Fields are filtered to the allowlist
    `['item_id','error_type','error_code','request_id','status','count','source','duration_ms']`.
  - From `err` it reads only those properties (including `err.body?.error_code`
    etc. on `PlaidError`).
  - Anything else is dropped.
- Produces: `plaid()` → a cached `PlaidClient`. The environment comes from
  `PLAID_ENV` (`sandbox` → `PlaidEnvironment.Sandbox`, `production` →
  `PlaidEnvironment.Production`); any other value throws.
- Produces: `POST /api/link-token {itemId?}` → `{link_token}`.
  - With `itemId`, it builds an update-mode token: decrypts that item's token
    server-side and passes `access_token`.
  - Without `itemId`, it builds a new-link token with the Global Constraints
    parameters plus `redirect_uri` when `PLAID_REDIRECT_URI` is set.
- Produces: `POST /api/exchange {public_token}` → `{itemId}`.
  - Steps: `item.exchangePublicToken` → `encrypt(access_token)` →
    `institutions.getById` for the name → `saveItem` → `accounts.get` →
    `upsertAccounts` with the inferred `role` (§5.4) → `syncItem` (Task 6).
  - The response never contains the token.

- [ ] **Step 1: Confirm the product string.** Query Context7 `/websites/plaid_api`
  for `link/token/create optional_products recurring transactions` and put the
  exact string in `client.js` as `OPTIONAL_PRODUCTS`.
- [ ] **Step 2: Write the failing tests.**
  - `log.error` with an error holding `config.headers['PLAID-SECRET']='s3cr3t'`
    and `body.error_code='ITEM_LOGIN_REQUIRED'`: the captured console output
    contains `ITEM_LOGIN_REQUIRED` and not `s3cr3t`.
  - Exchange handler with a fake plaid (returns `access_token:'access-sandbox-xyz'`)
    and a fake repo:
    - the saved item's `accessTokenEnc` starts with `v1:`
    - the JSON response body doesn't contain `access-`
  - Role inference:
    - `{type:'credit'}` → `credit`
    - institution `ins_132083` → `venmo`
    - name `'Venmo'` → `venmo`
    - `{type:'depository', subtype:'checking'}` → `checking`
    - anything else → `other`
- [ ] **Step 3:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 4:** Commit.

### Task 6: Sync engine, registry, sync endpoints, cron

**Files:**
- Create: `lib/sources/plaid/sync.js`, `lib/sources/index.js`, `api/sync.js`,
  `api/cron/sync.js`
- Modify: `vercel.json` (`"crons":[{"path":"/api/cron/sync","schedule":"0 11 * * *"}]`)
- Test: `test/sync.test.js`

**Interfaces:**
- Produces: `toTx(plaidTx) → Tx`:
  - `amount = -plaidTx.amount`
  - `merchantName = merchant_name`
  - `pfcPrimary/pfcDetailed` from `personal_finance_category`
  - `counterpartyName = counterparties?.[0]?.name`
  - `originalDescription = original_description`
- Produces: `syncItem({plaid, repo, itemId, now}) → {added, modified, removed, status}`.
- Produces: `plaidSource = { id:'plaid', domain:'finance', syncAll({now}), disconnect(itemId) }`.
- Produces: `sources: Source[]` = `[plaidSource]`.
- Produces: `GET /api/sync` → `{ lastSyncAt, stale, sources: [{id, lastSyncAt, running}] }`.
- Produces: `POST /api/sync` →
  - 200 `{results}`, or
  - 409 `{error:'sync running'}` when `tryLock('sync:'+id, 120000)` fails.
- `/api/cron/sync` runs the same `syncAll` per source after a bearer check. One
  source failing is logged and doesn't stop the others.

- [ ] **Step 1: Write the failing tests** with a scripted fake `plaid.transactions.sync`.
  - **Pagination:** two pages (`has_more:true` then `false`) → all added rows
    upserted, then `saveCursor` with the final `next_cursor`, called once, last.
  - **Mutation during pagination:** page 2 throws a `PlaidError` with
    `error_code:'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'` → restarts from
    the original cursor and completes; the cursor is saved once.
  - **Removed:** `removed:[{transaction_id:'t1'}]` → `deleteTransactions(['t1'])`
    after the upserts.
  - **Pending → posted:** added `{transaction_id:'p2', pending_transaction_id:'p1', amount:72}`
    when `p1` (amount 60) has a reimbursement → `moveTxReferences('p1','p2')` is
    called before `deleteTransactions(['p1'])`.
  - **Re-login needed:** `ITEM_LOGIN_REQUIRED` →
    `setItemStatus(itemId,'login_required','ITEM_LOGIN_REQUIRED')`, no cursor
    saved, returns `{status:'login_required'}`.
  - **Sign flip:** `toTx({amount:12.5})` gives `amount:-12.5`.
  - **After a successful sync:**
    - `accounts.get` → `upsertAccounts` with `balanceAsOf = now`
    - `transactions.getRecurring` → `setState('recurring:'+itemId, {inflow_streams, outflow_streams})`
    - a recurring error is logged and doesn't fail the sync
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3: Test the endpoint lock.** Two concurrent `POST /api/sync` with a
  fake repo whose `tryLock` succeeds once → statuses `{200, 409}`.
- [ ] **Step 4: Check cron behind Vercel Authentication.**
  - Crons only run on Production, so the cron schedule can't be tested on
    Preview.
  - Record this as a check for Task 16. Meanwhile, call `/api/cron/sync` on
    Preview with the bearer via `curl` + `x-vercel-protection-bypass` if Luke
    has created a bypass token; otherwise from Chrome devtools `fetch` with the
    `Authorization` header → 200.
- [ ] **Step 5:** Commit.

### Task 7: Money rules: classification

**Files:**
- Create: `lib/finance/rules.js`, `lib/finance/classify.js`
- Test: `test/classify.test.js`, `test/fixtures/money.js` (in-memory builders)

**Interfaces:**
- Produces (`rules.js`):
  - `CARD_PAYMENT_PATTERNS`: copy of `config.transfer.cardPaymentPatterns` plus
    `patterns`
  - `VENMO = /\bvenmo\b/i`
  - `VENMO_CASHOUT = /cash\s*-?out|transfer\s+to\s+bank|standard\s+transfer|instant\s+transfer/i`
  - `VENMO_FROM_BANK = /transfer\s+from\s+bank|add(ed)?\s+(money|funds)|top\s*-?\s*up/i`
  - `PFC_CATEGORY_MAP` (PFC detailed or primary → canonical category; detailed
    wins):
    - `FOOD_AND_DRINK_GROCERIES` → `groceries`
    - `FOOD_AND_DRINK` → `food`
    - `GENERAL_MERCHANDISE` → `shopping`
    - `TRANSPORTATION` → `transport`
    - `ENTERTAINMENT` → `entertainment`
    - `TRAVEL` → `travel`
    - subscription-type detailed codes → `subscriptions` (confirm the exact codes
      against Plaid's PFC taxonomy via Context7 `/websites/plaid_api`)
    - `BANK_FEES` → `fees`
    - default (incl. `PERSONAL_CARE` and `RENT_AND_UTILITIES`) → `other`
  - `SPENDING_PFC_PRIMARIES`: the primaries above except INCOME, TRANSFER_*,
    LOAN_PAYMENTS and BANK_FEES
- Produces (`classify.js`):
  `classify({transactions, accounts, decisions, reimbursements, incomeSources}) → { rows: Row[], fees: Row[] }`.
  - `Row = Tx & { kind, category, incomeSourceId, incomeSourceName, net, reason, pairId }`
  - `kind` ∈ `income|spending|refund|transfer|to_sort|ignored|excluded`
  - `net`:
    - income → +amount
    - spending → spend magnitude after reimbursements, ≥ 0
    - refund → −amount (negative spend)
    - all other kinds → 0
  - A fee row has `id 'fee:'+outflowId`, `kind 'spending'`, `category 'fees'`,
    the merchant `'Venmo instant transfer fee'`, the inflow side's date, and
    `net` = the difference.
- CSV rows map into the same rules through fields the CSV path sets (Task 10):
  - `hintCategory`
  - `pfcPrimary`: `'INCOME'` for payroll-hinted rows; `'TRANSFER_IN'`/`'TRANSFER_OUT'`
    for rows the old classifier called transfers
  - `pfcDetailed`: `'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'` for card payments

The rule order is exactly §6, rules 1, 3–12. Rule 2 is gone because partial CSV
rows live only in `fin_csv_review` until resolved (Task 10).

- [ ] **Step 1: Write the failing tests**, one `test()` per case. Accounts:
  `chk` (checking), `cc` (credit), `ven` (venmo).
  - **Card payment:**
    - `chk −500 LOAN_PAYMENTS_CREDIT_CARD_PAYMENT 12-10` and
      `cc +500 'Payment Thank You' 12-10` → both `transfer`
    - spending and income totals are equal with and without them
  - **Card payment, card not linked:** only the `chk` side → `transfer`.
  - **Venmo cashout pair:** `ven −100 'Transfer to bank' 12-05` and
    `chk +100 'VENMO CASHOUT' 12-06` → both `transfer`, same `pairId`.
  - **Instant transfer with fee:** `ven −100 'Instant transfer' 12-05` and
    `chk +98.25 'VENMO CASHOUT' 12-05` → both `transfer`, plus one fee row,
    `net 1.75`, category `fees`.
  - **Beyond tolerance:** `ven −100` and `chk +97` → not paired.
  - **Outside window:** `ven −100 12-01` and `chk +100 12-05` → not paired.
  - **Cashout unpaired:** `chk +100 'VENMO CASHOUT'` alone → `transfer`.
  - **Funding match:** `chk −40 'VENMO PAYMENT' 12-03` and
    `ven −40 counterparty 'Sam' 12-03` → `chk` is `transfer`, `ven` is
    `spending 40`.
  - **Venmo debit with no Venmo side:** `chk −40 'VENMO PAYMENT'` alone →
    `spending`, reason contains `no matching Venmo record`.
  - **Incoming Venmo:** `ven +20 counterparty 'Alex' memo 'pizza'` → `to_sort`,
    net 0. With `sortState 'income'` → `income 20`; with `'ignored'` →
    `ignored`; with a reimbursement → `ignored`.
  - **Reimbursement reduces charge:** `chk −60 'PIZZA PLACE'` plus a $20 linked
    Venmo → that charge's `net 40`. With $70 linked across two Venmos → net 0
    (floored).
  - **Two identical charges:** two `chk −4.33 'Starbucks'` the same day and one
    `ven +4.33` from the bank → at most one pairs.
  - **Refunds:** `cc +25 FOOD_AND_DRINK` → `refund`, `net −25`, category
    `food`. `chk +25 GENERAL_MERCHANDISE` → `refund` (rule 9).
  - **Checking deposits:** `chk +2000 INCOME_WAGES` → `income`.
    `chk +150 TRANSFER_IN` unpaired, no source → `to_sort`. `chk +5 OTHER` →
    `to_sort`.
  - **Excluded:** `decisions.excluded` → `excluded`, net 0, whatever else applies.
  - **Category precedence:** a `userCategory` on a spending row overrides PFC,
    which overrides `hintCategory`, which overrides `'other'`.
  - **Pending:** a pending spending row is counted (net > 0).
- [ ] **Step 2:** Run → FAIL. Implement. Pairing is greedy by smallest date
  gap, then smallest amount gap, and each id is used once. Dates are compared as
  day numbers from `Date.UTC` on the parsed parts. Run → PASS.
- [ ] **Step 3:** Commit.

### Task 8: Income sources, sorting, link validation

**Files:**
- Create: `lib/finance/sort.js`
- Modify: `lib/finance/classify.js` (rule 11 source matching)
- Test: `test/sort.test.js`, plus cases added to `test/classify.test.js`

**Interfaces:**
- Produces: `payerKey(tx) → string`: lowercase merchantName, else name, with
  digits, `#`, `*` and runs of whitespace stripped.
- Produces: `newIncomeSource(tx, name) → {name, payerKey, accountId, amountMin: amount*0.75, amountMax: amount*1.25}`.
- Produces: `suggestCharges(venmoRow, rows, limit=5) → [{txId, score, remaining}]`.
  - Candidates are `spending` rows on non-venmo accounts, dated within
    [deposit − 7 days, deposit date], with `|amount| > deposit` and
    `remaining ≥ deposit`. `remaining` = |amount| − linked reimbursements.
  - Ranking: memo/counterparty token overlap with merchant name first, then date
    closeness, then the smallest amount.
- Produces: `validateLink(venmoRow, chargeRow, rows) → {ok:true} | {ok:false, reason, remaining}`.

- [ ] **Step 1: Write the failing tests.**
  - **Pizza:** `chk −60 'Pizza Palace' 12-10`, `chk −80 'Shell' 12-11`,
    `ven +20 memo 'pizza' 12-12` → first suggestion is the pizza row.
  - **Window:** a charge on 12-04 for a deposit on 12-12 is excluded (8 days);
    12-05 is included.
  - **No memo:** suggestions are ordered by date closeness.
  - **Too much:** `validateLink` of a $50 Venmo to a −60 charge that already has
    a $20 link → `{ok:false, remaining:40}`.
  - **Income source:**
    - naming `chk +2000 'T-HOUSE PAYROLL 1234'` "T-house paycheck" creates a band
      1500–2500
    - a later `+2100 'T-HOUSE PAYROLL 9981'` → `incomeSourceName 'T-house paycheck'`
    - `+3000` from the same payer → "Other income"
    - a per-transaction `incomeSourceId` override wins
  - **Dangling references:** a reimbursement whose charge id doesn't exist is
    ignored and nothing throws.
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3:** Commit.

### Task 9: Dashboard aggregation

**Files:**
- Create: `lib/finance/dashboard.js`
- Test: `test/dashboard.test.js`

**Interfaces:**
- Consumes: `Row[]` from `classify` (rows plus fees), `Account[]`, recurring
  snapshots, the goal, and income sources.
- Produces: `buildDashboard({rows, accounts, recurring, goal, month:'YYYY-MM', today:'YYYY-MM-DD'}) → Dashboard`.
  Every figure is `Fig = {total:number, txIds:string[]}`.

```
Dashboard = {
  income:   { month: Fig, ytd: Fig, bySource: [{name, fig}], byMonth: [{month, fig}] },  // Jan..selected month
  spending: { monthly: [{month, fig}] /*12*/, weekly: [{weekStart, fig}] /*26*/,
              byCategory: [{category, fig}], vsLast: { total:{cur:Fig, prev:Fig},
              byCategory:[{category, cur:Fig, prev:Fig}] } },
  merchants:{ month: [{merchant, fig, visits}], year: [...] },        // sorted by total desc
  subscriptions: { items:[{name, monthly, nextDate, streamId, txIds}], totalMonthly, source:'plaid'|'fallback' },
  balances: [{accountId, name, mask, role, current, available, asOf}],
  goal: null | { name, target, startDate, saved: Fig, pct } }        // pct clamped 0..100
```

- [ ] **Step 1: Write the failing tests.**
  - **Sums:** for every `Fig`, `total` equals the sum of `net` over `txIds`
    (helper that walks the object).
  - **Boundaries:** in `TZ=America/Los_Angeles`, `'2026-03-01'` lands in
    `2026-03`, and in the week starting Monday `'2026-02-23'`.
  - **Weekly and monthly series:** `weekly.length === 26` and the last
    `weekStart` is the Monday on or before the selected month's end (or `today`
    if earlier). `monthly.length === 12`.
  - **Month vs last:** for `2026-12`, `prev` covers `2026-11`. For `2026-01`,
    `prev` covers `2025-12`.
  - **Merchants:** `visits` counts spending rows (not refunds). A Venmo spending
    row ranks under `counterpartyName`.
  - **Subscriptions from Plaid:** an outflow stream
    `{frequency:'BIWEEKLY', last_amount:{amount:10}, is_active:true, status:'MATURE', predicted_next_date:'2026-12-30'}`
    → `monthly 21.67` (10×26/12, rounded to cents), `nextDate '2026-12-30'`.
    `TOMBSTONED` or inactive streams are excluded.
  - **Subscriptions fallback:** used when the recurring snapshot is empty. Three
    `−15.49 'Netflix'` charges 30 days apart → one item, `source 'fallback'`.
  - **Goal:** `{target:1000, startDate:'2026-11-01'}`, income 3000, spending 2500
    since then → `saved.total 500`, `pct 50`. Negative saved → `pct 0`.
  - **Empty input** (no rows, accounts, recurring or goal): no `NaN` anywhere
    (walk and assert), `goal === null`.
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3: Add `GET /api/data?month=YYYY-MM`.** It returns the following,
  using explicit field picks only:
  - `{ dashboard, rows, accounts, items, toSort, csvReview, incomeSources, categories, lastSyncAt }`
  - `rows`: id, accountId, date, name, merchantName, counterpartyName, memo,
    amount, pending, kind, category, net, reason, incomeSourceName, pairId,
    linkedTo, reimbursedBy
  - `toSort`: the `to_sort` rows, each with `suggestions`
  - `items`: no secret fields
- [ ] **Step 4: Test the response contents.** `test/data.test.js` calls the
  handler with a fake repo whose item has `accessTokenEnc:'v1:...'` and asserts
  the serialised body doesn't contain `v1:` or `accessToken`. Run → PASS.
- [ ] **Step 5:** Commit.

### Task 10: CSV import, duplicate review, old data

**Files:**
- Create: `lib/finance/csv-import.js`, `api/csv.js`, `scripts/migrate-old-supabase.js`
- Test: `test/csv-import.test.js`

**Interfaces:**
- Consumes: rows from the browser's existing `FD.parse` + `FD.classify`, sent as
  `{date, description, merchant, amount, kind, category, isCardPayment, dedupeKey}`.
- Produces: `matchCsvRows(csvRows, existingTxs, accountId) → { insert: Tx[], present: [{row, txId}], review: [{row, candidateTxId}] }`.
  - **Full match:** same account, same amount to the cent, `date` equal to the
    existing `date` or `authorizedDate`, and the merchant matches.
  - **Merchant match:** normalised names are equal, one contains the other, or
    they share a token of ≥ 4 letters.
  - **Partial match:** same amount and (date within 3 days and no merchant
    match, or merchant match with dates 1–3 days apart).
  - Each existing tx is consumed by at most one CSV row.
  - CSV rows already present by `csv:<dedupeKey>` id go to `present`.
  - Old category keys from the browser classifier are remapped (`food & drink` →
    `food`, `personal` → `other`) before storing `hintCategory`.
  - Field mapping for inserted rows:
    - `id 'csv:'+dedupeKey`, `source 'csv'`, `hintCategory = category`
    - `pfcPrimary`:
      - `'INCOME'` when the description matches `config.income.patterns`
        (the browser sends `incomeHint:true`)
      - `'TRANSFER_IN'`/`'TRANSFER_OUT'` when `kind==='transfer'`
    - `pfcDetailed 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'` when `isCardPayment`
- Produces: `POST /api/csv {accountId | newAccountName, rows}` →
  `{inserted, present:[{date, description, amount}], review:n}`. A new CSV-only
  account gets `id 'csv:'+slug`, `role` from the name (as in Task 5's role
  inference).
- Produces: `POST /api/decide {type:'csvReview', id, resolution:'kept'|'duplicate'}`.
  `kept` inserts the row; both resolve it. The route itself is in Task 11.

- [ ] **Step 1: Write the failing tests.**
  - **Exact match:** a Plaid `−12 'McDonalds' 12-07` and CSV `−12.00 'MCDONALD'S F1234' 12-07`
    → `present`.
  - **Next-day date:** CSV dated 12-08 → `review`.
  - **Different merchant:** same amount and date, merchant `'Shell'` → `review`.
  - **New:** a new amount → `insert`.
  - **Two identical CSV rows** against one Plaid row → one `present`, one `review`.
  - **Nothing dropped:** `insert + present + review` counts equal the input count.
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3: Old data, only if Task 2 counted rows > 0.**
  - `scripts/migrate-old-supabase.js --dry-run` reads `fd_transactions` and
    `fd_exclusions` with the secret key, groups by `account`, and prints counts
    per account plus what `matchCsvRows` would do.
  - **Show Luke the counts.**
  - Without `--dry-run` it imports into CSV-only accounts and carries exclusions
    over as `fin_decisions.excluded`.
  - Verify: count of `fin_transactions where source='csv'` equals inserted.
  - Then, only after Luke confirms, apply a migration that runs
    `drop table fd_exclusions, fd_transactions` and delete the old Auth user (MCP).
- [ ] **Step 4:** Commit.

### Task 11: Decisions and items endpoints

**Files:**
- Create: `api/decide.js`, `api/items.js`
- Test: `test/decide.test.js`, `test/items.test.js`

**Interfaces:**
- Produces: `POST /api/decide` with one of:
  - `{type:'sort', txId, action:'link', chargeTxId}`: runs `validateLink` first;
    returns 422 with `{reason, remaining}` on failure
  - `{type:'sort', txId, action:'income'|'ignore'|'undo'}`
  - `{type:'category', txId, category}`: the category must be in the canonical
    `order`
  - `{type:'exclude', txId, excluded}`
  - `{type:'incomeName', txId, name, applyToSimilar}`: creates a source and sets
    this tx's override; with `applyToSimilar`, it also widens an existing
    same-payer source's band to include the amount
  - `{type:'incomeSource', id, name?|delete}`
  - `{type:'goal', goal:{name, target}|null}`: `startDate` = today on create,
    kept on edit
  - `{type:'accountRole', accountId, role}`
  - `{type:'csvReview', id, resolution}`
  - Every branch calls `requireMutation`. The response is 204 or `{ok:true}`.
- Produces: `GET /api/items` → `[{itemId, institutionName, status, errorCode, lastSyncedAt, accounts:[{id, name, mask, role, hidden}]}]`.
- Produces: `DELETE /api/items {itemId}`: `item.remove` (a Plaid error
  `ITEM_NOT_FOUND` is treated as already gone), then `deleteItemCascade`.

- [ ] **Step 1: Write the failing tests** with a fake repo:
  - link over the remaining amount → 422
  - `undo` clears `sortState` and removes the reimbursement
  - unknown category → 400
  - a missing Origin → 403
  - after `DELETE /api/items`, no reimbursement or decision references a
    transaction of that item (checked in the fake repo state), and
    `getItems()` no longer lists it
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3:** Commit.

### Task 12: Frontend shell: router, shared UI, API client, Settings, Health placeholder

**Files:**
- Create:
  - `js/router.js`, `js/api.js`
  - `js/ui/charts.js` (moved from `js/charts.js`), `js/ui/drawer.js`, `js/ui/components.js`
  - `js/settings.js`, `js/health.js`
  - `css/finance.css`, `oauth-return.html`
  - `fonts/InterVariable.woff2`, `fonts/OFL.txt`
- Delete: `js/store.js`, `js/supabase.config.js`, `js/charts.js`
- Modify:
  - `index.html`, `js/app.js` (split; see Task 13), `vercel.json` (CSP)
  - `css/styles.css`: rewritten onto Palette A tokens and building blocks, plus
    the `[data-theme="light"]` overrides
  - `js/config.js`:
    - new category `order`, labels and colours for both themes
    - `cardCategoryMap` and `merchantMap` moved to the new keys
  - `test/run.cjs`: legacy expectations updated to the new keys:
    - Equinox → `other`
    - Walgreens → `other`
    - Delta (card "Travel") → `travel`

**Interfaces:**
- Produces: `FD.router.register(section:{id, label, tabs:[{id, label, render(el, ctx)}] | null, render?})`.
  - Routes: `#/finance/dashboard` (default), `#/finance/ledger`,
    `#/finance/to-sort`, `#/health`, `#/settings`.
  - The top bar renders sections as tabs (**Finance · Health**), a gear for
    Settings, a To sort badge, and "Synced 2h ago · Refresh".
- Produces: `FD.api.get(path)` / `FD.api.post(path, body)` / `FD.api.del(path, body)`.
  A 401 response sends the browser to `/login`.
- Produces: `FD.ui.charts.{donut, bars, lines, stack}`. They keep their current
  signatures, plus `opts.formatX(key)`; `charts.js` no longer calls
  `FD.trends.monthLabel`.
- Produces: `FD.ui.drawer.open({title, total, rows:[{date, merchant, account, amount, net, reason, kind}]})`.
  The footer shows Σ net, which equals `total`.
- Produces (`FD.ui.components`): `statTile(label, value, onClick)`,
  `card(title, bodyEl)` and `emptyState(text)`, styled with the existing classes.
- Produces: `FD.plaidLink.open({itemId?})`. It loads the Link script once,
  requests `/api/link-token`, and on success posts `/api/exchange` (new) or
  `/api/sync` (update mode), then reloads data.
- Charts are restyled per spec §8.1:
  - line: stroke 3, gradient area 0.32 → 0
  - donut: inner radius 72%, 1.5° gaps, no stroke
  - `--grid` gridlines
  - colours read from config for the active theme, re-rendered on theme switch
- Settings sections:
  - **Connections → Plaid:** items, status, accounts with role select, Link new,
    Re-login (when `login_required`), Unlink with confirm text that includes
    "On Plaid's Trial plan this does not free one of your 10 connection slots".
  - **Finance:** savings goal form, income sources list.
  - **Appearance:** Dark / Light switch.
  - **Sign out.**
- The Health page is one card: "Health — coming later. WHOOP and habits will
  live here."

- [ ] **Step 1: Run the colour check. Flag only; stop for Luke.**
  - Load the `dataviz` skill.
  - Run its palette validator over the design's 8 category colours,
    `--income`/`--spending`, and a `fees` candidate (start with `#FB923C`), in
    both themes. The rules: lightness band, chroma floor, ≥3:1 against `--card`,
    adjacent colour-blind separation.
  - **Do not change any design colour.** Report the failing pairs and suggested
    alternatives to the controller, who brings them to Luke.
  - Continue with the design values (and the candidate `fees` colour) until Luke
    answers.
- [ ] **Step 1b: Theme, font and config.**
  - Rewrite `css/styles.css` onto the Palette A tokens.
  - Download `InterVariable.woff2` and `OFL.txt` from the latest
    `github.com/rsms/inter` release into `fonts/`, with an `@font-face`. No
    `@import` from Google.
  - Move `js/config.js` and `test/run.cjs` to the new category keys.
  - Run `npm test` → all legacy checks pass with the updated expectations.
- [ ] **Step 2: Implement the shell.**
  - Move charts. Write the router, api client, drawer and Settings.
  - Update the CSP:
    - `script-src 'self' https://cdn.plaid.com`
    - `frame-src https://cdn.plaid.com`
    - `connect-src 'self'` plus the Plaid origins required by Plaid's current CSP
      doc (query Context7 `/websites/plaid_api` "Content Security Policy Link")
    - Supabase removed
- [ ] **Step 3: Add a test for the router.** `test/router.test.js` loads
  `js/router.js` in `vm` (as `run.cjs` does) and asserts:
  - `parse('#/finance/ledger')` → `{section:'finance', tab:'ledger'}`
  - `parse('')` → finance/dashboard
  - `parse('#/health')` → `{section:'health'}`
  - an unknown route → finance/dashboard
- [ ] **Step 4: Check it in the browser.**
  - Push. On the Preview in Chrome:
    - each route renders
    - Settings Link opens Plaid Link (Sandbox)
    - linking First Platypus Bank (`user_good`/`pass_good`) lists accounts
    - the console shows no CSP errors (`read_console_messages` pattern `Content Security Policy`)
  - Take screenshots.
- [ ] **Step 5:** Commit.

### Task 13: Finance pages: Dashboard, Ledger, To sort, CSV dialog

**Files:**
- Create: `js/finance/dashboard.js`, `js/finance/ledger.js`, `js/finance/to-sort.js`,
  `js/finance/csv-upload.js`
- Modify: `js/app.js` (shrinks to boot + data load + stale-sync check), `index.html`
- Delete: `js/trends.js` (its helpers are absorbed by the server dashboard),
  the old dashboard/trends markup

**Interfaces:**
- Consumes: the `GET /api/data` shape (Task 9), `FD.ui.*`, `FD.router`, `FD.api`.
- Boot sequence:
  1. `GET /api/sync`; if `stale`, show "Syncing…", `POST /api/sync`
     (409 → retry after 5 s, at most 3 times).
  2. `GET /api/data?month=`.
  3. Render.
- Dashboard (§8), top to bottom, with a month select at the top. Every `Fig`
  is clickable → `drawer.open` with its `txIds` resolved from `rows`. Chart
  segments, bars and points open the drawer too.
  - **Income:** two stat tiles, source list, `bars` by month.
  - **Spending:** `lines` with a Weekly/Monthly toggle, `donut` by category, and
    a vs-last-month table (total + categories, Δ$ and Δ%).
  - **Where it goes:** merchants list with This month / This year toggle and
    visits; subscriptions strip with total.
  - **Where I stand:** balances (credit shown as "owed"), goal bar or "Set a
    savings goal" link to Settings.
- Ledger: the existing table, fed from `rows`.
  - Adds a `kind` badge, pending marker, `reason` on hover, the category select
    for spending rows, and the existing ✕/↺ (now `decide exclude`).
  - Transfer rows keep the existing "Paid card — $X" marker style.
  - "Name this income" on income rows → `decide incomeName`.
- To sort: cards per §7.
  - Venmo/unknown deposits: suggestion, Link / Pick another (searchable list of
    spending rows) / Income / Ignore.
  - CSV review: the row next to the candidate, Duplicate / Keep both.
  - A 422 shows "Only $X left on that charge".
- CSV dialog: the existing drop zone plus an account picker (linked accounts
  plus "New CSV-only account: name"). It posts `/api/csv` and shows a report
  listing "Already present (N)" rows and "Sent to To sort (N)".
- Browser migration (§9.5): if `localStorage['fd.transactions.v1']` has rows, a
  banner offers the move through `/api/csv` (new account "Imported from
  browser"). On success, clear the old keys.

- [ ] **Step 1: Add a test for the drawer data.** `test/drawer-data.test.js`
  (vm-loaded `js/finance/dashboard.js` helper `rowsFor(fig, rowsById)`) asserts
  the order is by date descending and the Σ net equals `fig.total`.
- [ ] **Step 2:** Implement the pages with the Palette A building blocks:
  - income and spending big numbers use `.hero-number.income` / `.spending`
  - merchant ranks use `.bar-track`/`.bar-fill` with `--c` = the category colour
  - section cards use `.card`, and headings use `.label`

  New rules go in `css/finance.css`, using tokens only (no raw hex outside
  config and the theme).
- [ ] **Step 3: Check it in the browser.** On the Preview with the First Platypus
  item:
  - each section renders with numbers
  - clicking each figure opens a drawer whose footer equals the figure
  - the Weekly/Monthly toggle works
  - CSV upload of `sample/chase-checking.csv` into a new CSV-only account shows
    the report
  - Screenshots of all four sections in dark and light mode.
- [ ] **Step 4:** Commit.

### Task 14: Sandbox fixtures and the money evidence

**Files:**
- Create: `test/fixtures/sandbox-bank.json`, `test/fixtures/sandbox-venmo.json`,
  `scripts/sandbox-seed.js`, `test/fixtures-expected.test.js`

**Interfaces:**
- Fixture format: Plaid's custom Sandbox user config (confirm the schema via
  Context7 `/websites/plaid_api` "sandbox custom user override_password config
  transactions").
- `scripts/sandbox-seed.js` calls `plaid.sandbox.createPublicToken({institution_id:'ins_109508', initial_products:['transactions'], options:{override_username:'user_custom', override_password: JSON.stringify(fixture), transactions:{days_requested:730}}})`
  for each fixture, then the same exchange path as `/api/exchange` (import the
  shared function from `api/exchange.js`; don't duplicate it). Then it sets the
  Venmo account's role to `venmo`.

Fixture content. Dates are relative to the 1st of the current month (M); the
seed rewrites them to real dates.

| Account | Txs |
|---|---|
| Checking | +2000 `T-HOUSE PAYROLL` M+0 and M−14 · −60 `PIZZA PALACE` M+2 · −500 `Payment to Chase card` (LOAN_PAYMENTS_CREDIT_CARD_PAYMENT) M+5 · +100 `VENMO CASHOUT` M+6 · +98.25 `VENMO CASHOUT` M+8 · −40 `VENMO PAYMENT` M+9 · −15.49 `NETFLIX` M+1, M−29, M−59 |
| Credit card | −120 `WHOLE FOODS` M+3 · −35 `UBER` M+4 · +500 `Payment Thank You` M+5 · +25 refund `UBER` M+7 |
| Venmo | +20 from `Alex` memo `pizza` M+4 · −100 `Transfer to bank` M+6 · −100 `Instant transfer` M+8 · −40 to `Sam` memo `climbing` M+9 |

- [ ] **Step 1: Write `test/fixtures-expected.test.js`.** It runs `classify` and
  `buildDashboard` on the fixture rows (converted with `toTx`) for month M and
  asserts the hand-computed values:
  - **Income for M** = 2000 (one payroll in M). The cashouts are not income; the
    Alex Venmo is `to_sort`.
  - **Spending for M** = 60 + 120 + 35 − 25 + 15.49 + 40 + 1.75 (fee) = **247.24**.
  - The card payment pair and both cashout pairs are `transfer`.
  - Removing the card payment pair and the exact $100 cashout pair (4 rows) from
    the input leaves income and spending unchanged. That is the Done-when check.
  - After applying the `link Alex→PIZZA PALACE` decision: pizza `net` = 40 and
    spending = **227.24**.
- [ ] **Step 2:** Run → PASS. If it fails, fix the rules, not the expected numbers.
- [ ] **Step 3: Seed the real Sandbox.**
  - Run `node scripts/sandbox-seed.js` against Preview env (`vercel env pull`).
  - Load the Preview dashboard in Chrome and screenshot it.
  - Show the income/spending tiles equal 2000 / 247.24.
  - Open the transfer rows' drawer.
  - In To sort, Alex's $20 suggests PIZZA PALACE. Link it, then screenshot pizza
    net $40 and spending 227.24.
- [ ] **Step 4:** Commit.

### Task 15: Leak scan and logged-out evidence

**Files:**
- Create: `scripts/leak-scan.js`

**Interfaces:**
- `node scripts/leak-scan.js [--responses dir] [--logs file]` builds its
  patterns from:
  - the `.env` values of `PLAID_SECRET`, `PLAID_CLIENT_ID`,
    `SUPABASE_SECRET_KEY`, `SESSION_SECRET`, `TOKEN_ENC_KEY` and `CRON_SECRET`
  - the regexes `/access-(sandbox|production)-[0-9a-f-]+/` and `/v1:[A-Za-z0-9+/=]+:/`

  It never prints a pattern, only `pattern #n (<name>): <hits>`. It scans:
  1. every file the middleware would serve (everything except denied prefixes)
  2. `git log -p --all` output
  3. saved response bodies
  4. a logs file

  It exits 1 on any hit.

- [ ] **Step 1: Prove the scanner works.** Run it against a temp dir containing
  a fake `access-sandbox-0000-test` → exit 1. Against the repo → exit 0.
- [ ] **Step 2: Capture a full session's network responses.**
  - Use Chrome on the Preview: Link, sync, data, To sort actions, Settings.
  - Collect the response bodies with `read_network_requests` / a `javascript_tool`
    fetch replay of every `/api` GET into `scratchpad/responses/`.
  - `npx vercel logs <preview-url> > scratchpad/logs.txt`.
  - Run the scanner with both → exit 0. Keep the output for the report.
- [ ] **Step 3: Logged-out evidence on the Preview.**
  - **Layer 1:** `curl -sI <preview>/` and `curl -s -o /dev/null -w '%{http_code}' <preview>/api/data`
    → Vercel's 401 or redirect to the Vercel login.
  - **Layer 2:** in Chrome, signed into Vercel, after `POST /api/logout`:
    - a `fetch` of each `/api/*` route (GET and POST) → 401 JSON
    - navigating to `/`, `/js/app.js` and `#/health` → `/login`
    - `/lib/crypto.js` → 404
  - Record a table of route → status, and a GIF (`gif_creator`, `logged_out_checks.gif`).
- [ ] **Step 4:** Commit the script.

### Task 16: Release to production

- [ ] **Step 1:** `npm test` all green. Run the `superpowers:requesting-code-review`
  whole-branch review and fix its findings.
- [ ] **Step 2: Ask Luke for the go-ahead to merge into `main` and push.** This
  deploys `bank-brief-three.vercel.app`.
- [ ] **Step 3: After the deploy:**
  - Repeat Task 15 step 3 against the live URL.
  - Log in and confirm the dashboard renders. Sandbox data is shared with
    Preview: same DB, same `PLAID_ENV=sandbox`.
  - Check `npx vercel crons ls` / the dashboard for the cron job. After its first
    run (or a manual trigger from the Vercel dashboard), check `app_state`
    `last_sync_at:plaid` updated.
  - If Vercel Authentication blocked it, tell Luke the options from spec §5.5.
- [ ] **Step 4: Report to Luke.** Every Done-when item with its evidence
  (screenshots, status tables, scanner output). Plus the reminders:
  - rotate the Plaid secret before Production
  - set `PLAID_REDIRECT_URI` and register it in the Plaid dashboard
  - the Trial plan's 10-Item cap
