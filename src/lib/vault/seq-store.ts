const STORAGE_KEY_PREFIX = "cloudface:minSeq:";

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // localStorage can throw in restricted/private contexts
  }
  return null;
}

/**
 * Returns the highest verified manifest sequence number (`seq`) previously
 * observed for `repoId`, or `undefined` if none has been recorded yet.
 */
export function getStoredMinSeq(repoId?: string): number | undefined {
  const storage = getStorage();
  if (!storage || !repoId) return undefined;
  try {
    const raw = storage.getItem(`${STORAGE_KEY_PREFIX}${repoId}`);
    if (!raw) return undefined;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Persists the highest verified manifest sequence number for `repoId`.
 * Never lowers an already-recorded `minSeq` so rollback protection is monotonic.
 */
export function recordVerifiedManifestSeq(
  repoId: string | undefined,
  seq: number | undefined
): void {
  const storage = getStorage();
  if (
    !storage ||
    !repoId ||
    seq === undefined ||
    !Number.isSafeInteger(seq) ||
    seq < 1
  ) {
    return;
  }
  try {
    const current = getStoredMinSeq(repoId);
    const next = current !== undefined ? Math.max(current, seq) : seq;
    storage.setItem(`${STORAGE_KEY_PREFIX}${repoId}`, String(next));
  } catch {
    // Ignore storage quota or access errors
  }
}

/**
 * Clears the stored sequence number for `repoId` (e.g. when the dataset is deleted).
 */
export function clearStoredMinSeq(repoId?: string): void {
  const storage = getStorage();
  if (!storage || !repoId) return;
  try {
    storage.removeItem(`${STORAGE_KEY_PREFIX}${repoId}`);
  } catch {
    // Ignore storage access errors
  }
}
