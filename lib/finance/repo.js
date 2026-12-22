// The only module that queries fin_* / app_* tables. Rows in and out are camelCase.
import { randomUUID } from 'node:crypto';
import { db } from '../db.js';

const snake = (s) => s.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

function fromRow(row) {
  if (!row) return row;
  const out = {};
  for (const k of Object.keys(row)) out[camel(k)] = row[k];
  return out;
}
// Skips undefined so partial patches never overwrite columns with null.
function toRow(obj) {
  const out = {};
  for (const k of Object.keys(obj)) if (obj[k] !== undefined) out[snake(k)] = obj[k];
  return out;
}

const ITEM_COLS = 'item_id,institution_id,institution_name,status,error_code,last_synced_at,created_at,removed_at';
const ACCOUNT_COLS = 'id,item_id,name,official_name,mask,type,subtype,role,current_balance,available_balance,iso_currency,balance_as_of,hidden';
const TX_COLS = 'id,account_id,source,date,authorized_date,name,merchant_name,original_description,amount,pfc_primary,pfc_detailed,pending,pending_transaction_id,counterparty_name,hint_category';
const DECISION_COLS = 'tx_id,sort_state,user_category,income_source_id,excluded';

const CHUNK = 100;
const PAGE = 1000; // PostgREST caps a plain select at 1000 rows
const chunks = (arr, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

function must(res) {
  if (res.error) throw new Error('db: ' + (res.error.message || 'query failed'));
  return res;
}

export function makeRepo(client) {
  const t = (name) => client.from(name);
  // Pages through a query with .range() until a short page comes back.
  // `factory` must return a fresh builder with a stable total order.
  const selectAll = async (factory) => {
    const out = [];
    for (let i = 0; ; i += PAGE) {
      const data = must(await factory().range(i, i + PAGE - 1)).data || [];
      out.push(...data);
      if (data.length < PAGE) return out;
    }
  };
  const rows = async (factory) => (await selectAll(factory)).map(fromRow);

  // Run an operation once per chunk of ids.
  const eachChunk = async (ids, fn) => {
    for (const part of chunks(ids)) must(await fn(part));
  };
  // Ids for a query filtered by `in(col, values)`, chunked and paged.
  const selectIdsIn = async (table, col, values) => {
    const out = [];
    for (const part of chunks(values)) {
      const found = await selectAll(() => t(table).select('id').in(col, part).order('id'));
      out.push(...found.map((r) => r.id));
    }
    return out;
  };

  const repo = {
    // ---- Items
    getItems: () => rows(() => t('fin_plaid_items').select(ITEM_COLS).is('removed_at', null).order('created_at').order('item_id')),
    async getItemSecret(itemId) {
      const { data } = must(await t('fin_plaid_items').select('access_token_enc,cursor').eq('item_id', itemId).maybeSingle());
      return data ? { accessTokenEnc: data.access_token_enc, cursor: data.cursor } : null;
    },
    async saveItem(item) {
      must(await t('fin_plaid_items').upsert(toRow(item), { onConflict: 'item_id' }));
    },
    async setItemStatus(itemId, status, errorCode = null) {
      must(await t('fin_plaid_items').update({ status, error_code: errorCode }).eq('item_id', itemId));
    },
    async saveCursor(itemId, cursor) {
      must(await t('fin_plaid_items').update({ cursor, last_synced_at: new Date().toISOString() }).eq('item_id', itemId));
    },
    async deleteItemCascade(itemId) {
      const accIds = (await selectAll(() => t('fin_accounts').select('id').eq('item_id', itemId).order('id'))).map((r) => r.id);
      let txIds = [];
      let srcIds = [];
      if (accIds.length) {
        txIds = await selectIdsIn('fin_transactions', 'account_id', accIds);
        srcIds = await selectIdsIn('fin_income_sources', 'account_id', accIds);
      }
      // Venmo deposits linked to a vanishing charge but outliving it must be released.
      let releaseIds = [];
      if (txIds.length) {
        const own = new Set(txIds);
        const linked = [];
        for (const part of chunks(txIds)) {
          const found = await selectAll(() => t('fin_reimbursements').select('venmo_tx_id').in('charge_tx_id', part).order('venmo_tx_id'));
          linked.push(...found.map((r) => r.venmo_tx_id));
        }
        releaseIds = [...new Set(linked)].filter((id) => !own.has(id));
      }
      if (txIds.length) {
        await eachChunk(txIds, (p) => t('fin_reimbursements').delete().in('venmo_tx_id', p));
        await eachChunk(txIds, (p) => t('fin_reimbursements').delete().in('charge_tx_id', p));
        await eachChunk(txIds, (p) => t('fin_decisions').delete().in('tx_id', p));
      }
      if (releaseIds.length) {
        await eachChunk(releaseIds, (p) => t('fin_decisions').update({ sort_state: null }).in('tx_id', p));
      }
      if (srcIds.length) {
        await eachChunk(srcIds, (p) => t('fin_decisions').update({ income_source_id: null }).in('income_source_id', p));
        await eachChunk(srcIds, (p) => t('fin_income_sources').delete().in('id', p));
      }
      if (accIds.length) {
        must(await t('fin_transactions').delete().in('account_id', accIds));
        must(await t('fin_accounts').delete().eq('item_id', itemId));
      }
      must(await t('app_state').delete().eq('key', `recurring:${itemId}`));
      must(await t('fin_plaid_items').delete().eq('item_id', itemId));
    },

    // ---- Accounts and transactions
    async upsertAccounts(accounts) {
      if (!accounts.length) return;
      must(await t('fin_accounts').upsert(accounts.map(toRow), { onConflict: 'id' }));
    },
    getAccounts: () => rows(() => t('fin_accounts').select(ACCOUNT_COLS).order('name').order('id')),
    async setAccountRole(id, role) {
      must(await t('fin_accounts').update({ role }).eq('id', id));
    },
    async upsertTransactions(txs) {
      for (const part of chunks(txs, 500)) {
        must(await t('fin_transactions').upsert(part.map((x) => toRow({ ...x, updatedAt: new Date().toISOString() })), { onConflict: 'id' }));
      }
    },
    async deleteTransactions(ids) {
      await eachChunk(ids, (p) => t('fin_transactions').delete().in('id', p));
    },
    getTransactions: () => rows(() => t('fin_transactions').select(TX_COLS).order('date', { ascending: false }).order('id')),
    getTransactionsByAccount: (accountId) => rows(() => t('fin_transactions').select(TX_COLS).eq('account_id', accountId).order('date', { ascending: false }).order('id')),

    // ---- Decisions and links
    async moveTxReferences(fromId, toId) {
      must(await t('fin_decisions').update({ tx_id: toId }).eq('tx_id', fromId));
      must(await t('fin_reimbursements').update({ venmo_tx_id: toId }).eq('venmo_tx_id', fromId));
      must(await t('fin_reimbursements').update({ charge_tx_id: toId }).eq('charge_tx_id', fromId));
    },
    async getDecisions() {
      const list = await rows(() => t('fin_decisions').select(DECISION_COLS).order('tx_id'));
      return new Map(list.map((d) => [d.txId, d]));
    },
    async setDecision(txId, patch) {
      must(await t('fin_decisions').upsert({ ...toRow(patch), tx_id: txId }, { onConflict: 'tx_id' }));
    },
    getReimbursements: () => rows(() => t('fin_reimbursements').select('venmo_tx_id,charge_tx_id,created_at').order('venmo_tx_id')),
    async addReimbursement(venmoTxId, chargeTxId) {
      must(await t('fin_reimbursements').upsert({ venmo_tx_id: venmoTxId, charge_tx_id: chargeTxId }, { onConflict: 'venmo_tx_id' }));
    },
    async removeReimbursement(venmoTxId) {
      must(await t('fin_reimbursements').delete().eq('venmo_tx_id', venmoTxId));
    },
    getIncomeSources: () => rows(() => t('fin_income_sources').select('id,name,payer_key,account_id,amount_min,amount_max,created_at').order('created_at').order('id')),
    async saveIncomeSource(src) {
      const row = toRow({ ...src, id: src.id || randomUUID() });
      must(await t('fin_income_sources').upsert(row, { onConflict: 'id' }));
      return fromRow(row);
    },
    async deleteIncomeSource(id) {
      must(await t('fin_decisions').update({ income_source_id: null }).eq('income_source_id', id));
      must(await t('fin_income_sources').delete().eq('id', id));
    },

    // ---- CSV review and goal
    async getCsvReview(unresolvedOnly = true) {
      return rows(() => {
        const q = t('fin_csv_review').select('id,row,candidate_tx_id,created_at,resolved').order('created_at').order('id');
        return unresolvedOnly ? q.is('resolved', null) : q;
      });
    },
    async addCsvReview(row, candidateTxId) {
      must(await t('fin_csv_review').insert({ row, candidate_tx_id: candidateTxId }));
    },
    async resolveCsvReview(id, resolved) {
      must(await t('fin_csv_review').update({ resolved }).eq('id', id));
    },
    async getGoal() {
      const { data } = must(await t('fin_savings_goal').select('name,target,start_date').eq('id', 1).maybeSingle());
      return data ? fromRow(data) : null;
    },
    async saveGoal(goal) {
      if (!goal) must(await t('fin_savings_goal').delete().eq('id', 1));
      else must(await t('fin_savings_goal').upsert({ ...toRow(goal), id: 1 }, { onConflict: 'id' }));
    },

    // ---- App state
    async getState(key) {
      const { data } = must(await t('app_state').select('value').eq('key', key).maybeSingle());
      return data ? data.value : null;
    },
    async setState(key, value) {
      must(await t('app_state').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
    },
    // Plain state with an expiry (expires_at column). Never use for lock keys; locks go through
    // tryLock/unlock only.
    async setExpiringState(key, value, expiresAtIso) {
      if (!expiresAtIso || !Number.isFinite(Date.parse(expiresAtIso))) throw new Error('setExpiringState: expiresAt required');
      must(await t('app_state').upsert({ key, value, expires_at: new Date(Date.parse(expiresAtIso)).toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'key' }));
    },
    // The value while expires_at is in the future, else null (missing, expired or no expiry).
    async getUnexpiredState(key, nowMs = Date.now()) {
      const { data } = must(await t('app_state').select('value, expires_at').eq('key', key).maybeSingle());
      if (!data || !data.expires_at || !(Date.parse(data.expires_at) > nowMs)) return null;
      return data.value;
    },
    // Returns a token string when the lock was taken, else null. Release with unlock(key, token).
    async tryLock(key, ttlMs) {
      const token = randomUUID();
      const { data } = must(await client.rpc('app_try_lock', { p_key: key, p_ttl_ms: ttlMs, p_token: token }));
      return data === true ? token : null;
    },
    async unlock(key, token) {
      must(await client.rpc('app_unlock', { p_key: key, p_token: token }));
    },
    async isLocked(key) {
      const { data } = must(await t('app_state').select('expires_at').eq('key', key).maybeSingle());
      return !!(data && data.expires_at && Date.parse(data.expires_at) > Date.now());
    },
    // Which of these ids are referenced by decisions or reimbursements (chunked .in() queries).
    async referencedTxIds(ids) {
      const found = new Set();
      for (const part of chunks(ids)) {
        for (const [table, col] of [['fin_decisions', 'tx_id'], ['fin_reimbursements', 'venmo_tx_id'], ['fin_reimbursements', 'charge_tx_id']]) {
          const data = must(await t(table).select(col).in(col, part)).data || [];
          for (const r of data) found.add(r[col]);
        }
      }
      return found;
    },
    async recordLogin(ok) {
      const { data } = must(await t('app_login_attempts').insert({ ok: !!ok }).select('id').single());
      return data?.id ?? null;
    },
    async markLoginOk(id) {
      must(await t('app_login_attempts').update({ ok: true }).eq('id', id));
    },
    async recentFailures(sinceIso) {
      const res = must(await t('app_login_attempts').select('id', { count: 'exact', head: true }).eq('ok', false).gte('at', sinceIso));
      return res.count || 0;
    },
  };
  return repo;
}

// Default repo: client is created lazily on first call.
let defaultRepo;
const lazy = () => (defaultRepo ||= makeRepo(db()));
export const repo = new Proxy({}, { get: (_, name) => (...args) => lazy()[name](...args) });

export const {
  getItems, getItemSecret, saveItem, setItemStatus, saveCursor, deleteItemCascade,
  upsertAccounts, getAccounts, setAccountRole, upsertTransactions, deleteTransactions, getTransactions, getTransactionsByAccount,
  moveTxReferences, getDecisions, setDecision, getReimbursements, addReimbursement, removeReimbursement,
  getIncomeSources, saveIncomeSource, deleteIncomeSource, getCsvReview, addCsvReview, resolveCsvReview,
  getGoal, saveGoal, getState, setState, setExpiringState, getUnexpiredState, tryLock, unlock, isLocked, referencedTxIds, recordLogin, markLoginOk, recentFailures,
} = repo;
