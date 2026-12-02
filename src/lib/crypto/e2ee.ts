import { VaultManifest, VaultManifestSchema } from "@/lib/vault/types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const DEFAULT_KDF_ITERATIONS = 600_000;
export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB per encrypted chunk
const MAGIC_BYTES = new Uint8Array([0x43, 0x46, 0x30, 0x31]); // "CF01"
const IV_LENGTH = 12;
const MANIFEST_AAD = "CLOUDFACE_MANIFEST_V1";

function getSubtle(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle) {
    throw new Error(
      "Web Crypto API (SubtleCrypto) no está disponible en este entorno. Usa HTTPS o localhost."
    );
  }
  return cryptoObj.subtle;
}

export function generateSalt(byteLength = 16): Uint8Array {
  const salt = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(salt);
  return salt;
}

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Derives a non-extractable AES-256-GCM CryptoKey from a user passphrase using PBKDF2-SHA256.
 * The key never leaves client memory.
 */
export async function deriveMasterKey(
  password: string,
  salt: Uint8Array,
  iterations = DEFAULT_KDF_ITERATIONS
): Promise<CryptoKey> {
  if (!password || password.length < 1) {
    throw new Error("La contraseña maestra no puede estar vacía.");
  }
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts a single byte buffer with AES-256-GCM and a fresh 96-bit random IV.
 * Output layout: [12B IV] || [Ciphertext + 16B GCM Tag]
 */
export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad?: string
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const iv = new Uint8Array(IV_LENGTH);
  globalThis.crypto.getRandomValues(iv);

  const encrypted = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(encoder.encode(aad)) } : {}),
    },
    key,
    toArrayBuffer(plaintext)
  );

  const cipherBytes = new Uint8Array(encrypted);
  const result = new Uint8Array(IV_LENGTH + cipherBytes.byteLength);
  result.set(iv, 0);
  result.set(cipherBytes, IV_LENGTH);
  return result;
}

/**
 * Decrypts a buffer produced by encryptBytes. Throws on wrong key, tampering, or AAD mismatch.
 */
export async function decryptBytes(
  key: CryptoKey,
  payload: Uint8Array,
  aad?: string
): Promise<Uint8Array> {
  if (payload.byteLength <= IV_LENGTH) {
    throw new Error("Datos cifrados inválidos o corruptos.");
  }
  const subtle = getSubtle();
  const iv = payload.subarray(0, IV_LENGTH);
  const cipherBytes = payload.subarray(IV_LENGTH);

  const decrypted = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(encoder.encode(aad)) } : {}),
    },
    key,
    toArrayBuffer(cipherBytes)
  );

  return new Uint8Array(decrypted);
}

/**
 * Encrypts a file (as Blob/File or Uint8Array) using framed 8 MiB AES-256-GCM chunks.
 * Format: ["CF01" (4B)] [chunkCount uint32 BE (4B)] [for each chunk: 12B IV | 4B len uint32 BE | ciphertext]
 * Each chunk binds its AAD to `${blobId}:${chunkIndex}` to prevent chunk reordering or substitution.
 */
export async function encryptFileChunked(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void
): Promise<Uint8Array> {
  const totalSize = input instanceof Uint8Array ? input.byteLength : input.size;
  const chunkCount = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE_BYTES));
  const encryptedChunks: Uint8Array[] = [];
  let totalEncryptedSize = 8; // 4B magic + 4B chunkCount

  for (let i = 0; i < chunkCount; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(start + CHUNK_SIZE_BYTES, totalSize);
    let plainChunk: Uint8Array;
    if (input instanceof Uint8Array) {
      plainChunk = input.subarray(start, end);
    } else {
      const slice = input.slice(start, end);
      plainChunk = new Uint8Array(await slice.arrayBuffer());
    }

    const encryptedPayload = await encryptBytes(
      key,
      plainChunk,
      `${blobId}:${i}`
    );
    // encryptedPayload = [12B IV][ciphertext+tag]
    // Store as [12B IV][4B cipherLen][ciphertext+tag]
    const iv = encryptedPayload.subarray(0, IV_LENGTH);
    const cipher = encryptedPayload.subarray(IV_LENGTH);
    const framed = new Uint8Array(IV_LENGTH + 4 + cipher.byteLength);
    framed.set(iv, 0);
    new DataView(framed.buffer).setUint32(IV_LENGTH, cipher.byteLength, false);
    framed.set(cipher, IV_LENGTH + 4);

    encryptedChunks.push(framed);
    totalEncryptedSize += framed.byteLength;
    onProgress?.(Math.round(((i + 1) / chunkCount) * 100));
  }

  const output = new Uint8Array(totalEncryptedSize);
  output.set(MAGIC_BYTES, 0);
  new DataView(output.buffer).setUint32(4, chunkCount, false);

  let offset = 8;
  for (const chunk of encryptedChunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return output;
}

/**
 * Decrypts a framed chunked file produced by encryptFileChunked.
 */
export async function decryptFileChunked(
  key: CryptoKey,
  payload: Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void
): Promise<Uint8Array> {
  if (payload.byteLength < 8) {
    throw new Error("Archivo cifrado corrupto (cabecera incompleta).");
  }

  for (let i = 0; i < 4; i++) {
    if (payload[i] !== MAGIC_BYTES[i]) {
      throw new Error("Formato de cifrado no reconocido.");
    }
  }

  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const chunkCount = view.getUint32(4, false);
  if (chunkCount < 1) {
    throw new Error("Archivo cifrado corrupto (sin bloques).");
  }

  const subtle = getSubtle();
  const decryptedChunks: Uint8Array[] = [];
  let totalPlainSize = 0;
  let offset = 8;

  for (let i = 0; i < chunkCount; i++) {
    if (offset + IV_LENGTH + 4 > payload.byteLength) {
      throw new Error("Archivo cifrado truncado.");
    }
    const iv = payload.subarray(offset, offset + IV_LENGTH);
    const cipherLen = view.getUint32(offset + IV_LENGTH, false);
    const cipherStart = offset + IV_LENGTH + 4;
    const cipherEnd = cipherStart + cipherLen;

    if (cipherEnd > payload.byteLength) {
      throw new Error("Archivo cifrado truncado en bloque de datos.");
    }

    const cipher = payload.subarray(cipherStart, cipherEnd);
    const plainBuffer = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(encoder.encode(`${blobId}:${i}`)),
      },
      key,
      toArrayBuffer(cipher)
    );

    const plainBytes = new Uint8Array(plainBuffer);
    decryptedChunks.push(plainBytes);
    totalPlainSize += plainBytes.byteLength;
    offset = cipherEnd;
    onProgress?.(Math.round(((i + 1) / chunkCount) * 100));
  }

  if (offset !== payload.byteLength) {
    throw new Error("Archivo cifrado contiene bytes inesperados al final.");
  }

  const result = new Uint8Array(totalPlainSize);
  let writeOffset = 0;
  for (const chunk of decryptedChunks) {
    result.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  return result;
}

export function createEmptyManifest(): VaultManifest {
  return {
    canary: "CLOUDFACE_E2EE_V1",
    version: 1,
    updatedAt: new Date().toISOString(),
    folders: [],
    files: [],
  };
}

export async function encryptManifest(
  key: CryptoKey,
  manifest: VaultManifest
): Promise<Uint8Array> {
  const json = JSON.stringify(manifest);
  return encryptBytes(key, encoder.encode(json), MANIFEST_AAD);
}

export async function decryptManifest(
  key: CryptoKey,
  payload: Uint8Array
): Promise<VaultManifest> {
  const plainBytes = await decryptBytes(key, payload, MANIFEST_AAD);
  const parsed = JSON.parse(decoder.decode(plainBytes));
  return VaultManifestSchema.parse(parsed);
}
