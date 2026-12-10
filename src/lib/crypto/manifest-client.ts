"use client";

import { getMessages } from "@/lib/i18n";
import { VaultManifest } from "@/lib/vault/types";
import { decryptManifest, encryptManifest } from "./e2ee";
import type {
  ManifestWorkerRequest,
  ManifestWorkerResponse,
} from "./manifest-worker";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

function reconstructWorkerError(errorName: string, errorMessage: string): Error {
  if (errorName === "OperationError" && typeof DOMException !== "undefined") {
    return new DOMException(errorMessage, "OperationError");
  }
  const error = new Error(errorMessage);
  error.name = errorName;
  return error;
}

function rejectAllPending(err: Error) {
  for (const [, entry] of pending) {
    entry.reject(err);
  }
  pending.clear();
}

function getManifestWorker(): Worker | null {
  if (
    workerDisabled ||
    typeof window === "undefined" ||
    typeof Worker === "undefined"
  ) {
    return null;
  }

  if (workerInstance) {
    return workerInstance;
  }

  try {
    const worker = new Worker(
      new URL("./manifest-worker.ts", import.meta.url)
    );
    worker.onmessage = (event: MessageEvent<ManifestWorkerResponse>) => {
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);

      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(reconstructWorkerError(msg.errorName, msg.errorMessage));
      }
    };
    worker.onerror = () => {
      workerDisabled = true;
      workerInstance = null;
      worker.terminate();
      rejectAllPending(new Error(getMessages().crypto.workerFallback));
    };
    workerInstance = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function runWorkerRequest(
  worker: Worker,
  message: ManifestWorkerRequest,
  transfer: Transferable[]
): Promise<ManifestWorkerResponse> {
  return new Promise((resolve, reject) => {
    pending.set(message.id, {
      resolve: (val) => resolve(val as ManifestWorkerResponse),
      reject,
    });
    try {
      worker.postMessage(message, transfer);
    } catch (err) {
      pending.delete(message.id);
      reject(err);
    }
  });
}

/**
 * Decrypts vault.enc off the main UI thread when Web Workers are available,
 * keeping mobile UI animations responsive even for huge vaults.
 */
export async function decryptManifestOffMainThread(
  key: CryptoKey,
  payload: Uint8Array,
  options?: { repoId?: string; vaultId?: string; minSeq?: number }
): Promise<VaultManifest> {
  const worker = getManifestWorker();
  if (!worker) {
    return decryptManifest(key, payload, options);
  }

  const id = nextRequestId++;
  // Slice once so caller retains its encrypted bytes in case the user retries a wrong password
  const copy = payload.slice();
  try {
    const res = await runWorkerRequest(
      worker,
      {
        id,
        type: "decrypt",
        key,
        buffer: copy.buffer,
        repoId: options?.repoId,
        vaultId: options?.vaultId,
        minSeq: options?.minSeq,
      },
      [copy.buffer]
    );
    if (!res.ok || !res.manifest) {
      throw new Error(getMessages().crypto.invalidDecryptWorkerResponse);
    }
    return res.manifest;
  } catch (err) {
    if (err instanceof DOMException && err.name === "OperationError") {
      throw err;
    }
    // Fallback to main thread only if worker cloning/execution itself failed
    if (workerDisabled || (err instanceof DOMException && err.name === "DataCloneError")) {
      workerDisabled = true;
      return decryptManifest(key, payload, options);
    }
    throw err;
  }
}

/**
 * Encrypts vault.enc off the main UI thread when Web Workers are available.
 */
export async function encryptManifestOffMainThread(
  key: CryptoKey,
  manifest: VaultManifest,
  options?: { repoId?: string; vaultId?: string }
): Promise<Uint8Array> {
  const worker = getManifestWorker();
  if (!worker) {
    return encryptManifest(key, manifest, options);
  }

  const id = nextRequestId++;
  try {
    const res = await runWorkerRequest(
      worker,
      {
        id,
        type: "encrypt",
        key,
        manifest,
        repoId: options?.repoId,
        vaultId: options?.vaultId,
      },
      []
    );
    if (!res.ok || !res.buffer) {
      throw new Error(getMessages().crypto.invalidEncryptWorkerResponse);
    }
    return new Uint8Array(res.buffer);
  } catch (err) {
    if (workerDisabled || (err instanceof DOMException && err.name === "DataCloneError")) {
      workerDisabled = true;
      return encryptManifest(key, manifest, options);
    }
    throw err;
  }
}
