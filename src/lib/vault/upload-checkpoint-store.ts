import type { VaultFilePart } from "./types";

const DB_NAME = "cloudface_uploads_v1";
const DB_VERSION = 1;
const STORE_NAME = "sessions";

export type PersistedUploadStatus =
  | "in_progress"
  | "paused"
  | "interrupted"
  | "error";

export interface PersistedUploadSession {
  uploadId: string;
  repoId: string;
  folderId: string | null;
  fileName: string;
  originalName: string;
  fileSize: number;
  lastModified: number;
  mimeType: string;
  partSize: number;
  totalParts: number;
  rootBlobId: string;
  completedParts: VaultFilePart[];
  lfsCommitted: boolean;
  status: PersistedUploadStatus;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openUploadDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error("IndexedDB no disponible en este navegador."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "uploadId" });
        store.createIndex("repoId", "repoId", { unique: false });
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
  return openUploadDb().then(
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

export async function saveUploadSession(
  session: PersistedUploadSession
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  await runTx("readwrite", (store) => store.put(session));
}

export async function getUploadSession(
  uploadId: string
): Promise<PersistedUploadSession | null> {
  if (!isIndexedDbAvailable()) return null;
  const res = await runTx("readonly", (store) => store.get(uploadId));
  return (res as PersistedUploadSession | undefined) ?? null;
}

export async function listPendingSessionsForRepo(
  repoId: string
): Promise<PersistedUploadSession[]> {
  if (!isIndexedDbAvailable()) return [];
  const db = await openUploadDb();
  return new Promise<PersistedUploadSession[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index("repoId");
    const req = index.getAll(repoId);
    req.onsuccess = () => {
      const list = (req.result as PersistedUploadSession[]) ?? [];
      list.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
      resolve(list);
    };
    req.onerror = () =>
      reject(req.error ?? new Error("Error al leer sesiones pendientes."));
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
}

export function doesFileMatchUploadSession(
  file: Pick<File, "name" | "size" | "lastModified">,
  session: Pick<
    PersistedUploadSession,
    "originalName" | "fileSize" | "lastModified"
  >
): { matches: boolean; reason?: string } {
  if (file.size !== session.fileSize) {
    return {
      matches: false,
      reason: `El tamaño del archivo (${file.size} bytes) no coincide con la subida pendiente (${session.fileSize} bytes).`,
    };
  }
  if (file.lastModified !== session.lastModified) {
    return {
      matches: false,
      reason:
        "La fecha de modificación del archivo no coincide con la subida original.",
    };
  }
  if (file.name !== session.originalName) {
    return {
      matches: false,
      reason: `Se esperaba "${session.originalName}", pero seleccionaste "${file.name}".`,
    };
  }
  return { matches: true };
}

export async function findMatchingResumableSession(
  repoId: string,
  file: Pick<File, "name" | "size" | "lastModified">
): Promise<PersistedUploadSession | null> {
  const sessions = await listPendingSessionsForRepo(repoId);
  return (
    sessions.find((s) => doesFileMatchUploadSession(file, s).matches) ?? null
  );
}

export async function deleteUploadSession(uploadId: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  await runTx("readwrite", (store) => store.delete(uploadId));
}

export async function clearRepoUploadSessions(repoId: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const sessions = await listPendingSessionsForRepo(repoId);
  await Promise.all(sessions.map((s) => deleteUploadSession(s.uploadId)));
}
