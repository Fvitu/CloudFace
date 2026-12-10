import { describe, expect, it } from "vitest";
import { sealSession, unsealSession } from "./session";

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
});
