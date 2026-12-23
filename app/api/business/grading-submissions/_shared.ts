import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function getUserId(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export function errorResponse(err: unknown, fallback: string): NextResponse {
  const status = (err as { status?: number })?.status;
  if (status && status < 500) {
    return NextResponse.json({ error: err instanceof Error ? err.message : fallback }, { status });
  }
  console.error(`[grading-submissions] ${fallback}`, err);
  return NextResponse.json({ error: fallback }, { status: 500 });
}
