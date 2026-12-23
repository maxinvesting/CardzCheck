import { describe, expect, it } from "vitest";
import { completeCardProblem, completeCardUpdates, type CompleteCardInput } from "../grading-submission-plan";

const card = (over: Partial<CompleteCardInput> = {}): CompleteCardInput => ({
  item_id: "a",
  grading_company: "PSA",
  grade: "10",
  cert_number: "123",
  value_cents: 50000,
  disposition: "vault",
  ...over,
});

describe("completeCardUpdates", () => {
  it("records grade, cert, value and return date", () => {
    expect(completeCardUpdates(card(), "2026-12-22")).toMatchObject({
      condition_status: "graded",
      grading_company: "PSA",
      grade: "10",
      cert_number: "123",
      current_market_value_cents: 50000,
      grading_disposition: "vault",
      grading_returned_date: "2026-12-22",
      status: "unlisted",
      location: "PSA Vault",
    });
  });

  it("lists auction cards and leaves shipped cards unlisted", () => {
    expect(completeCardUpdates(card({ disposition: "psa_auction" }), "2026-12-22").status).toBe("listed");
    expect(completeCardUpdates(card({ disposition: "ship_home" }), "2026-12-22").status).toBe("unlisted");
  });

  it("leaves an offer card's status for the sale to change", () => {
    expect(completeCardUpdates(card({ disposition: "psa_offer" }), "2026-12-22")).not.toHaveProperty("status");
  });

  it("keeps the existing value when none is entered", () => {
    expect(completeCardUpdates(card({ value_cents: null }), "2026-12-22")).not.toHaveProperty(
      "current_market_value_cents"
    );
  });

  it("returns an ungraded card to raw", () => {
    expect(completeCardUpdates(card({ grade: "no grade" }), "2026-12-22")).toMatchObject({
      condition_status: "raw",
      grading_company: null,
      grade: null,
      cert_number: null,
    });
  });
});

describe("completeCardProblem", () => {
  it("needs a grade, and an amount for offers only", () => {
    expect(completeCardProblem(card({ grade: " " }))).toMatch(/grade/);
    expect(completeCardProblem(card({ disposition: "psa_offer", value_cents: 0 }))).toMatch(/offer/);
    expect(completeCardProblem(card({ value_cents: null }))).toBeNull();
  });
});
