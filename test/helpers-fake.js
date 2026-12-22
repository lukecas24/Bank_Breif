// Shared in-memory fake of the repo for decide/items tests.
export function fakeRepo(seed = {}) {
  const s = {
    items: [{ itemId: 'i1', institutionName: 'Bank', status: 'ok', errorCode: null, lastSyncedAt: '2026-12-01T00:00:00Z', accessTokenEnc: 'v1:secret' }],
    accounts: [
      { id: 'chk', itemId: 'i1', name: 'Chk', mask: '1234', role: 'checking', hidden: false },
      { id: 'ven', itemId: 'i1', name: 'Venmo', mask: null, role: 'venmo', hidden: false },
      { id: 'other', itemId: 'i2', name: 'Other', mask: '9', role: 'checking', hidden: false },
    ],
    txs: [
      { id: 'c1', accountId: 'chk', date: '2026-12-05', name: 'Pizza Place', merchantName: 'Pizza Place', amount: -60, pending: false },
      { id: 'c2', accountId: 'chk', date: '2026-12-05', name: 'Tiny Shop', merchantName: 'Tiny Shop', amount: -10, pending: false },
      { id: 'v1', accountId: 'ven', date: '2026-12-07', name: 'pizza', counterpartyName: 'Sam Lee', amount: 20, pending: false },
      { id: 'v2', accountId: 'ven', date: '2026-12-07', name: 'rent', counterpartyName: 'Sam Lee', amount: 65, pending: false },
      { id: 'o1', accountId: 'other', date: '2026-12-05', name: 'Shop', amount: -5, pending: false },
    ],
    decisions: new Map(),
    reimbs: [],
    sources: [],
    review: [],
    goal: null,
    locks: new Map(),
    plaidRemoved: [],
    writes: [],
    ...seed,
  };
  const repo = {
    s,
    getItems: async () => s.items.map(({ accessTokenEnc, ...i }) => ({ ...i, accessTokenEnc })),
    getItemSecret: async (id) => { const i = s.items.find((x) => x.itemId === id); return i ? { accessTokenEnc: i.accessTokenEnc, cursor: null } : null; },
    getAccounts: async () => s.accounts.map((a) => ({ ...a })),
    getTransactions: async () => s.txs.map((t) => ({ ...t })),
    getDecisions: async () => new Map([...s.decisions].map(([k, v]) => [k, { txId: k, ...v }])),
    getReimbursements: async () => s.reimbs.map((r) => ({ ...r })),
    getIncomeSources: async () => s.sources.map((x) => ({ ...x })),
    getGoal: async () => (s.goal ? { ...s.goal } : null),
    getCsvReview: async (unresolvedOnly = true) => s.review.filter((r) => !unresolvedOnly || !r.resolved).map((r) => ({ ...r })),
    setDecision: async (txId, patch) => {
      s.writes.push(['setDecision', txId, patch]);
      const cur = s.decisions.get(txId) || {};
      const next = { ...cur };
      for (const k of Object.keys(patch)) if (patch[k] !== undefined) next[k] = patch[k];
      s.decisions.set(txId, next);
    },
    addReimbursement: async (v, c) => { s.writes.push(['addReimbursement', v, c]); s.reimbs = s.reimbs.filter((r) => r.venmoTxId !== v); s.reimbs.push({ venmoTxId: v, chargeTxId: c }); },
    removeReimbursement: async (v) => { s.writes.push(['removeReimbursement', v]); s.reimbs = s.reimbs.filter((r) => r.venmoTxId !== v); },
    saveIncomeSource: async (src) => {
      const row = { ...src, id: src.id || 'src' + (s.sources.length + 1) };
      s.sources = s.sources.filter((x) => x.id !== row.id).concat(row);
      return row;
    },
    deleteIncomeSource: async (id) => {
      for (const d of s.decisions.values()) if (d.incomeSourceId === id) d.incomeSourceId = null;
      s.sources = s.sources.filter((x) => x.id !== id);
    },
    saveGoal: async (g) => { s.goal = g ? { ...g } : null; },
    setAccountRole: async (id, role) => { s.accounts.find((a) => a.id === id).role = role; },
    upsertAccounts: async (a) => { for (const x of a) s.accounts = s.accounts.filter((y) => y.id !== x.id).concat(x); },
    upsertTransactions: async (t) => { for (const x of t) s.txs = s.txs.filter((y) => y.id !== x.id).concat(x); },
    resolveCsvReview: async (id, resolved) => { s.review.find((r) => r.id === id).resolved = resolved; },
    tryLock: async (k) => { if (s.locks.has(k)) return null; s.locks.set(k, 'tok'); return 'tok'; },
    unlock: async (k, tok) => { if (s.locks.get(k) === tok) s.locks.delete(k); },
    deleteItemCascade: async (itemId) => {
      s.writes.push(['cascade', itemId]);
      const acc = new Set(s.accounts.filter((a) => a.itemId === itemId).map((a) => a.id));
      const ids = new Set(s.txs.filter((t) => acc.has(t.accountId)).map((t) => t.id));
      s.reimbs = s.reimbs.filter((r) => !ids.has(r.venmoTxId) && !ids.has(r.chargeTxId));
      for (const id of ids) s.decisions.delete(id);
      s.txs = s.txs.filter((t) => !ids.has(t.id));
      s.accounts = s.accounts.filter((a) => a.itemId !== itemId);
      s.items = s.items.filter((i) => i.itemId !== itemId);
    },
  };
  return repo;
}
export const mkRes = () => { const r = { statusCode: 0, body: '' }; r.setHeader = () => {}; r.end = (b = '') => { r.body = b; }; return r; };
