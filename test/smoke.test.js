import { test } from 'node:test';
import assert from 'node:assert/strict';

test('plaid SDK exposes PlaidClient', async () => {
  const plaid = await import('plaid');
  assert.equal(typeof plaid.PlaidClient, 'function');
});
