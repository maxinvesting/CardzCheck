"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

/** Rename a submission, set its PSA number, or merge it into another one. */
export default function EditSubmissionModal({
  submission,
  others,
  onClose,
  onSaved,
}: {
  submission: { id: string; name: string; reference: string | null };
  others: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(submission.name);
  const [reference, setReference] = useState(submission.reference ?? "");
  const [mergeInto, setMergeInto] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!mergeInto && !name.trim()) {
      setError("Enter a name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/business/grading-submissions/${submission.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mergeInto ? { merge_into: mergeInto } : { name: name.trim(), reference: reference.trim() || null }
        ),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to save");
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save");
      setSaving(false);
    }
  };

  const labelClass = "mb-1 block text-[10px] font-medium uppercase tracking-[0.08em] text-[#77808C]";
  const inputClass =
    "w-full border border-[#343941] bg-[#0F1317] px-3 py-2 text-sm text-[#E6E8EB] focus:border-[#5FA8FF] focus:outline-none disabled:opacity-40";

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 lg:pl-[17rem]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit submission"
        className="w-full max-w-md space-y-4 border border-[#24282D] bg-[#0B0D0F] p-5 text-[#E6E8EB] shadow-2xl"
      >
        <h2 className="text-sm font-semibold">Edit submission</h2>
        <label className="block">
          <span className={labelClass}>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={!!mergeInto} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Submission #</span>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            disabled={!!mergeInto}
            className={inputClass}
          />
        </label>
        {others.length > 0 ? (
          <label className="block">
            <span className={labelClass}>Merge into</span>
            <select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} className={inputClass}>
              <option value="">Keep separate</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {error ? (
          <div role="alert" className="border border-[#723030] bg-[#2A1111] px-3 py-2 text-xs text-[#E05C5C]">
            {error}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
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
            onClick={() => void save()}
            disabled={saving}
            className="border border-[#20B26B] bg-[#20B26B] px-4 py-2 text-sm font-semibold text-[#07100B] hover:bg-[#33C47C] disabled:opacity-50"
          >
            {saving ? "Saving…" : mergeInto ? "Merge" : "Save"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
