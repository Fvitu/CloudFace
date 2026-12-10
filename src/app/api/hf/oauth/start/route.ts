import { NextResponse } from "next/server";
import {
  buildHfAuthorizeUrl,
  generateOAuthState,
  generatePkcePair,
  getHfOAuthConfig,
  isHfOAuthConfigured,
  sanitizeOAuthRepoParams,
  setOAuthTransactionCookie,
} from "@/lib/server/oauth";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!isHfOAuthConfigured()) {
    const fallbackUrl = new URL("/?oauth_error=oauth_not_configured", url.origin);
    return NextResponse.redirect(fallbackUrl);
  }

  const config = getHfOAuthConfig(request);
  const { repoName, visibility } = sanitizeOAuthRepoParams(
    url.searchParams.get("repoName"),
    url.searchParams.get("visibility")
  );
  const state = generateOAuthState();
  const { codeVerifier, codeChallenge } = generatePkcePair();

  await setOAuthTransactionCookie({
    state,
    codeVerifier,
    repoName,
    visibility,
    iat: Date.now(),
  });

  const authorizeUrl = buildHfAuthorizeUrl({
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    scopes: config.scopes,
    state,
    codeChallenge,
  });

  return NextResponse.redirect(authorizeUrl);
}
