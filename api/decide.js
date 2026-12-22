import { json, requireSession, requireMutation, readJson } from '../lib/http.js';
import { log } from '../lib/log.js';
import { classify } from '../lib/finance/classify.js';
import { validateLink, newIncomeSource, payerKey } from '../lib/finance/sort.js';
import { CATEGORY_ORDER, cents } from '../lib/finance/rules.js';
import { csvRowToTx, newCsvAccount } from '../lib/finance/csv-import.js';

const ROLES = ['checking', 'credit', 'venmo', 'other'];
const SORT_ACTIONS = ['link', 'income', 'ignore', 'undo'];
const LA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

const isStr = (v) => typeof v === 'string' && v !== '';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const validName = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 100;

class Reject extends Error {
  constructor(status, body) { super('reject'); this.status = status; this.body = body; }
}
const bad = (error = 'invalid request') => new Reject(400, { error });
const notFound = () => new Reject(404, { error: 'not found' });

async function load(repo) {
  const [transactions, accounts, decisions, reimbursements, incomeSources] = await Promise.all([
    repo.getTransactions(), repo.getAccounts(), repo.getDecisions(), repo.getReimbursements(), repo.getIncomeSources(),
  ]);
  return { transactions, accounts, decisions, reimbursements, incomeSources };
}
const rowsOf = (inputs) => {
  const { rows, fees } = classify(inputs);
  return [...rows, ...fees];
};

async function sort(deps, b) {
  const { repo } = deps;
  if (!isStr(b.txId) || !SORT_ACTIONS.includes(b.action)) throw bad();
  if (b.action === 'link' && !isStr(b.chargeTxId)) throw bad();
  const inputs = await load(repo);
  const tx = inputs.transactions.find((t) => t.id === b.txId);
  if (!tx) throw notFound();
  const existing = inputs.reimbursements.find((r) => r.venmoTxId === tx.id);

  if (b.action === 'undo') {
    await repo.setDecision(tx.id, { sortState: null, incomeSourceId: null });
    if (existing) await repo.removeReimbursement(tx.id);
    return;
  }
  if (!(cents(tx.amount) > 0)) throw new Reject(422, { error: 'not a deposit', reason: 'not_a_deposit' });

  if (b.action === 'income' || b.action === 'ignore') {
    await repo.setDecision(tx.id, { sortState: b.action === 'income' ? 'income' : 'ignored' });
    if (existing) await repo.removeReimbursement(tx.id);
    return;
  }

  // link
  if (!inputs.transactions.some((t) => t.id === b.chargeTxId)) throw notFound();
  const withRow = rowsOf(inputs).find((r) => r.id === tx.id);
  const without = rowsOf({ ...inputs, reimbursements: inputs.reimbursements.filter((r) => r.venmoTxId !== tx.id) });
  const woRow = without.find((r) => r.id === tx.id);
  const eligible = withRow && woRow && (withRow.kind === 'to_sort'
    || (existing && withRow.kind === 'ignored' && woRow.kind === 'to_sort'));
  if (!eligible) throw new Reject(422, { error: 'not linkable', reason: 'not_to_sort' });
  const v = validateLink(woRow, { id: b.chargeTxId }, without);
  if (!v.ok) throw new Reject(422, { error: 'link rejected', reason: v.reason, remaining: v.remaining });
  await repo.addReimbursement(tx.id, b.chargeTxId);
  await repo.setDecision(tx.id, { sortState: 'linked' });
}

async function incomeName(deps, b) {
  const { repo } = deps;
  if (!isStr(b.txId) || !validName(b.name)) throw bad();
  if (b.applyToSimilar !== undefined && typeof b.applyToSimilar !== 'boolean') throw bad();
  const inputs = await load(repo);
  const tx = inputs.transactions.find((t) => t.id === b.txId);
  if (!tx) throw notFound();
  if (!(cents(tx.amount) > 0)) throw new Reject(422, { error: 'not a deposit', reason: 'not_a_deposit' });
  const name = b.name.trim();
  const key = payerKey(tx);
  const c = cents(tx.amount);
  let source = null;
  if (b.applyToSimilar) {
    const found = inputs.incomeSources.find((s) => s.payerKey && payerKey({ name: s.payerKey }) === key
      && (!s.accountId || s.accountId === tx.accountId));
    if (found) {
      const patch = { ...found };
      if (found.amountMin != null && c < cents(found.amountMin)) patch.amountMin = c / 100;
      if (found.amountMax != null && c > cents(found.amountMax)) patch.amountMax = c / 100;
      source = await repo.saveIncomeSource(patch);
    }
  }
  if (!source) source = await repo.saveIncomeSource(newIncomeSource(tx, name));
  const row = rowsOf(inputs).find((r) => r.id === tx.id);
  const patch = { incomeSourceId: source.id };
  if (row?.kind === 'to_sort') patch.sortState = 'income';
  await repo.setDecision(tx.id, patch);
}

async function incomeSource(deps, b) {
  const { repo } = deps;
  if (!isStr(b.id)) throw bad();
  const patch = {};
  if (b.delete !== true) {
    if (b.name !== undefined) { if (!validName(b.name)) throw bad(); patch.name = b.name.trim(); }
    for (const k of ['amountMin', 'amountMax']) {
      if (b[k] !== undefined) { if (b[k] !== null && !isNum(b[k])) throw bad(); patch[k] = b[k]; }
    }
    if (!Object.keys(patch).length) throw bad();
  }
  const src = (await repo.getIncomeSources()).find((s) => s.id === b.id);
  if (!src) throw notFound();
  if (b.delete === true) return repo.deleteIncomeSource(b.id);
  const next = { ...src, ...patch };
  if (next.amountMin != null && next.amountMax != null && next.amountMin > next.amountMax) throw bad();
  await repo.saveIncomeSource(next);
}

async function goal(deps, b) {
  const { repo } = deps;
  if (!('goal' in b)) throw bad();
  if (b.goal === null) return repo.saveGoal(null);
  const g = b.goal;
  if (!g || typeof g !== 'object' || typeof g.name !== 'string' || g.name.length > 100 || !isNum(g.target) || !(g.target > 0)) throw bad();
  const prev = await repo.getGoal();
  const startDate = prev?.startDate ? String(prev.startDate).slice(0, 10) : LA.format(new Date(deps.now()));
  await repo.saveGoal({ name: g.name, target: Math.round(g.target * 100) / 100, startDate });
}

async function csvReview(deps, b) {
  const { repo } = deps;
  if (!Number.isInteger(b.id) || !['kept', 'duplicate'].includes(b.resolution)) throw bad();
  const entry = (await repo.getCsvReview(false)).find((e) => e.id === b.id);
  if (!entry) throw notFound();
  if (entry.resolved) throw new Reject(409, { error: 'already resolved' });
  if (b.resolution === 'kept') {
    const row = entry.row || {};
    const accounts = await repo.getAccounts();
    if (!isStr(row.accountId)) throw new Reject(422, { error: 'invalid entry' });
    if (!accounts.some((a) => a.id === row.accountId)) {
      if (!isStr(row.newAccountName)) throw new Reject(422, { error: 'unknown account' });
      await repo.upsertAccounts([{ ...newCsvAccount(row.newAccountName), itemId: null }]);
    }
    await repo.upsertTransactions([csvRowToTx(row, row.accountId)]);
  }
  await repo.resolveCsvReview(entry.id, b.resolution);
}

async function dispatch(deps, b) {
  const { repo } = deps;
  switch (b.type) {
    case 'sort': return sort(deps, b);
    case 'category': {
      if (!isStr(b.txId) || !CATEGORY_ORDER.includes(b.category)) throw bad();
      if (!(await repo.getTransactions()).some((t) => t.id === b.txId)) throw notFound();
      return repo.setDecision(b.txId, { userCategory: b.category });
    }
    case 'exclude': {
      if (!isStr(b.txId) || typeof b.excluded !== 'boolean') throw bad();
      if (!(await repo.getTransactions()).some((t) => t.id === b.txId)) throw notFound();
      return repo.setDecision(b.txId, { excluded: b.excluded });
    }
    case 'incomeName': return incomeName(deps, b);
    case 'incomeSource': return incomeSource(deps, b);
    case 'goal': return goal(deps, b);
    case 'accountRole': {
      if (!isStr(b.accountId) || !ROLES.includes(b.role)) throw bad();
      if (!(await repo.getAccounts()).some((a) => a.id === b.accountId)) throw notFound();
      return repo.setAccountRole(b.accountId, b.role);
    }
    case 'csvReview': return csvReview(deps, b);
    default: throw bad();
  }
}

export function makeHandler(deps) {
  return async function decide(req, res) {
    if (!requireSession(req, res)) return;
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    if (!requireMutation(req, res)) return;
    try {
      const body = await readJson(req);
      await dispatch(deps, body);
      return json(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof Reject) return json(res, err.status, err.body);
      log.error('decide failed', err);
      return json(res, 500, { error: 'decide failed' });
    }
  };
}

let real;
export default async function handler(req, res) {
  if (!real) {
    const { repo } = await import('../lib/finance/repo.js');
    real = makeHandler({ repo, now: () => Date.now() });
  }
  return real(req, res);
}
