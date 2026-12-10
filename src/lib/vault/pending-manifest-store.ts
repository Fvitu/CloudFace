import type { VaultManifest } from "./types";

const DB_NAME = "cloudface_pending_manifest_v1";
const DB_VERSION = 1;
const STORE_NAME = "pending";

export interface PersistedPendingManifest {
  repoId: string;
  /**
   * Sequence number of the last manifest confirmed as synced with Hugging Face
   * before the pending optimistic mutation(s) started.
   */
  baseSyncedSeq: number;
  /**
   * `updatedAt` ISO timestamp of the last synced manifest before pending changes.
   */
  baseUpdatedAt: string;
  /**
   * Encrypted VaultManifest bytes (Zero-Knowledge E2EE; never plaintext).
   */
  encryptedManifest: Uint8Array;
  commitTitle: string;
  updatedAt: string;
}

export type PendingRestoreDecision =
  | { action: "already_synced" }
  | { action: "restore"; manifestToPersist: VaultManifest }
  | { action: "conflict_external" };

/**
 * Determines whether a locally persisted pending manifest from a previous
 * interrupted session still applies against the latest remote manifest on
 * Hugging Face.
 */
export function evaluatePendingManifestRestore(
  remoteManifest: VaultManifest,
  pendingRecord: Pick<
    PersistedPendingManifest,
    "baseSyncedSeq" | "baseUpdatedAt"
  >,
  pendingManifest: VaultManifest
): PendingRestoreDecision {
  const remoteSeq = remoteManifest.seq ?? 0;

  if (
    pendingManifest.seq !== undefined &&
    remoteManifest.seq === pendingManifest.seq &&
    remoteManifest.updatedAt === pendingManifest.updatedAt
  ) {
    return { action: "already_synced" };
  }

  if (
    remoteSeq === pendingRecord.baseSyncedSeq &&
    remoteManifest.updatedAt === pendingRecord.baseUpdatedAt
  ) {
    return {
      action: "restore",
      manifestToPersist: {
        ...pendingManifest,
        seq: remoteSeq + 1,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  return { action: "conflict_external" };
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openPendingDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error("IndexedDB no disponible en este navegador."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "repoId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("No se pudo abrir IndexedDB."));
  });
}

function runTx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openPendingDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(req.error ?? new Error("Error en transacción IndexedDB."));
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      })
  );
}

export async function savePendingManifest(
  record: PersistedPendingManifest
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  await runTx("readwrite", (store) => store.put(record));
}

export async function getPendingManifest(
  repoId: string
): Promise<PersistedPendingManifest | null> {
  if (!isIndexedDbAvailable() || !repoId) return null;
  const res = await runTx("readonly", (store) => store.get(repoId));
  return (res as PersistedPendingManifest | undefined) ?? null;
}

export async function clearPendingManifest(repoId: string): Promise<void> {
  if (!isIndexedDbAvailable() || !repoId) return;
  await runTx("readwrite", (store) => store.delete(repoId));
}
