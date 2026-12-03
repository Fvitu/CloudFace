import { decryptFileChunked, encryptFileChunked } from "./e2ee";
import type { BlobCipherFormat } from "@/lib/vault/types";
import type { FileWorkerRequest, FileWorkerResponse } from "./file-worker";

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;

const pending = new Map<
  number,
  {
    resolve: (buffer: ArrayBuffer) => void;
    reject: (err: Error) => void;
    onProgress?: (percent: number) => void;
  }
>();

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
        entry.resolve(msg.buffer);
      } else {
        const err = new DOMException(msg.errorMessage, msg.errorName);
        entry.reject(err);
      }
    };
    worker.onerror = () => {
      workerDisabled = true;
      workerInstance = null;
      for (const [, entry] of pending) {
        entry.reject(new Error("El worker de archivos falló."));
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
  message: FileWorkerRequest,
  transfer: Transferable[],
  onProgress?: (percent: number) => void
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    pending.set(message.id, { resolve, reject, onProgress });
    try {
      worker.postMessage(message, transfer);
    } catch (err) {
      pending.delete(message.id);
      reject(err);
    }
  });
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
