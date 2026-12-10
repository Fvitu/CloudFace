import { NextResponse } from "next/server";
import { verifyAndPrepareRepo } from "@/lib/server/hf-client";
import {
  clearOAuthTransactionCookie,
  exchangeHfOAuthCode,
  getHfOAuthConfig,
  getOAuthTransactionCookie,
  isHfOAuthConfigured,
  verifyOAuthState,
} from "@/lib/server/oauth";
import { setHfSessionCookie } from "@/lib/server/session";

function redirectWithError(request: Request, errorCode: string): NextResponse {
  const url = new URL(request.url);
  const target = new URL(`/?oauth_error=${encodeURIComponent(errorCode)}`, url.origin);
  return NextResponse.redirect(target);
}

export async function GET(request: Request) {
  const url = new URL(request.url);

  if (!isHfOAuthConfigured()) {
    await clearOAuthTransactionCookie();
    return redirectWithError(request, "oauth_not_configured");
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    await clearOAuthTransactionCookie();
    const mapped =
      oauthError === "access_denied" ? "access_denied" : "oauth_failed";
    return redirectWithError(request, mapped);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const tx = await getOAuthTransactionCookie();
  await clearOAuthTransactionCookie();

  if (!code || !tx || !verifyOAuthState(tx.state, state)) {
    return redirectWithError(request, "invalid_state");
  }

  try {
    const config = getHfOAuthConfig(request);
    const { accessToken } = await exchangeHfOAuthCode({
      code,
      codeVerifier: tx.codeVerifier,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
    });

    const { username, repoId } = await verifyAndPrepareRepo(
      accessToken,
      tx.repoName,
      {
        isPrivate: tx.visibility !== "public",
        skipPrefixCheck: true,
      }
    );

    await setHfSessionCookie({
      token: accessToken,
      username,
      repoId,
      iat: Date.now(),
    });

    return NextResponse.redirect(new URL("/", url.origin));
  } catch {
    return redirectWithError(request, "token_exchange_failed");
  }
}
