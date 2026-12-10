import crypto from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { REPO_NAME_REGEX, type RepoVisibility } from "@/lib/vault/types";
import {
  getActiveKeyCookieName,
  getCookieKeyFromStore,
  getPersistentServerKey,
  getVerificationKeys,
} from "./session";

const HF_OAUTH_AUTHORIZE_URL = "https://huggingface.co/oauth/authorize";
const HF_OAUTH_TOKEN_URL = "https://huggingface.co/oauth/token";
const HF_OAUTH_SCOPES = "openid profile read-repos write-repos manage-repos";

const PROD_OAUTH_COOKIE_NAME = "__Host-cloudface_hf_oauth";
const LEGACY_OAUTH_COOKIE_NAME = "cloudface_hf_oauth";
const OAUTH_AAD = Buffer.from("cloudface_hf_oauth_v1", "utf8");
const OAUTH_TX_MAX_AGE_SECONDS = 10 * 60; // 10 minutes
const OAUTH_TX_MAX_AGE_MS = OAUTH_TX_MAX_AGE_SECONDS * 1000;

const OAuthTransactionSchema = z.object({
  state: z.string().min(16),
  codeVerifier: z.string().min(32),
  repoName: z.string().min(1).max(96),
  visibility: z.enum(["private", "public"]),
  iat: z.number(),
});

export type OAuthTransactionPayload = z.infer<typeof OAuthTransactionSchema>;

export interface HfOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
}

function getActiveOAuthCookieName(): string {
  return process.env.NODE_ENV === "production"
    ? PROD_OAUTH_COOKIE_NAME
    : LEGACY_OAUTH_COOKIE_NAME;
}

export function isHfOAuthConfigured(): boolean {
  const clientId = process.env.HF_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.HF_OAUTH_CLIENT_SECRET?.trim();
  return Boolean(clientId && clientSecret);
}

export function resolveOAuthRedirectUri(request: Request): string {
  const configured = process.env.HF_OAUTH_REDIRECT_URI?.trim();
  if (configured) {
    return configured;
  }

  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const host =
    forwardedHost ?? request.headers.get("host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();

  if (host) {
    const proto =
      forwardedProto ??
      (host.startsWith("localhost") || host.startsWith("127.0.0.1")
        ? "http"
        : "https");
    return `${proto}://${host}/api/hf/oauth/callback`;
  }

  const url = new URL(request.url);
  return `${url.origin}/api/hf/oauth/callback`;
}

export function getHfOAuthConfig(request: Request): HfOAuthConfig {
  const clientId = process.env.HF_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.HF_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Hugging Face OAuth no está configurado en el servidor.");
  }

  return {
    clientId,
    clientSecret,
    redirectUri: resolveOAuthRedirectUri(request),
    scopes: process.env.HF_OAUTH_SCOPES?.trim() || HF_OAUTH_SCOPES,
  };
}

export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
} {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function generateOAuthState(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function sanitizeOAuthRepoParams(
  rawRepoName: string | null,
  rawVisibility: string | null
): { repoName: string; visibility: RepoVisibility } {
  const trimmed = rawRepoName?.trim() ?? "";
  const repoName = REPO_NAME_REGEX.test(trimmed) ? trimmed : "cloudface-vault";
  const visibility: RepoVisibility =
    rawVisibility === "public" ? "public" : "private";
  return { repoName, visibility };
}

export function buildHfAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  scopes: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(HF_OAUTH_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scopes);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function sealOAuthTransactionWithKey(
  payload: OAuthTransactionPayload,
  key: Buffer
): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(OAUTH_AAD);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([
    cipher.update(json, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

export function unsealOAuthTransaction(
  sealed: string,
  extraKeys: Buffer[] = []
): OAuthTransactionPayload | null {
  try {
    const buf = Buffer.from(sealed, "base64url");
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const encrypted = buf.subarray(28);
    const keys = getVerificationKeys(extraKeys);

    for (const key of keys) {
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(OAUTH_AAD);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([
          decipher.update(encrypted),
          decipher.final(),
        ]).toString("utf8");
        const parsed = OAuthTransactionSchema.safeParse(JSON.parse(decrypted));
        if (!parsed.success) continue;
        const ageMs = Date.now() - parsed.data.iat;
        if (ageMs > OAUTH_TX_MAX_AGE_MS || parsed.data.iat > Date.now() + 60_000) {
          return null;
        }
        return parsed.data;
      } catch {
        // Try next verification key
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function verifyOAuthState(
  expectedState: string,
  receivedState: string | null
): boolean {
  if (!receivedState) return false;
  const a = Buffer.from(expectedState, "utf8");
  const b = Buffer.from(receivedState, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function setOAuthTransactionCookie(
  payload: OAuthTransactionPayload
): Promise<void> {
  const cookieStore = await cookies();
  const isProd = process.env.NODE_ENV === "production";
  const persistentKey = getPersistentServerKey();

  if (persistentKey) {
    const sealed = sealOAuthTransactionWithKey(payload, persistentKey);
    cookieStore.set(getActiveOAuthCookieName(), sealed, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      path: "/",
      maxAge: OAUTH_TX_MAX_AGE_SECONDS,
    });
    return;
  }

  const key = getCookieKeyFromStore(cookieStore) ?? crypto.randomBytes(32);
  const sealed = sealOAuthTransactionWithKey(payload, key);

  cookieStore.set(getActiveOAuthCookieName(), sealed, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: OAUTH_TX_MAX_AGE_SECONDS,
  });
  cookieStore.set(getActiveKeyCookieName(), key.toString("base64url"), {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: OAUTH_TX_MAX_AGE_SECONDS,
  });
}

export async function getOAuthTransactionCookie(): Promise<OAuthTransactionPayload | null> {
  const cookieStore = await cookies();
  const activeName = getActiveOAuthCookieName();
  const raw =
    cookieStore.get(activeName)?.value ??
    (activeName !== LEGACY_OAUTH_COOKIE_NAME
      ? cookieStore.get(LEGACY_OAUTH_COOKIE_NAME)?.value
      : undefined);
  if (!raw) return null;
  const cookieKey = getCookieKeyFromStore(cookieStore);
  return unsealOAuthTransaction(raw, cookieKey ? [cookieKey] : []);
}

export async function clearOAuthTransactionCookie(): Promise<void> {
  const cookieStore = await cookies();
  const isProd = process.env.NODE_ENV === "production";
  for (const name of [PROD_OAUTH_COOKIE_NAME, LEGACY_OAUTH_COOKIE_NAME]) {
    cookieStore.set(name, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      path: "/",
      maxAge: 0,
    });
  }
}

export async function exchangeHfOAuthCode(params: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code_verifier: params.codeVerifier,
  });

  const res = await fetch(HF_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(`HF OAuth token exchange failed with status ${res.status}`);
  }

  const data = (await res.json()) as { access_token?: unknown };
  if (typeof data.access_token !== "string" || data.access_token.length < 10) {
    throw new Error("HF OAuth token exchange returned invalid access_token");
  }

  return { accessToken: data.access_token };
}
