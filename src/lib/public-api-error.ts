import { NextResponse } from "next/server";
import { isStatementTimeoutError } from "@/lib/db";
import { logServerError } from "@/lib/server-log";

export function publicApiErrorResponse(
  scope: string,
  error: unknown,
  userMessage: string,
  status = 500,
) {
  logServerError(scope, error);
  if (isStatementTimeoutError(error)) {
    return NextResponse.json(
      { ok: false, error: "The store lookup timed out. Try again." },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: false, error: userMessage }, { status });
}
