import {
  getActiveLocale,
  getMessages,
  tFormat,
  type SupportedLocale,
} from "./i18n";

export type FriendlyErrorCode =
  | "RATE_LIMIT_COMMITS"
  | "RATE_LIMIT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "TIMEOUT"
  | "NETWORK"
  | "CRYPTO"
  | "QUOTA_EXCEEDED"
  | "INTERNAL";

export interface FriendlyErrorResult {
  message: string;
  status: number;
  code: FriendlyErrorCode;
}

function formatCommitRateLimitMessage(
  rawMessage: string,
  locale: SupportedLocale
): string {
  const m = getMessages(locale).errors;
  const limitMatch = rawMessage.match(/\((\d+)\s+per\s+hour\)/i);
  const retryMatch = rawMessage.match(
    /in\s+(?:about\s+)?(\d+)\s+(hours?|minutes?|seconds?)/i
  );

  const limitSuffix = limitMatch?.[1] ? ` (${limitMatch[1]}/h)` : "";

  if (retryMatch?.[1] && retryMatch?.[2]) {
    const amount = Number(retryMatch[1]);
    const unitKey = retryMatch[2].toLowerCase();
    let unitLabel = unitKey;
    if (unitKey.startsWith("hour")) {
      unitLabel = amount === 1 ? m.units.hourSingular : m.units.hourPlural;
    } else if (unitKey.startsWith("minute")) {
      unitLabel = amount === 1 ? m.units.minuteSingular : m.units.minutePlural;
    } else if (unitKey.startsWith("second")) {
      unitLabel = amount === 1 ? m.units.secondSingular : m.units.secondPlural;
    }
    return tFormat(m.rateLimitCommitsWithRetry, {
      limitSuffix,
      amount,
      unit: unitLabel,
    });
  }

  return tFormat(m.rateLimitCommits, { limitSuffix });
}

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const candidate =
    (err as { statusCode?: unknown }).statusCode ??
    (err as { status?: unknown }).status;
  if (
    typeof candidate === "number" &&
    Number.isFinite(candidate) &&
    candidate >= 400 &&
    candidate <= 599
  ) {
    return candidate;
  }
  return undefined;
}

function stripTechnicalSuffixes(message: string): string {
  return message
    .replace(/\s*\.?\s*URL:\s*https?:\/\/\S+/gi, "")
    .replace(/\s*\.?\s*Request ID:\s*\S+/gi, "")
    .replace(/\n\s+at\s+[\s\S]*/g, "")
    .replace(/^(?:Error|TypeError|SyntaxError|RangeError|ReferenceError):\s*/i, "")
    .trim();
}

function looksLikeTechnicalOrRawEnglish(message: string): boolean {
  if (!message) return true;
  if (/https?:\/\//i.test(message)) return true;
  if (/Request ID:|Root=/i.test(message)) return true;
  if (/^HF\s+(?:datasets|models|spaces)\s+/i.test(message)) return true;
  if (
    /\b(?:Unexpected token|JSON\.parse|Cannot read propert|is not a function|is not defined|ECONN|ENOTFOUND|ENOENT|EPERM|ETIMEDOUT|status code \d{3})\b/i.test(
      message
    )
  ) {
    return true;
  }
  if (
    /^(?:You |The |An |Invalid |Failed |Unable |Could not |Cannot |Request failed|HTTP \d{3})/i.test(
      message
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Classifies an unknown error (from `@huggingface/hub`, `fetch`, Web Crypto, or
 * internal logic) into a clean, user-friendly Spanish message and HTTP status.
 */
export function classifyError(
  err: unknown,
  fallback?: string,
  locale: SupportedLocale = getActiveLocale()
): FriendlyErrorResult {
  const m = getMessages(locale).errors;
  const resolvedFallback = fallback ?? m.defaultFallback;
  const errorName = err instanceof Error ? err.name : "";
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "";
  const statusCode = extractStatusCode(err);

  if (
    /rate limit for repository commit|exceeded the rate limit.*commit/i.test(
      rawMessage
    )
  ) {
    return {
      message: formatCommitRateLimitMessage(rawMessage, locale),
      status: 429,
      code: "RATE_LIMIT_COMMITS",
    };
  }

  if (
    statusCode === 429 ||
    /\b429\b|too many requests|rate limit/i.test(rawMessage)
  ) {
    return {
      message: m.rateLimitGeneral,
      status: 429,
      code: "RATE_LIMIT",
    };
  }

  if (
    errorName === "OperationError" ||
    /operationerror|decryption failed|authentication tag|unable to authenticate/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.cryptoError,
      status: 400,
      code: "CRYPTO",
    };
  }

  if (
    statusCode === 401 ||
    /\b401\b|unauthorized|invalid username or password|invalid credentials|invalid token|expired token|bad credentials/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.unauthorized,
      status: 401,
      code: "UNAUTHORIZED",
    };
  }

  if (
    statusCode === 403 ||
    /\b403\b|forbidden|don't have the rights|do not have the rights|does not have write access|insufficient permissions|write access|read-only/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.forbidden,
      status: 403,
      code: "FORBIDDEN",
    };
  }

  if (
    statusCode === 404 ||
    /\b404\b|not found|entry not found|repository not found/i.test(rawMessage)
  ) {
    return {
      message: m.notFound,
      status: 404,
      code: "NOT_FOUND",
    };
  }

  if (
    statusCode === 409 ||
    /\b409\b|already exists|\bconflict\b/i.test(rawMessage)
  ) {
    return {
      message: m.conflict,
      status: 409,
      code: "CONFLICT",
    };
  }

  if (
    statusCode === 413 ||
    /\b413\b|payload too large|file too large|entity too large|exceeds the maximum|storage quota|storage limit/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.payloadTooLarge,
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    };
  }

  if (
    errorName === "QuotaExceededError" ||
    /quotaexceedederror/i.test(rawMessage)
  ) {
    return {
      message: m.quotaExceeded,
      status: 507,
      code: "QUOTA_EXCEEDED",
    };
  }

  if (
    errorName === "AbortError" ||
    errorName === "TimeoutError" ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    /\b50[234]\b|timed out|timeout|bad gateway|service unavailable|gateway timeout|etimedout/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.timeout,
      status: statusCode && statusCode >= 500 ? statusCode : 504,
      code: "TIMEOUT",
    };
  }

  if (
    /failed to fetch|fetch failed|networkerror|network error|load failed|econnrefused|econnreset|enotfound|err_network|internet disconnected/i.test(
      rawMessage
    )
  ) {
    return {
      message: m.network,
      status: 503,
      code: "NETWORK",
    };
  }

  const cleaned = stripTechnicalSuffixes(rawMessage);
  if (!cleaned || looksLikeTechnicalOrRawEnglish(cleaned)) {
    return {
      message: resolvedFallback,
      status: statusCode ?? 500,
      code: "INTERNAL",
    };
  }

  return {
    message: cleaned,
    status: statusCode ?? 500,
    code: "INTERNAL",
  };
}

/**
 * Returns a clean, user-friendly error message for UI/toast display.
 */
export function getFriendlyErrorMessage(
  err: unknown,
  fallback?: string,
  locale: SupportedLocale = getActiveLocale()
): string {
  return classifyError(err, fallback, locale).message;
}
