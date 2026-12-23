// Creates the custom Sandbox items from test/fixtures/sandbox-*.json.
//   node scripts/sandbox-seed.js --dry-run   only asks Plaid Sandbox for public tokens (no exchange, no DB)
//   node scripts/sandbox-seed.js             links both through the real exchange path, sets the Venmo role
// Needs PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV=sandbox; a real run also needs the Supabase and TOKEN_ENC_KEY vars.
// Never prints a public token, an access token or any secret.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dayNum } from '../lib/finance/rules.js';

const FIXTURES = [
  { name: 'bank', file: 'test/fixtures/sandbox-bank.json' },
  { name: 'venmo', file: 'test/fixtures/sandbox-venmo.json' },
];
const root = fileURLToPath(new URL('..', import.meta.url));
const INSTITUTION = 'ins_109508';

export const loadFixture = (file) => JSON.parse(readFileSync(root + file, 'utf8'));

// Fixture dates are "M+n" / "M-n": n days from M, the 1st of the month `month` ("YYYY-MM").
export function resolveDate(token, month) {
  const m = /^M([+-]\d+)$/.exec(token);
  if (!m) return token;
  return new Date((dayNum(month + '-01') + Number(m[1])) * 86400000).toISOString().slice(0, 10);
}

export function resolveFixture(fixture, month) {
  const f = structuredClone(fixture);
  for (const a of f.override_accounts) {
    for (const t of a.transactions || []) {
      t.date_transacted = resolveDate(t.date_transacted, month);
      t.date_posted = resolveDate(t.date_posted, month);
    }
  }
  return f;
}

const countOf = (f) => ({
  accounts: f.override_accounts.length,
  transactions: f.override_accounts.reduce((n, a) => n + (a.transactions || []).length, 0),
});

function publicTokenRequest(fixture) {
  return {
    institution_id: INSTITUTION,
    initial_products: ['transactions'],
    options: {
      override_username: 'user_custom',
      override_password: JSON.stringify(fixture),
      transactions: { days_requested: 730 },
    },
  };
}

async function main() {
  try { process.loadEnvFile(root + '.env'); } catch { /* env may already be set */ }
  const dry = process.argv.includes('--dry-run');
  const month = new Date().toISOString().slice(0, 7);
  const { plaid } = await import('../lib/sources/plaid/client.js');
  const client = plaid();
  let failed = false;

  let deps = null;
  if (!dry) {
    const [{ repo }, { exchangePublicToken }, { syncItem }] = await Promise.all([
      import('../lib/finance/repo.js'),
      import('../api/exchange.js'),
      import('../lib/sources/plaid/sync.js'),
    ]);
    deps = { repo, exchangePublicToken, syncItem };
  }

  for (const { name, file } of FIXTURES) {
    const fixture = resolveFixture(loadFixture(file), month);
    const c = countOf(fixture);
    try {
      const created = await client.sandbox.createPublicToken(publicTokenRequest(fixture));
      if (dry) {
        console.log(`${name}: ok, fixture accounts=${c.accounts} transactions=${c.transactions}`);
        continue;
      }
      const now = () => Date.now();
      const { itemId } = await deps.exchangePublicToken({
        plaid: client, repo: deps.repo, publicToken: created.public_token, now,
        syncItem: (id) => deps.syncItem({ plaid: client, repo: deps.repo, itemId: id, now }),
      });
      if (name === 'venmo') {
        const accts = (await deps.repo.getAccounts()).filter((a) => a.itemId === itemId);
        for (const a of accts) await deps.repo.setAccountRole(a.id, 'venmo');
        console.log(`${name}: linked, accounts set to venmo=${accts.length}`);
      } else {
        console.log(`${name}: linked, fixture accounts=${c.accounts} transactions=${c.transactions}`);
      }
    } catch (err) {
      failed = true;
      const b = err && err.response && err.response.data;
      console.log(`${name}: FAILED error_code=${b?.error_code ?? 'n/a'} error_type=${b?.error_type ?? 'n/a'}`);
    }
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
