import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { updateGradingSubmission } from "@/lib/business/grading-submissions";
import { errorResponse, getUserId, unauthorized } from "../_shared";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  reference: z.string().trim().max(120).optional().nullable(),
  merge_into: z.string().uuid().optional().nullable(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ submissionId: string }> }
) {
  const userId = await getUserId();
  if (!userId) return unauthorized();
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }
  try {
    await updateGradingSubmission(userId, (await params).submissionId, parsed.data);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "Failed to update submission");
  }
}
