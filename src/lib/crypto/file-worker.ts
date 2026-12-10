import {
  decryptFileChunked,
  encryptBlobCF02WithSha256,
  encryptFileChunked,
  encryptFileToBlob,
  encryptPartCF03,
} from "./e2ee";
import type { BlobCipherFormat } from "@/lib/vault/types";

export type FileWorkerRequest =
  | {
      id: number;
      type: "encrypt";
      key: CryptoKey;
      buffer: ArrayBuffer;
      blobId: string;
    }
  | {
      id: number;
      type: "encrypt-blob";
      key: CryptoKey;
      blob: Blob;
      blobId: string;
    }
  | {
      id: number;
      type: "decrypt";
      key: CryptoKey;
      buffer: ArrayBuffer;
      blobId: string;
      expectedFormat?: BlobCipherFormat;
    }
  | {
      id: number;
      type: "encrypt-blob-sha256";
      key: CryptoKey;
      blob: Blob;
      blobId: string;
    }
  | {
      id: number;
      type: "encrypt-part";
      key: CryptoKey;
      slice: Blob;
      rootBlobId: string;
      partBlobId: string;
      partIndex: number;
      totalParts: number;
    }
  | {
      id: number;
      type: "cancel";
    };

export type FileWorkerResponse =
  | {
      id: number;
      type: "progress";
      percent: number;
    }
  | {
      id: number;
      type: "done";
      ok: true;
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      type: "done-blob";
      ok: true;
      blob: Blob;
    }
  | {
      id: number;
      type: "done-part";
      ok: true;
      buffer: ArrayBuffer;
      sha256: string;
      plainSize: number;
      encryptedSize: number;
    }
  | {
      id: number;
      type: "done";
      ok: false;
      errorName: string;
      errorMessage: string;
    };

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<FileWorkerRequest>) => void) | null;
  postMessage: (
    message: FileWorkerResponse,
    transfer?: Transferable[]
  ) => void;
};

const activeControllers = new Map<number, AbortController>();

ctx.onmessage = async (event: MessageEvent<FileWorkerRequest>) => {
  const req = event.data;
  if (req.type === "cancel") {
    activeControllers.get(req.id)?.abort();
    activeControllers.delete(req.id);
    return;
  }

  const controller = new AbortController();
  activeControllers.set(req.id, controller);

  try {
    if (req.type === "encrypt-blob") {
      const outBlob = await encryptFileToBlob(
        req.key,
        req.blob,
        req.blobId,
        (percent) => {
          ctx.postMessage({ id: req.id, type: "progress", percent });
        },
        controller.signal
      );
      ctx.postMessage({ id: req.id, type: "done-blob", ok: true, blob: outBlob });
      return;
    }

    if (req.type === "encrypt-blob-sha256" || req.type === "encrypt-part") {
      const result =
        req.type === "encrypt-blob-sha256"
          ? await encryptBlobCF02WithSha256(
              req.key,
              req.blob,
              req.blobId,
              (percent) => {
                ctx.postMessage({ id: req.id, type: "progress", percent });
              },
              controller.signal
            )
          : await encryptPartCF03(
              req.key,
              req.slice,
              {
                rootBlobId: req.rootBlobId,
                partBlobId: req.partBlobId,
                partIndex: req.partIndex,
                totalParts: req.totalParts,
              },
              (percent) => {
                ctx.postMessage({ id: req.id, type: "progress", percent });
              },
              controller.signal
            );
      const out = result.encryptedBytes;
      const outBuffer =
        out.byteOffset === 0 &&
        out.byteLength === out.buffer.byteLength &&
        out.buffer instanceof ArrayBuffer
          ? out.buffer
          : out.slice().buffer;
      ctx.postMessage(
        {
          id: req.id,
          type: "done-part",
          ok: true,
          buffer: outBuffer,
          sha256: result.sha256,
          plainSize: result.plainSize,
          encryptedSize: result.encryptedSize,
        },
        [outBuffer]
      );
      return;
    }

    const input = new Uint8Array(req.buffer);
    const out =
      req.type === "encrypt"
        ? await encryptFileChunked(req.key, input, req.blobId, (percent) => {
            ctx.postMessage({ id: req.id, type: "progress", percent });
          })
        : await decryptFileChunked(
            req.key,
            input,
            req.blobId,
            (percent) => {
              ctx.postMessage({ id: req.id, type: "progress", percent });
            },
            req.expectedFormat
          );

    const outBuffer =
      out.byteOffset === 0 &&
      out.byteLength === out.buffer.byteLength &&
      out.buffer instanceof ArrayBuffer
        ? out.buffer
        : out.slice().buffer;

    ctx.postMessage(
      { id: req.id, type: "done", ok: true, buffer: outBuffer },
      [outBuffer]
    );
  } catch (err: unknown) {
    const errorName =
      err && typeof err === "object" && "name" in err && typeof err.name === "string"
        ? err.name
        : "Error";
    const errorMessage =
      err &&
      typeof err === "object" &&
      "message" in err &&
      typeof err.message === "string"
        ? err.message
        : "Error procesando archivo cifrado.";
    ctx.postMessage({
      id: req.id,
      type: "done",
      ok: false,
      errorName,
      errorMessage,
    });
  } finally {
    activeControllers.delete(req.id);
  }
};
