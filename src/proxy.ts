import { NextRequest, NextResponse } from "next/server";
import { isSameOriginMutation } from "@/lib/server/csrf";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_RATE_BUCKETS = 2000;
const rateBuckets = new Map<string, RateBucket>();

function getClientIp(request: NextRequest): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip") ?? "unknown";
}

function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = rateBuckets.get(key);
  if (!existing || now >= existing.resetAt) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
    }
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  existing.count += 1;
  if (existing.count > limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (MUTATING_METHODS.has(request.method) && !isSameOriginMutation(request)) {
    return NextResponse.json(
      { error: "Solicitud rechazada por validación de origen (CSRF)." },
      { status: 403 }
    );
  }

  const ip = getClientIp(request);
  if (
    (pathname === "/api/hf/connect" && request.method === "POST") ||
    ((pathname === "/api/hf/oauth/start" ||
      pathname === "/api/hf/oauth/callback") &&
      request.method === "GET")
  ) {
    const rl = checkRateLimit(`connect:${ip}`, 20, 5 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Demasiados intentos de conexión. Esperá unos minutos." },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSec) },
        }
      );
    }
  } else if (
    (pathname === "/api/hf/datasets" || pathname === "/api/hf/switch") &&
    MUTATING_METHODS.has(request.method)
  ) {
    const rl = checkRateLimit(`repo:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones de repositorio. Esperá un momento." },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSec) },
        }
      );
    }
  }

  return NextResponse.next();
}

export const config = {
  // Exclude /api/hf/blob so large streaming uploads bypass Next.js proxy body buffering (10 MB cap).
  matcher: ["/api/hf/((?!blob$).*)"],
};
