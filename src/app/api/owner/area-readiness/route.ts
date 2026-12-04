import { NextResponse } from "next/server";
import { enforceApiRateLimit, rateLimitResponse } from "@/lib/api-rate-limit";
import { isFeedbackListAuthorized } from "@/lib/feedback/feedback-admin-auth";
import { loadAreaReadinessReport } from "@/lib/owner/area-readiness-repository";
import { publicApiErrorResponse } from "@/lib/public-api-error";

export async function GET(request: Request) {
  const rateLimit = enforceApiRateLimit(request, "apiOwnerMarkets");
  if (!rateLimit.ok) {
    return rateLimitResponse(rateLimit);
  }

  if (!isFeedbackListAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  if (!process.env.DATABASE_URL) {
    return NextResponse.json(
      { ok: false, error: "Area readiness needs a configured database." },
      { status: 503 },
    );
  }

  try {
    const report = await loadAreaReadinessReport();
    return NextResponse.json({ ok: true, ...report });
  } catch (error) {
    return publicApiErrorResponse(
      "api.owner.area-readiness.GET",
      error,
      "Area readiness could not be loaded.",
    );
  }
}
