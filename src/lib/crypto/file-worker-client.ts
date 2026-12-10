import { getMessages } from "@/lib/i18n";
import {
  decryptFileChunked,
  encryptBlobCF02WithSha256,
  encryptFileChunked,
  encryptFileToBlob,
  encryptPartCF03,
  type EncryptedPartResult,
} from "./e2ee";
import type { BlobCipherFormat } from "@/lib/vault/types";
import type { FileWorkerRequest, FileWorkerResponse } from "./file-worker";

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;

type PendingEntry =
  | {
      kind: "buffer";
      resolve: (buffer: ArrayBuffer) => void;
      reject: (err: Error) => void;
      onProgress?: (percent: number) => void;
    }
  | {
      kind: "blob";
      resolve: (blob: Blob) => void;
      reject: (err: Error) => void;
      onProgress?: (percent: number) => void;
    }
  | {
      kind: "part";
      resolve: (result: EncryptedPartResult) => void;
      reject: (err: Error) => void;
      onProgress?: (percent: number) => void;
    };

const pending = new Map<number, PendingEntry>();

function getFileWorker(): Worker | null {
  if (workerDisabled || typeof window === "undefined" || typeof Worker === "undefined") {
    return null;
  }
  if (workerInstance) return workerInstance;

  try {
    const worker = new Worker(new URL("./file-worker.ts", import.meta.url));
    worker.onmessage = (event: MessageEvent<FileWorkerResponse>) => {
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;

      if (msg.type === "progress") {
        entry.onProgress?.(msg.percent);
        return;
      }

      pending.delete(msg.id);
      if (msg.ok) {
        if (msg.type === "done-blob" && entry.kind === "blob") {
          entry.resolve(msg.blob);
        } else if (msg.type === "done" && entry.kind === "buffer") {
          entry.resolve(msg.buffer);
        } else if (msg.type === "done-part" && entry.kind === "part") {
          entry.resolve({
            encryptedBytes: new Uint8Array(msg.buffer),
            sha256: msg.sha256,
            plainSize: msg.plainSize,
            encryptedSize: msg.encryptedSize,
          });
        } else {
          entry.reject(new Error(getMessages().crypto.unexpectedFileWorkerResponse));
        }
      } else {
        const err = new DOMException(msg.errorMessage, msg.errorName);
        entry.reject(err);
      }
    };
    worker.onerror = () => {
      workerDisabled = true;
      workerInstance = null;
      for (const [, entry] of pending) {
        entry.reject(new Error(getMessages().crypto.fileWorkerFailed));
      }
      pending.clear();
    };
    workerInstance = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function runFileWorker(
  worker: Worker,
  message: Extract<FileWorkerRequest, { type: "encrypt" | "decrypt" }>,
  transfer: Transferable[],
  onProgress?: (percent: number) => void
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    pending.set(message.id, { kind: "buffer", resolve, reject, onProgress });
    try {
      worker.postMessage(message, transfer);
    } catch (err) {
      pending.delete(message.id);
      reject(err);
    }
  });
}

function runFileWorkerBlob(
  worker: Worker,
  message: Extract<FileWorkerRequest, { type: "encrypt-blob" }>,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Subida cancelada.", "AbortError"));
      return;
    }

    const onAbort = () => {
      pending.delete(message.id);
      try {
        worker.postMessage({ id: message.id, type: "cancel" } satisfies FileWorkerRequest);
      } catch {
        // Ignore worker post errors on abort
      }
      reject(signal?.reason ?? new DOMException("Subida cancelada.", "AbortError"));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    pending.set(message.id, {
      kind: "blob",
      resolve: (blob) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(blob);
      },
      reject: (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
      onProgress,
    });

    try {
      worker.postMessage(message);
    } catch (err) {
      signal?.removeEventListener("abort", onAbort);
      pending.delete(message.id);
      reject(err);
    }
  });
}

export async function encryptFileToBlobOffMainThread(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  signal?.throwIfAborted();
  const worker = getFileWorker();
  if (!worker) {
    return encryptFileToBlob(key, input, blobId, onProgress, signal);
  }

  const blobInput =
    input instanceof Blob
      ? input
      : new Blob([
          input.buffer instanceof ArrayBuffer &&
          input.byteOffset === 0 &&
          input.byteLength === input.buffer.byteLength
            ? input.buffer
            : new Uint8Array(input),
        ]);
  const id = nextRequestId++;

  try {
    return await runFileWorkerBlob(
      worker,
      { id, type: "encrypt-blob", key, blob: blobInput, blobId },
      onProgress,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (
      workerDisabled ||
      (err instanceof DOMException && err.name === "DataCloneError")
    ) {
      workerDisabled = true;
      return encryptFileToBlob(key, input, blobId, onProgress, signal);
    }
    throw err;
  }
}

export async function encryptFileOffMainThread(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void
): Promise<Uint8Array> {
  const worker = getFileWorker();
  if (!worker) {
    return encryptFileChunked(key, input, blobId, onProgress);
  }

  const bytes =
    input instanceof Uint8Array
      ? input.slice()
      : new Uint8Array(await input.arrayBuffer());
  const id = nextRequestId++;

  try {
    const outBuf = await runFileWorker(
      worker,
      { id, type: "encrypt", key, buffer: bytes.buffer, blobId },
      [bytes.buffer],
      onProgress
    );
    return new Uint8Array(outBuf);
  } catch (err) {
    if (
      workerDisabled ||
      (err instanceof DOMException && err.name === "DataCloneError")
    ) {
      workerDisabled = true;
      return encryptFileChunked(key, input, blobId, onProgress);
    }
    throw err;
  }
}

export async function decryptFileOffMainThread(
  key: CryptoKey,
  payload: Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void,
  expectedFormat?: BlobCipherFormat
): Promise<Uint8Array> {
  const worker = getFileWorker();
  if (!worker) {
    return decryptFileChunked(key, payload, blobId, onProgress, expectedFormat);
  }

  const copy = payload.slice();
  const id = nextRequestId++;

  try {
    const outBuf = await runFileWorker(
      worker,
      { id, type: "decrypt", key, buffer: copy.buffer, blobId, expectedFormat },
      [copy.buffer],
      onProgress
    );
    return new Uint8Array(outBuf);
  } catch (err) {
    if (err instanceof DOMException && err.name === "OperationError") {
      throw err;
    }
    if (
      workerDisabled ||
      (err instanceof DOMException && err.name === "DataCloneError")
    ) {
      workerDisabled = true;
      return decryptFileChunked(
        key,
        payload,
        blobId,
        onProgress,
        expectedFormat
      );
    }
    throw err;
  }
}

function runFileWorkerPart(
  worker: Worker,
  message: Extract<FileWorkerRequest, { type: "encrypt-part" | "encrypt-blob-sha256" }>,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<EncryptedPartResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Subida cancelada.", "AbortError"));
      return;
    }

    const onAbort = () => {
      pending.delete(message.id);
      try {
        worker.postMessage({ id: message.id, type: "cancel" } satisfies FileWorkerRequest);
      } catch {
        // Ignore worker post errors on abort
      }
      reject(signal?.reason ?? new DOMException("Subida cancelada.", "AbortError"));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    pending.set(message.id, {
      kind: "part",
      resolve: (res) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(res);
      },
      reject: (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
      onProgress,
    });

    try {
      worker.postMessage(message);
    } catch (err) {
      signal?.removeEventListener("abort", onAbort);
      pending.delete(message.id);
      reject(err);
    }
  });
}

export async function encryptPartOffMainThread(
  key: CryptoKey,
  slice: Blob,
  params: {
    rootBlobId: string;
    partBlobId: string;
    partIndex: number;
    totalParts: number;
  },
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<EncryptedPartResult> {
  signal?.throwIfAborted();
  const worker = getFileWorker();
  if (!worker) {
    return encryptPartCF03(key, slice, params, onProgress, signal);
  }

  const id = nextRequestId++;
  try {
    return await runFileWorkerPart(
      worker,
      { id, type: "encrypt-part", key, slice, ...params },
      onProgress,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (
      workerDisabled ||
      (err instanceof DOMException && err.name === "DataCloneError")
    ) {
      workerDisabled = true;
      return encryptPartCF03(key, slice, params, onProgress, signal);
    }
    throw err;
  }
}

export async function encryptBlobWithSha256OffMainThread(
  key: CryptoKey,
  blob: Blob,
  blobId: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<EncryptedPartResult> {
  signal?.throwIfAborted();
  const worker = getFileWorker();
  if (!worker) {
    return encryptBlobCF02WithSha256(key, blob, blobId, onProgress, signal);
  }

  const id = nextRequestId++;
  try {
    return await runFileWorkerPart(
      worker,
      { id, type: "encrypt-blob-sha256", key, blob, blobId },
      onProgress,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (
      workerDisabled ||
      (err instanceof DOMException && err.name === "DataCloneError")
    ) {
      workerDisabled = true;
      return encryptBlobCF02WithSha256(key, blob, blobId, onProgress, signal);
    }
    throw err;
  }
}
