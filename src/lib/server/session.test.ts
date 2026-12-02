import { describe, expect, it } from "vitest";
import { sealSession, unsealSession } from "./session";

describe("HF Session Cookie Sealing", () => {
  it("seals and unseals session payload and rejects tampering", () => {
    const payload = {
      token: "hf_testtoken1234567890",
      username: "fede",
      repoId: "fede/cloudface-vault",
      iat: Date.now(),
    };

    const sealed = sealSession(payload);
    expect(sealed).not.toContain("hf_testtoken");

    const unsealed = unsealSession(sealed);
    expect(unsealed).toEqual(payload);

    const tampered = sealed.slice(0, -2) + "xx";
    expect(unsealSession(tampered)).toBeNull();
  });
});
