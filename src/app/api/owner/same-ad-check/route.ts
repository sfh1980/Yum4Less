import { NextResponse } from "next/server";
import { enforceApiRateLimit, rateLimitResponse } from "@/lib/api-rate-limit";
import { isFeedbackListAuthorized } from "@/lib/feedback/feedback-admin-auth";
import { enqueueManualSameAdCheck } from "@/lib/ingest-jobs";
import { isMissingSameAdSchema } from "@/lib/same-ad/same-ad-repository";
import { publicApiErrorResponse } from "@/lib/public-api-error";

export async function POST(request: Request) {
  const rateLimit = enforceApiRateLimit(request, "apiOwnerMarkets");
  if (!rateLimit.ok) {
    return rateLimitResponse(rateLimit);
  }

  if (!isFeedbackListAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  if (!process.env.DATABASE_URL) {
    return NextResponse.json(
      { ok: false, error: "A same-ad check needs a configured database." },
      { status: 503 },
    );
  }

  try {
    const queued = await enqueueManualSameAdCheck();
    return NextResponse.json({
      ok: true,
      queued,
      message: queued
        ? "Queued for the ingest worker. It records ad identity and does not copy prices."
        : "A same-ad check is already queued for today.",
    });
  } catch (error) {
    if (isMissingSameAdSchema(error) || /ingest_jobs_kind_check/i.test(
      error instanceof Error ? error.message : String(error),
    )) {
      return NextResponse.json(
        { ok: false, error: "Apply migration 050 before queueing a same-ad check." },
        { status: 503 },
      );
    }
    return publicApiErrorResponse(
      "api.owner.same-ad-check.POST",
      error,
      "The same-ad check could not be queued.",
    );
  }
}
