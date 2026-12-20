import { repo } from '../finance/repo.js';
import { plaid } from './plaid/client.js';
import { makePlaidSource } from './plaid/sync.js';

export const plaidSource = makePlaidSource({ get plaid() { return plaid(); }, repo });
export const sources = [plaidSource];
