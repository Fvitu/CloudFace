/**
 * Validates that a mutating request originates from the same host (CSRF protection).
 */
export function isSameOriginMutation(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite.toLowerCase() === "cross-site") {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const requestHost = (
        request.headers.get("x-forwarded-host") ??
        request.headers.get("host") ??
        ""
      )
        .split(",")[0]
        ?.trim()
        .toLowerCase();

      if (!requestHost || originHost !== requestHost) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}
