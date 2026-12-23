import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createGradingSubmission, listGradingSubmissions } from "@/lib/business/grading-submissions";
import { errorResponse, getUserId, unauthorized } from "./_shared";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  reference: z.string().trim().max(120).optional().nullable(),
  item_ids: z.array(z.string().uuid()).max(500).optional(),
});

export async function GET() {
  const userId = await getUserId();
  if (!userId) return unauthorized();
  try {
    return NextResponse.json({ submissions: await listGradingSubmissions(userId) });
  } catch (err) {
    return errorResponse(err, "Failed to load submissions");
  }
}

export async function POST(request: NextRequest) {
  const userId = await getUserId();
  if (!userId) return unauthorized();
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }
  try {
    return NextResponse.json(await createGradingSubmission(userId, parsed.data), { status: 201 });
  } catch (err) {
    return errorResponse(err, "Failed to create submission");
  }
}
