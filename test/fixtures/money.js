// In-memory builders for money-rule tests. Sign: amount > 0 is money in.
export const accounts = [
  { id: 'chk', role: 'checking' },
  { id: 'cc', role: 'credit' },
  { id: 'ven', role: 'venmo' },
];

let n = 0;
export function tx(over) {
  n += 1;
  return {
    id: 't' + n,
    accountId: 'chk',
    source: 'plaid',
    date: '2026-12-10',
    authorizedDate: null,
    name: 'Something',
    merchantName: null,
    originalDescription: null,
    amount: -10,
    pfcPrimary: null,
    pfcDetailed: null,
    pending: false,
    pendingTransactionId: null,
    counterpartyName: null,
    hintCategory: null,
    ...over,
  };
}

export function input(transactions, over = {}) {
  return { transactions, accounts, decisions: new Map(), reimbursements: [], incomeSources: [], ...over };
}

export const decisionMap = (...ds) => new Map(ds.map((d) => [d.txId, { sortState: null, userCategory: null, incomeSourceId: null, excluded: false, ...d }]));

export const byId = (res) => Object.fromEntries(res.rows.map((r) => [r.id, r]));
