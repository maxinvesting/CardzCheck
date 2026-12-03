"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { fmtMoney, fmtPct, MONEY_PRECISE } from "./financialsFormat";
import { BRAND_NAME } from "@/lib/brand";
import type {
  DayBucket,
  MonthBucket,
  FinancialsSummary,
  Snapshot,
} from "@/lib/business/financials";
import {
  COMPARISON,
  PERIOD_LABELS,
  buildCfoReview,
  buildStatementsCsv,
  incomeStatement,
  pctOf,
  titleCase,
  type Severity,
  type StatementPeriod,
} from "./accounting";

const CashManagerModal = dynamic(
  () => import("@/components/business/CashManagerModal"),
  { ssr: false }
);
const DebtManagerModal = dynamic(
  () => import("@/components/business/DebtManagerModal"),
  { ssr: false }
);

/* ── Time helpers ─────────────────────────────────────────────────────────── */

type Grain = "weekly" | "monthly";

type TimeRow = {
  key: string;
  label: string;
  revenue_cents: number;
  profit_cents: number;
  sales_count: number;
};

function isoKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fmtDayShort(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function fmtMonthYear(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function marginPct(revenue: number, profit: number): number | null {
  return revenue > 0 ? (profit / revenue) * 100 : null;
}

/** Roll the trailing daily buckets up into Monday-anchored weeks, newest first. */
function buildWeekly(daily: DayBucket[]): TimeRow[] {
  const map = new Map<string, TimeRow>();
  for (const d of daily) {
    const [y, m, day] = d.day.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, day));
    const dow = date.getUTCDay(); // 0 = Sun … 6 = Sat
    const shift = dow === 0 ? -6 : 1 - dow; // back to Monday
    const start = new Date(date);
    start.setUTCDate(date.getUTCDate() + shift);
    const key = isoKey(start);
    let row = map.get(key);
    if (!row) {
      const end = new Date(start);
      end.setUTCDate(start.getUTCDate() + 6);
      row = {
        key,
        label: `${fmtDayShort(key)} – ${fmtDayShort(isoKey(end))}`,
        revenue_cents: 0,
        profit_cents: 0,
        sales_count: 0,
      };
      map.set(key, row);
    }
    row.revenue_cents += d.revenue_cents;
    row.profit_cents += d.profit_cents;
    row.sales_count += d.sales_count;
  }
  return [...map.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

function buildMonthly(monthly: MonthBucket[]): TimeRow[] {
  return [...monthly]
    .reverse()
    .map((m) => ({
      key: m.month,
      label: fmtMonthYear(m.month),
      revenue_cents: m.revenue_cents,
      profit_cents: m.profit_cents,
      sales_count: m.sales_count,
    }));
}

/* ── Small presentational pieces ──────────────────────────────────────────── */

function pnlColor(cents: number): string {
  if (cents > 0) return "text-[#20B26B]";
  if (cents < 0) return "text-[#E05C5C]";
  return "text-[#B8C0CC]";
}

/** One of the three headline timeframes (this week / month / year). */
function Headline({
  label,
  totals,
}: {
  label: string;
  totals: {
    revenue_cents: number;
    profit_cents: number;
    sales_count: number;
    traded_in_profit_cents?: number;
    misc_profit_cents?: number;
  };
}) {
  const parts = [
    totals.traded_in_profit_cents
      ? `${fmtMoney(totals.traded_in_profit_cents)} from traded-in cards`
      : null,
    totals.misc_profit_cents ? `${fmtMoney(totals.misc_profit_cents)} misc` : null,
  ].filter(Boolean);
  const margin = marginPct(totals.revenue_cents, totals.profit_cents);
  return (
    <div className="px-1 py-3 sm:px-6 sm:py-1">
      <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-[#77808C]">
        {label}
      </div>
      <div className="mt-2 font-data text-[28px] font-semibold leading-none tabular-nums text-[#E6E8EB]">
        {fmtMoney(totals.revenue_cents)}
      </div>
      <div className="mt-1 text-[11px] text-[#5A626D]">
        revenue · {totals.sales_count}{" "}
        {totals.sales_count === 1 ? "sale" : "sales"}
      </div>
      <div
        className={`mt-3 font-data text-[16px] font-semibold tabular-nums ${pnlColor(
          totals.profit_cents
        )}`}
      >
        {fmtMoney(totals.profit_cents)}
      </div>
      <div className="mt-0.5 text-[11px] text-[#5A626D]">
        net profit{margin != null ? ` · ${fmtPct(margin, 1)} margin` : ""}
      </div>
      {parts.length > 0 ? (
        <div className="mt-0.5 text-[11px] text-[#5A626D]">incl. {parts.join(" · ")}</div>
      ) : null}
    </div>
  );
}

/** A single figure in the Position footer strip. */
function PositionStat({
  label,
  value,
  note,
  tone = "neutral",
  strong = false,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: "neutral" | "pos" | "neg";
  strong?: boolean;
}) {
  const valueCls =
    tone === "pos"
      ? "text-[#20B26B]"
      : tone === "neg"
        ? "text-[#E05C5C]"
        : strong
          ? "text-[#E6E8EB]"
          : "text-[#B8C0CC]";
  return (
    <div className="px-1 py-2 sm:px-5">
      <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-[#77808C]">
        {label}
      </div>
      <div
        className={`mt-1.5 font-data text-[17px] tabular-nums ${
          strong ? "font-semibold" : "font-medium"
        } ${valueCls}`}
      >
        {value}
      </div>
      {note ? (
        <div className="mt-0.5 text-[10px] text-[#5A626D]">{note}</div>
      ) : null}
    </div>
  );
}

/* ── Breakdown table ──────────────────────────────────────────────────────── */

function Breakdown({
  weekly,
  monthly,
  grain,
  setGrain,
}: {
  weekly: TimeRow[];
  monthly: TimeRow[];
  grain: Grain;
  setGrain: (g: Grain) => void;
}) {
  const rows = (grain === "weekly" ? weekly : monthly).filter(
    (r) => r.sales_count > 0
  );

  const total = rows.reduce(
    (acc, r) => ({
      revenue_cents: acc.revenue_cents + r.revenue_cents,
      profit_cents: acc.profit_cents + r.profit_cents,
      sales_count: acc.sales_count + r.sales_count,
    }),
    { revenue_cents: 0, profit_cents: 0, sales_count: 0 }
  );

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#B8C0CC]">
          Revenue &amp; profit over time
        </h2>
        <div className="flex items-center gap-1">
          {(["weekly", "monthly"] as Grain[]).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGrain(g)}
              className={`px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.08em] capitalize transition-colors ${
                grain === g
                  ? "bg-[#1B2A22] text-[#20B26B]"
                  : "text-[#77808C] hover:text-[#B8C0CC]"
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="border-t border-[#1E2227] py-10 text-center text-[12px] text-[#5A626D]">
          No sales in this window yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[440px] border-collapse text-[12px]">
            <thead>
              <tr className="border-b border-[#24282D] text-[9px] font-semibold uppercase tracking-[0.1em] text-[#5A626D]">
                <th className="py-2 pr-3 text-left font-semibold">
                  {grain === "weekly" ? "Week" : "Month"}
                </th>
                <th className="py-2 pr-3 text-right font-semibold">Sales</th>
                <th className="py-2 pr-3 text-right font-semibold">Revenue</th>
                <th className="py-2 pr-3 text-right font-semibold">Profit</th>
                <th className="py-2 text-right font-semibold">Margin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = marginPct(r.revenue_cents, r.profit_cents);
                return (
                  <tr
                    key={r.key}
                    className="border-b border-[#16191D] transition-colors hover:bg-[#0E1114]"
                  >
                    <td className="py-2.5 pr-3 text-left text-[#E6E8EB]">
                      {r.label}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#77808C]">
                      {r.sales_count}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">
                      {fmtMoney(r.revenue_cents)}
                    </td>
                    <td
                      className={`py-2.5 pr-3 text-right font-data tabular-nums ${pnlColor(
                        r.profit_cents
                      )}`}
                    >
                      {fmtMoney(r.profit_cents)}
                    </td>
                    <td className="py-2.5 text-right font-data tabular-nums text-[#77808C]">
                      {fmtPct(m, 0)}
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t border-[#343941] font-semibold">
                <td className="py-2.5 pr-3 text-left text-[#E6E8EB]">Total</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#B8C0CC]">
                  {total.sales_count}
                </td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">
                  {fmtMoney(total.revenue_cents)}
                </td>
                <td
                  className={`py-2.5 pr-3 text-right font-data tabular-nums ${pnlColor(
                    total.profit_cents
                  )}`}
                >
                  {fmtMoney(total.profit_cents)}
                </td>
                <td className="py-2.5 text-right font-data tabular-nums text-[#77808C]">
                  {fmtPct(
                    marginPct(total.revenue_cents, total.profit_cents),
                    0
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ── Position footer ──────────────────────────────────────────────────────── */

function Position({ snapshot }: { snapshot: Snapshot }) {
  const unrealized = snapshot.unrealized_pnl_cents;
  return (
    <section>
      <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#B8C0CC]">
        Position
        <span className="ml-2 font-normal normal-case tracking-normal text-[#5A626D]">
          what you hold today
        </span>
      </h2>
      <div className="grid grid-cols-2 gap-y-1 border-t border-[#24282D] pt-1 sm:flex sm:flex-wrap sm:items-start sm:gap-y-0 sm:divide-x sm:divide-[#1E2227]">
        <PositionStat
          label="Cash on hand"
          value={fmtMoney(snapshot.cash_on_hand_cents)}
          strong
        />
        <PositionStat
          label="Inventory at cost"
          value={fmtMoney(snapshot.cost_basis_cents)}
          note={`${snapshot.active_count} ${
            snapshot.active_count === 1 ? "card" : "cards"
          }`}
          strong
        />
        <PositionStat
          label="At market"
          value={fmtMoney(snapshot.inventory_value_cents)}
        />
        <PositionStat
          label="Unrealized gain"
          value={fmtMoney(unrealized)}
          note={
            snapshot.unrealized_pnl_pct != null
              ? `${snapshot.unrealized_pnl_pct >= 0 ? "+" : ""}${fmtPct(
                  snapshot.unrealized_pnl_pct,
                  1
                )}`
              : undefined
          }
          tone={unrealized >= 0 ? "pos" : "neg"}
        />
        {snapshot.trade_pending_count > 0 ? (
          <PositionStat
            label="Pending from trades"
            value={fmtMoney(snapshot.trade_pending_cents)}
            note={`${snapshot.trade_pending_count} traded-in ${
              snapshot.trade_pending_count === 1 ? "card" : "cards"
            } held · in unrealized`}
            tone={snapshot.trade_pending_cents >= 0 ? "pos" : "neg"}
          />
        ) : null}
        {snapshot.debt_cents > 0 ? (
          <PositionStat label="Debt" value={fmtMoney(-snapshot.debt_cents)} tone="neg" />
        ) : null}
        <PositionStat
          label="Net worth"
          value={fmtMoney(snapshot.market_equity_cents)}
          note={snapshot.debt_cents > 0 ? "cash + inventory − debt" : "cash + inventory"}
          strong
        />
      </div>
    </section>
  );
}


/* ── Shared bits ──────────────────────────────────────────────────────────── */

function fmtExact(cents: number): string {
  return MONEY_PRECISE.format(cents / 100);
}

/** Accounting style: negatives / expenses in parentheses. */
function fmtAcct(cents: number, expense = false): string {
  const v = expense ? -cents : cents;
  if (v === 0) return MONEY_PRECISE.format(0);
  if (v < 0) return `(${MONEY_PRECISE.format(-v / 100)})`;
  return MONEY_PRECISE.format(v / 100);
}

function SectionTitle({ children, note }: { children: React.ReactNode; note?: string }) {
  return (
    <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#B8C0CC]">
      {children}
      {note ? (
        <span className="ml-2 font-normal normal-case tracking-normal text-[#5A626D]">{note}</span>
      ) : null}
    </h2>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="border-t border-[#24282D] px-1 pt-3 pb-1">
      <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-[#77808C]">{label}</div>
      <div className="mt-1.5 font-data text-[18px] font-semibold tabular-nums text-[#E6E8EB]">{value}</div>
      {note ? <div className="mt-0.5 text-[10px] text-[#5A626D]">{note}</div> : null}
    </div>
  );
}

const SEVERITY_STYLE: Record<Severity, { dot: string; label: string; text: string }> = {
  act: { dot: "bg-[#E05C5C]", label: "Act", text: "text-[#E05C5C]" },
  watch: { dot: "bg-[#F0B429]", label: "Watch", text: "text-[#F0B429]" },
  good: { dot: "bg-[#20B26B]", label: "Good", text: "text-[#20B26B]" },
};

/* ── Overview ─────────────────────────────────────────────────────────────── */

function Overview({
  summary,
  thisWeek,
  weekly,
  monthly,
  grain,
  setGrain,
}: {
  summary: FinancialsSummary;
  thisWeek: { revenue_cents: number; profit_cents: number; sales_count: number };
  weekly: TimeRow[];
  monthly: TimeRow[];
  grain: Grain;
  setGrain: (g: Grain) => void;
}) {
  const review = useMemo(() => buildCfoReview(summary), [summary]);
  const { velocity, totals, snapshot } = summary;
  const l30 = totals.last_30d;
  const grossMargin = pctOf(l30.revenue_cents - l30.cogs_cents, l30.revenue_cents);
  const debtToEquity =
    snapshot.debt_cents > 0 && snapshot.book_equity_cents > 0
      ? snapshot.debt_cents / snapshot.book_equity_cents
      : null;

  return (
    <div className="space-y-10">
      <section className="grid grid-cols-1 divide-y divide-[#1E2227] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <Headline label="This week" totals={thisWeek} />
        <Headline label="This month" totals={totals.mtd} />
        <Headline label="This year" totals={totals.ytd} />
      </section>

      <section>
        <SectionTitle note="what a CFO would flag in this month's close">CFO review</SectionTitle>
        {review.length === 0 ? (
          <div className="border-t border-[#24282D] py-6 text-[12px] text-[#5A626D]">
            Nothing to flag — record a few sales and the review fills in.
          </div>
        ) : (
          <ul className="divide-y divide-[#16191D] border-t border-[#24282D]">
            {review.map((item) => {
              const st = SEVERITY_STYLE[item.severity];
              return (
                <li key={item.title} className="flex items-start gap-3 py-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${st.dot}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[13px] font-medium text-[#E6E8EB]">{item.title}</span>
                      <span className={`text-[9px] font-semibold uppercase tracking-[0.12em] ${st.text}`}>
                        {st.label}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[#8A939E]">{item.detail}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <SectionTitle note="last 30 days unless noted">Key ratios</SectionTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Kpi label="Gross margin" value={fmtPct(grossMargin, 1)} note="revenue − COGS" />
          <Kpi label="Net margin" value={fmtPct(l30.margin_pct, 1)} note="net income ÷ revenue" />
          <Kpi label="Avg order" value={fmtMoney(l30.avg_order_value_cents)} note={`${l30.sales_count} sales`} />
          <Kpi
            label="Fee load"
            value={fmtPct(pctOf(l30.fees_cents, l30.revenue_cents), 1)}
            note="fees ÷ revenue"
          />
          <Kpi
            label="Inventory turn"
            value={velocity.turn_rate_annualized != null ? `${velocity.turn_rate_annualized.toFixed(1)}×` : "—"}
            note="annualized, COGS ÷ inventory"
          />
          <Kpi
            label="Sell-through"
            value={fmtPct(velocity.sell_through_pct, 0)}
            note={`${velocity.sold_last_90d} sold · 90 days`}
          />
          <Kpi
            label="Avg hold"
            value={velocity.avg_hold_days != null ? `${velocity.avg_hold_days} days` : "—"}
            note="active inventory"
          />
          <Kpi
            label="Debt / equity"
            value={debtToEquity != null ? `${debtToEquity.toFixed(2)}×` : snapshot.debt_cents > 0 ? "n/m" : "0.00×"}
            note="book basis"
          />
        </div>
      </section>

      <Breakdown weekly={weekly} monthly={monthly} grain={grain} setGrain={setGrain} />

      <Position snapshot={snapshot} />
    </div>
  );
}

/* ── Income statement ─────────────────────────────────────────────────────── */

function IncomeStatementView({ summary }: { summary: FinancialsSummary }) {
  const [period, setPeriod] = useState<StatementPeriod>("mtd");
  const current = summary.totals[period];
  const compareKey = COMPARISON[period];
  const compare = compareKey ? summary.totals[compareKey] : null;
  const lines = incomeStatement(current);
  const compareLines = compare ? incomeStatement(compare) : null;
  const compareLabel =
    compareKey === "prev_30d" ? "Prior 30 days" : compareKey ? PERIOD_LABELS[compareKey] : null;

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SectionTitle note={`${current.sales_count} transactions`}>Income statement</SectionTitle>
        <div className="flex flex-wrap items-center gap-1">
          {(Object.keys(PERIOD_LABELS) as StatementPeriod[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.08em] transition-colors ${
                period === p ? "bg-[#1B2A22] text-[#20B26B]" : "text-[#77808C] hover:text-[#B8C0CC]"
              }`}
            >
              {PERIOD_LABELS[p]}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-[#24282D] text-[9px] font-semibold uppercase tracking-[0.1em] text-[#5A626D]">
              <th className="py-2 pr-3 text-left font-semibold">&nbsp;</th>
              <th className="py-2 pr-3 text-right font-semibold">{PERIOD_LABELS[period]}</th>
              <th className="py-2 pr-3 text-right font-semibold">% of rev</th>
              {compareLabel ? (
                <>
                  <th className="py-2 pr-3 text-right font-semibold">{compareLabel}</th>
                  <th className="py-2 text-right font-semibold">Change</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const prev = compareLines?.find((l) => l.key === line.key)?.cents ?? 0;
              const delta = line.cents - prev;
              const isSub = line.kind !== "line";
              const isTotal = line.kind === "total";
              const signedDelta = line.expense ? -delta : delta;
              return (
                <tr
                  key={line.key}
                  className={`${isSub ? "border-t border-[#343941]" : "border-b border-[#16191D]"} ${
                    isTotal ? "border-b-2 border-b-[#343941]" : ""
                  }`}
                >
                  <td
                    className={`py-2.5 pr-3 text-left ${
                      isSub ? "font-semibold text-[#E6E8EB]" : "pl-3 text-[#B8C0CC]"
                    }`}
                    title={line.hint}
                  >
                    {line.label}
                    {line.hint ? <span className="ml-1 text-[10px] text-[#5A626D]">ⓘ</span> : null}
                  </td>
                  <td
                    className={`py-2.5 pr-3 text-right font-data tabular-nums ${
                      isTotal ? `font-semibold ${pnlColor(line.cents)}` : isSub ? "font-semibold text-[#E6E8EB]" : "text-[#B8C0CC]"
                    }`}
                  >
                    {fmtAcct(line.cents, line.expense)}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#5A626D]">
                    {line.key === "revenue" ? "100%" : fmtPct(pctOf(line.cents, current.revenue_cents), 1)}
                  </td>
                  {compareLabel ? (
                    <>
                      <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#77808C]">
                        {fmtAcct(prev, line.expense)}
                      </td>
                      <td
                        className={`py-2.5 text-right font-data tabular-nums ${
                          delta === 0 ? "text-[#5A626D]" : signedDelta > 0 ? "text-[#20B26B]" : "text-[#E05C5C]"
                        }`}
                      >
                        {delta === 0 ? "—" : `${delta > 0 ? "+" : "−"}${fmtExact(Math.abs(delta))}`}
                      </td>
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {current.traded_in_profit_cents ? (
        <p className="mt-3 text-[11px] text-[#5A626D]">
          Net income includes {fmtExact(current.traded_in_profit_cents)} realized on cards that came in
          through trades (trade gains are deferred until the card sells).
        </p>
      ) : null}
    </section>
  );
}

/* ── Balance sheet ────────────────────────────────────────────────────────── */

function SheetRow({
  label,
  cents,
  kind = "line",
  note,
}: {
  label: string;
  cents: number;
  kind?: "line" | "subtotal" | "total";
  note?: string;
}) {
  const isSub = kind !== "line";
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-2.5 ${
        isSub ? "border-t border-[#343941]" : "border-b border-[#16191D]"
      } ${kind === "total" ? "border-b-2 border-b-[#343941]" : ""}`}
    >
      <div className={isSub ? "font-semibold text-[#E6E8EB]" : "pl-3 text-[#B8C0CC]"}>
        {label}
        {note ? <span className="ml-2 text-[11px] font-normal text-[#5A626D]">{note}</span> : null}
      </div>
      <div
        className={`font-data tabular-nums ${
          kind === "total" ? `font-semibold ${pnlColor(cents)}` : isSub ? "font-semibold text-[#E6E8EB]" : "text-[#B8C0CC]"
        }`}
      >
        {fmtAcct(cents)}
      </div>
    </div>
  );
}

function BalanceSheet({
  snapshot,
  onCash,
  onDebt,
}: {
  snapshot: Snapshot;
  onCash: () => void;
  onDebt: () => void;
}) {
  const assets = snapshot.cash_on_hand_cents + snapshot.cost_basis_cents;
  const liquidity =
    snapshot.debt_cents > 0 ? snapshot.cash_on_hand_cents / snapshot.debt_cents : null;
  return (
    <div className="grid grid-cols-1 gap-10 text-[13px] lg:grid-cols-2">
      <section>
        <SectionTitle note={`as of ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`}>
          Assets
        </SectionTitle>
        <SheetRow label="Cash" cents={snapshot.cash_on_hand_cents} />
        <SheetRow
          label="Inventory"
          cents={snapshot.cost_basis_cents}
          note={`at cost · ${snapshot.active_count} ${snapshot.active_count === 1 ? "card" : "cards"}`}
        />
        <SheetRow label="Total assets" cents={assets} kind="total" />
        <button type="button" onClick={onCash} className="mt-3 text-[11px] text-[#77808C] hover:text-[#E6E8EB] hover:underline">
          Adjust cash balance →
        </button>
      </section>

      <section>
        <SectionTitle>Liabilities &amp; equity</SectionTitle>
        <SheetRow label="Debt" cents={snapshot.debt_cents} />
        <SheetRow label="Total liabilities" cents={snapshot.debt_cents} kind="subtotal" />
        <SheetRow label="Owner's equity" cents={snapshot.book_equity_cents} note="assets − liabilities" />
        <SheetRow label="Total liabilities & equity" cents={snapshot.debt_cents + snapshot.book_equity_cents} kind="total" />
        <button type="button" onClick={onDebt} className="mt-3 text-[11px] text-[#77808C] hover:text-[#E6E8EB] hover:underline">
          Record debt or a payment →
        </button>
      </section>

      <section className="lg:col-span-2">
        <SectionTitle note="what the books would say at today's market prices">Memo — market basis</SectionTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Kpi label="Inventory at market" value={fmtMoney(snapshot.inventory_value_cents)} />
          <Kpi
            label="Unrealized gain"
            value={fmtMoney(snapshot.unrealized_pnl_cents)}
            note={snapshot.unrealized_pnl_pct != null ? `${fmtPct(snapshot.unrealized_pnl_pct, 1)} over cost` : undefined}
          />
          <Kpi label="Equity at market" value={fmtMoney(snapshot.market_equity_cents)} note="cash + market − debt" />
          <Kpi
            label="Cash ÷ debt"
            value={liquidity != null ? `${liquidity.toFixed(2)}×` : "No debt"}
            note="liquidity coverage"
          />
        </div>
      </section>
    </div>
  );
}

/* ── Cash flow ────────────────────────────────────────────────────────────── */

function CashFlowView({ summary }: { summary: FinancialsSummary }) {
  const rows = summary.cashflow.monthly;
  let running = 0;
  const withRunning = rows.map((r) => {
    running += r.net_cents;
    return { ...r, running };
  });
  const totals = rows.reduce(
    (a, r) => ({ in: a.in + r.cash_in_cents, out: a.out + r.cash_out_cents }),
    { in: 0, out: 0 }
  );
  return (
    <section>
      <SectionTitle note="real money in and out — not accrual profit">Cash flow · trailing 12 months</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-[#24282D] text-[9px] font-semibold uppercase tracking-[0.1em] text-[#5A626D]">
              <th className="py-2 pr-3 text-left font-semibold">Month</th>
              <th className="py-2 pr-3 text-right font-semibold">Collected</th>
              <th className="py-2 pr-3 text-right font-semibold">Spent on inventory</th>
              <th className="py-2 pr-3 text-right font-semibold">Net</th>
              <th className="py-2 text-right font-semibold">Running (12 mo)</th>
            </tr>
          </thead>
          <tbody>
            {[...withRunning].reverse().map((r) => (
              <tr key={r.month} className="border-b border-[#16191D] hover:bg-[#0E1114]">
                <td className="py-2.5 pr-3 text-left text-[#E6E8EB]">{fmtMonthYear(r.month)}</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#B8C0CC]">{fmtExact(r.cash_in_cents)}</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#B8C0CC]">{fmtAcct(r.cash_out_cents, true)}</td>
                <td className={`py-2.5 pr-3 text-right font-data tabular-nums ${pnlColor(r.net_cents)}`}>{fmtAcct(r.net_cents)}</td>
                <td className={`py-2.5 text-right font-data tabular-nums ${pnlColor(r.running)}`}>{fmtAcct(r.running)}</td>
              </tr>
            ))}
            <tr className="border-t border-[#343941] font-semibold">
              <td className="py-2.5 pr-3 text-left text-[#E6E8EB]">12-month total</td>
              <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">{fmtExact(totals.in)}</td>
              <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">{fmtAcct(totals.out, true)}</td>
              <td className={`py-2.5 pr-3 text-right font-data tabular-nums ${pnlColor(totals.in - totals.out)}`}>
                {fmtAcct(totals.in - totals.out)}
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[11px] text-[#5A626D]">
        Collected = net payouts from sales plus cash received in trades. Spent = cost of cards bought
        (traded-in cards excluded) plus cash and fees paid in trades.
      </p>
    </section>
  );
}

/* ── Unit economics ───────────────────────────────────────────────────────── */

function UnitEconomics({ summary }: { summary: FinancialsSummary }) {
  const { channels_90d, inventory, winners, losers } = summary;
  return (
    <div className="space-y-10">
      <section>
        <SectionTitle note="last 90 days">Profit by channel</SectionTitle>
        {channels_90d.length === 0 ? (
          <div className="border-t border-[#24282D] py-6 text-[12px] text-[#5A626D]">No sales in the last 90 days.</div>
        ) : (
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="border-b border-[#24282D] text-[9px] font-semibold uppercase tracking-[0.1em] text-[#5A626D]">
                <th className="py-2 pr-3 text-left font-semibold">Channel</th>
                <th className="py-2 pr-3 text-right font-semibold">Sales</th>
                <th className="py-2 pr-3 text-right font-semibold">Revenue</th>
                <th className="py-2 pr-3 text-right font-semibold">Profit</th>
                <th className="py-2 text-right font-semibold">Margin</th>
              </tr>
            </thead>
            <tbody>
              {channels_90d.map((c) => (
                <tr key={c.channel} className="border-b border-[#16191D]">
                  <td className="py-2.5 pr-3 text-[#E6E8EB]">{titleCase(c.channel)}</td>
                  <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#77808C]">{c.sales_count}</td>
                  <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">{fmtMoney(c.revenue_cents)}</td>
                  <td className={`py-2.5 pr-3 text-right font-data tabular-nums ${pnlColor(c.profit_cents)}`}>{fmtMoney(c.profit_cents)}</td>
                  <td className="py-2.5 text-right font-data tabular-nums text-[#77808C]">{fmtPct(c.margin_pct, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <SectionTitle note="days held, active inventory">Inventory aging</SectionTitle>
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-[#24282D] text-[9px] font-semibold uppercase tracking-[0.1em] text-[#5A626D]">
              <th className="py-2 pr-3 text-left font-semibold">Age</th>
              <th className="py-2 pr-3 text-right font-semibold">Cards</th>
              <th className="py-2 pr-3 text-right font-semibold">At cost</th>
              <th className="py-2 pr-3 text-right font-semibold">At market</th>
              <th className="py-2 text-right font-semibold">% of cost</th>
            </tr>
          </thead>
          <tbody>
            {inventory.aging.map((b) => (
              <tr key={b.label} className="border-b border-[#16191D]">
                <td className="py-2.5 pr-3 text-[#E6E8EB]">{b.label} days</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#77808C]">{b.count}</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#E6E8EB]">{fmtMoney(b.cost_basis_cents)}</td>
                <td className="py-2.5 pr-3 text-right font-data tabular-nums text-[#B8C0CC]">{fmtMoney(b.estimated_value_cents)}</td>
                <td className="py-2.5 text-right font-data tabular-nums text-[#77808C]">
                  {fmtPct(pctOf(b.cost_basis_cents, inventory.total_cost_basis_cents), 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
        {([
          ["Best sales", winners, "top 5 by profit · 180 days"],
          ["Worst sales", losers, "biggest losses · 180 days"],
        ] as const).map(([title, list, note]) => (
          <section key={title}>
            <SectionTitle note={note}>{title}</SectionTitle>
            {list.length === 0 ? (
              <div className="border-t border-[#24282D] py-6 text-[12px] text-[#5A626D]">None.</div>
            ) : (
              <ul className="divide-y divide-[#16191D] border-t border-[#24282D] text-[12px]">
                {list.map((p, i) => (
                  <li key={`${p.title}-${i}`} className="flex items-baseline justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-[#E6E8EB]">{p.title}</div>
                      <div className="text-[10px] text-[#5A626D]">
                        {titleCase(p.channel)} · {fmtMoney(p.revenue_cents)} on {fmtMoney(p.cogs_cents)} cost
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`font-data tabular-nums ${pnlColor(p.profit_cents)}`}>{fmtMoney(p.profit_cents)}</div>
                      <div className="text-[10px] text-[#5A626D]">{fmtPct(p.roi_pct, 0)} ROI</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

/* ── Page ─────────────────────────────────────────────────────────────────── */

type Tab = "overview" | "income" | "balance" | "cash" | "units";

const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "CFO overview" },
  { key: "income", label: "Income statement" },
  { key: "balance", label: "Balance sheet" },
  { key: "cash", label: "Cash flow" },
  { key: "units", label: "Unit economics" },
];

function LoadingAccounting() {
  return (
    <main className="min-h-screen bg-[#090B0D] text-[#E6E8EB]">
      <div className="animate-pulse space-y-6 p-6">
        <div className="h-7 w-40 bg-[#1E2227]" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="h-28 bg-[#1E2227]" />
          <div className="h-28 bg-[#1E2227]" />
          <div className="h-28 bg-[#1E2227]" />
        </div>
        <div className="h-64 bg-[#1E2227]" />
      </div>
    </main>
  );
}

export default function AccountingPage() {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<FinancialsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [grain, setGrain] = useState<Grain>("monthly");
  const [tab, setTab] = useState<Tab>("overview");
  const [cashOpen, setCashOpen] = useState(false);
  const [debtOpen, setDebtOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/business/financials/summary", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to load accounting");
      setSummary(data as FinancialsSummary);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const weekly = useMemo(() => (summary ? buildWeekly(summary.daily) : []), [summary]);
  const monthly = useMemo(() => (summary ? buildMonthly(summary.monthly) : []), [summary]);

  const exportCsv = () => {
    if (!summary) return;
    const csv = buildStatementsCsv(summary, BRAND_NAME);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hilliard-collectibles-statements-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <LoadingAccounting />;

  const thisWeek = weekly[0] ?? { revenue_cents: 0, profit_cents: 0, sales_count: 0 };

  return (
    <main className="min-h-screen bg-[#090B0D] text-[#E6E8EB]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#24282D] px-6 py-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[15px] font-semibold tracking-normal text-[#E6E8EB]">Accounting</h1>
          <span className="text-[10px] uppercase tracking-[0.12em] text-[#77808C]">
            CFO desk · synced with ledger
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <button type="button" onClick={() => setCashOpen(true)} className="border border-[#24282D] px-2.5 py-1 text-[#B8C0CC] hover:border-[#343941] hover:text-[#E6E8EB]">
            Cash
          </button>
          <button type="button" onClick={() => setDebtOpen(true)} className="border border-[#24282D] px-2.5 py-1 text-[#B8C0CC] hover:border-[#343941] hover:text-[#E6E8EB]">
            Debt
          </button>
          <button type="button" onClick={exportCsv} disabled={!summary} className="border border-[#24282D] px-2.5 py-1 text-[#B8C0CC] hover:border-[#343941] hover:text-[#E6E8EB] disabled:opacity-40">
            Export statements
          </button>
        </div>
      </header>

      <nav className="flex gap-1 overflow-x-auto border-b border-[#16191D] px-5" aria-label="Accounting sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`whitespace-nowrap border-b-2 px-2.5 py-2.5 text-[12px] transition-colors ${
              tab === t.key
                ? "border-[#E6E8EB] text-[#E6E8EB]"
                : "border-transparent text-[#77808C] hover:text-[#B8C0CC]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {error ? (
        <div className="m-6 border border-[#723030] bg-[#2A1111] p-2 text-[12px] text-[#E05C5C]">{error}</div>
      ) : null}

      {summary ? (
        <div className="mx-auto max-w-5xl px-6 py-8">
          {tab === "overview" ? (
            <Overview
              summary={summary}
              thisWeek={thisWeek}
              weekly={weekly}
              monthly={monthly}
              grain={grain}
              setGrain={setGrain}
            />
          ) : tab === "income" ? (
            <IncomeStatementView summary={summary} />
          ) : tab === "balance" ? (
            <BalanceSheet snapshot={summary.snapshot} onCash={() => setCashOpen(true)} onDebt={() => setDebtOpen(true)} />
          ) : tab === "cash" ? (
            <CashFlowView summary={summary} />
          ) : (
            <UnitEconomics summary={summary} />
          )}
        </div>
      ) : null}

      {cashOpen ? (
        <CashManagerModal isOpen={cashOpen} onClose={() => setCashOpen(false)} onChanged={() => load()} />
      ) : null}
      {debtOpen ? (
        <DebtManagerModal isOpen={debtOpen} onClose={() => setDebtOpen(false)} onChanged={() => load()} />
      ) : null}
    </main>
  );
}
