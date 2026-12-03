import { decryptFileChunked, encryptFileChunked } from "./e2ee";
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
      type: "decrypt";
      key: CryptoKey;
      buffer: ArrayBuffer;
      blobId: string;
      expectedFormat?: BlobCipherFormat;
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

ctx.onmessage = async (event: MessageEvent<FileWorkerRequest>) => {
  const req = event.data;
  try {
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
  }
};
