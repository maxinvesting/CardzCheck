import { NextRequest, NextResponse } from "next/server";
import { undoCompletedCard } from "@/lib/business/grading-submissions";
import { errorResponse, getUserId, unauthorized } from "../../../../_shared";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ submissionId: string; itemId: string }> }
) {
  const userId = await getUserId();
  if (!userId) return unauthorized();
  const { submissionId, itemId } = await params;
  try {
    await undoCompletedCard(userId, submissionId, itemId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "Failed to undo");
  }
}
