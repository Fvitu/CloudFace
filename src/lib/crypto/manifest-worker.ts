import { getMessages } from "@/lib/i18n";
import { VaultManifest } from "@/lib/vault/types";
import { decryptManifest, encryptManifest } from "./e2ee";

export type ManifestWorkerRequest =
  | {
      id: number;
      type: "decrypt";
      key: CryptoKey;
      buffer: ArrayBuffer;
      repoId?: string;
      vaultId?: string;
      minSeq?: number;
    }
  | {
      id: number;
      type: "encrypt";
      key: CryptoKey;
      manifest: VaultManifest;
      repoId?: string;
      vaultId?: string;
    };

export type ManifestWorkerResponse =
  | {
      id: number;
      ok: true;
      manifest?: VaultManifest;
      buffer?: ArrayBuffer;
    }
  | {
      id: number;
      ok: false;
      errorName: string;
      errorMessage: string;
    };

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<ManifestWorkerRequest>) => void) | null;
  postMessage: (
    message: ManifestWorkerResponse,
    transfer?: Transferable[]
  ) => void;
};

ctx.onmessage = async (event: MessageEvent<ManifestWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === "decrypt") {
      const manifest = await decryptManifest(
        req.key,
        new Uint8Array(req.buffer),
        { repoId: req.repoId, vaultId: req.vaultId, minSeq: req.minSeq }
      );
      ctx.postMessage({ id: req.id, ok: true, manifest });
      return;
    }

    const encrypted = await encryptManifest(req.key, req.manifest, {
      repoId: req.repoId,
      vaultId: req.vaultId,
    });
    const buffer =
      encrypted.byteOffset === 0 &&
      encrypted.byteLength === encrypted.buffer.byteLength &&
      encrypted.buffer instanceof ArrayBuffer
        ? encrypted.buffer
        : encrypted.slice().buffer;

    ctx.postMessage({ id: req.id, ok: true, buffer }, [buffer]);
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
        : getMessages().crypto.manifestProcessError;
    ctx.postMessage({
      id: req.id,
      ok: false,
      errorName,
      errorMessage,
    });
  }
};
