"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatGradingCountdown, getGradingCountdown } from "@/lib/business/grading-turnaround";
import type {
  LedgerTableRow,
  LedgerSortColumn,
  LedgerSortState,
} from "@/lib/business/ledger-table";
import { isAtAuction } from "@/lib/business/ledger-table";

export type LedgerInlineField =
  | "cost_basis_total_cents"
  | "current_market_value_cents"
  | "list_price_cents"
  | "status"
  | "channel";

export interface LedgerInlineEditPayload {
  rowId: string;
  field: LedgerInlineField;
  value: string | number | null;
}

interface LedgerTableProps {
  rows: LedgerTableRow[];
  selectedRowId?: string | null;
  onRowClick?: (row: LedgerTableRow) => void;
  selectedRowIds?: Set<string>;
  onToggleRow?: (rowId: string) => void;
  onToggleAll?: (allSelected: boolean) => void;
  onInlineEdit?: (payload: LedgerInlineEditPayload) => Promise<void> | void;
  /** When provided, "Profile" opens a drawer instead of routing. */
  onOpenProfile?: (row: LedgerTableRow) => void;
  /** When provided, renders a per-row "Sell" button that opens the sale flow. */
  onQuickSale?: (row: LedgerTableRow) => void;
  /** Current sort state; when provided headers become clickable sort controls. */
  sort?: LedgerSortState;
  /** Called with the clicked column; parent computes the next sort state. */
  onSort?: (column: LedgerSortColumn) => void;
}

const STATUS_OPTIONS = ["unlisted", "listed", "pending_sale", "at_grading", "sold", "returned", "traded"] as const;
const CHANNEL_OPTIONS = ["", "ebay", "whatnot", "alt", "fanatics", "instagram", "show", "local", "other", "veriswap"] as const;

const MONEY_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

const COMPACT_MONEY_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const PERCENT_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function formatMoney(cents: number | null, compact = false): string {
  if (cents == null) return "—";
  const dollars = cents / 100;
  return (compact ? COMPACT_MONEY_FORMATTER : MONEY_FORMATTER).format(dollars);
}

function formatSpread(pct: number | null): string {
  if (pct == null) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${PERCENT_FORMATTER.format(pct)}%`;
}

function formatDays(days: number | null): string {
  if (days == null) return "—";
  return `${days}d`;
}

function signedClassName(value: number | null): string {
  if (value == null) return "text-[color:var(--biz-faint)]";
  if (value > 0) return "text-[color:var(--biz-profit)]";
  if (value < 0) return "text-[color:var(--biz-danger)]";
  return "text-[color:var(--biz-muted)]";
}

// P&L uses concrete hex (matching the page summary strip) so it colors
// correctly regardless of whether the appearance theme vars are present:
// green in profit, red at a loss, grey at break-even.
function pnlClassName(value: number | null): string {
  if (value == null) return "text-[#77808C]";
  if (value > 0) return "text-[#20B26B]";
  if (value < 0) return "text-[#E05C5C]";
  return "text-[#B8C0CC]";
}

function neutralMoneyClassName(value: number | null): string {
  return value == null ? "text-[color:var(--biz-faint)]" : "text-[color:var(--biz-text)]";
}

function stopRowClick(event: React.MouseEvent<HTMLElement>) {
  event.stopPropagation();
}

type MoneyDraftParseResult =
  | { ok: true; cents: number | null }
  | { ok: false };

function parseMoneyDraft(value: string): MoneyDraftParseResult {
  const normalized = value.trim().replace(/[$,\s]/g, "");
  if (normalized === "") return { ok: true, cents: null };

  const dollars = Number(normalized);
  if (!Number.isFinite(dollars) || dollars < 0) return { ok: false };
  return { ok: true, cents: Math.round(dollars * 100) };
}

function SortArrow({ direction }: { direction: "asc" | "desc" }) {
  return (
    <span aria-hidden className="text-[color:var(--biz-text-strong)]">
      {direction === "desc" ? "▼" : "▲"}
    </span>
  );
}

function HeaderCell({
  children,
  align = "left",
  className = "",
  title,
  sortColumn,
  activeSort,
  onSort,
}: {
  children: React.ReactNode;
  align?: "left" | "right" | "center";
  className?: string;
  title?: string;
  /** When provided (with onSort), this header sorts by the given column. */
  sortColumn?: LedgerSortColumn;
  activeSort?: LedgerSortState;
  onSort?: (column: LedgerSortColumn) => void;
}) {
  const alignClass =
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  const sortable = Boolean(sortColumn && onSort);
  const isActive = sortable && activeSort?.column === sortColumn;

  const baseClass = `sticky top-0 z-10 border-b border-[color:var(--biz-border)] bg-[color:var(--biz-near-black)] px-2 py-2 text-[10px] font-medium uppercase tracking-[0.08em] ${alignClass} ${className}`;

  if (!sortable) {
    return (
      <th scope="col" title={title} className={`${baseClass} text-[color:var(--biz-muted)]`}>
        {children}
      </th>
    );
  }

  const justify =
    align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";

  return (
    <th
      scope="col"
      title={title}
      aria-sort={isActive ? (activeSort!.direction === "desc" ? "descending" : "ascending") : "none"}
      className={`${baseClass} ${
        isActive ? "text-[color:var(--biz-text-strong)]" : "text-[color:var(--biz-muted)]"
      }`}
    >
      <button
        type="button"
        onClick={() => onSort!(sortColumn!)}
        className={`group inline-flex w-full items-center gap-1 ${justify} uppercase tracking-[0.08em] transition-colors hover:text-[color:var(--biz-text-strong)] focus:outline-none focus:ring-1 focus:ring-[color:var(--biz-focus)]`}
        title="Click to sort"
      >
        <span>{children}</span>
        {isActive ? (
          <SortArrow direction={activeSort!.direction} />
        ) : (
          <span aria-hidden className="opacity-0 transition-opacity group-hover:opacity-40">
            ▼
          </span>
        )}
      </button>
    </th>
  );
}

function Cell({
  children,
  align = "left",
  className = "",
}: {
  children: React.ReactNode;
  align?: "left" | "right" | "center";
  className?: string;
}) {
  const alignClass =
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  return (
    <td
      className={`border-b border-[color:var(--biz-border-subtle)] px-2 py-1.5 align-middle text-[12px] leading-snug ${alignClass} ${className}`}
    >
      {children}
    </td>
  );
}

/**
 * Click-to-edit money cell. Shows formatted money; on click swaps to a number
 * input. Enter / blur saves, Escape cancels.
 */
function InlineMoneyCell({
  cents,
  onSave,
  ariaLabel,
  align = "right",
  className = "",
  emptyValue = null,
  detail,
}: {
  cents: number | null;
  onSave: (nextCents: number | null) => Promise<void> | void;
  ariaLabel: string;
  align?: "left" | "right" | "center";
  className?: string;
  emptyValue?: number | null;
  detail?: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  function startEdit(event: React.MouseEvent) {
    event.stopPropagation();
    setDraft(cents == null ? "" : (cents / 100).toFixed(2));
    setEditing(true);
  }

  async function commit() {
    const parsed = parseMoneyDraft(draft);
    if (!parsed.ok) {
      setEditing(false);
      return;
    }
    const nextCents = parsed.cents ?? emptyValue;
    if (nextCents === cents) {
      setEditing(false);
      return;
    }
    await onSave(nextCents);
    setEditing(false);
  }

  if (editing) {
    return (
      <Cell align={align} className={className}>
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onClick={stopRowClick}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              void commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
          aria-label={ariaLabel}
          className="w-full bg-transparent text-right text-[13px] tabular-nums text-[color:var(--biz-text-strong)] outline-none ring-1 ring-[color:var(--biz-border-strong)] focus:ring-[color:var(--biz-focus)] px-1"
        />
      </Cell>
    );
  }

  return (
    <Cell align={align} className={`tabular-nums ${className}`}>
      <button
        type="button"
        onClick={startEdit}
        onKeyDown={(e) => e.stopPropagation()}
        className="w-full text-right transition-colors hover:text-[color:var(--biz-text-strong)] hover:underline focus:outline-none focus:ring-1 focus:ring-[color:var(--biz-focus)]"
        aria-label={`Edit ${ariaLabel}`}
        title="Click to edit"
      >
        <span className="block">{formatMoney(cents)}</span>
        {detail ? (
          <span className="block text-[9px] uppercase tracking-[0.08em] text-[color:var(--biz-muted)]">
            {detail}
          </span>
        ) : null}
      </button>
    </Cell>
  );
}

function GradingCountdownNote({ item }: { item: LedgerTableRow["item"] }) {
  if (item.status !== "at_grading") return null;
  const countdown = getGradingCountdown(item.grading_sent_date, item.grading_turnaround_days);
  if (!countdown) return null;
  return (
    <div
      className={`mt-0.5 whitespace-nowrap text-[10px] tabular-nums ${
        countdown.overdue ? "text-[#E05C5C]" : "text-[#5FA8FF]"
      }`}
      title={`Est. back ${countdown.estimatedReturnDate.toLocaleDateString()}`}
    >
      {formatGradingCountdown(countdown)}
    </div>
  );
}

function InlineSelectCell({
  value,
  options,
  onSave,
  ariaLabel,
  formatOption,
  footer,
}: {
  value: string | null;
  options: ReadonlyArray<string>;
  onSave: (next: string) => Promise<void> | void;
  ariaLabel: string;
  formatOption?: (v: string) => string;
  footer?: React.ReactNode;
}) {
  return (
    <Cell align="center">
      <select
        value={value ?? ""}
        onClick={stopRowClick}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          void onSave(e.target.value);
        }}
        aria-label={ariaLabel}
        className="w-full max-w-full bg-[color:var(--biz-near-black)] text-[11px] text-[color:var(--biz-text)] border border-[color:var(--biz-border)] px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-[color:var(--biz-focus)]"
      >
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt === "" ? "—" : formatOption ? formatOption(opt) : opt}
          </option>
        ))}
      </select>
      {footer}
    </Cell>
  );
}

export default function LedgerTable({
  rows,
  selectedRowId = null,
  onRowClick,
  selectedRowIds,
  onToggleRow,
  onToggleAll,
  onInlineEdit,
  onOpenProfile,
  onQuickSale,
  sort,
  onSort,
}: LedgerTableProps) {
  const selectable = Boolean(selectedRowIds && onToggleRow);
  const allSelected =
    selectable && rows.length > 0 && rows.every((r) => selectedRowIds!.has(r.id));
  const someSelected =
    selectable && rows.some((r) => selectedRowIds!.has(r.id)) && !allSelected;

  if (rows.length === 0) {
    return (
      <div className="border border-[color:var(--biz-border)] bg-[color:var(--biz-surface)] px-4 py-10 text-center text-sm text-[color:var(--biz-muted)]">
        No active inventory.
      </div>
    );
  }

  async function handleEdit(rowId: string, field: LedgerInlineField, value: string | number | null) {
    if (!onInlineEdit) return;
    await onInlineEdit({ rowId, field, value });
  }

  return (
    <div className="overflow-hidden border border-[color:var(--biz-border)] bg-[color:var(--biz-surface)]">
      <div className="max-h-[calc(100vh-190px)] overflow-auto">
        <table className="w-full border-collapse font-data text-[12px]">
          <thead>
            <tr>
              {selectable ? (
                <HeaderCell align="center" className="w-[32px]">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected;
                    }}
                    onChange={() => onToggleAll?.(allSelected)}
                    aria-label={allSelected ? "Deselect all rows" : "Select all rows"}
                    className="cursor-pointer"
                  />
                </HeaderCell>
              ) : null}
              <HeaderCell
                className="min-w-[180px]"
                sortColumn="card"
                activeSort={sort}
                onSort={onSort}
              >
                Card
              </HeaderCell>
              <HeaderCell className="w-[64px]">Grade</HeaderCell>
              <HeaderCell
                align="right"
                className="w-[78px]"
                sortColumn="cost"
                activeSort={sort}
                onSort={onSort}
              >
                Cost
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[84px]"
                title="Estimated Value (CMV)"
                sortColumn="cmv"
                activeSort={sort}
                onSort={onSort}
              >
                CMV
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[80px]"
                sortColumn="price"
                activeSort={sort}
                onSort={onSort}
              >
                Price
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[82px]"
                title="Lowest Listing"
                sortColumn="lowest"
                activeSort={sort}
                onSort={onSort}
              >
                Lowest
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[64px]"
                sortColumn="spread"
                activeSort={sort}
                onSort={onSort}
              >
                Spread
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[80px]"
                sortColumn="pnl"
                activeSort={sort}
                onSort={onSort}
              >
                P&amp;L
              </HeaderCell>
              <HeaderCell
                align="right"
                className="w-[52px]"
                sortColumn="days"
                activeSort={sort}
                onSort={onSort}
              >
                Days
              </HeaderCell>
              <HeaderCell align="center" className="w-[104px]">
                Status
              </HeaderCell>
              <HeaderCell align="center" className="w-[92px]">
                Channel
              </HeaderCell>
              {onQuickSale ? (
                <HeaderCell align="center" className="w-[72px]">
                  <span className="sr-only">Actions</span>
                </HeaderCell>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const selected = row.id === selectedRowId;
              const isChecked = selectable ? selectedRowIds!.has(row.id) : false;
              return (
                <tr
                  key={row.id}
                  tabIndex={0}
                  onClick={() => onRowClick?.(row)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onRowClick?.(row);
                    }
                  }}
                  className={`group cursor-pointer outline-none transition-colors hover:bg-[color:var(--biz-hover)] focus:bg-[color:var(--biz-hover)] ${
                    selected || isChecked ? "bg-[color:var(--biz-surface-soft)]" : ""
                  }`}
                >
                  {selectable ? (
                    <Cell align="center">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={stopRowClick}
                        onChange={() => onToggleRow?.(row.id)}
                        aria-label={`Select ${row.cardLabel}`}
                        className="cursor-pointer"
                      />
                    </Cell>
                  ) : null}
                  <Cell className="max-w-[260px]">
                    <div className="min-w-0">
                      {onOpenProfile ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenProfile(row);
                          }}
                          className="block w-full truncate text-left font-medium text-[color:var(--biz-text-strong)] underline-offset-2 transition-colors hover:text-[color:var(--biz-text)] hover:underline focus:underline focus:outline-none"
                          aria-label={`Open profile for ${row.cardLabel}`}
                        >
                          {row.cardLabel}
                        </button>
                      ) : (
                        <Link
                          href={`/card/${row.id}?from=business`}
                          onClick={stopRowClick}
                          className="block truncate font-medium text-[color:var(--biz-text-strong)] underline-offset-2 transition-colors hover:text-[color:var(--biz-text)] hover:underline focus:underline focus:outline-none"
                          aria-label={`Open profile for ${row.cardLabel}`}
                        >
                          {row.cardLabel}
                        </Link>
                      )}
                      {row.cardMeta && (
                        <div className="mt-0.5 truncate text-[10px] text-[color:var(--biz-muted)]">
                          {row.cardMeta}
                        </div>
                      )}
                    </div>
                  </Cell>
                  <Cell>
                    <span className="text-[color:var(--biz-muted)]">{row.gradeLabel}</span>
                  </Cell>
                  {onInlineEdit ? (
                    <InlineMoneyCell
                      cents={row.costBasisCents}
                      onSave={(next) => handleEdit(row.id, "cost_basis_total_cents", next)}
                      ariaLabel={`cost basis for ${row.cardLabel}`}
                      className="text-[color:var(--biz-text)]"
                      emptyValue={0}
                    />
                  ) : (
                    <Cell align="right" className="tabular-nums text-[color:var(--biz-text)]">
                      {formatMoney(row.costBasisCents)}
                    </Cell>
                  )}
                  {onInlineEdit ? (
                    <InlineMoneyCell
                      cents={row.estimatedValueCents}
                      onSave={(next) =>
                        handleEdit(
                          row.id,
                          "current_market_value_cents",
                          next == null ? null : Math.round(next / Math.max(row.quantity, 1))
                        )
                      }
                      ariaLabel={`CMV for ${row.cardLabel}`}
                      className={neutralMoneyClassName(row.estimatedValueCents)}
                      detail={
                        row.estimatedValueSource === "fallback"
                          ? "Fallback"
                          : row.estimatedValueSource === "cost"
                            ? "At cost"
                            : undefined
                      }
                    />
                  ) : (
                    <Cell
                      align="right"
                      className={`tabular-nums ${neutralMoneyClassName(row.estimatedValueCents)}`}
                    >
                      <div>{formatMoney(row.estimatedValueCents)}</div>
                      {(row.estimatedValueSource === "fallback" ||
                        row.estimatedValueSource === "cost") && (
                        <div className="text-[9px] uppercase tracking-[0.08em] text-[color:var(--biz-muted)]">
                          {row.estimatedValueSource === "cost" ? "At cost" : "Fallback"}
                        </div>
                      )}
                    </Cell>
                  )}
                  {onInlineEdit ? (
                    <InlineMoneyCell
                      cents={row.yourPriceCents}
                      onSave={(next) => handleEdit(row.id, "list_price_cents", next)}
                      ariaLabel={`your price for ${row.cardLabel}`}
                      className={neutralMoneyClassName(row.yourPriceCents)}
                    />
                  ) : (
                    <Cell
                      align="right"
                      className={`tabular-nums ${neutralMoneyClassName(row.yourPriceCents)}`}
                    >
                      {formatMoney(row.yourPriceCents)}
                    </Cell>
                  )}
                  <Cell
                    align="right"
                    className={`tabular-nums ${neutralMoneyClassName(row.lowestListingCents)}`}
                  >
                    {formatMoney(row.lowestListingCents)}
                  </Cell>
                  <Cell align="right" className={`tabular-nums ${signedClassName(row.spreadPct)}`}>
                    {formatSpread(row.spreadPct)}
                  </Cell>
                  <Cell align="right" className={`tabular-nums ${pnlClassName(row.pnlCents)}`}>
                    {formatMoney(row.pnlCents)}
                  </Cell>
                  <Cell align="right" className="tabular-nums text-[color:var(--biz-muted)]">
                    {formatDays(row.daysHeld)}
                  </Cell>
                  {onInlineEdit ? (
                    <InlineSelectCell
                      value={row.item.status ?? "unlisted"}
                      options={STATUS_OPTIONS as unknown as string[]}
                      onSave={(next) => handleEdit(row.id, "status", next)}
                      ariaLabel={`status for ${row.cardLabel}`}
                      formatOption={
                        isAtAuction(row.item)
                          ? (v) => (v === "listed" ? "at auction" : v)
                          : undefined
                      }
                      footer={<GradingCountdownNote item={row.item} />}
                    />
                  ) : (
                    <Cell align="center">
                      <span
                        className={`inline-flex min-w-[68px] justify-center border px-2 py-0.5 text-[10px] font-medium ${
                          row.status === "Listed" || row.status === "At Auction"
                            ? "border-[color:var(--biz-border-strong)] bg-[color:var(--biz-surface-soft)] text-[color:var(--biz-text-strong)]"
                            : "border-[color:var(--biz-border)] bg-[color:var(--biz-near-black)] text-[color:var(--biz-muted)]"
                        }`}
                      >
                        {row.status}
                      </span>
                      <GradingCountdownNote item={row.item} />
                    </Cell>
                  )}
                  {onInlineEdit ? (
                    <InlineSelectCell
                      value={row.item.channel ?? ""}
                      options={CHANNEL_OPTIONS as unknown as string[]}
                      onSave={(next) => handleEdit(row.id, "channel", next || null)}
                      ariaLabel={`channel for ${row.cardLabel}`}
                    />
                  ) : (
                    <Cell align="center">
                      <span className="text-[color:var(--biz-muted)] text-[11px]">
                        {row.item.channel ?? "—"}
                      </span>
                    </Cell>
                  )}
                  {onQuickSale ? (
                    <Cell align="center">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onQuickSale(row);
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="inline-flex items-center justify-center border border-[#1F5F45] bg-[#0E251B] px-2.5 py-1 text-[11px] font-semibold text-[#20B26B] transition-colors hover:bg-[#123526] hover:text-[#33C47C] focus:outline-none focus:ring-1 focus:ring-[color:var(--biz-focus)]"
                        aria-label={`Record a sale for ${row.cardLabel}`}
                        title="Record a sale"
                      >
                        Sell
                      </button>
                    </Cell>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
