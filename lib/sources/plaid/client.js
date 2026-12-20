import { PlaidClient, PlaidEnvironment } from 'plaid';

// Recurring transactions needs no Link product: /transactions/recurring/get works on a plain transactions Item (verified 2026-12-20).

let cached;
export function plaid() {
  if (cached) return cached;
  const env = process.env.PLAID_ENV;
  const environment = env === 'sandbox' ? PlaidEnvironment.Sandbox
    : env === 'production' ? PlaidEnvironment.Production : null;
  if (!environment) throw new Error('PLAID_ENV must be sandbox or production');
  cached = new PlaidClient({
    clientId: process.env.PLAID_CLIENT_ID,
    secret: process.env.PLAID_SECRET,
    environment,
  });
  return cached;
}
