import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearStoredMinSeq,
  getStoredMinSeq,
  recordVerifiedManifestSeq,
} from "./seq-store";
import {
  createEmptyManifest,
  decryptManifest,
  deriveMasterKey,
  encryptManifest,
  generateSalt,
} from "@/lib/crypto/e2ee";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("seq-store persistent minSeq rollback protection", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { localStorage: createMemoryStorage() });
  });

  it("persists monotonic minSeq per repoId and rejects rolled-back manifests across sessions", async () => {
    const repoId = "alice/cloudface-vault";
    expect(getStoredMinSeq(repoId)).toBeUndefined();

    const key = await deriveMasterKey("VaultPass#2026", generateSalt(16), 100_000);

    const m3 = createEmptyManifest();
    m3.seq = 3;
    const enc3 = await encryptManifest(key, m3, { repoId });

    const m2 = createEmptyManifest();
    m2.seq = 2;
    const enc2 = await encryptManifest(key, m2, { repoId });

    // First unlock records seq = 3
    const dec3 = await decryptManifest(key, enc3, {
      repoId,
      minSeq: getStoredMinSeq(repoId),
    });
    recordVerifiedManifestSeq(repoId, dec3.seq);
    expect(getStoredMinSeq(repoId)).toBe(3);

    // Monotonicity: attempting to record a lower seq does not lower stored minSeq
    recordVerifiedManifestSeq(repoId, 1);
    expect(getStoredMinSeq(repoId)).toBe(3);

    // Subsequent unlock/reload with a rolled-back manifest (seq = 2 < 3) must fail
    await expect(
      decryptManifest(key, enc2, {
        repoId,
        minSeq: getStoredMinSeq(repoId),
      })
    ).rejects.toThrow(/rollback/i);

    // Clearing removes the stored sequence (e.g. on dataset deletion)
    clearStoredMinSeq(repoId);
    expect(getStoredMinSeq(repoId)).toBeUndefined();
  });
});
