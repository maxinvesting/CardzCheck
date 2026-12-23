"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { BusinessInventoryItem } from "@/types";
import { allInCostCents, gradeTiersFor } from "@/lib/business/grading-forecast";
import {
  completeCardProblem,
  DISPOSITION_LABELS,
  GRADING_DISPOSITIONS,
  NO_GRADE,
  type CompleteCardInput,
  type GradingDisposition,
} from "@/lib/business/grading-submission-plan";

/**
 * Close out a returned submission: grade, cert, value and destination for each
 * card. Cards left without a grade stay at grading, so a submission can be
 * finished in more than one sitting.
 */

interface Props {
  isOpen: boolean;
  submissionId: string | null;
  submissionName: string;
  items: BusinessInventoryItem[];
  onClose: () => void;
  onCompleted: (summary: string) => void;
}

interface Row {
  grade: string;
  cert: string;
  value: string;
  /** True once the value was typed, so changing the grade won't overwrite it. */
  valueTouched: boolean;
  disposition: GradingDisposition | "";
}

type TextColumn = "grade" | "cert" | "value";

const EMPTY: Row = { grade: "", cert: "", value: "", valueTouched: false, disposition: "" };

const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmt = (cents: number) => MONEY.format(cents / 100);
const fmtSigned = (cents: number) => `${cents < 0 ? "-" : "+"}${fmt(Math.abs(cents))}`;
const pnlClass = (cents: number) => (cents < 0 ? "text-[#E05C5C]" : "text-[#20B26B]");

function toCents(value: string): number | null {
  const n = Number.parseFloat(value.replace(/[$,]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Applies a typed change; a new grade pulls in that grade's estimate. */
function applyChange(item: BusinessInventoryItem, row: Row, column: TextColumn, text: string): Row {
  if (column === "value") return { ...row, value: text, valueTouched: text.trim() !== "" };
  if (column === "cert") return { ...row, cert: text };
  const next = { ...row, grade: text };
  if (!row.valueTouched) {
    const estimate = item.grading_value_estimates?.[text.trim()];
    next.value = estimate != null ? String(estimate / 100) : "";
  }
  return next;
}

export default function CompleteSubmissionModal({
  isOpen,
  submissionId,
  submissionName,
  items,
  onClose,
  onCompleted,
}: Props) {
  const [mounted, setMounted] = useState(false);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [returnedDate, setReturnedDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!isOpen) return;
    setRows({});
    setReturnedDate(today());
    setError(null);
  }, [isOpen, submissionId]);

  const rowFor = (id: string): Row => rows[id] ?? EMPTY;
  const ready = items.filter((item) => rowFor(item.id).grade.trim() !== "");

  const totals = useMemo(() => {
    let cost = 0;
    let value = 0;
    let valued = 0;
    let offers = 0;
    let offerCents = 0;
    for (const item of items) {
      const row = rows[item.id];
      if (!row?.grade.trim()) continue;
      const cents = toCents(row.value);
      if (cents == null) continue;
      valued += 1;
      cost += allInCostCents(item);
      value += cents;
      if (row.disposition === "psa_offer") {
        offers += 1;
        offerCents += cents;
      }
    }
    return { value, valued, profit: value - cost, offers, offerCents };
  }, [items, rows]);

  const change = (item: BusinessInventoryItem, column: TextColumn, text: string) =>
    setRows((prev) => ({
      ...prev,
      [item.id]: applyChange(item, prev[item.id] ?? EMPTY, column, text),
    }));

  const setDisposition = (id: string, disposition: GradingDisposition) =>
    setRows((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY), disposition } }));

  /** Pasting a spreadsheet column fills downward from the target card. */
  const handlePaste = (
    index: number,
    column: TextColumn,
    e: React.ClipboardEvent<HTMLInputElement>
  ) => {
    const lines = e.clipboardData.getData("text").replace(/\r/g, "").replace(/\n+$/, "").split("\n");
    if (lines.length < 2) return;
    e.preventDefault();
    setRows((prev) => {
      const next = { ...prev };
      lines.forEach((line, i) => {
        const item = items[index + i];
        if (!item) return;
        const text = line.split("\t")[0].trim();
        next[item.id] = applyChange(item, next[item.id] ?? EMPTY, column, text);
      });
      return next;
    });
  };

  const submit = async () => {
    setError(null);
    if (!returnedDate) {
      setError("Pick the date the submission came back.");
      return;
    }
    const cards: CompleteCardInput[] = [];
    for (const item of items) {
      const row = rowFor(item.id);
      if (!row.grade.trim()) {
        if (row.cert.trim() || row.valueTouched) {
          setError(`"${item.title}" needs a grade.`);
          return;
        }
        continue;
      }
      if (!row.disposition) {
        setError(`Choose what to do with "${item.title}".`);
        return;
      }
      if (row.value.trim() && toCents(row.value) == null) {
        setError(`"${item.title}" has a value that isn't a number.`);
        return;
      }
      const card: CompleteCardInput = {
        item_id: item.id,
        grading_company: item.grading_submitted_company || "PSA",
        grade: row.grade.trim(),
        cert_number: row.cert.trim() || null,
        value_cents: toCents(row.value),
        disposition: row.disposition,
      };
      const problem = completeCardProblem(card);
      if (problem) {
        setError(`"${item.title}" ${problem}.`);
        return;
      }
      cards.push(card);
    }
    if (cards.length === 0) {
      setError("Enter a grade for at least one card.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/business/grading-submissions/${submissionId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returned_date: returnedDate, cards }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to complete submission");

      const left = items.length - data.completed;
      const summary = [
        `${submissionName}: ${data.completed} card${data.completed === 1 ? "" : "s"} completed`,
        data.sold > 0 ? `${data.sold} PSA offer${data.sold === 1 ? "" : "s"} recorded as sold` : "",
        left > 0 ? `${left} still at grading` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (data.completed > 0) onCompleted(summary);
      if (data.failed.length > 0) {
        setError(
          `${data.failed.length} card${data.failed.length === 1 ? "" : "s"} didn't save and ${
            data.failed.length === 1 ? "is" : "are"
          } still below: ${data.failed[0].title} (${data.failed[0].error}).`
        );
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to complete submission");
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !mounted) return null;

  const cellClass =
    "w-full border border-[#24282D] bg-[#0F1317] px-2 py-1.5 text-[13px] text-[#E6E8EB] placeholder-[#4F5863] focus:border-[#5FA8FF] focus:outline-none";
  const gradeOptions = Array.from(
    new Set([...items.flatMap((i) => gradeTiersFor(i.grading_submitted_company)), NO_GRADE])
  );

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-start justify-center overflow-y-auto bg-black/70 p-4 lg:pl-[17rem]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Complete ${submissionName}`}
        className="my-6 w-full max-w-6xl border border-[#24282D] bg-[#0B0D0F] text-[#E6E8EB] shadow-2xl"
      >
        <div className="flex items-start justify-between border-b border-[#24282D] px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold">Complete {submissionName}</h2>
            <p className="mt-1 text-xs text-[#77808C]">
              Cards without a grade stay at grading, so you can finish the rest later. Type
              &quot;{NO_GRADE}&quot; for a card that came back ungraded.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-2 text-xl leading-none text-[#77808C] hover:text-[#E6E8EB]"
            aria-label="Close"
          >
            x
          </button>
        </div>

        <div className="space-y-4 px-5 py-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium uppercase tracking-[0.08em] text-[#77808C]">
                Date back
              </span>
              <input
                type="date"
                value={returnedDate}
                onChange={(e) => setReturnedDate(e.target.value)}
                className={cellClass}
              />
            </label>
            <div>
              <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.08em] text-[#77808C]">
                Set every card to
              </div>
              <div className="flex flex-wrap gap-1.5">
                {GRADING_DISPOSITIONS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => items.forEach((item) => setDisposition(item.id, d))}
                    className="border border-[#343941] px-2.5 py-1.5 text-xs text-[#B8C0CC] hover:border-[#5A626E] hover:text-[#E6E8EB]"
                  >
                    {DISPOSITION_LABELS[d]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <datalist id="complete-submission-grades">
            {gradeOptions.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>

          <div className="overflow-x-auto border border-[#24282D]">
            <table className="w-full min-w-[690px] text-[13px]">
              <thead>
                <tr className="border-b border-[#24282D] text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-[#77808C]">
                  <th className="px-3 py-2">Card</th>
                  <th className="w-[104px] px-2 py-2">Grade</th>
                  <th className="w-[116px] px-2 py-2">Cert #</th>
                  <th className="w-[136px] px-2 py-2">What to do</th>
                  <th className="w-[112px] px-2 py-2">Value ($)</th>
                  <th className="w-[96px] px-3 py-2 text-right">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2227]">
                {items.map((item, i) => {
                  const row = rowFor(item.id);
                  const cost = allInCostCents(item);
                  const cents = toCents(row.value);
                  const isOffer = row.disposition === "psa_offer";
                  return (
                    <tr key={item.id}>
                      <td className="px-3 py-2">
                        <div className="font-medium">{item.title}</div>
                        <div className="text-[11px] text-[#77808C]">
                          {item.card_number ? `#${item.card_number} · ` : ""}
                          {fmt(cost)} all-in
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <input
                          value={row.grade}
                          onChange={(e) => change(item, "grade", e.target.value)}
                          onPaste={(e) => handlePaste(i, "grade", e)}
                          list="complete-submission-grades"
                          aria-label={`Grade for ${item.title}`}
                          className={cellClass}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          value={row.cert}
                          onChange={(e) => change(item, "cert", e.target.value)}
                          onPaste={(e) => handlePaste(i, "cert", e)}
                          aria-label={`Cert number for ${item.title}`}
                          className={`${cellClass} font-data tabular-nums`}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={row.disposition}
                          onChange={(e) =>
                            setDisposition(item.id, e.target.value as GradingDisposition)
                          }
                          aria-label={`What to do with ${item.title}`}
                          className={cellClass}
                        >
                          <option value="" disabled>
                            Choose
                          </option>
                          {GRADING_DISPOSITIONS.map((d) => (
                            <option key={d} value={d}>
                              {DISPOSITION_LABELS[d]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <input
                          inputMode="decimal"
                          value={row.value}
                          onChange={(e) => change(item, "value", e.target.value)}
                          onPaste={(e) => handlePaste(i, "value", e)}
                          placeholder={isOffer ? "Offer amount" : ""}
                          aria-label={`${isOffer ? "Offer amount" : "Value"} for ${item.title}`}
                          className={`${cellClass} text-right font-data tabular-nums`}
                        />
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-data tabular-nums ${
                          cents == null ? "text-[#4F5863]" : pnlClass(cents - cost)
                        }`}
                      >
                        {cents == null ? "—" : fmtSigned(cents - cost)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="text-[11px] text-[#77808C]">
            PSA auction shows the card as at auction in Inventory until you mark it sold. Vault and Ship to me keep it in inventory. PSA offer
            records a sale at the value you enter and adds it to cash on hand.
          </p>

          {totals.offers > 0 ? (
            <div className="border border-[#5A4A1F] bg-[#1F1A0E] px-3 py-2 text-xs text-[#E0B75C]">
              {totals.offers} PSA offer{totals.offers === 1 ? "" : "s"} will be recorded as sold for{" "}
              {fmt(totals.offerCents)}.
            </div>
          ) : null}
          {error ? (
            <div role="alert" className="border border-[#723030] bg-[#2A1111] px-3 py-2 text-xs text-[#E05C5C]">
              {error}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#24282D] pt-4">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-[#77808C]">
              <span>
                <span className="font-semibold text-[#E6E8EB]">{ready.length}</span> of {items.length} graded
              </span>
              {totals.valued > 0 ? (
                <>
                  <span>
                    Value <span className="font-data text-[#E6E8EB]">{fmt(totals.value)}</span>
                  </span>
                  <span>
                    Profit{" "}
                    <span className={`font-data ${pnlClass(totals.profit)}`}>{fmtSigned(totals.profit)}</span>
                  </span>
                </>
              ) : null}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="border border-[#343941] px-4 py-2 text-sm font-medium text-[#B8C0CC] hover:text-[#E6E8EB]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={saving || ready.length === 0}
                className="border border-[#20B26B] bg-[#20B26B] px-4 py-2 text-sm font-semibold text-[#07100B] hover:bg-[#33C47C] disabled:opacity-50"
              >
                {saving
                  ? "Saving…"
                  : ready.length === items.length
                    ? "Complete submission"
                    : `Complete ${ready.length} card${ready.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
