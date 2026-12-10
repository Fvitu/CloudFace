import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyManifest,
  deriveMasterKey,
  encryptManifest,
  generateSalt,
  toBase64,
} from "@/lib/crypto/e2ee";
import { VaultMeta } from "@/lib/vault/types";
import { decryptVaultManifestWithFallback } from "./unlock-migration";

function makeMeta(overrides?: Partial<VaultMeta>): VaultMeta {
  return {
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations: 100_000,
    salt: toBase64(generateSalt(16)),
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("decryptVaultManifestWithFallback", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("unlocks a vault with vaultId even after repository rename without re-uploading", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("SecretPass#1", salt, 100_000);
    const vaultId = crypto.randomUUID();
    const meta = makeMeta({ salt: toBase64(salt), vaultId });
    const manifest = createEmptyManifest();
    manifest.seq = 4;

    const encBytes = await encryptManifest(key, manifest, {
      vaultId,
      repoId: "alice/original-name",
    });

    const result = await decryptVaultManifestWithFallback({
      key,
      encBytes,
      meta,
      repoId: "alice/renamed-name",
      username: "alice",
    });

    expect(result.manifest.seq).toBe(4);
    expect(result.migrated).toBe(false);
    expect(result.meta.vaultId).toBe(vaultId);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("unlocks a renamed legacy vault using previousRepoIds and migrates to vaultId", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("SecretPass#2", salt, 100_000);
    const meta = makeMeta({
      salt: toBase64(salt),
      previousRepoIds: ["alice/legacy-name"],
    });
    const manifest = createEmptyManifest();
    manifest.seq = 2;

    const encBytes = await encryptManifest(key, manifest, {
      repoId: "alice/legacy-name",
    });

    const result = await decryptVaultManifestWithFallback({
      key,
      encBytes,
      meta,
      repoId: "alice/new-name",
      username: "alice",
    });

    expect(result.manifest.seq).toBe(2);
    expect(result.migrated).toBe(true);
    expect(result.meta.vaultId).toBeTruthy();
    expect(result.meta.previousRepoIds).toBeUndefined();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("unlocks a legacy vault renamed outside CloudFace using extraPreviousRepoName", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("SecretPass#3", salt, 100_000);
    const meta = makeMeta({ salt: toBase64(salt) });
    const manifest = createEmptyManifest();
    manifest.seq = 7;

    const encBytes = await encryptManifest(key, manifest, {
      repoId: "alice/hf-old-repo",
    });

    const result = await decryptVaultManifestWithFallback({
      key,
      encBytes,
      meta,
      repoId: "alice/hf-new-repo",
      username: "alice",
      extraPreviousRepoName: "hf-old-repo",
    });

    expect(result.manifest.seq).toBe(7);
    expect(result.migrated).toBe(true);
    expect(result.meta.vaultId).toBeTruthy();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not upload migration when skipMigration is true", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("SecretPass#4", salt, 100_000);
    const meta = makeMeta({
      salt: toBase64(salt),
      previousRepoIds: ["alice/old-repo"],
    });
    const manifest = createEmptyManifest();

    const encBytes = await encryptManifest(key, manifest, {
      repoId: "alice/old-repo",
    });

    const result = await decryptVaultManifestWithFallback({
      key,
      encBytes,
      meta,
      repoId: "alice/new-repo",
      username: "alice",
      skipMigration: true,
    });

    expect(result.migrated).toBe(false);
    expect(result.meta.vaultId).toBeUndefined();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("throws OperationError on wrong password without calling fetch", async () => {
    const salt = generateSalt(16);
    const rightKey = await deriveMasterKey("RightPass#5", salt, 100_000);
    const wrongKey = await deriveMasterKey("WrongPass#5", salt, 100_000);
    const meta = makeMeta({ salt: toBase64(salt) });
    const encBytes = await encryptManifest(rightKey, createEmptyManifest(), {
      repoId: "alice/vault",
    });

    await expect(
      decryptVaultManifestWithFallback({
        key: wrongKey,
        encBytes,
        meta,
        repoId: "alice/vault",
        username: "alice",
      })
    ).rejects.toMatchObject({ name: "OperationError" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
