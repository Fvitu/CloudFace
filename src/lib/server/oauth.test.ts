import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildHfAuthorizeUrl,
  exchangeHfOAuthCode,
  generateOAuthState,
  generatePkcePair,
  isHfOAuthConfigured,
  sanitizeOAuthRepoParams,
  sealOAuthTransactionWithKey,
  unsealOAuthTransaction,
  verifyOAuthState,
} from "./oauth";

describe("HF OAuth 2.0 + PKCE helpers", () => {
  it("generates valid S256 PKCE pairs and state", () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(40);
    const expectedChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    expect(codeChallenge).toBe(expectedChallenge);

    const state = generateOAuthState();
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(verifyOAuthState(state, state)).toBe(true);
    expect(verifyOAuthState(state, state.slice(0, -1) + "x")).toBe(false);
    expect(verifyOAuthState(state, null)).toBe(false);
  });

  it("builds Hugging Face authorize URL with required OAuth + PKCE params", () => {
    const authUrl = new URL(
      buildHfAuthorizeUrl({
        clientId: "client_123",
        redirectUri: "http://localhost:3000/api/hf/oauth/callback",
        scopes: "openid profile read-repos write-repos manage-repos",
        state: "state_abc",
        codeChallenge: "challenge_xyz",
      })
    );

    expect(authUrl.origin).toBe("https://huggingface.co");
    expect(authUrl.pathname).toBe("/oauth/authorize");
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe("client_123");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/hf/oauth/callback"
    );
    expect(authUrl.searchParams.get("scope")).toBe(
      "openid profile read-repos write-repos manage-repos"
    );
    expect(authUrl.searchParams.get("state")).toBe("state_abc");
    expect(authUrl.searchParams.get("code_challenge")).toBe("challenge_xyz");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("seals and unseals OAuth transaction and rejects tampering or expiration", () => {
    const key = crypto.randomBytes(32);
    const tx = {
      state: "state_1234567890abcdef",
      codeVerifier: "verifier_1234567890abcdef1234567890abcdef",
      repoName: "cloudface-vault",
      visibility: "private" as const,
      iat: Date.now(),
    };

    const sealed = sealOAuthTransactionWithKey(tx, key);
    expect(unsealOAuthTransaction(sealed, [key])).toEqual(tx);

    const tampered = sealed.slice(0, -2) + "xx";
    expect(unsealOAuthTransaction(tampered, [key])).toBeNull();

    const expired = sealOAuthTransactionWithKey(
      { ...tx, iat: Date.now() - 11 * 60 * 1000 },
      key
    );
    expect(unsealOAuthTransaction(expired, [key])).toBeNull();
  });

  it("sanitizes repoName and visibility params safely", () => {
    expect(sanitizeOAuthRepoParams("my-vault", "public")).toEqual({
      repoName: "my-vault",
      visibility: "public",
    });
    expect(sanitizeOAuthRepoParams("../bad/name", "other")).toEqual({
      repoName: "cloudface-vault",
      visibility: "private",
    });
  });

  it("detects OAuth configuration from environment variables", () => {
    const prevId = process.env.HF_OAUTH_CLIENT_ID;
    const prevSecret = process.env.HF_OAUTH_CLIENT_SECRET;
    try {
      delete process.env.HF_OAUTH_CLIENT_ID;
      delete process.env.HF_OAUTH_CLIENT_SECRET;
      expect(isHfOAuthConfigured()).toBe(false);

      process.env.HF_OAUTH_CLIENT_ID = "hf_client";
      process.env.HF_OAUTH_CLIENT_SECRET = "hf_secret";
      expect(isHfOAuthConfigured()).toBe(true);
    } finally {
      if (prevId === undefined) delete process.env.HF_OAUTH_CLIENT_ID;
      else process.env.HF_OAUTH_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.HF_OAUTH_CLIENT_SECRET;
      else process.env.HF_OAUTH_CLIENT_SECRET = prevSecret;
    }
  });

  it("exchanges authorization code for access token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: "hf_oauth_token_1234567890" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await exchangeHfOAuthCode({
        code: "auth_code_123",
        codeVerifier: "verifier_123",
        clientId: "client_123",
        clientSecret: "secret_123",
        redirectUri: "http://localhost:3000/api/hf/oauth/callback",
      });
      expect(result.accessToken).toBe("hf_oauth_token_1234567890");
      expect(fetchMock).toHaveBeenCalledWith(
        "https://huggingface.co/oauth/token",
        expect.objectContaining({ method: "POST" })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
