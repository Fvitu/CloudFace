import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { sealSession, sealSessionWithKey, unsealSession } from "./session";

describe("HF Session Cookie Sealing", () => {
  it("seals and unseals session payload and rejects tampering", () => {
    const payload = {
      token: "hf_testtoken1234567890",
      username: "alice",
      repoId: "alice/cloudface-vault",
      iat: Date.now(),
    };

    const sealed = sealSession(payload);
    expect(sealed).not.toContain("hf_testtoken");

    const unsealed = unsealSession(sealed);
    expect(unsealed).toEqual(payload);

    const tampered = sealed.slice(0, -2) + "xx";
    expect(unsealSession(tampered)).toBeNull();
  });

  it("rejects expired sessions and supports secret rotation", () => {
    const expired = sealSession({
      token: "hf_testtoken1234567890",
      username: "alice",
      repoId: "alice/cloudface-vault",
      iat: Date.now() - 31 * 24 * 60 * 60 * 1000,
    });
    expect(unsealSession(expired)).toBeNull();

    const prevEnv = process.env.CLOUDFACE_SESSION_SECRET;
    const prevRot = process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
    try {
      process.env.CLOUDFACE_SESSION_SECRET = "old-secret-key-material-1234";
      delete process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
      const sealedWithOld = sealSession({
        token: "hf_testtoken1234567890",
        username: "alice",
        repoId: "alice/cloudface-vault",
        iat: Date.now(),
      });

      process.env.CLOUDFACE_SESSION_SECRET = "new-secret-key-material-5678";
      expect(unsealSession(sealedWithOld)).toBeNull();

      process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS = "old-secret-key-material-1234";
      expect(unsealSession(sealedWithOld)?.username).toBe("alice");
    } finally {
      if (prevEnv === undefined) delete process.env.CLOUDFACE_SESSION_SECRET;
      else process.env.CLOUDFACE_SESSION_SECRET = prevEnv;
      if (prevRot === undefined) delete process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
      else process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS = prevRot;
    }
  });

  it("supports stateless serverless cookies when filesystem is read-only and no secret env is set", async () => {
    const prevEnv = process.env.CLOUDFACE_SESSION_SECRET;
    const prevRot = process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
    delete process.env.CLOUDFACE_SESSION_SECRET;
    delete process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;

    const key = crypto.randomBytes(32);
    const payload = {
      token: "hf_serverless_token_12345",
      username: "bob",
      repoId: "bob/cloudface-vault",
      iat: Date.now(),
    };
    const sealedWithExtra = sealSessionWithKey(payload, key);
    expect(unsealSession(sealedWithExtra, [key])).toEqual(payload);
    expect(unsealSession(sealedWithExtra, [crypto.randomBytes(32)])).toBeNull();

    const cookieJar = new Map<string, { value: string; options: Record<string, unknown> }>();
    vi.resetModules();
    vi.doMock("next/headers", () => ({
      cookies: async () => ({
        get: (name: string) => {
          const entry = cookieJar.get(name);
          return entry ? { name, value: entry.value } : undefined;
        },
        set: (name: string, value: string, options: Record<string, unknown> = {}) => {
          if (options.maxAge === 0) {
            cookieJar.delete(name);
          } else {
            cookieJar.set(name, { value, options });
          }
        },
      }),
    }));
    vi.doMock("node:fs", () => ({
      default: {
        existsSync: () => false,
        readFileSync: () => {
          throw new Error("EROFS");
        },
        writeFileSync: () => {
          throw new Error("EROFS: read-only file system");
        },
      },
      existsSync: () => false,
      readFileSync: () => {
        throw new Error("EROFS");
      },
      writeFileSync: () => {
        throw new Error("EROFS: read-only file system");
      },
    }));

    try {
      // Simulate Lambda 1 setting the session cookies
      const lambda1 = await import("./session");
      await lambda1.setHfSessionCookie(payload);

      expect(cookieJar.get("cloudface_hf_session")?.options.httpOnly).toBe(true);
      expect(cookieJar.get("cloudface_hf_key")?.options.httpOnly).toBe(true);

      // Simulate Lambda 2 (fresh module instance) reading the session cookies
      vi.resetModules();
      const lambda2 = await import("./session");
      const recovered = await lambda2.getHfSession();
      expect(recovered).toEqual(payload);

      await lambda2.clearHfSessionCookie();
      expect(cookieJar.size).toBe(0);
    } finally {
      vi.doUnmock("next/headers");
      vi.doUnmock("node:fs");
      vi.resetModules();
      if (prevEnv === undefined) delete process.env.CLOUDFACE_SESSION_SECRET;
      else process.env.CLOUDFACE_SESSION_SECRET = prevEnv;
      if (prevRot === undefined) delete process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS;
      else process.env.CLOUDFACE_SESSION_SECRET_PREVIOUS = prevRot;
    }
  });
});
