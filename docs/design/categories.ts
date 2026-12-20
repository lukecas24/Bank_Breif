// Bank Brief — category colors (Palette A). Single source of truth for charts
// (Recharts/Chart.js need real hex values, not CSS variables).
// Map your Plaid categories onto these keys once, then use CATEGORY_COLORS everywhere.

export const CATEGORY_COLORS = {
  food: "#5EEAD4",          // Food & Dining
  shopping: "#818CF8",
  groceries: "#A3E635",
  transport: "#38BDF8",
  entertainment: "#F472B6",
  subscriptions: "#C4B5FD",
  travel: "#FCD34D",
  other: "#94A3B8",
} as const;

export type CategoryKey = keyof typeof CATEGORY_COLORS;

export const CHART_COLORS = {
  income: "#2DD4BF",
  spending: "#A78BFA",
  brand: "#4C8DFF",
  grid: "#2C2C2C",
  muted: "#9C9C9C",
};

// Plaid personal_finance_category.primary → your category key
export const PLAID_TO_CATEGORY: Record<string, CategoryKey> = {
  FOOD_AND_DRINK: "food",
  GENERAL_MERCHANDISE: "shopping",
  TRANSPORTATION: "transport",
  ENTERTAINMENT: "entertainment",
  TRAVEL: "travel",
  // groceries live under FOOD_AND_DRINK_GROCERIES (detailed) — check detailed first
  // subscriptions: GENERAL_SERVICES / RENT_AND_UTILITIES detailed codes, or your own rule
};

export function categoryFor(primary: string, detailed?: string): CategoryKey {
  if (detailed === "FOOD_AND_DRINK_GROCERIES") return "groceries";
  return PLAID_TO_CATEGORY[primary] ?? "other";
}

/* Chart recipe (Recharts) for the line chart's soft gradient:
<defs>
  <linearGradient id="incomeArea" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stopColor={CHART_COLORS.income} stopOpacity={0.32} />
    <stop offset="1" stopColor={CHART_COLORS.income} stopOpacity={0} />
  </linearGradient>
</defs>
<Area type="monotone" dataKey="income" stroke={CHART_COLORS.income} strokeWidth={3} fill="url(#incomeArea)" />
Donut: <Pie innerRadius="72%" outerRadius="100%" paddingAngle={1.5} stroke="none"> with one <Cell fill={CATEGORY_COLORS[key]} /> per slice.
*/
