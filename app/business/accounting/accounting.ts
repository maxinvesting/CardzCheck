/**
 * Pure accounting helpers for the Accounting (CFO) desk: income-statement
 * line items, the rule-based CFO review, and CSV export. No React — safe to
 * unit test and import anywhere.
 */
import type {
  FinancialsSummary,
  PeriodTotals,
} from "@/lib/business/financials";

export type StatementPeriod = "mtd" | "last_month" | "last_30d" | "ytd";

export const PERIOD_LABELS: Record<StatementPeriod, string> = {
  mtd: "This month",
  last_month: "Last month",
  last_30d: "Last 30 days",
  ytd: "Year to date",
};

/** Which period each statement period is compared against (if any). */
export const COMPARISON: Record<StatementPeriod, StatementPeriod | "prev_30d" | null> = {
  mtd: "last_month",
  last_month: null,
  last_30d: "prev_30d",
  ytd: null,
};

export type IncomeLine = {
  key: string;
  label: string;
  cents: number;
  /** Subtotal rows are drawn with a rule above and bold text. */
  kind: "line" | "subtotal" | "total";
  /** Expenses render in parentheses. */
  expense?: boolean;
  hint?: string;
};

/**
 * Turn period totals into a classic income statement.
 *
 * Net income always equals `profit_cents` (the one profit number used across
 * the app). Anything the per-line items don't explain — sales tax netting,
 * trade-basis adjustments, rounding — lands in "Other adjustments" so the
 * statement always foots to the real number instead of silently drifting.
 */
export function incomeStatement(t: PeriodTotals): IncomeLine[] {
  const revenue = t.revenue_cents;
  const cogs = t.cogs_cents;
  const gross = revenue - cogs;
  const fees = t.fees_cents;
  const shipping = t.shipping_cost_cents;
  const operating = gross - fees - shipping;
  const misc = t.misc_profit_cents;
  const net = t.profit_cents;
  const adjustments = net - operating - misc;

  const lines: IncomeLine[] = [
    {
      key: "revenue",
      label: "Sales revenue",
      cents: revenue,
      kind: "line",
      hint: "Sale price + shipping charged, incl. recognized trade gains",
    },
    { key: "cogs", label: "Cost of goods sold", cents: cogs, kind: "line", expense: true },
    { key: "gross", label: "Gross profit", cents: gross, kind: "subtotal" },
    { key: "fees", label: "Platform & payment fees", cents: fees, kind: "line", expense: true },
    { key: "shipping", label: "Shipping & supplies", cents: shipping, kind: "line", expense: true },
    { key: "operating", label: "Operating income", cents: operating, kind: "subtotal" },
    {
      key: "misc",
      label: "Other income",
      cents: misc,
      kind: "line",
      hint: "Consignment payouts and misc profit",
    },
  ];
  if (adjustments !== 0) {
    lines.push({
      key: "adjustments",
      label: "Other adjustments",
      cents: adjustments,
      kind: "line",
      hint: "Taxes, trade-basis and rounding differences on recorded sales",
    });
  }
  lines.push({ key: "net", label: "Net income", cents: net, kind: "total" });
  return lines;
}

export function pctOf(part: number, whole: number): number | null {
  return whole !== 0 ? (part / whole) * 100 : null;
}

/* ── CFO review ───────────────────────────────────────────────────────────── */

export type Severity = "good" | "watch" | "act";

export type ReviewItem = {
  severity: Severity;
  title: string;
  detail: string;
};

const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);

/**
 * Rule-based review of the books — the things a CFO would flag in a monthly
 * close. Deterministic: same numbers, same notes.
 */
export function buildCfoReview(s: FinancialsSummary): ReviewItem[] {
  const items: ReviewItem[] = [];
  const snap = s.snapshot;
  const last30 = s.totals.last_30d;
  const prev30 = s.totals.prev_30d;

  // Leverage / solvency
  if (snap.debt_cents > 0) {
    if (snap.book_equity_cents <= 0) {
      items.push({
        severity: "act",
        title: "Liabilities exceed book assets",
        detail: `Debt of ${usd(snap.debt_cents)} is more than cash plus inventory at cost. Prioritize paying it down from sales.`,
      });
    } else if (snap.debt_cents > snap.cash_on_hand_cents) {
      items.push({
        severity: "watch",
        title: "Debt is larger than cash on hand",
        detail: `${usd(snap.debt_cents)} owed vs ${usd(snap.cash_on_hand_cents)} cash. Paying it off requires selling inventory.`,
      });
    } else {
      items.push({
        severity: "good",
        title: "Debt is covered by cash",
        detail: `Cash of ${usd(snap.cash_on_hand_cents)} could retire the ${usd(snap.debt_cents)} owed today.`,
      });
    }
  }

  if (snap.cash_on_hand_cents < 0) {
    items.push({
      severity: "act",
      title: "Cash balance is negative",
      detail: "Purchases have outrun recorded cash. Record a cash adjustment or capital contribution so the books reflect reality.",
    });
  }

  // Cash flow this month
  const cf = s.cashflow;
  if (cf.current_month_net_cents < 0) {
    items.push({
      severity: "watch",
      title: "Net cash outflow this month",
      detail: `${usd(cf.current_month_out_cents)} spent on inventory vs ${usd(cf.current_month_in_cents)} collected. Fine if you're stocking up — make sure it sells.`,
    });
  } else if (cf.current_month_in_cents > 0) {
    items.push({
      severity: "good",
      title: "Cash positive this month",
      detail: `Net ${usd(cf.current_month_net_cents)} in after inventory purchases.`,
    });
  }

  // Margin trend
  if (last30.margin_pct != null && prev30.margin_pct != null) {
    const delta = last30.margin_pct - prev30.margin_pct;
    if (delta <= -5) {
      items.push({
        severity: "watch",
        title: "Net margin is slipping",
        detail: `${last30.margin_pct.toFixed(1)}% over the last 30 days vs ${prev30.margin_pct.toFixed(1)}% the 30 before. Check buy prices and fees.`,
      });
    } else if (delta >= 5) {
      items.push({
        severity: "good",
        title: "Net margin is improving",
        detail: `${last30.margin_pct.toFixed(1)}% over the last 30 days, up from ${prev30.margin_pct.toFixed(1)}%.`,
      });
    }
  }
  if (last30.sales_count > 0 && last30.profit_cents < 0) {
    items.push({
      severity: "act",
      title: "Losing money over the last 30 days",
      detail: `Net loss of ${usd(-last30.profit_cents)} on ${last30.sales_count} sales.`,
    });
  }

  // Fee load
  if (last30.revenue_cents > 0) {
    const feePct = (last30.fees_cents / last30.revenue_cents) * 100;
    if (feePct >= 15) {
      items.push({
        severity: "watch",
        title: "High fee load",
        detail: `Fees are ${feePct.toFixed(1)}% of revenue over the last 30 days. Lower-fee channels would widen margin.`,
      });
    }
  }

  // Aged inventory
  const stale = s.inventory.stale;
  if (stale.count > 0) {
    const share =
      snap.cost_basis_cents > 0
        ? (stale.cost_basis_cents / snap.cost_basis_cents) * 100
        : 0;
    items.push({
      severity: share >= 30 ? "act" : "watch",
      title: `${stale.count} ${stale.count === 1 ? "card" : "cards"} aged 90+ days`,
      detail: `${usd(stale.cost_basis_cents)} at cost (${share.toFixed(0)}% of inventory) is tied up in aged stock. Reprice, bundle, or move it to free up cash.`,
    });
  }

  // Inventory marked below cost
  if (snap.active_count > 0 && snap.unrealized_pnl_cents < 0) {
    items.push({
      severity: "watch",
      title: "Inventory is marked below cost",
      detail: `Market value is ${usd(-snap.unrealized_pnl_cents)} under what you paid. Expect lower margins as it sells.`,
    });
  }

  // Weakest channel
  const channels = s.channels_90d.filter((c) => c.sales_count >= 3 && c.margin_pct != null);
  if (channels.length >= 2) {
    const worst = channels.reduce((a, b) => ((a.margin_pct ?? 0) < (b.margin_pct ?? 0) ? a : b));
    const best = channels.reduce((a, b) => ((a.margin_pct ?? 0) > (b.margin_pct ?? 0) ? a : b));
    if ((best.margin_pct ?? 0) - (worst.margin_pct ?? 0) >= 10) {
      items.push({
        severity: "watch",
        title: `${titleCase(worst.channel)} is your weakest channel`,
        detail: `${worst.margin_pct!.toFixed(0)}% margin over 90 days vs ${best.margin_pct!.toFixed(0)}% on ${titleCase(best.channel)}.`,
      });
    }
  }

  const order: Record<Severity, number> = { act: 0, watch: 1, good: 2 };
  return items.sort((a, b) => order[a.severity] - order[b.severity]);
}

export function titleCase(v: string): string {
  return v
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/* ── CSV export ───────────────────────────────────────────────────────────── */

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const dollars = (cents: number) => (cents / 100).toFixed(2);

/** Income statement (all periods), balance sheet, and 12-month cash flow. */
export function buildStatementsCsv(s: FinancialsSummary, businessName: string): string {
  const rows: (string | number)[][] = [];
  const asOf = new Date().toISOString().slice(0, 10);
  rows.push([businessName, `Financial statements as of ${asOf}`]);
  rows.push([]);

  const periods: StatementPeriod[] = ["mtd", "last_month", "last_30d", "ytd"];
  const statements = periods.map((p) => incomeStatement(s.totals[p]));
  rows.push(["INCOME STATEMENT", ...periods.map((p) => PERIOD_LABELS[p])]);
  const first = statements.reduce((a, b) => (b.length > a.length ? b : a));
  for (const line of first) {
    rows.push([
      line.label,
      ...statements.map((st) => {
        const l = st.find((x) => x.key === line.key);
        const cents = l ? l.cents : 0;
        return dollars(line.expense ? -cents : cents);
      }),
    ]);
  }
  rows.push(["Transactions", ...periods.map((p) => s.totals[p].sales_count)]);
  rows.push([]);

  const snap = s.snapshot;
  rows.push(["BALANCE SHEET", "Amount"]);
  rows.push(["Cash", dollars(snap.cash_on_hand_cents)]);
  rows.push(["Inventory (at cost)", dollars(snap.cost_basis_cents)]);
  rows.push(["Total assets", dollars(snap.cash_on_hand_cents + snap.cost_basis_cents)]);
  rows.push(["Debt", dollars(snap.debt_cents)]);
  rows.push(["Total liabilities", dollars(snap.debt_cents)]);
  rows.push(["Owner's equity", dollars(snap.book_equity_cents)]);
  rows.push(["Memo: inventory at market", dollars(snap.inventory_value_cents)]);
  rows.push(["Memo: equity at market", dollars(snap.market_equity_cents)]);
  rows.push([]);

  rows.push(["CASH FLOW", "Cash in", "Cash out", "Net"]);
  for (const m of s.cashflow.monthly) {
    rows.push([m.month, dollars(m.cash_in_cents), dollars(m.cash_out_cents), dollars(m.net_cents)]);
  }

  return rows.map((r) => r.map(csvCell).join(",")).join("\n");
}
