import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { completeGradingSubmission } from "@/lib/business/grading-submissions";
import { GRADING_DISPOSITIONS } from "@/lib/business/grading-submission-plan";
import { errorResponse, getUserId, unauthorized } from "../../_shared";

const completeSchema = z.object({
  returned_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cards: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        grading_company: z.string().trim().max(40).optional().nullable(),
        grade: z.string().trim().min(1).max(40),
        cert_number: z.string().trim().max(60).optional().nullable(),
        value_cents: z.number().int().min(0).optional().nullable(),
        disposition: z.enum(GRADING_DISPOSITIONS),
      })
    )
    .min(1)
    .max(500),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ submissionId: string }> }
) {
  const userId = await getUserId();
  if (!userId) return unauthorized();
  const parsed = completeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }
  try {
    return NextResponse.json(
      await completeGradingSubmission(userId, (await params).submissionId, parsed.data)
    );
  } catch (err) {
    return errorResponse(err, "Failed to complete submission");
  }
}
