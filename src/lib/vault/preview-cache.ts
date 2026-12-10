import { decryptFileOffMainThread } from "@/lib/crypto/file-worker-client";
import { isTextEditable } from "./formatters";
import { isMultipartFile, VaultFile } from "./types";

export const MAX_PREVIEW_SIZE_BYTES = 512 * 1024 * 1024; // 512 MiB

export interface CachedDecryptedFile {
  blobId: string;
  plainBytes: Uint8Array;
  objectUrl: string;
  mimeType: string;
  size: number;
  textSnippet?: string;
  cachedAt: number;
}

export interface PreviewCacheConfig {
  maxEntries?: number;
  maxTotalBytes?: number;
  maxConcurrentLoads?: number;
}

function resolvePreviewMimeType(file: VaultFile): string {
  const ext = file.extension.toLowerCase().replace(/^\./, "");
  if (ext === "svg") return "image/svg+xml";
  if (ext === "pdf") return "application/pdf";
  if (file.mimeType && file.mimeType !== "application/octet-stream") {
    return file.mimeType;
  }
  if (isTextEditable(file.extension, file.mimeType)) {
    return "text/plain;charset=utf-8";
  }
  return "application/octet-stream";
}

function createBlobObjectUrl(bytes: Uint8Array, mimeType: string): string {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return "";
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mimeType }));
}

function revokeBlobObjectUrl(url: string): void {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

interface InFlightLoad {
  promise: Promise<CachedDecryptedFile>;
  controller: AbortController;
  waiters: number;
  progressListeners: Set<(percent: number) => void>;
}

/**
 * In-memory Zero-Knowledge LRU cache for decrypted file previews and full viewer data.
 * Lives only while the vault is unlocked and revokes all Object URLs on clear/lock.
 */
export class DecryptedPreviewCache {
  private entries = new Map<string, CachedDecryptedFile>();
  private inFlight = new Map<string, InFlightLoad>();
  private totalBytes = 0;
  private activeCount = 0;
  private queue: Array<() => void> = [];
  private clearController = new AbortController();

  private maxEntries: number;
  private maxTotalBytes: number;
  private maxConcurrentLoads: number;

  constructor(config: PreviewCacheConfig = {}) {
    this.maxEntries = config.maxEntries ?? 80;
    this.maxTotalBytes = config.maxTotalBytes ?? 150 * 1024 * 1024; // 150 MiB
    this.maxConcurrentLoads = config.maxConcurrentLoads ?? 4;
  }

  get maxBytesLimit(): number {
    return this.maxTotalBytes;
  }

  configure(config: PreviewCacheConfig): void {
    if (typeof config.maxEntries === "number" && config.maxEntries > 0) {
      this.maxEntries = config.maxEntries;
    }
    if (typeof config.maxTotalBytes === "number" && config.maxTotalBytes > 0) {
      this.maxTotalBytes = config.maxTotalBytes;
    }
    if (
      typeof config.maxConcurrentLoads === "number" &&
      config.maxConcurrentLoads > 0
    ) {
      this.maxConcurrentLoads = config.maxConcurrentLoads;
    }
    this.evictIfNeeded("");
  }

  get size(): number {
    return this.entries.size;
  }

  get bytesUsed(): number {
    return this.totalBytes;
  }

  has(blobId: string): boolean {
    return this.entries.has(blobId);
  }

  get(blobId: string): CachedDecryptedFile | null {
    const hit = this.entries.get(blobId);
    if (!hit) return null;
    // Refresh LRU order
    this.entries.delete(blobId);
    this.entries.set(blobId, hit);
    return hit;
  }

  set(entry: CachedDecryptedFile): void {
    const existing = this.entries.get(entry.blobId);
    if (existing) {
      this.totalBytes -= existing.size;
      if (existing.objectUrl && existing.objectUrl !== entry.objectUrl) {
        revokeBlobObjectUrl(existing.objectUrl);
      }
      this.entries.delete(entry.blobId);
    }

    this.entries.set(entry.blobId, entry);
    this.totalBytes += entry.size;
    this.evictIfNeeded(entry.blobId);
  }

  invalidate(blobId: string): void {
    const existing = this.entries.get(blobId);
    if (!existing) return;
    this.totalBytes -= existing.size;
    revokeBlobObjectUrl(existing.objectUrl);
    this.entries.delete(blobId);
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      revokeBlobObjectUrl(entry.objectUrl);
    }
    this.entries.clear();
    for (const flight of this.inFlight.values()) {
      flight.controller.abort(
        new DOMException("Caché de vistas previas limpiada", "AbortError")
      );
    }
    this.inFlight.clear();
    this.totalBytes = 0;
    this.clearController.abort(
      new DOMException("Caché de vistas previas limpiada", "AbortError")
    );
    this.clearController = new AbortController();
    const pendingQueue = this.queue.splice(0, this.queue.length);
    for (const runNext of pendingQueue) {
      runNext();
    }
  }

  private evictIfNeeded(protectedBlobId: string): void {
    for (const [key, entry] of this.entries) {
      if (
        this.entries.size <= this.maxEntries &&
        this.totalBytes <= this.maxTotalBytes
      ) {
        break;
      }
      if (key === protectedBlobId && this.entries.size === 1) {
        break;
      }
      this.totalBytes -= entry.size;
      revokeBlobObjectUrl(entry.objectUrl);
      this.entries.delete(key);
    }
  }

  private runWithLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeCount < this.maxConcurrentLoads) {
      this.activeCount += 1;
      return fn().finally(() => {
        this.activeCount -= 1;
        const next = this.queue.shift();
        if (next) next();
      });
    }

    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.activeCount += 1;
        fn()
          .then(resolve, reject)
          .finally(() => {
            this.activeCount -= 1;
            const next = this.queue.shift();
            if (next) next();
          });
      });
    });
  }

  async getOrLoad(
    file: VaultFile,
    masterKey: CryptoKey,
    options?: {
      onProgress?: (percent: number) => void;
      signal?: AbortSignal;
    }
  ): Promise<CachedDecryptedFile> {
    if (isMultipartFile(file) || file.size > MAX_PREVIEW_SIZE_BYTES) {
      throw new Error(
        "La vista previa en memoria está deshabilitada para archivos muy grandes o multiparte. Usa la descarga en streaming."
      );
    }

    const cached = this.get(file.blobId);
    if (cached) {
      options?.onProgress?.(100);
      return cached;
    }

    if (options?.signal?.aborted) {
      throw new DOMException("Descarga cancelada", "AbortError");
    }

    let flight = this.inFlight.get(file.blobId);
    if (!flight) {
      const clearSignal = this.clearController.signal;
      const internalController = new AbortController();
      const progressListeners = new Set<(percent: number) => void>();

      const onClearAbort = () => {
        internalController.abort(
          clearSignal.reason ?? new DOMException("Descarga cancelada", "AbortError")
        );
      };
      if (clearSignal.aborted) {
        onClearAbort();
      } else {
        clearSignal.addEventListener("abort", onClearAbort, { once: true });
      }

      const loadPromise = this.runWithLimit(async () => {
        if (clearSignal.aborted || internalController.signal.aborted) {
          throw new DOMException("Descarga cancelada", "AbortError");
        }

        const res = await fetch(`/api/hf/blob/${file.blobId}`, {
          cache: "no-store",
          signal: internalController.signal,
        });
        if (!res.ok) {
          throw new Error("No se pudo descargar el archivo cifrado.");
        }

        const notifyProgress = (pct: number) => {
          for (const listener of progressListeners) {
            listener(pct);
          }
        };

        const totalBytesHeader = Number(res.headers.get("content-length"));
        const expectedTotal =
          Number.isFinite(totalBytesHeader) && totalBytesHeader > 0
            ? totalBytesHeader
            : file.encryptedSize > 0
              ? file.encryptedSize
              : 0;

        let encryptedBuffer: Uint8Array;
        if (res.body) {
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let receivedBytes = 0;
          let lastDownloadPct = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              chunks.push(value);
              receivedBytes += value.byteLength;
              if (expectedTotal > 0) {
                const dlPct = Math.min(
                  80,
                  Math.round((receivedBytes / expectedTotal) * 80)
                );
                if (dlPct > lastDownloadPct) {
                  lastDownloadPct = dlPct;
                  notifyProgress(dlPct);
                }
              }
            }
          }

          encryptedBuffer = new Uint8Array(receivedBytes);
          let offset = 0;
          for (const chunk of chunks) {
            encryptedBuffer.set(chunk, offset);
            offset += chunk.byteLength;
          }
          notifyProgress(80);
        } else {
          encryptedBuffer = new Uint8Array(await res.arrayBuffer());
          notifyProgress(80);
        }

        const plainBytes = await decryptFileOffMainThread(
          masterKey,
          encryptedBuffer,
          file.blobId,
          (pct) => {
            notifyProgress(Math.min(100, 80 + Math.round(pct * 0.2)));
          },
          file.cipherFormat
        );

        const mimeType = resolvePreviewMimeType(file);
        const objectUrl = createBlobObjectUrl(plainBytes, mimeType);
        const textSnippet = isTextEditable(file.extension, file.mimeType)
          ? new TextDecoder().decode(plainBytes.subarray(0, 2048)).slice(0, 700)
          : undefined;

        const entry: CachedDecryptedFile = {
          blobId: file.blobId,
          plainBytes,
          objectUrl,
          mimeType,
          size: plainBytes.byteLength,
          textSnippet,
          cachedAt: Date.now(),
        };

        this.set(entry);
        return entry;
      }).finally(() => {
        clearSignal.removeEventListener("abort", onClearAbort);
        if (this.inFlight.get(file.blobId)?.promise === loadPromise) {
          this.inFlight.delete(file.blobId);
        }
      });

      flight = {
        promise: loadPromise,
        controller: internalController,
        waiters: 0,
        progressListeners,
      };
      this.inFlight.set(file.blobId, flight);
    }

    const activeFlight = flight;
    activeFlight.waiters += 1;
    const progressCb = options?.onProgress;
    if (progressCb) {
      activeFlight.progressListeners.add(progressCb);
    }

    return new Promise<CachedDecryptedFile>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (progressCb) {
          activeFlight.progressListeners.delete(progressCb);
        }
        options?.signal?.removeEventListener("abort", onCallerAbort);
      };

      const onCallerAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        activeFlight.waiters -= 1;
        if (activeFlight.waiters <= 0) {
          if (this.inFlight.get(file.blobId) === activeFlight) {
            this.inFlight.delete(file.blobId);
          }
          activeFlight.controller.abort(
            new DOMException("Descarga cancelada", "AbortError")
          );
        }
        reject(new DOMException("Descarga cancelada", "AbortError"));
      };

      options?.signal?.addEventListener("abort", onCallerAbort, { once: true });

      activeFlight.promise.then(
        (entry) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(entry);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
    });
  }
}
