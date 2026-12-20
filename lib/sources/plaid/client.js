import { PlaidClient, PlaidEnvironment } from 'plaid';

// Confirmed against the plaid v53 SDK `Products` enum. Context7's current
// link/token/create docs do not list it among optional_products values.
export const OPTIONAL_PRODUCTS = ['recurring_transactions'];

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
