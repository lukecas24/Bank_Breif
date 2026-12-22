// Pure dashboard aggregation (spec §8). No DB, env, network or local-time Date parsing.
// Dates are YYYY-MM-DD strings; day math goes through UTC day numbers. Money math is integer cents.
import { CATEGORY_ORDER, normalizeCategory, cents, dayNum } from './rules.js';

const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
const monthOf = (date) => String(date).slice(0, 7);
const addMonths = (month, k) => {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + k;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
};
const monthEndDay = (month) => dayNum(addMonths(month, 1) + '-01') - 1;
const mondayOf = (d) => d - ((d + 3) % 7); // epoch day 0 was a Thursday
const netC = (r) => Math.round(Number(r.net || 0) * 100);

const fig = (list) => {
  let c = 0;
  const txIds = [];
  for (const r of list) { c += netC(r); txIds.push(r.id); }
  return { total: c / 100, txIds };
};

const FREQ = { WEEKLY: 52 / 12, BIWEEKLY: 26 / 12, SEMI_MONTHLY: 2, MONTHLY: 1, ANNUALLY: 1 / 12 };
const isSpend = (r) => r.kind === 'spending' || r.kind === 'refund';

function merchantOf(r) {
  if (r.accountRole === 'venmo') return r.counterpartyName || r.merchantName || r.name || 'Unknown';
  return r.merchantName || r.name || 'Unknown';
}

function bucket(list, keyFn) {
  const m = new Map();
  for (const r of list) {
    const k = keyFn(r);
    if (k == null) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function merchants(list) {
  const out = [];
  for (const [merchant, rs] of bucket(list, (r) => merchantOf(r).trim() || 'Unknown')) {
    out.push({ merchant, fig: fig(rs), visits: rs.filter((r) => r.kind === 'spending').length });
  }
  return out.sort((a, b) => b.fig.total - a.fig.total || (a.merchant < b.merchant ? -1 : 1));
}

function plaidSubs(recurring, ids) {
  const items = [];
  for (const snap of recurring) {
    for (const s of snap?.outflow_streams || []) {
      if (!s.is_active || s.status === 'TOMBSTONED') continue;
      if (s.status && s.status !== 'MATURE' && s.status !== 'EARLY_DETECTION') continue;
      const mult = FREQ[s.frequency];
      const amt = Math.abs(Number(s.last_amount?.amount ?? s.average_amount?.amount));
      if (!mult || !Number.isFinite(amt)) continue;
      items.push({
        name: s.merchant_name || s.description || 'Subscription',
        monthly: Math.round(amt * mult * 100) / 100,
        nextDate: s.predicted_next_date ?? null,
        streamId: s.stream_id ?? null,
        txIds: (s.transaction_ids || []).filter((id) => ids.has(id)),
      });
    }
  }
  return items;
}

function fallbackSubs(rows) {
  const items = [];
  const spend = rows.filter((r) => r.kind === 'spending' && r.accountRole !== 'venmo');
  for (const [name, rs] of bucket(spend, (r) => merchantOf(r).trim().toLowerCase())) {
    if (rs.length < 3) continue;
    const s = [...rs].sort((a, b) => dayNum(a.date) - dayNum(b.date) || (a.id < b.id ? -1 : 1));
    const amts = s.map((r) => Math.abs(cents(r.amount)));
    if (Math.max(...amts) > Math.min(...amts) * 1.1) continue;
    const gaps = s.slice(1).map((r, i) => dayNum(r.date) - dayNum(s[i].date));
    if (gaps.some((g) => g < 25 || g > 35)) continue;
    const avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
    const last = s[s.length - 1];
    items.push({
      name: merchantOf(last), monthly: amts[amts.length - 1] / 100,
      nextDate: dayStr(dayNum(last.date) + avg), streamId: null, txIds: s.map((r) => r.id), _k: name,
    });
  }
  return items.map(({ _k, ...x }) => x);
}

export function buildDashboard({ rows = [], accounts = [], recurring = [], goal = null, month, today } = {}) {
  rows = rows || [];
  const year = month.slice(0, 4);
  const incomeRows = rows.filter((r) => r.kind === 'income');
  const spendRows = rows.filter(isSpend);

  // Income
  const incByMonth = bucket(incomeRows, (r) => monthOf(r.date));
  const monthsToDate = [];
  for (let m = 1; m <= Number(month.slice(5)); m++) monthsToDate.push(`${year}-${pad(m)}`);
  const ytdRows = monthsToDate.flatMap((m) => incByMonth.get(m) || []);
  const bySource = [...bucket(ytdRows, (r) => r.incomeSourceName || 'Other income')]
    .map(([name, rs]) => ({ name, fig: fig(rs) }))
    .sort((a, b) => b.fig.total - a.fig.total || (a.name < b.name ? -1 : 1));

  // Spending
  const spByMonth = bucket(spendRows, (r) => monthOf(r.date));
  const monthly = [];
  for (let k = -11; k <= 0; k++) { const m = addMonths(month, k); monthly.push({ month: m, fig: fig(spByMonth.get(m) || []) }); }

  const endDay = Math.min(monthEndDay(month), Number.isFinite(dayNum(today)) ? dayNum(today) : Infinity);
  const lastWeek = mondayOf(endDay);
  const spByWeek = bucket(spendRows, (r) => (Number.isFinite(dayNum(r.date)) ? mondayOf(dayNum(r.date)) : null));
  const weekly = [];
  for (let k = 25; k >= 0; k--) { const w = lastWeek - 7 * k; weekly.push({ weekStart: dayStr(w), fig: fig(spByWeek.get(w) || []) }); }

  const curRows = spByMonth.get(month) || [];
  const prevRows = spByMonth.get(addMonths(month, -1)) || [];
  const catOf = (r) => normalizeCategory(r.category) || 'other';
  const curCat = bucket(curRows, catOf);
  const prevCat = bucket(prevRows, catOf);
  const byCategory = CATEGORY_ORDER.filter((c) => curCat.has(c)).map((category) => ({ category, fig: fig(curCat.get(category)) }));
  const vsCat = CATEGORY_ORDER.filter((c) => curCat.has(c) || prevCat.has(c))
    .map((category) => ({ category, cur: fig(curCat.get(category) || []), prev: fig(prevCat.get(category) || []) }));

  // Merchants
  const yearRows = spendRows.filter((r) => {
    const m = monthOf(r.date);
    return m >= `${year}-01` && m <= month;
  });

  // Subscriptions
  const ids = new Set(rows.map((r) => r.id));
  const snaps = (recurring || []).filter(Boolean);
  const hasPlaid = snaps.some((s) => (s.outflow_streams || []).length);
  const items = hasPlaid ? plaidSubs(snaps, ids) : fallbackSubs(rows);
  const totalMonthly = items.reduce((a, i) => a + Math.round(i.monthly * 100), 0) / 100;

  // Balances
  const balances = (accounts || []).filter((a) => !a.hidden).map((a) => ({
    accountId: a.id, name: a.name, mask: a.mask ?? null, role: a.role,
    current: a.currentBalance ?? null, available: a.availableBalance ?? null, asOf: a.balanceAsOf ?? null,
  }));

  // Goal: income net minus spending net since startDate (saved.total is signed that way).
  let goalOut = null;
  if (goal) {
    const target = Number(goal.target) || 0;
    const since = rows.filter((r) => (r.kind === 'income' || isSpend(r)) && String(r.date) >= goal.startDate);
    let c = 0;
    for (const r of since) c += r.kind === 'income' ? netC(r) : -netC(r);
    const saved = { total: c / 100, txIds: since.map((r) => r.id) };
    const pct = target > 0 ? Math.min(100, Math.max(0, Math.round((c / 100 / target) * 100))) : 0;
    goalOut = { name: goal.name, target, startDate: goal.startDate, saved, pct };
  }

  return {
    income: {
      month: fig(incByMonth.get(month) || []),
      ytd: fig(ytdRows),
      bySource,
      byMonth: monthsToDate.map((m) => ({ month: m, fig: fig(incByMonth.get(m) || []) })),
    },
    spending: { monthly, weekly, byCategory, vsLast: { total: { cur: fig(curRows), prev: fig(prevRows) }, byCategory: vsCat } },
    merchants: { month: merchants(curRows), year: merchants(yearRows) },
    subscriptions: { items, totalMonthly, source: hasPlaid ? 'plaid' : 'fallback' },
    balances,
    goal: goalOut,
  };
}
