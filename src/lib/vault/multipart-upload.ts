import {
  encryptBlobWithSha256OffMainThread,
  encryptPartOffMainThread,
} from "@/lib/crypto/file-worker-client";
import type { VaultFile, VaultFilePart } from "./types";
import {
  deleteUploadSession,
  saveUploadSession,
  type PersistedUploadSession,
} from "./upload-checkpoint-store";

export const DIRECT_S3_SINGLE_THRESHOLD_BYTES = Math.floor(3.5 * 1024 * 1024); // 3.5 MiB
export const MULTIPART_PART_SIZE_BYTES = 256 * 1024 * 1024; // 256 MiB

export interface MultipartUploadProgress {
  stage: "encrypting" | "uploading" | "syncing";
  progress: number; // 0..100
  bytesUploaded: number;
  currentPart: number;
  totalParts: number;
  speedBps?: number;
  etaSeconds?: number;
}

type LfsUploadTarget =
  | { status: "already_uploaded"; oid: string }
  | {
      status: "basic";
      oid: string;
      putUrl: string;
      headers: Record<string, string>;
    }
  | {
      status: "multipart";
      oid: string;
      chunkSize: number;
      completeUrl: string;
      parts: Array<{ partNumber: number; putUrl: string }>;
    };

class PresignedUrlExpiredError extends Error {
  constructor(message = "URL prefirmada expirada.") {
    super(message);
    this.name = "PresignedUrlExpiredError";
  }
}

function putBlobWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<{ etag: string | null }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Subida cancelada.", "AbortError"));
      return;
    }

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ etag: xhr.getResponseHeader("ETag") });
        return;
      }
      if (xhr.status === 403) {
        reject(new PresignedUrlExpiredError());
        return;
      }
      reject(new Error(`Error de almacenamiento S3 (${xhr.status}).`));
    };

    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Error de red al subir datos cifrados a S3."));
    };

    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Subida cancelada.", "AbortError"));
    };

    xhr.send(body);
  });
}

async function fetchUploadTarget(
  blobId: string,
  sha256: string,
  size: number,
  signal?: AbortSignal
): Promise<LfsUploadTarget> {
  const res = await fetch("/api/hf/lfs/upload-urls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parts: [{ blobId, sha256, size }] }),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(
      data.error ?? "No se pudo obtener la URL prefirmada de subida."
    );
  }
  const data = (await res.json()) as { targets?: LfsUploadTarget[] };
  const target = data.targets?.[0];
  if (!target) {
    throw new Error("Respuesta vacía al solicitar URL de subida.");
  }
  return target;
}

async function uploadEncryptedBufferToS3WithRetry(
  blobId: string,
  sha256: string,
  encryptedBytes: Uint8Array,
  onBytesProgress: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const maxAttempts = 4;
  let lastErr: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal?.throwIfAborted();
    try {
      const target = await fetchUploadTarget(
        blobId,
        sha256,
        encryptedBytes.byteLength,
        signal
      );

      if (target.status === "already_uploaded") {
        onBytesProgress(encryptedBytes.byteLength);
        return;
      }

      const fullBlob = new Blob([
        encryptedBytes as Uint8Array<ArrayBuffer>,
      ]);

      if (target.status === "basic") {
        await putBlobWithProgress(
          target.putUrl,
          fullBlob,
          target.headers,
          onBytesProgress,
          signal
        );
        return;
      }

      // S3 multipart sub-parts for a single LFS object
      const completedParts: Array<{ partNumber: number; etag: string }> = [];
      let uploadedSubBytes = 0;

      for (const subPart of target.parts) {
        signal?.throwIfAborted();
        const start = (subPart.partNumber - 1) * target.chunkSize;
        const end = Math.min(start + target.chunkSize, fullBlob.size);
        const sliceBlob = fullBlob.slice(start, end);

        const { etag } = await putBlobWithProgress(
          subPart.putUrl,
          sliceBlob,
          {},
          (loaded) => onBytesProgress(uploadedSubBytes + loaded),
          signal
        );
        if (!etag) {
          throw new Error("S3 no devolvió el header ETag de la parte.");
        }
        uploadedSubBytes += sliceBlob.size;
        completedParts.push({ partNumber: subPart.partNumber, etag });
      }

      const completeRes = await fetch("/api/hf/lfs/complete-multipart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          oid: target.oid,
          completeUrl: target.completeUrl,
          parts: completedParts,
        }),
        signal,
      });
      if (!completeRes.ok) {
        const data = await completeRes.json().catch(() => ({}));
        throw new Error(
          data.error ?? "No se pudo completar la subida multiparte en HF."
        );
      }
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      lastErr = err;
      if (attempt < maxAttempts - 1) {
        const delayMs =
          err instanceof PresignedUrlExpiredError
            ? 300
            : Math.min(8000, 1000 * 2 ** attempt);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error("Fallo al subir parte cifrada a S3.");
}

async function commitLfsParts(
  files: Array<{ blobId: string; sha256: string; size: number }>,
  commitTitle: string,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/api/hf/lfs/commit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files, commitTitle }),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(
      data.error ?? "No se pudo confirmar la subida en Hugging Face."
    );
  }
}

export async function uploadSingleBlobDirectToS3(params: {
  file: File;
  uniqueName: string;
  folderId: string | null;
  masterKey: CryptoKey;
  commitTitle: string;
  onProgress: (info: MultipartUploadProgress) => void;
  signal?: AbortSignal;
}): Promise<VaultFile> {
  const { file, uniqueName, folderId, masterKey, commitTitle, onProgress, signal } =
    params;
  const blobId = crypto.randomUUID();

  onProgress({
    stage: "encrypting",
    progress: 0,
    bytesUploaded: 0,
    currentPart: 1,
    totalParts: 1,
  });

  const encrypted = await encryptBlobWithSha256OffMainThread(
    masterKey,
    file,
    blobId,
    (pct) => {
      onProgress({
        stage: "encrypting",
        progress: Math.min(20, Math.round(pct * 0.2)),
        bytesUploaded: 0,
        currentPart: 1,
        totalParts: 1,
      });
    },
    signal
  );

  const startedAt = Date.now();
  await uploadEncryptedBufferToS3WithRetry(
    blobId,
    encrypted.sha256,
    encrypted.encryptedBytes,
    (loadedBytes) => {
      const ratio =
        encrypted.encryptedSize > 0 ? loadedBytes / encrypted.encryptedSize : 1;
      const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
      const speedBps = loadedBytes / elapsedSec;
      const remainingBytes = Math.max(0, encrypted.encryptedSize - loadedBytes);
      onProgress({
        stage: "uploading",
        progress: Math.min(95, 20 + Math.round(ratio * 75)),
        bytesUploaded: Math.min(file.size, Math.round(file.size * ratio)),
        currentPart: 1,
        totalParts: 1,
        speedBps,
        etaSeconds: speedBps > 0 ? Math.round(remainingBytes / speedBps) : undefined,
      });
    },
    signal
  );

  onProgress({
    stage: "syncing",
    progress: 96,
    bytesUploaded: file.size,
    currentPart: 1,
    totalParts: 1,
  });

  await commitLfsParts(
    [{ blobId, sha256: encrypted.sha256, size: encrypted.encryptedSize }],
    commitTitle,
    signal
  );

  const extMatch = uniqueName.match(/(\.[^.]+)$/);
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    blobId,
    cipherFormat: "CF02",
    name: uniqueName,
    extension: extMatch ? extMatch[1].toLowerCase() : "",
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    encryptedSize: encrypted.encryptedSize,
    sha256: encrypted.sha256,
    folderId,
    starred: false,
    trashed: false,
    createdAt: now,
    updatedAt: now,
  };
}

export async function uploadLargeFileMultipart(params: {
  file: File;
  repoId: string;
  uniqueName: string;
  folderId: string | null;
  masterKey: CryptoKey;
  commitTitle: string;
  existingSession?: PersistedUploadSession | null;
  onProgress: (info: MultipartUploadProgress) => void;
  signal?: AbortSignal;
}): Promise<VaultFile> {
  const {
    file,
    repoId,
    uniqueName,
    folderId,
    masterKey,
    commitTitle,
    existingSession,
    onProgress,
    signal,
  } = params;

  const partSize = existingSession?.partSize ?? MULTIPART_PART_SIZE_BYTES;
  const totalParts =
    existingSession?.totalParts ?? Math.max(1, Math.ceil(file.size / partSize));
  const rootBlobId = existingSession?.rootBlobId ?? crypto.randomUUID();
  const uploadId = existingSession?.uploadId ?? crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const session: PersistedUploadSession = existingSession
    ? { ...existingSession, status: "in_progress", lastError: undefined, updatedAt: nowIso }
    : {
        uploadId,
        repoId,
        folderId,
        fileName: uniqueName,
        originalName: file.name,
        fileSize: file.size,
        lastModified: file.lastModified,
        mimeType: file.type || "application/octet-stream",
        partSize,
        totalParts,
        rootBlobId,
        completedParts: [],
        lfsCommitted: false,
        status: "in_progress",
        createdAt: nowIso,
        updatedAt: nowIso,
      };

  await saveUploadSession(session);

  const completedByIndex = new Map<number, VaultFilePart>(
    session.completedParts.map((p) => [p.partIndex, p])
  );

  let baseUploadedPlainBytes = 0;
  for (const part of completedByIndex.values()) {
    baseUploadedPlainBytes += part.plainSize;
  }

  const startedAt = Date.now();
  let sessionUploadedBytes = 0;

  try {
    for (let partIndex = 0; partIndex < totalParts; partIndex++) {
      signal?.throwIfAborted();
      if (completedByIndex.has(partIndex)) {
        continue;
      }

      const start = partIndex * partSize;
      const end = Math.min(start + partSize, file.size);
      const plainSlice = file.slice(start, end);
      const partBlobId = crypto.randomUUID();

      onProgress({
        stage: "encrypting",
        progress: Math.min(
          98,
          Math.round((baseUploadedPlainBytes / Math.max(1, file.size)) * 98)
        ),
        bytesUploaded: baseUploadedPlainBytes,
        currentPart: partIndex + 1,
        totalParts,
      });

      const encrypted = await encryptPartOffMainThread(
        masterKey,
        plainSlice,
        { rootBlobId, partBlobId, partIndex, totalParts },
        undefined,
        signal
      );

      await uploadEncryptedBufferToS3WithRetry(
        partBlobId,
        encrypted.sha256,
        encrypted.encryptedBytes,
        (loadedEncBytes) => {
          const partRatio =
            encrypted.encryptedSize > 0
              ? loadedEncBytes / encrypted.encryptedSize
              : 1;
          const currentPlainBytes = Math.round(encrypted.plainSize * partRatio);
          const totalDone = Math.min(
            file.size,
            baseUploadedPlainBytes + currentPlainBytes
          );
          const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
          const speedBps = (sessionUploadedBytes + currentPlainBytes) / elapsedSec;
          const remaining = Math.max(0, file.size - totalDone);
          onProgress({
            stage: "uploading",
            progress: Math.min(98, Math.round((totalDone / Math.max(1, file.size)) * 98)),
            bytesUploaded: totalDone,
            currentPart: partIndex + 1,
            totalParts,
            speedBps,
            etaSeconds: speedBps > 0 ? Math.round(remaining / speedBps) : undefined,
          });
        },
        signal
      );

      const partRecord: VaultFilePart = {
        partIndex,
        blobId: partBlobId,
        plainSize: encrypted.plainSize,
        encryptedSize: encrypted.encryptedSize,
        sha256: encrypted.sha256,
      };

      completedByIndex.set(partIndex, partRecord);
      baseUploadedPlainBytes += encrypted.plainSize;
      sessionUploadedBytes += encrypted.plainSize;

      session.completedParts = Array.from(completedByIndex.values()).sort(
        (a, b) => a.partIndex - b.partIndex
      );
      session.updatedAt = new Date().toISOString();
      await saveUploadSession(session);
    }

    const orderedParts = Array.from(completedByIndex.values()).sort(
      (a, b) => a.partIndex - b.partIndex
    );

    if (!session.lfsCommitted) {
      onProgress({
        stage: "syncing",
        progress: 99,
        bytesUploaded: file.size,
        currentPart: totalParts,
        totalParts,
      });

      await commitLfsParts(
        orderedParts.map((p) => ({
          blobId: p.blobId,
          sha256: p.sha256,
          size: p.encryptedSize,
        })),
        commitTitle,
        signal
      );

      session.lfsCommitted = true;
      session.updatedAt = new Date().toISOString();
      await saveUploadSession(session);
    }

    const totalEncryptedSize = orderedParts.reduce(
      (sum, p) => sum + p.encryptedSize,
      0
    );
    const extMatch = uniqueName.match(/(\.[^.]+)$/);
    const now = new Date().toISOString();

    await deleteUploadSession(uploadId);

    return {
      id: crypto.randomUUID(),
      blobId: rootBlobId,
      cipherFormat: "CF03",
      name: uniqueName,
      extension: extMatch ? extMatch[1].toLowerCase() : "",
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      encryptedSize: totalEncryptedSize,
      partSize,
      parts: orderedParts,
      folderId,
      starred: false,
      trashed: false,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === "AbortError";
    session.status = isAbort ? "paused" : "error";
    session.lastError =
      isAbort
        ? undefined
        : err instanceof Error
          ? err.message
          : "Error en la subida multiparte.";
    session.updatedAt = new Date().toISOString();
    await saveUploadSession(session).catch(() => {});
    throw err;
  }
}
