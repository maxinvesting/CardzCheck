import type { BusinessInventoryItem } from "@/types";

/**
 * Pure rules for closing out a grading submission — shared by the completion
 * screen and the server so both agree on what each choice does to a card.
 */

export const GRADING_DISPOSITIONS = ["psa_auction", "psa_offer", "vault", "ship_home"] as const;
export type GradingDisposition = (typeof GRADING_DISPOSITIONS)[number];

export const DISPOSITION_LABELS: Record<GradingDisposition, string> = {
  psa_auction: "PSA auction",
  psa_offer: "PSA offer",
  vault: "Vault",
  ship_home: "Ship to me",
};

/** Typed in the grade box when a card comes back without a grade. */
export const NO_GRADE = "No grade";

export function isNoGrade(grade: string): boolean {
  return /^(no\s*grade|ungraded|raw|n\/?a)$/i.test(grade.trim());
}

export interface CompleteCardInput {
  item_id: string;
  grading_company?: string | null;
  grade: string;
  cert_number?: string | null;
  /** Market value, or what PSA is paying when the disposition is psa_offer. */
  value_cents?: number | null;
  disposition: GradingDisposition;
}

/** First problem with a card's inputs, or null when it can be completed. */
export function completeCardProblem(card: CompleteCardInput): string | null {
  if (!card.grade.trim()) return "needs a grade";
  if (card.disposition === "psa_offer" && !(card.value_cents && card.value_cents > 0)) {
    return "needs the PSA offer amount";
  }
  return null;
}

/** Inventory changes for one returned card. */
export function completeCardUpdates(
  card: CompleteCardInput,
  returnedDate: string
): Partial<BusinessInventoryItem> {
  const noGrade = isNoGrade(card.grade);
  const updates: Partial<BusinessInventoryItem> = {
    condition_status: noGrade ? "raw" : "graded",
    grading_company: noGrade ? null : card.grading_company?.trim() || "PSA",
    grade: noGrade ? null : card.grade.trim(),
    cert_number: noGrade ? null : card.cert_number?.trim() || null,
    grading_disposition: card.disposition,
    grading_returned_date: returnedDate,
  };
  if (card.value_cents != null) updates.current_market_value_cents = card.value_cents;

  switch (card.disposition) {
    case "psa_auction":
      updates.status = "listed";
      updates.channel = "ebay";
      updates.location = "PSA auction";
      break;
    case "vault":
      updates.status = "unlisted";
      updates.location = "PSA Vault";
      break;
    case "ship_home":
      updates.status = "unlisted";
      break;
    case "psa_offer":
      // Stays at_grading until its sale is recorded, which marks it sold. If
      // the sale fails the card is still in the submission to retry.
      break;
  }
  return updates;
}
