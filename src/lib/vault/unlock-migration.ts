import {
  decryptManifestOffMainThread,
  encryptManifestOffMainThread,
} from "@/lib/crypto/manifest-client";
import {
  getStoredMinSeq,
  recordVerifiedManifestSeq,
} from "@/lib/vault/seq-store";
import {
  getManifestSeqKey,
  VaultManifest,
  VaultMeta,
} from "@/lib/vault/types";

function isOperationError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "OperationError";
}

function buildLegacyCandidateRepoIds(
  repoId: string,
  previousRepoIds?: string[],
  extraPreviousRepoName?: string,
  username?: string
): string[] {
  const candidates: string[] = [];
  const pushUnique = (value?: string) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushUnique(repoId);

  const extra = extraPreviousRepoName?.trim();
  if (extra) {
    if (extra.includes("/")) {
      pushUnique(extra);
    } else {
      if (username) {
        pushUnique(`${username}/${extra}`);
      }
      pushUnique(extra);
    }
  }

  if (previousRepoIds && previousRepoIds.length > 0) {
    for (let i = previousRepoIds.length - 1; i >= 0; i--) {
      pushUnique(previousRepoIds[i]);
    }
  }

  return candidates;
}

function getMaxStoredMinSeq(keys: Array<string | undefined>): number | undefined {
  let maxSeq: number | undefined;
  for (const key of keys) {
    const seq = getStoredMinSeq(key);
    if (seq !== undefined) {
      maxSeq = maxSeq !== undefined ? Math.max(maxSeq, seq) : seq;
    }
  }
  return maxSeq;
}

async function uploadMigratedVault(
  key: CryptoKey,
  manifest: VaultManifest,
  meta: VaultMeta,
  repoId: string,
  commitTitle = "CloudFace: migrate vault to immutable vaultId"
): Promise<boolean> {
  if (!meta.vaultId) return false;
  try {
    const encrypted = await encryptManifestOffMainThread(key, manifest, {
      vaultId: meta.vaultId,
      repoId,
    });
    const formData = new FormData();
    formData.append(
      "vaultEnc",
      new Blob([encrypted as Uint8Array<ArrayBuffer>], {
        type: "application/octet-stream",
      }),
      "vault.enc"
    );
    formData.append("meta", JSON.stringify(meta));
    formData.append("repoId", repoId);
    formData.append("commitTitle", commitTitle);

    const res = await fetch("/api/hf/vault", {
      method: "PUT",
      body: formData,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface DecryptVaultResult {
  manifest: VaultManifest;
  meta: VaultMeta;
  migrated: boolean;
}

/**
 * Decrypts `vault.enc` using `meta.vaultId` when available, or falls back across
 * candidate repository IDs for legacy vaults and silently migrates them to an
 * immutable `vaultId` so future repository renames never break unlocking.
 */
export async function decryptVaultManifestWithFallback(params: {
  key: CryptoKey;
  encBytes: Uint8Array;
  meta: VaultMeta;
  repoId: string;
  username?: string;
  extraPreviousRepoName?: string;
  skipMigration?: boolean;
  commitTitle?: string;
}): Promise<DecryptVaultResult> {
  const {
    key,
    encBytes,
    meta,
    repoId,
    username,
    extraPreviousRepoName,
    skipMigration = false,
    commitTitle,
  } = params;

  if (meta.vaultId) {
    const minSeq = getMaxStoredMinSeq([
      meta.vaultId,
      repoId,
      ...(meta.previousRepoIds ?? []),
    ]);
    const manifest = await decryptManifestOffMainThread(key, encBytes, {
      vaultId: meta.vaultId,
      repoId,
      minSeq,
    });
    recordVerifiedManifestSeq(meta.vaultId, manifest.seq);
    return { manifest, meta, migrated: false };
  }

  const candidates = buildLegacyCandidateRepoIds(
    repoId,
    meta.previousRepoIds,
    extraPreviousRepoName,
    username
  );
  const minSeq = getMaxStoredMinSeq(candidates);

  let manifest: VaultManifest | null = null;
  let matchedCandidate: string | undefined;
  let lastOpErr: unknown = null;

  for (const candidate of candidates) {
    try {
      manifest = await decryptManifestOffMainThread(key, encBytes, {
        repoId: candidate,
        minSeq,
      });
      matchedCandidate = candidate;
      break;
    } catch (err: unknown) {
      if (isOperationError(err)) {
        lastOpErr = err;
        continue;
      }
      throw err;
    }
  }

  if (!manifest) {
    throw lastOpErr ?? new DOMException("Decryption failed", "OperationError");
  }

  recordVerifiedManifestSeq(matchedCandidate, manifest.seq);

  if (skipMigration) {
    return { manifest, meta, migrated: false };
  }

  const vaultId = globalThis.crypto.randomUUID();
  const migratedMeta: VaultMeta = {
    version: meta.version,
    kdf: meta.kdf,
    iterations: meta.iterations,
    salt: meta.salt,
    createdAt: meta.createdAt,
    vaultId,
  };

  const uploaded = await uploadMigratedVault(
    key,
    manifest,
    migratedMeta,
    repoId,
    commitTitle
  );

  if (uploaded) {
    recordVerifiedManifestSeq(vaultId, manifest.seq);
    return { manifest, meta: migratedMeta, migrated: true };
  }

  return { manifest, meta, migrated: false };
}

/**
 * Ensures an already-unlocked legacy vault has an immutable `vaultId` persisted
 * in `vault.meta.json` and `vault.enc` (for example right after a repo rename).
 */
export async function ensureUnlockedVaultHasVaultId(params: {
  key: CryptoKey;
  manifest: VaultManifest;
  meta: VaultMeta;
  repoId: string;
}): Promise<VaultMeta> {
  const { key, manifest, meta, repoId } = params;
  if (meta.vaultId) {
    recordVerifiedManifestSeq(getManifestSeqKey(meta, repoId), manifest.seq);
    return meta;
  }

  const vaultId = globalThis.crypto.randomUUID();
  const migratedMeta: VaultMeta = {
    version: meta.version,
    kdf: meta.kdf,
    iterations: meta.iterations,
    salt: meta.salt,
    createdAt: meta.createdAt,
    vaultId,
  };

  const uploaded = await uploadMigratedVault(key, manifest, migratedMeta, repoId);
  if (uploaded) {
    recordVerifiedManifestSeq(vaultId, manifest.seq);
    return migratedMeta;
  }

  return meta;
}
