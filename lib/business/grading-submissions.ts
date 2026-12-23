import type { BusinessInventoryItem } from "@/types";
import { createClient } from "@/lib/supabase/server";
import { createSale, deleteSale, requireBusinessAccess, updateInventoryItem } from "@/lib/business/actions";
import { getInventorySnapshots, recordLedgerAction } from "@/lib/business/ledger-actions";
import { allInCostCents } from "@/lib/business/grading-forecast";
import {
  completeCardProblem,
  completeCardUpdates,
  type CompleteCardInput,
} from "@/lib/business/grading-submission-plan";

/**
 * Grading submissions. A submission is just a named group: cards point at it
 * through collection_items.grading_submission_id, and it counts as open while
 * any of them is still at_grading. Undoing a card's completion puts it back to
 * at_grading, which reopens the submission with nothing else to unwind.
 */

const TABLE = "business_grading_submissions";
const ITEMS = "collection_items";
/** Marks sales booked by an accepted PSA offer, so undo can find them. */
const OFFER_NOTE = "PSA offer · ";

export type SubmissionCard = Pick<
  BusinessInventoryItem,
  | "id"
  | "title"
  | "card_number"
  | "status"
  | "grading_company"
  | "grade"
  | "cert_number"
  | "current_market_value_cents"
  | "cost_basis_total_cents"
  | "tax_cents"
  | "shipping_cents"
  | "fees_paid_cents"
  | "grading_submission_id"
  | "grading_disposition"
  | "grading_returned_date"
>;

export interface GradingSubmission {
  id: string;
  name: string;
  reference: string | null;
  created_at: string;
  /** Every card in the submission, including ones already returned or sold. */
  cards: SubmissionCard[];
}

export class GradingSubmissionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function getContext(userId: string) {
  const supabase = await createClient();
  const { businessAccountId } = await requireBusinessAccess(userId);
  return { supabase, accountId: businessAccountId };
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function assertSubmission(supabase: Supabase, accountId: string, id: string) {
  const { data, error } = await supabase
    .from(TABLE)
    .select("id, name")
    .eq("id", id)
    .eq("business_account_id", accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new GradingSubmissionError("Submission not found", 404);
  return data as { id: string; name: string };
}

export async function listGradingSubmissions(userId: string): Promise<GradingSubmission[]> {
  const { supabase, accountId } = await getContext(userId);
  const [subs, cards] = await Promise.all([
    supabase
      .from(TABLE)
      .select("id, name, reference, created_at")
      .eq("business_account_id", accountId)
      .order("created_at", { ascending: false }),
    supabase
      .from(ITEMS)
      .select(
        "id, title, card_number, status, grading_company, grade, cert_number, current_market_value_cents, cost_basis_total_cents, tax_cents, shipping_cents, fees_paid_cents, grading_submission_id, grading_disposition, grading_returned_date"
      )
      .eq("business_account_id", accountId)
      .eq("item_kind", "inventory")
      .not("grading_submission_id", "is", null)
      .order("created_at", { ascending: true }),
  ]);
  if (subs.error) throw subs.error;
  if (cards.error) throw cards.error;

  const bySubmission = new Map<string, SubmissionCard[]>();
  for (const card of (cards.data ?? []) as SubmissionCard[]) {
    const list = bySubmission.get(card.grading_submission_id!) ?? [];
    list.push(card);
    bySubmission.set(card.grading_submission_id!, list);
  }
  return ((subs.data ?? []) as Omit<GradingSubmission, "cards">[]).map((s) => ({
    ...s,
    cards: bySubmission.get(s.id) ?? [],
  }));
}

/** Create a submission, optionally pulling in cards already at grading. */
export async function createGradingSubmission(
  userId: string,
  input: { name: string; reference?: string | null; item_ids?: string[] }
): Promise<{ id: string }> {
  const { supabase, accountId } = await getContext(userId);
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      user_id: userId,
      business_account_id: accountId,
      name: input.name.trim(),
      reference: input.reference?.trim() || null,
    })
    .select("id")
    .single();
  if (error) throw error;

  if (input.item_ids?.length) {
    const { error: assignError } = await supabase
      .from(ITEMS)
      .update({ grading_submission_id: data.id })
      .in("id", input.item_ids)
      .eq("business_account_id", accountId)
      .eq("item_kind", "inventory")
      .eq("status", "at_grading");
    if (assignError) throw assignError;
  }
  return { id: data.id as string };
}

/** Rename, set the grader's submission number, or fold into another submission. */
export async function updateGradingSubmission(
  userId: string,
  id: string,
  input: { name?: string; reference?: string | null; merge_into?: string | null }
): Promise<void> {
  const { supabase, accountId } = await getContext(userId);
  await assertSubmission(supabase, accountId, id);

  if (input.merge_into) {
    if (input.merge_into === id) {
      throw new GradingSubmissionError("Pick a different submission to merge into");
    }
    await assertSubmission(supabase, accountId, input.merge_into);
    const { error: moveError } = await supabase
      .from(ITEMS)
      .update({ grading_submission_id: input.merge_into })
      .eq("grading_submission_id", id)
      .eq("business_account_id", accountId);
    if (moveError) throw moveError;
    const { error } = await supabase
      .from(TABLE)
      .delete()
      .eq("id", id)
      .eq("business_account_id", accountId);
    if (error) throw error;
    return;
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.reference !== undefined) patch.reference = input.reference?.trim() || null;
  const { error } = await supabase
    .from(TABLE)
    .update(patch)
    .eq("id", id)
    .eq("business_account_id", accountId);
  if (error) throw error;
}

export interface CompleteResult {
  completed: number;
  sold: number;
  failed: Array<{ item_id: string; title: string; error: string }>;
}

/**
 * Record grades and destinations for the cards that came back. Cards left out
 * stay at grading, so a submission can be closed in more than one sitting.
 * Accepted PSA offers are booked as sales (and hit cash on hand).
 */
export async function completeGradingSubmission(
  userId: string,
  id: string,
  input: { returned_date: string; cards: CompleteCardInput[] }
): Promise<CompleteResult> {
  const { supabase, accountId } = await getContext(userId);
  const submission = await assertSubmission(supabase, accountId, id);

  const ids = input.cards.map((c) => c.item_id);
  if (new Set(ids).size !== ids.length) {
    throw new GradingSubmissionError("The same card is listed twice");
  }
  const before = await getInventorySnapshots(supabase, userId, ids);
  const byId = new Map(before.map((row) => [row.id as string, row as any]));

  // Validate everything before touching anything.
  for (const card of input.cards) {
    const row = byId.get(card.item_id);
    if (!row || row.grading_submission_id !== id) {
      throw new GradingSubmissionError("A card is no longer in this submission. Reload and try again.");
    }
    if (row.status !== "at_grading") {
      throw new GradingSubmissionError(`"${row.title}" was already completed. Reload and try again.`);
    }
    const problem = completeCardProblem(card);
    if (problem) throw new GradingSubmissionError(`"${row.title}" ${problem}`);
  }

  const result: CompleteResult = { completed: 0, sold: 0, failed: [] };
  const kept: any[] = [];

  for (const card of input.cards) {
    const row = byId.get(card.item_id);
    try {
      await updateInventoryItem(userId, card.item_id, completeCardUpdates(card, input.returned_date));
      if (card.disposition === "psa_offer") {
        const sale = await createSale(userId, {
          inventory_item_id: card.item_id,
          channel: "other",
          sold_at: input.returned_date,
          sold_price_cents: card.value_cents,
          // Everything spent on the card, so shipping to the grader isn't lost.
          cogs_cents: allInCostCents(row),
          notes: `${OFFER_NOTE}${submission.name}`,
        });
        await recordLedgerAction({
          supabase,
          userId,
          businessAccountId: accountId,
          actionType: "sale_create",
          label: "accept PSA offer",
          payload: { saleId: sale.id, inventoryItemId: card.item_id, inventoryBeforeRows: [row] },
        });
        result.sold += 1;
      } else {
        kept.push(row);
      }
      result.completed += 1;
    } catch (err) {
      console.error("[grading-submissions] complete failed", card.item_id, err);
      result.failed.push({
        item_id: card.item_id,
        title: row.title ?? "Card",
        error: err instanceof Error ? err.message : "Failed to save",
      });
    }
  }

  if (kept.length > 0) {
    await recordLedgerAction({
      supabase,
      userId,
      businessAccountId: accountId,
      actionType: "inventory_bulk_update",
      label: "complete submission",
      payload: { itemIds: kept.map((r) => r.id), beforeRows: kept },
    });
  }
  return result;
}

/**
 * Put a completed card back to at grading: clears the grade, cert, value and
 * destination, and removes the sale (and its cash) if it was a PSA offer.
 */
export async function undoCompletedCard(userId: string, id: string, itemId: string): Promise<void> {
  const { supabase, accountId } = await getContext(userId);
  await assertSubmission(supabase, accountId, id);
  const [row] = await getInventorySnapshots(supabase, userId, [itemId]);
  if (!row || row.grading_submission_id !== id) {
    throw new GradingSubmissionError("Card not found in this submission", 404);
  }
  if (row.status === "at_grading") return;

  if (row.status === "sold" || row.status === "traded") {
    const { data: sales, error } = await supabase
      .from("business_sales")
      .select("id, notes")
      .eq("inventory_item_id", itemId)
      .eq("business_account_id", accountId)
      .eq("is_deleted", false);
    if (error) throw error;
    const offer = (sales ?? []).find((s) => s.notes?.startsWith(OFFER_NOTE));
    if (row.grading_disposition !== "psa_offer" || !offer || sales!.length > 1) {
      throw new GradingSubmissionError(
        `"${row.title}" has been ${row.status} since. Remove that in Sales & Trades first.`
      );
    }
    await deleteSale(userId, offer.id);
  }

  await updateInventoryItem(userId, itemId, {
    status: "at_grading",
    condition_status: "raw",
    grading_company: null,
    grade: null,
    cert_number: null,
    current_market_value_cents: null,
    location: null,
    channel: "other",
    grading_disposition: null,
    grading_returned_date: null,
  });
}
