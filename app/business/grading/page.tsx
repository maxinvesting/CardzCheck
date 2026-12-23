"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import type { BusinessInventoryItem } from "@/types";
import {
  allInCostCents,
  breakEvenGrade,
  buildGradingForecast,
  type GradingForecastRow,
} from "@/lib/business/grading-forecast";
import {
  formatGradingCountdown,
  getGradingCountdown,
} from "@/lib/business/grading-turnaround";
import type { GradingSubmission, SubmissionCard } from "@/lib/business/grading-submissions";
import { DISPOSITION_LABELS } from "@/lib/business/grading-submission-plan";

const CardProfileDrawer = dynamic(
  () => import("@/components/business/CardProfileDrawer"),
  { ssr: false }
);
const CreateSubmissionModal = dynamic(
  () => import("@/components/business/CreateSubmissionModal"),
  { ssr: false }
);
const CompleteSubmissionModal = dynamic(
  () => import("@/components/business/CompleteSubmissionModal"),
  { ssr: false }
);
const EditSubmissionModal = dynamic(
  () => import("@/components/business/EditSubmissionModal"),
  { ssr: false }
);

const MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

function fmt(cents: number): string {
  return MONEY.format(cents / 100);
}

function fmtSigned(cents: number): string {
  return `${cents < 0 ? "-" : "+"}${fmt(Math.abs(cents))}`;
}

function pnlClass(cents: number): string {
  if (cents > 0) return "text-[#20B26B]";
  if (cents < 0) return "text-[#E05C5C]";
  return "text-[#B8C0CC]";
}

function fmtDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fmtIsoDate(iso: string | null | undefined): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "—";
  return fmtDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

interface GradingRow {
  item: BusinessInventoryItem;
  costCents: number;
  forecast: Map<string, GradingForecastRow>;
  breakEven: string | null;
  countdown: ReturnType<typeof getGradingCountdown>;
}

/** Every grade any card has an estimate for, highest first. */
function gradeColumns(rows: GradingRow[]): string[] {
  const set = new Set<string>();
  for (const row of rows) for (const g of row.forecast.keys()) set.add(g);
  return [...set].sort((a, b) => (Number(b) || 0) - (Number(a) || 0));
}

/** A submission with at least one card still out. */
interface OpenGroup {
  key: string;
  /** Null for cards marked at grading one by one, outside any submission. */
  id: string | null;
  name: string;
  reference: string | null;
  rows: GradingRow[];
  returned: SubmissionCard[];
}

function looseGroupName(item: BusinessInventoryItem): string {
  const what =
    [item.grading_submitted_company, item.grading_service].filter(Boolean).join(" ") || "At grading";
  const m = item.grading_sent_date?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return what;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${what} · ${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

/** Groups rows by submission, soonest back first (rows arrive in that order). */
function groupRows(rows: GradingRow[], submissions: GradingSubmission[]): OpenGroup[] {
  const byId = new Map(submissions.map((s) => [s.id, s]));
  const groups = new Map<string, OpenGroup>();
  for (const row of rows) {
    const sub = row.item.grading_submission_id ? byId.get(row.item.grading_submission_id) : undefined;
    const name = sub?.name ?? looseGroupName(row.item);
    const key = sub?.id ?? `loose:${name}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        id: sub?.id ?? null,
        name,
        reference: sub?.reference ?? null,
        rows: [],
        returned: sub?.cards.filter((c) => c.status !== "at_grading") ?? [],
      };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

/** Sum of value/profit across cards if every card came back at `grade`. */
function scenarioFor(rows: GradingRow[], grade: string) {
  let valueCents = 0;
  let costCents = 0;
  let estimated = 0;
  for (const row of rows) {
    const f = row.forecast.get(grade);
    if (!f) continue;
    valueCents += f.valueCents;
    costCents += row.costCents;
    estimated += 1;
  }
  return { valueCents, profitCents: valueCents - costCents, estimated };
}

export default function AtGradingPage() {
  const router = useRouter();
  const [items, setItems] = useState<BusinessInventoryItem[]>([]);
  const [submissions, setSubmissions] = useState<GradingSubmission[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [completing, setCompleting] = useState<{ id: string; name: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string; reference: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profileItemId, setProfileItemId] = useState<string | null>(null);
  const [showSubmission, setShowSubmission] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadInventory = useCallback(async () => {
    try {
      const [res, subsRes] = await Promise.all([
        fetch("/api/business/inventory", { cache: "no-store" }),
        fetch("/api/business/grading-submissions", { cache: "no-store" }),
      ]);
      if (res.status === 401) {
        router.push("/login?redirect=/business/grading");
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to load inventory");
      const subsData = await subsRes.json().catch(() => null);
      if (!subsRes.ok) throw new Error(subsData?.error || "Failed to load submissions");
      setItems(Array.isArray(data?.items) ? data.items : []);
      setSubmissions(Array.isArray(subsData?.submissions) ? subsData.submissions : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load inventory");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadInventory();
  }, [loadInventory]);

  const rows = useMemo<GradingRow[]>(() => {
    return items
      .filter((item) => item.status === "at_grading")
      .map((item) => {
        const costCents = allInCostCents(item);
        const forecastRows = buildGradingForecast(item.grading_value_estimates, costCents);
        return {
          item,
          costCents,
          forecast: new Map(forecastRows.map((r) => [r.grade, r])),
          breakEven: breakEvenGrade(forecastRows),
          countdown: getGradingCountdown(item.grading_sent_date, item.grading_turnaround_days),
        };
      })
      .sort(
        (a, b) =>
          (a.countdown?.daysRemaining ?? Number.POSITIVE_INFINITY) -
            (b.countdown?.daysRemaining ?? Number.POSITIVE_INFINITY) ||
          // Same return date: the order they were entered in.
          a.item.created_at.localeCompare(b.item.created_at)
      );
  }, [items]);

  const grades = useMemo(() => gradeColumns(rows), [rows]);

  const totals = useMemo(() => {
    const costCents = rows.reduce((sum, r) => sum + r.costCents, 0);
    const feeCents = rows.reduce((sum, r) => sum + (r.item.grading_fee_cents ?? 0), 0);
    const nextBack = rows.find((r) => r.countdown)?.countdown ?? null;
    return { costCents, feeCents, nextBack };
  }, [rows]);

  const scenarioGrades = grades.slice(0, 2);
  const groups = useMemo(() => groupRows(rows, submissions), [rows, submissions]);
  const completed = useMemo(
    () => submissions.filter((s) => s.cards.length > 0 && s.cards.every((c) => c.status !== "at_grading")),
    [submissions]
  );
  const completingItems = useMemo(
    () =>
      rows.map((r) => r.item).filter((i) => completing && i.grading_submission_id === completing.id),
    [rows, completing]
  );

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const undoCard = async (card: SubmissionCard) => {
    const sale = card.status === "sold" ? " and remove its sale from your books" : "";
    if (!window.confirm(`Put "${card.title}" back to at grading, clear its grade and value${sale}?`)) return;
    try {
      const res = await fetch(
        `/api/business/grading-submissions/${card.grading_submission_id}/cards/${card.id}/undo`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to undo");
      setNotice(`${card.title} is back at grading.`);
      await loadInventory();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to undo");
    }
  };

  /** Cards marked at grading one by one get a real submission on first use. */
  const ensureSubmission = async (group: OpenGroup): Promise<string | null> => {
    if (group.id) return group.id;
    try {
      const res = await fetch("/api/business/grading-submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: group.name, item_ids: group.rows.map((r) => r.item.id) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to create submission");
      await loadInventory();
      return data.id as string;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to create submission");
      return null;
    }
  };

  return (
    <main className="min-h-screen bg-[#090B0D] text-[#E6E8EB]">
      <header className="flex items-end justify-between gap-3 px-4 pb-3 pt-4">
        <div>
          <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-[#77808C]">
            Inventory
          </div>
          <h1 className="text-lg font-semibold">At Grading</h1>
        </div>
        <div className="flex items-center gap-4">
          <div className="hidden text-[11px] text-[#77808C] md:block">
            Values are your per-grade estimates, before selling fees.
          </div>
          <button
            type="button"
            onClick={() => setShowSubmission(true)}
            className="border border-[#20B26B] bg-[#20B26B] px-3 py-1.5 text-[13px] font-semibold text-[#07100B] hover:bg-[#33C47C]"
          >
            Create submission
          </button>
        </div>
      </header>

      {notice ? (
        <div className="mx-4 mb-3 flex items-center justify-between border border-[#1F5F45] bg-[#0E251B] px-3 py-2 text-xs text-[#20B26B]">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="px-1">
            x
          </button>
        </div>
      ) : null}

      <div className="overflow-x-auto border-y border-[#24282D] bg-[#0B0D0F]">
        <div
          className="grid min-w-[920px] divide-x divide-[#24282D]"
          style={{ gridTemplateColumns: `repeat(${3 + scenarioGrades.length}, minmax(0, 1fr))` }}
        >
          <SummaryCell label="Cards at grading" value={loading ? "—" : String(rows.length)} />
          <SummaryCell
            label="All-in cost"
            value={loading ? "—" : fmt(totals.costCents)}
            sub={totals.feeCents > 0 ? `incl. ${fmt(totals.feeCents)} grading fees` : undefined}
          />
          {scenarioGrades.map((grade) => {
            const s = scenarioFor(rows, grade);
            return (
              <SummaryCell
                key={grade}
                label={`If all ${grade}s`}
                value={fmt(s.valueCents)}
                sub={
                  <>
                    <span className={pnlClass(s.profitCents)}>{fmtSigned(s.profitCents)}</span>
                    {s.estimated < rows.length
                      ? ` · ${s.estimated} of ${rows.length} estimated`
                      : " profit"}
                  </>
                }
              />
            );
          })}
          <SummaryCell
            label="Next back"
            value={totals.nextBack ? fmtDate(totals.nextBack.estimatedReturnDate) : "—"}
            sub={totals.nextBack ? formatGradingCountdown(totals.nextBack) : undefined}
          />
        </div>
      </div>

      <section className="p-4">
        {error ? (
          <div className="border border-[#723030] bg-[#2A1111] px-3 py-2 text-xs text-[#E05C5C]">
            {error}
          </div>
        ) : loading ? (
          <div className="h-[240px] animate-pulse border border-[#24282D] bg-[#0B0D0F]" />
        ) : rows.length === 0 ? (
          <div className="border border-[#24282D] bg-[#0B0D0F] px-4 py-10 text-center text-sm text-[#77808C]">
            No cards at grading. Use Create submission to add a batch.
          </div>
        ) : (
          <div className="space-y-3">
            {groups.map((group) => {
              const open = expanded.has(group.key);
              const next = group.rows.find((r) => r.countdown)?.countdown ?? null;
              const total = group.rows.length + group.returned.length;
              const groupCost = group.rows.reduce((sum, r) => sum + r.costCents, 0);
              return (
                <div key={group.key} className="border border-[#24282D] bg-[#0B0D0F]">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => toggle(group.key)}
                      aria-expanded={open}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span className="w-3 text-[#77808C]" aria-hidden>
                        {open ? "−" : "+"}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-semibold text-[#E6E8EB]">
                          {group.name}
                          {group.reference ? (
                            <span className="ml-2 font-normal text-[#77808C]">#{group.reference}</span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-[#77808C]">
                          {group.returned.length > 0
                            ? `${group.returned.length} of ${total} cards back`
                            : `${total} card${total === 1 ? "" : "s"}`}
                          {` · ${fmt(groupCost)} all-in`}
                          {next ? (
                            <span className={next.overdue ? "text-[#E05C5C]" : "text-[#3B82F6]"}>
                              {` · ${formatGradingCountdown(next)}`}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const id = await ensureSubmission(group);
                          if (id) setEditing({ id, name: group.name, reference: group.reference });
                        }}
                        className="border border-[#343941] px-3 py-1.5 text-xs font-medium text-[#B8C0CC] hover:text-[#E6E8EB]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const id = await ensureSubmission(group);
                          if (id) setCompleting({ id, name: group.name });
                        }}
                        className="border border-[#20B26B] px-3 py-1.5 text-xs font-semibold text-[#20B26B] hover:bg-[#0E251B]"
                      >
                        Complete
                      </button>
                    </div>
                  </div>
                  {open ? (
                    <div className="border-t border-[#24282D]">
                      <GradingTable rows={group.rows} onOpen={setProfileItemId} />
                      {group.returned.length > 0 ? <ReturnedTable cards={group.returned} onUndo={undoCard} /> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {!loading && completed.length > 0 ? (
          <div className="mt-6">
            <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#77808C]">
              Completed submissions
            </h2>
            <div className="divide-y divide-[#24282D] border border-[#24282D] bg-[#0B0D0F]">
              {completed.map((sub) => {
                const open = expanded.has(sub.id);
                const valued = sub.cards.filter((c) => c.current_market_value_cents != null);
                const value = valued.reduce((sum, c) => sum + (c.current_market_value_cents ?? 0), 0);
                const profit = value - valued.reduce((sum, c) => sum + allInCostCents(c), 0);
                return (
                  <Fragment key={sub.id}>
                    <button
                      type="button"
                      onClick={() => toggle(sub.id)}
                      aria-expanded={open}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-[#111315]"
                    >
                      <span className="flex items-center gap-3">
                        <span className="w-3 text-[#77808C]" aria-hidden>
                          {open ? "−" : "+"}
                        </span>
                        <span>
                          <span className="block text-[13px] font-semibold text-[#E6E8EB]">
                            {sub.name}
                            {sub.reference ? (
                              <span className="ml-2 font-normal text-[#77808C]">#{sub.reference}</span>
                            ) : null}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-[#77808C]">
                            {sub.cards.length} card{sub.cards.length === 1 ? "" : "s"}
                          </span>
                        </span>
                      </span>
                      {valued.length > 0 ? (
                        <span className="text-right font-data text-[13px] tabular-nums">
                          {fmt(value)}
                          <span className={`block text-[11px] ${pnlClass(profit)}`}>
                            {fmtSigned(profit)}
                            {valued.length < sub.cards.length
                              ? ` on ${valued.length} of ${sub.cards.length}`
                              : ""}
                          </span>
                        </span>
                      ) : null}
                    </button>
                    {open ? <ReturnedTable cards={sub.cards} onUndo={undoCard} /> : null}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ) : null}
      </section>

      <CardProfileDrawer
        isOpen={profileItemId != null}
        itemId={profileItemId}
        item={profileItemId ? items.find((it) => it.id === profileItemId) ?? null : null}
        mode="business"
        onClose={() => setProfileItemId(null)}
        onSaved={(updated) => {
          setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
          void loadInventory();
        }}
      />

      <CompleteSubmissionModal
        isOpen={completing != null}
        submissionId={completing?.id ?? null}
        submissionName={completing?.name ?? ""}
        items={completingItems}
        onClose={() => setCompleting(null)}
        onCompleted={(summary) => {
          setNotice(summary);
          void loadInventory();
        }}
      />

      {editing ? (
        <EditSubmissionModal
          key={editing.id}
          submission={editing}
          others={groups.flatMap((g) =>
            g.id && g.id !== editing.id ? [{ id: g.id, name: g.name }] : []
          )}
          onClose={() => setEditing(null)}
          onSaved={() => void loadInventory()}
        />
      ) : null}

      <CreateSubmissionModal
        isOpen={showSubmission}
        onClose={() => setShowSubmission(false)}
        onCreated={(count) => {
          setNotice(
            `Added ${count} card${count === 1 ? "" : "s"} to inventory and At Grading.`
          );
          void loadInventory();
        }}
      />
    </main>
  );
}

function SummaryCell({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
}) {
  return (
    <div className="px-3 py-2">
      <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-[#77808C]">
        {label}
      </div>
      <div className="mt-0.5 font-data text-[13px] font-semibold tabular-nums text-[#E6E8EB]">
        {value}
      </div>
      {sub ? <div className="mt-0.5 text-[10px] text-[#77808C]">{sub}</div> : null}
    </div>
  );
}

function GradingTable({ rows, onOpen }: { rows: GradingRow[]; onOpen: (id: string) => void }) {
  const grades = gradeColumns(rows);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[920px] text-[13px]">
        <thead>
          <tr className="border-b border-[#24282D] text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-[#77808C]">
            <th className="px-3 py-2.5">Card</th>
            <th className="px-3 py-2.5">Submission</th>
            <th className="px-3 py-2.5">Return</th>
            <th className="px-3 py-2.5 text-right">All-in cost</th>
            {grades.map((g) => (
              <th key={g} className="px-3 py-2.5 text-right">
                If {g}
              </th>
            ))}
            <th className="px-3 py-2.5 text-right">Break-even</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1E2227]">
          {rows.map((row) => {
            const { item, countdown } = row;
            return (
              <tr
                key={item.id}
                onClick={() => onOpen(item.id)}
                className="cursor-pointer transition-colors hover:bg-[#111315]"
              >
                <td className="px-3 py-2.5">
                  <div className="font-medium text-[#E6E8EB]">{item.title}</div>
                  {item.card_number ? (
                    <div className="text-[11px] text-[#77808C]">#{item.card_number}</div>
                  ) : null}
                </td>
                <td className="px-3 py-2.5 text-[#B8C0CC]">
                  <div>
                    {[item.grading_submitted_company, item.grading_service]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </div>
                  <div className="text-[11px] text-[#77808C]">
                    Sent {fmtIsoDate(item.grading_sent_date)}
                    {item.grading_fee_cents ? ` · ${fmt(item.grading_fee_cents)} fee` : ""}
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  {countdown ? (
                    <>
                      <div className="text-[#B8C0CC]">{fmtDate(countdown.estimatedReturnDate)}</div>
                      <div
                        className={`text-[11px] ${
                          countdown.overdue ? "text-[#E05C5C]" : "text-[#3B82F6]"
                        }`}
                      >
                        {formatGradingCountdown(countdown)}
                      </div>
                    </>
                  ) : (
                    <span className="text-[#77808C]">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-data tabular-nums">
                  {fmt(row.costCents)}
                </td>
                {grades.map((g) => {
                  const f = row.forecast.get(g);
                  return (
                    <td key={g} className="px-3 py-2.5 text-right font-data tabular-nums">
                      {f ? (
                        <>
                          <div className="text-[#E6E8EB]">{fmt(f.valueCents)}</div>
                          <div className={`text-[11px] ${pnlClass(f.profitCents)}`}>
                            {fmtSigned(f.profitCents)}
                          </div>
                        </>
                      ) : (
                        <span className="text-[#4F5863]">—</span>
                      )}
                    </td>
                  );
                })}
                <td className="px-3 py-2.5 text-right">
                  {row.forecast.size === 0 ? (
                    <span className="text-[11px] text-[#77808C]">Add estimates</span>
                  ) : row.breakEven ? (
                    <span className="font-semibold text-[#E6E8EB]">
                      {item.grading_submitted_company ?? ""} {row.breakEven}
                    </span>
                  ) : (
                    <span className="text-[11px] text-[#E05C5C]">None covers cost</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Cards that are back: what they graded and where they went. */
function ReturnedTable({
  cards,
  onUndo,
}: {
  cards: SubmissionCard[];
  onUndo: (card: SubmissionCard) => Promise<void>;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-[13px]">
        <thead>
          <tr className="border-y border-[#24282D] text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-[#77808C]">
            <th className="px-3 py-2.5">Returned card</th>
            <th className="px-3 py-2.5">Grade</th>
            <th className="px-3 py-2.5">Went to</th>
            <th className="px-3 py-2.5 text-right">All-in cost</th>
            <th className="px-3 py-2.5 text-right">Value</th>
            <th className="px-3 py-2.5 text-right">Profit</th>
            <th className="w-14 px-3 py-2.5" />
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1E2227]">
          {cards.map((card) => {
            const cost = allInCostCents(card);
            const value = card.current_market_value_cents;
            return (
              <tr key={card.id}>
                <td className="px-3 py-2.5 font-medium text-[#E6E8EB]">{card.title}</td>
                <td className="px-3 py-2.5 text-[#B8C0CC]">
                  <div>{[card.grading_company, card.grade].filter(Boolean).join(" ") || "No grade"}</div>
                  {card.cert_number ? (
                    <div className="text-[11px] text-[#77808C]">Cert {card.cert_number}</div>
                  ) : null}
                </td>
                <td className="px-3 py-2.5 text-[#B8C0CC]">
                  <div>{card.grading_disposition ? DISPOSITION_LABELS[card.grading_disposition] : "—"}</div>
                  {card.status === "sold" ? <div className="text-[11px] text-[#20B26B]">Sold</div> : null}
                </td>
                <td className="px-3 py-2.5 text-right font-data tabular-nums">{fmt(cost)}</td>
                <td className="px-3 py-2.5 text-right font-data tabular-nums">
                  {value != null ? fmt(value) : "—"}
                </td>
                <td
                  className={`px-3 py-2.5 text-right font-data tabular-nums ${
                    value != null ? pnlClass(value - cost) : "text-[#4F5863]"
                  }`}
                >
                  {value != null ? fmtSigned(value - cost) : "—"}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <button
                    type="button"
                    onClick={() => void onUndo(card)}
                    aria-label={`Undo ${card.title}`}
                    className="text-[11px] text-[#77808C] underline hover:text-[#E6E8EB]"
                  >
                    Undo
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
