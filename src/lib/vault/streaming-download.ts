import { decryptEncryptedStream } from "@/lib/crypto/e2ee";
import { isMultipartFile, type VaultFile } from "./types";

export const STREAM_DOWNLOAD_THRESHOLD_BYTES = 32 * 1024 * 1024; // 32 MiB

export interface StreamingDownloadProgress {
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  currentPart: number;
  totalParts: number;
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<FileSystemFileHandle>;
}

async function fetchBatchDownloadUrls(
  objects: Array<{ blobId: string; oid: string; size: number }>,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const res = await fetch("/api/hf/lfs/download-urls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ objects }),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(
      data.error ?? "No se pudieron obtener las URLs de descarga directa."
    );
  }
  const data = (await res.json()) as {
    items?: Array<{ blobId: string; downloadUrl: string | null }>;
  };
  const map = new Map<string, string>();
  for (const item of data.items ?? []) {
    if (item.downloadUrl) {
      map.set(item.blobId, item.downloadUrl);
    }
  }
  return map;
}

async function resolveSingleBlobFetchUrl(
  file: VaultFile,
  signal?: AbortSignal
): Promise<string> {
  if (file.sha256 && file.encryptedSize > 0) {
    const map = await fetchBatchDownloadUrls(
      [{ blobId: file.blobId, oid: file.sha256, size: file.encryptedSize }],
      signal
    );
    const direct = map.get(file.blobId);
    if (direct) return direct;
  }

  const res = await fetch("/api/hf/lfs/download-urls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ legacyBlobId: file.blobId }),
    signal,
  });
  if (res.ok) {
    const data = (await res.json()) as {
      mode?: "redirect" | "proxy";
      downloadUrl?: string;
    };
    if (data.mode === "redirect" && data.downloadUrl) {
      return data.downloadUrl;
    }
  }
  return `/api/hf/blob/${file.blobId}`;
}

async function* iterateDecryptedFileChunks(
  file: VaultFile,
  masterKey: CryptoKey,
  onProgress?: (info: StreamingDownloadProgress) => void,
  signal?: AbortSignal
): AsyncGenerator<Uint8Array, void, unknown> {
  let bytesWritten = 0;

  if (isMultipartFile(file) && file.parts && file.parts.length > 0) {
    const orderedParts = [...file.parts].sort(
      (a, b) => a.partIndex - b.partIndex
    );
    const totalParts = orderedParts.length;
    const BATCH_SIZE = 16;

    for (let batchStart = 0; batchStart < totalParts; batchStart += BATCH_SIZE) {
      signal?.throwIfAborted();
      const batch = orderedParts.slice(batchStart, batchStart + BATCH_SIZE);
      const urlMap = await fetchBatchDownloadUrls(
        batch.map((p) => ({
          blobId: p.blobId,
          oid: p.sha256,
          size: p.encryptedSize,
        })),
        signal
      );

      for (const part of batch) {
        signal?.throwIfAborted();
        const url = urlMap.get(part.blobId);
        if (!url) {
          throw new Error(
            `Falta URL de descarga para la parte ${part.partIndex + 1}.`
          );
        }
        const res = await fetch(url, { cache: "no-store", signal });
        if (!res.ok || !res.body) {
          throw new Error(
            `Error al descargar la parte ${part.partIndex + 1} (${res.status}).`
          );
        }

        for await (const plainChunk of decryptEncryptedStream(
          masterKey,
          res.body,
          {
            blobId: part.blobId,
            expectedFormat: "CF03",
            rootBlobId: file.blobId,
            partBlobId: part.blobId,
            expectedPartIndex: part.partIndex,
            expectedTotalParts: totalParts,
            signal,
          }
        )) {
          bytesWritten += plainChunk.byteLength;
          onProgress?.({
            bytesDownloaded: bytesWritten,
            totalBytes: file.size,
            percent:
              file.size > 0
                ? Math.min(100, Math.round((bytesWritten / file.size) * 100))
                : 100,
            currentPart: part.partIndex + 1,
            totalParts,
          });
          yield plainChunk;
        }
      }
    }
    return;
  }

  // Single-blob streaming path (CF01 / CF02)
  const url = await resolveSingleBlobFetchUrl(file, signal);
  const res = await fetch(url, { cache: "no-store", signal });
  if (!res.ok || !res.body) {
    throw new Error(`No se pudo descargar el archivo (${res.status}).`);
  }

  for await (const plainChunk of decryptEncryptedStream(masterKey, res.body, {
    blobId: file.blobId,
    expectedFormat: file.cipherFormat,
    signal,
  })) {
    bytesWritten += plainChunk.byteLength;
    onProgress?.({
      bytesDownloaded: bytesWritten,
      totalBytes: file.size,
      percent:
        file.size > 0
          ? Math.min(100, Math.round((bytesWritten / file.size) * 100))
          : 100,
      currentPart: 1,
      totalParts: 1,
    });
    yield plainChunk;
  }
}

async function downloadViaServiceWorkerStream(
  file: VaultFile,
  masterKey: CryptoKey,
  onProgress?: (info: StreamingDownloadProgress) => void,
  signal?: AbortSignal
): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }

  let swController = navigator.serviceWorker.controller;
  if (!swController) {
    const reg = await navigator.serviceWorker.ready.catch(() => null);
    swController = reg?.active ?? navigator.serviceWorker.controller;
  }
  if (!swController) {
    return false;
  }

  const downloadId = crypto.randomUUID();
  const channel = new MessageChannel();
  const iterator = iterateDecryptedFileChunks(
    file,
    masterKey,
    onProgress,
    signal
  );

  swController.postMessage(
    {
      type: "REGISTER_STREAM_DOWNLOAD",
      id: downloadId,
      fileName: file.name,
      size: file.size,
      mime: file.mimeType || "application/octet-stream",
    },
    [channel.port2]
  );

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    channel.port1.onmessage = async (ev) => {
      const msg = ev.data as { type?: string } | undefined;
      if (!msg) return;
      if (msg.type === "cancel") {
        if (!finished) {
          finished = true;
          await iterator.return?.().catch(() => {});
          channel.port1.close();
          reject(new DOMException("Descarga cancelada.", "AbortError"));
        }
        return;
      }
      if (msg.type === "pull") {
        try {
          const next = await iterator.next();
          if (next.done) {
            if (!finished) {
              finished = true;
              channel.port1.postMessage({ type: "end" });
              channel.port1.close();
              resolve();
            }
            return;
          }
          const chunk = next.value;
          const copy = new Uint8Array(chunk.byteLength);
          copy.set(chunk);
          channel.port1.postMessage(
            { type: "chunk", bytes: copy.buffer },
            [copy.buffer]
          );
        } catch (err) {
          if (!finished) {
            finished = true;
            channel.port1.postMessage({
              type: "error",
              message:
                err instanceof Error ? err.message : "Error al descifrar.",
            });
            channel.port1.close();
            reject(err);
          }
        }
      }
    };

    const a = document.createElement("a");
    a.href = `/__cloudface_download/${encodeURIComponent(downloadId)}/${encodeURIComponent(file.name)}`;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  return true;
}

export async function downloadFileStreaming(
  file: VaultFile,
  masterKey: CryptoKey,
  options?: {
    onProgress?: (info: StreamingDownloadProgress) => void;
    signal?: AbortSignal;
  }
): Promise<void> {
  const pickerWin = window as SaveFilePickerWindow;
  if (typeof pickerWin.showSaveFilePicker === "function") {
    const handle = await pickerWin.showSaveFilePicker({
      suggestedName: file.name,
    });
    const writable = await handle.createWritable();
    try {
      for await (const chunk of iterateDecryptedFileChunks(
        file,
        masterKey,
        options?.onProgress,
        options?.signal
      )) {
        await writable.write(chunk as Uint8Array<ArrayBuffer>);
      }
      await writable.close();
      return;
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
  }

  const usedSw = await downloadViaServiceWorkerStream(
    file,
    masterKey,
    options?.onProgress,
    options?.signal
  );
  if (usedSw) return;

  throw new Error(
    "Tu navegador no soporta File System Access API ni Service Worker para descargar archivos muy grandes en streaming. Usa Chrome/Edge o modo normal."
  );
}
