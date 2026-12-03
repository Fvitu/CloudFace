import { NextResponse } from "next/server";
import { classifyError } from "@/lib/errors";

/**
 * Converts any thrown server/upstream error into a safe, user-friendly JSON
 * response without leaking raw Hugging Face URLs, Request IDs, or stack traces.
 */
export function toFriendlyApiErrorResponse(
  err: unknown,
  fallback: string,
  options?: {
    defaultStatus?: number;
    headers?: HeadersInit;
  }
): NextResponse {
  const classified = classifyError(err, fallback);
  const status =
    classified.code === "INTERNAL"
      ? (options?.defaultStatus ?? 500)
      : classified.status;

  return NextResponse.json(
    { error: classified.message, code: classified.code },
    { status, headers: options?.headers }
  );
}
