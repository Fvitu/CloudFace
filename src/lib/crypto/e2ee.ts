import {
  BlobCipherFormat,
  VaultFile,
  VaultFolder,
  VaultManifest,
  VaultManifestSchema,
} from "@/lib/vault/types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const DEFAULT_KDF_ITERATIONS = 600_000;
export const MIN_KDF_ITERATIONS = 100_000;
export const MAX_KDF_ITERATIONS = 2_000_000;
export const MIN_SALT_BYTES = 16;
export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB per encrypted chunk
export const MANIFEST_COMPRESSION_THRESHOLD_BYTES = 8 * 1024; // 8 KiB
const FAST_MANIFEST_VALIDATION_THRESHOLD = 2_000;
const STREAM_CHUNK_BYTES = 256 * 1024;
const MAGIC_BYTES_V1 = new Uint8Array([0x43, 0x46, 0x30, 0x31]); // "CF01"
const MAGIC_BYTES_V2 = new Uint8Array([0x43, 0x46, 0x30, 0x32]); // "CF02"
const MAGIC_BYTES_V3 = new Uint8Array([0x43, 0x46, 0x30, 0x33]); // "CF03"
const MANIFEST_COMP_MAGIC = new Uint8Array([0x43, 0x46, 0x5a, 0x31]); // "CFZ1"
const MANIFEST_V2_MAGIC = new Uint8Array([0x43, 0x46, 0x4d, 0x32]); // "CFM2"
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

function toBufferSource(bytes: Uint8Array): BufferSource {
  if (
    typeof ArrayBuffer !== "undefined" &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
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
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    iterations > MAX_KDF_ITERATIONS
  ) {
    throw new Error(
      `Parámetros KDF inválidos: iteraciones fuera de rango (${MIN_KDF_ITERATIONS}-${MAX_KDF_ITERATIONS}).`
    );
  }
  if (salt.byteLength < MIN_SALT_BYTES) {
    throw new Error(
      `Parámetros KDF inválidos: salt demasiado corto (mínimo ${MIN_SALT_BYTES} bytes).`
    );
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
      salt: toBufferSource(salt),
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
      iv: toBufferSource(iv),
      ...(aad ? { additionalData: toBufferSource(encoder.encode(aad)) } : {}),
    },
    key,
    toBufferSource(plaintext)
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
      iv: toBufferSource(iv),
      ...(aad ? { additionalData: toBufferSource(encoder.encode(aad)) } : {}),
    },
    key,
    toBufferSource(cipherBytes)
  );

  return new Uint8Array(decrypted);
}

async function encryptFileChunks(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onChunk: (framed: Uint8Array) => void,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<number> {
  const totalSize = input instanceof Uint8Array ? input.byteLength : input.size;
  const chunkCount = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE_BYTES));

  for (let i = 0; i < chunkCount; i++) {
    signal?.throwIfAborted();
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(start + CHUNK_SIZE_BYTES, totalSize);
    let plainChunk: Uint8Array;
    if (input instanceof Uint8Array) {
      plainChunk = input.subarray(start, end);
    } else {
      const slice = input.slice(start, end);
      plainChunk = new Uint8Array(await slice.arrayBuffer());
    }

    signal?.throwIfAborted();
    const isLast = i === chunkCount - 1 ? 1 : 0;
    const encryptedPayload = await encryptBytes(
      key,
      plainChunk,
      `${blobId}:${i}:${chunkCount}:${isLast}`
    );
    // encryptedPayload = [12B IV][ciphertext+tag]
    // Store as [12B IV][4B cipherLen][ciphertext+tag]
    const iv = encryptedPayload.subarray(0, IV_LENGTH);
    const cipher = encryptedPayload.subarray(IV_LENGTH);
    const framed = new Uint8Array(IV_LENGTH + 4 + cipher.byteLength);
    framed.set(iv, 0);
    new DataView(framed.buffer).setUint32(IV_LENGTH, cipher.byteLength, false);
    framed.set(cipher, IV_LENGTH + 4);

    onChunk(framed);
    onProgress?.(Math.round(((i + 1) / chunkCount) * 100));
  }

  return chunkCount;
}

function buildCf02Header(chunkCount: number): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(8);
  header.set(MAGIC_BYTES_V2, 0);
  new DataView(header.buffer).setUint32(4, chunkCount, false);
  return header;
}

/**
 * Encrypts a file (as Blob/File or Uint8Array) using framed 8 MiB AES-256-GCM chunks
 * into a composite Blob without allocating a single contiguous multi-GB buffer.
 */
export async function encryptFileToBlob(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  const totalSize = input instanceof Uint8Array ? input.byteLength : input.size;
  const chunkCount = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE_BYTES));
  const parts: BlobPart[] = [buildCf02Header(chunkCount)];

  await encryptFileChunks(
    key,
    input,
    blobId,
    (framed) => {
      parts.push(new Blob([toBufferSource(framed)]));
    },
    onProgress,
    signal
  );

  return new Blob(parts, { type: "application/octet-stream" });
}

/**
 * Encrypts a file (as Blob/File or Uint8Array) using framed 8 MiB AES-256-GCM chunks.
 * Format CF02: ["CF02" (4B)] [chunkCount uint32 BE (4B)] [for each chunk: 12B IV | 4B len uint32 BE | ciphertext]
 * Each chunk binds its AAD to `${blobId}:${chunkIndex}:${chunkCount}:${isLast}` to prevent
 * chunk reordering, substitution, or trailing-chunk truncation.
 */
export async function encryptFileChunked(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void
): Promise<Uint8Array> {
  const encryptedChunks: Uint8Array[] = [];
  let totalEncryptedSize = 8; // 4B magic + 4B chunkCount

  const chunkCount = await encryptFileChunks(
    key,
    input,
    blobId,
    (framed) => {
      encryptedChunks.push(framed);
      totalEncryptedSize += framed.byteLength;
    },
    onProgress
  );

  const output = new Uint8Array(totalEncryptedSize);
  output.set(buildCf02Header(chunkCount), 0);

  let offset = 8;
  for (const chunk of encryptedChunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return output;
}

/**
 * Decrypts a framed chunked file produced by encryptFileChunked (supports CF01 and CF02).
 */
export async function decryptFileChunked(
  key: CryptoKey,
  payload: Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void,
  expectedFormat?: BlobCipherFormat
): Promise<Uint8Array> {
  if (payload.byteLength < 8) {
    throw new Error("Archivo cifrado corrupto (cabecera incompleta).");
  }

  const isV1 = hasMagicPrefix(payload, MAGIC_BYTES_V1);
  const isV2 = hasMagicPrefix(payload, MAGIC_BYTES_V2);
  if (!isV1 && !isV2) {
    throw new Error("Formato de cifrado no reconocido.");
  }
  const actualFormat: BlobCipherFormat = isV2 ? "CF02" : "CF01";
  if (expectedFormat !== undefined && actualFormat !== expectedFormat) {
    throw new Error(
      `Formato de cifrado inesperado: se esperaba ${expectedFormat} pero el blob es ${actualFormat}.`
    );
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

    const isLast = i === chunkCount - 1 ? 1 : 0;
    const aad = isV2
      ? `${blobId}:${i}:${chunkCount}:${isLast}`
      : `${blobId}:${i}`;

    const cipher = payload.subarray(cipherStart, cipherEnd);
    const plainBuffer = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBufferSource(iv),
        additionalData: toBufferSource(encoder.encode(aad)),
      },
      key,
      toBufferSource(cipher)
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

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = getSubtle();
  const digest = await subtle.digest("SHA-256", toBufferSource(bytes));
  const hashBytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < hashBytes.length; i++) {
    hex += hashBytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export interface EncryptedPartResult {
  encryptedBytes: Uint8Array;
  sha256: string;
  plainSize: number;
  encryptedSize: number;
}

/**
 * Encrypts a single independent part of a multipart file using format CF03.
 * Header (16B): ["CF03" (4B)] [chunkCount u32BE] [partIndex u32BE] [totalParts u32BE]
 * Each 8 MiB chunk binds AAD to `${rootBlobId}:${partBlobId}:${partIndex}:${totalParts}:${chunkIndex}:${chunkCount}:${isLast}`.
 */
export async function encryptPartCF03(
  key: CryptoKey,
  input: Blob | Uint8Array,
  params: {
    rootBlobId: string;
    partBlobId: string;
    partIndex: number;
    totalParts: number;
  },
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<EncryptedPartResult> {
  const { rootBlobId, partBlobId, partIndex, totalParts } = params;
  if (!Number.isInteger(partIndex) || partIndex < 0 || !Number.isInteger(totalParts) || totalParts < 1 || partIndex >= totalParts) {
    throw new Error("Parámetros de parte CF03 inválidos.");
  }

  const plainSize = input instanceof Uint8Array ? input.byteLength : input.size;
  const chunkCount = Math.max(1, Math.ceil(plainSize / CHUNK_SIZE_BYTES));
  const GCM_TAG_LENGTH = 16;
  const HEADER_SIZE = 16;
  const totalEncryptedSize =
    HEADER_SIZE + chunkCount * (IV_LENGTH + 4 + GCM_TAG_LENGTH) + plainSize;

  const output = new Uint8Array(totalEncryptedSize);
  output.set(MAGIC_BYTES_V3, 0);
  const headerView = new DataView(output.buffer, output.byteOffset, HEADER_SIZE);
  headerView.setUint32(4, chunkCount, false);
  headerView.setUint32(8, partIndex, false);
  headerView.setUint32(12, totalParts, false);

  let writeOffset = HEADER_SIZE;
  for (let i = 0; i < chunkCount; i++) {
    signal?.throwIfAborted();
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(start + CHUNK_SIZE_BYTES, plainSize);
    let plainChunk: Uint8Array;
    if (input instanceof Uint8Array) {
      plainChunk = input.subarray(start, end);
    } else {
      plainChunk = new Uint8Array(await input.slice(start, end).arrayBuffer());
    }

    signal?.throwIfAborted();
    const isLast = i === chunkCount - 1 ? 1 : 0;
    const aad = `${rootBlobId}:${partBlobId}:${partIndex}:${totalParts}:${i}:${chunkCount}:${isLast}`;
    const encryptedPayload = await encryptBytes(key, plainChunk, aad);
    const iv = encryptedPayload.subarray(0, IV_LENGTH);
    const cipher = encryptedPayload.subarray(IV_LENGTH);

    output.set(iv, writeOffset);
    new DataView(output.buffer, output.byteOffset + writeOffset + IV_LENGTH, 4).setUint32(
      0,
      cipher.byteLength,
      false
    );
    output.set(cipher, writeOffset + IV_LENGTH + 4);
    writeOffset += IV_LENGTH + 4 + cipher.byteLength;
    onProgress?.(Math.round(((i + 1) / chunkCount) * 100));
  }

  const finalBytes =
    writeOffset === output.byteLength ? output : output.subarray(0, writeOffset);
  const sha256 = await sha256Hex(finalBytes);
  return {
    encryptedBytes: finalBytes,
    sha256,
    plainSize,
    encryptedSize: finalBytes.byteLength,
  };
}

/**
 * Encrypts a single-blob file (<= 256 MiB) as CF02 and computes its SHA-256 for direct S3 LFS upload.
 */
export async function encryptBlobCF02WithSha256(
  key: CryptoKey,
  input: Blob | Uint8Array,
  blobId: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<EncryptedPartResult> {
  const plainSize = input instanceof Uint8Array ? input.byteLength : input.size;
  const chunkCount = Math.max(1, Math.ceil(plainSize / CHUNK_SIZE_BYTES));
  const GCM_TAG_LENGTH = 16;
  const HEADER_SIZE = 8;
  const totalEncryptedSize =
    HEADER_SIZE + chunkCount * (IV_LENGTH + 4 + GCM_TAG_LENGTH) + plainSize;

  const output = new Uint8Array(totalEncryptedSize);
  output.set(buildCf02Header(chunkCount), 0);

  let writeOffset = HEADER_SIZE;
  await encryptFileChunks(
    key,
    input,
    blobId,
    (framed) => {
      output.set(framed, writeOffset);
      writeOffset += framed.byteLength;
    },
    onProgress,
    signal
  );

  const finalBytes =
    writeOffset === output.byteLength ? output : output.subarray(0, writeOffset);
  const sha256 = await sha256Hex(finalBytes);
  return {
    encryptedBytes: finalBytes,
    sha256,
    plainSize,
    encryptedSize: finalBytes.byteLength,
  };
}

/**
 * Incrementally decrypts a CF01, CF02, or CF03 stream chunk-by-chunk (8 MiB max plaintext per yield)
 * without buffering the entire file in RAM.
 */
export async function* decryptEncryptedStream(
  key: CryptoKey,
  stream: ReadableStream<Uint8Array>,
  params: {
    blobId: string;
    expectedFormat?: BlobCipherFormat;
    rootBlobId?: string;
    partBlobId?: string;
    expectedPartIndex?: number;
    expectedTotalParts?: number;
    signal?: AbortSignal;
  }
): AsyncGenerator<Uint8Array, void, unknown> {
  const reader = stream.getReader();
  const subtle = getSubtle();
  let buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let streamDone = false;

  const appendBytes = (incoming: Uint8Array) => {
    if (buffer.byteLength === 0) {
      buffer = incoming;
      return;
    }
    const combined = new Uint8Array(buffer.byteLength + incoming.byteLength);
    combined.set(buffer, 0);
    combined.set(incoming, buffer.byteLength);
    buffer = combined;
  };

  const ensureBytes = async (needed: number): Promise<boolean> => {
    while (buffer.byteLength < needed) {
      params.signal?.throwIfAborted();
      if (streamDone) return false;
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (value && value.byteLength > 0) {
        appendBytes(value);
      }
    }
    return buffer.byteLength >= needed;
  };

  const consumeBytes = (count: number): Uint8Array => {
    const slice = buffer.subarray(0, count);
    buffer = buffer.subarray(count);
    return slice;
  };

  try {
    if (!(await ensureBytes(8))) {
      throw new Error("Archivo cifrado corrupto (cabecera incompleta).");
    }

    const prefix = buffer.subarray(0, 4);
    const isV1 = hasMagicPrefix(prefix, MAGIC_BYTES_V1);
    const isV2 = hasMagicPrefix(prefix, MAGIC_BYTES_V2);
    const isV3 = hasMagicPrefix(prefix, MAGIC_BYTES_V3);

    if (!isV1 && !isV2 && !isV3) {
      throw new Error("Formato de cifrado no reconocido.");
    }

    const actualFormat: BlobCipherFormat = isV3 ? "CF03" : isV2 ? "CF02" : "CF01";
    if (params.expectedFormat !== undefined && actualFormat !== params.expectedFormat) {
      throw new Error(
        `Formato de cifrado inesperado: se esperaba ${params.expectedFormat} pero el blob es ${actualFormat}.`
      );
    }

    const headerBytes = isV3
      ? await (async () => {
          if (!(await ensureBytes(16))) {
            throw new Error("Archivo cifrado CF03 corrupto (cabecera incompleta).");
          }
          return consumeBytes(16);
        })()
      : consumeBytes(8);

    const headerView = new DataView(
      headerBytes.buffer,
      headerBytes.byteOffset,
      headerBytes.byteLength
    );
    const chunkCount = headerView.getUint32(4, false);
    if (chunkCount < 1) {
      throw new Error("Archivo cifrado corrupto (sin bloques).");
    }

    let partIndex = 0;
    let totalParts = 1;
    if (isV3) {
      partIndex = headerView.getUint32(8, false);
      totalParts = headerView.getUint32(12, false);
      if (
        params.expectedPartIndex !== undefined &&
        partIndex !== params.expectedPartIndex
      ) {
        throw new Error("Índice de parte CF03 inesperado.");
      }
      if (
        params.expectedTotalParts !== undefined &&
        totalParts !== params.expectedTotalParts
      ) {
        throw new Error("Total de partes CF03 inesperado.");
      }
    }

    for (let i = 0; i < chunkCount; i++) {
      params.signal?.throwIfAborted();
      if (!(await ensureBytes(IV_LENGTH + 4))) {
        throw new Error("Archivo cifrado truncado.");
      }
      const chunkMeta = consumeBytes(IV_LENGTH + 4);
      const iv = chunkMeta.subarray(0, IV_LENGTH);
      const cipherLen = new DataView(
        chunkMeta.buffer,
        chunkMeta.byteOffset + IV_LENGTH,
        4
      ).getUint32(0, false);

      if (!(await ensureBytes(cipherLen))) {
        throw new Error("Archivo cifrado truncado en bloque de datos.");
      }
      const cipher = consumeBytes(cipherLen);

      const isLast = i === chunkCount - 1 ? 1 : 0;
      const aad = isV3
        ? `${params.rootBlobId ?? params.blobId}:${params.partBlobId ?? params.blobId}:${partIndex}:${totalParts}:${i}:${chunkCount}:${isLast}`
        : isV2
          ? `${params.blobId}:${i}:${chunkCount}:${isLast}`
          : `${params.blobId}:${i}`;

      const plainBuffer = await subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toBufferSource(iv),
          additionalData: toBufferSource(encoder.encode(aad)),
        },
        key,
        toBufferSource(cipher)
      );
      yield new Uint8Array(plainBuffer);
    }

    if (!streamDone) {
      const extra = await reader.read();
      if (!extra.done && extra.value && extra.value.byteLength > 0) {
        throw new Error("Archivo cifrado contiene bytes inesperados al final.");
      }
    }
    if (buffer.byteLength > 0) {
      throw new Error("Archivo cifrado contiene bytes inesperados al final.");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createEmptyManifest(): VaultManifest {
  return {
    canary: "CLOUDFACE_E2EE_V1",
    version: 1,
    seq: 1,
    updatedAt: new Date().toISOString(),
    folders: [],
    files: [],
  };
}

function hasMagicPrefix(bytes: Uint8Array, magic: Uint8Array): boolean {
  if (bytes.byteLength < magic.byteLength) return false;
  for (let i = 0; i < magic.byteLength; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

async function readStreamBytes(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      totalLength += value.byteLength;
    }
  }
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function createSliceReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + STREAM_CHUNK_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  const stream = createSliceReadableStream(bytes).pipeThrough(
    new CompressionStream("gzip") as unknown as TransformStream<
      Uint8Array,
      Uint8Array
    >
  );
  return readStreamBytes(stream);
}

async function gzipDecompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "Tu navegador no soporta DecompressionStream (gzip) para abrir bóvedas comprimidas."
    );
  }
  const stream = createSliceReadableStream(bytes).pipeThrough(
    new DecompressionStream("gzip") as unknown as TransformStream<
      Uint8Array,
      Uint8Array
    >
  );
  return readStreamBytes(stream);
}

function validateManifestFast(parsed: unknown): VaultManifest {
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Índice de bóveda inválido.");
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.canary !== "CLOUDFACE_E2EE_V1" ||
    obj.version !== 1 ||
    typeof obj.updatedAt !== "string" ||
    !Array.isArray(obj.folders) ||
    !Array.isArray(obj.files)
  ) {
    throw new Error("Índice de bóveda inválido o corrupto.");
  }

  if (
    obj.folders.length + obj.files.length <=
    FAST_MANIFEST_VALIDATION_THRESHOLD
  ) {
    return VaultManifestSchema.parse(parsed);
  }

  const rawFolders = obj.folders;
  const folders: VaultFolder[] = new Array(rawFolders.length);
  for (let i = 0; i < rawFolders.length; i++) {
    const item = rawFolders[i] as Record<string, unknown> | null;
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      item.name.length < 1 ||
      item.name.length > 255 ||
      (item.parentId !== null && typeof item.parentId !== "string") ||
      typeof item.createdAt !== "string" ||
      typeof item.updatedAt !== "string"
    ) {
      throw new Error("Carpeta inválida en el índice de bóveda.");
    }
    folders[i] = {
      id: item.id,
      name: item.name,
      parentId: item.parentId as string | null,
      color: typeof item.color === "string" ? item.color : "#3B82F6",
      starred: typeof item.starred === "boolean" ? item.starred : false,
      trashed: typeof item.trashed === "boolean" ? item.trashed : false,
      ...(typeof item.desktopSynced === "boolean"
        ? { desktopSynced: item.desktopSynced }
        : {}),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  const rawFiles = obj.files;
  const files: VaultFile[] = new Array(rawFiles.length);
  for (let i = 0; i < rawFiles.length; i++) {
    const item = rawFiles[i] as Record<string, unknown> | null;
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      typeof item.blobId !== "string" ||
      typeof item.name !== "string" ||
      item.name.length < 1 ||
      item.name.length > 255 ||
      typeof item.extension !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.size !== "number" ||
      item.size < 0 ||
      typeof item.encryptedSize !== "number" ||
      item.encryptedSize < 0 ||
      (item.folderId !== null && typeof item.folderId !== "string") ||
      typeof item.createdAt !== "string" ||
      typeof item.updatedAt !== "string"
    ) {
      throw new Error("Archivo inválido en el índice de bóveda.");
    }
    files[i] = {
      id: item.id,
      blobId: item.blobId,
      ...(item.cipherFormat === "CF01" ||
      item.cipherFormat === "CF02" ||
      item.cipherFormat === "CF03"
        ? { cipherFormat: item.cipherFormat }
        : {}),
      ...(typeof item.sha256 === "string" ? { sha256: item.sha256 } : {}),
      ...(typeof item.partSize === "number" ? { partSize: item.partSize } : {}),
      ...(Array.isArray(item.parts) ? { parts: item.parts as VaultFile["parts"] } : {}),
      name: item.name,
      extension: item.extension,
      mimeType: item.mimeType,
      size: item.size,
      encryptedSize: item.encryptedSize,
      folderId: item.folderId as string | null,
      starred: typeof item.starred === "boolean" ? item.starred : false,
      trashed: typeof item.trashed === "boolean" ? item.trashed : false,
      ...(typeof item.desktopSynced === "boolean"
        ? { desktopSynced: item.desktopSynced }
        : {}),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  return {
    canary: "CLOUDFACE_E2EE_V1",
    version: 1,
    ...(typeof obj.seq === "number" && Number.isInteger(obj.seq) && obj.seq >= 0
      ? { seq: obj.seq }
      : {}),
    updatedAt: obj.updatedAt,
    folders,
    files,
  };
}

export function extractManifestSeq(payload: Uint8Array): number | null {
  if (payload.byteLength < 8 || !hasMagicPrefix(payload, MANIFEST_V2_MAGIC)) {
    return null;
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return view.getUint32(4, false);
}

export async function encryptManifest(
  key: CryptoKey,
  manifest: VaultManifest,
  options?: { repoId?: string; vaultId?: string }
): Promise<Uint8Array> {
  const seq = typeof manifest.seq === "number" && manifest.seq >= 0 ? manifest.seq : 1;
  const normalizedManifest: VaultManifest =
    manifest.seq === seq ? manifest : { ...manifest, seq };
  const plainBytes = encoder.encode(JSON.stringify(normalizedManifest));
  let payloadToEncrypt = plainBytes;

  if (plainBytes.byteLength >= MANIFEST_COMPRESSION_THRESHOLD_BYTES) {
    const compressed = await gzipCompress(plainBytes);
    if (
      compressed &&
      MANIFEST_COMP_MAGIC.byteLength + compressed.byteLength <
        plainBytes.byteLength
    ) {
      const enveloped = new Uint8Array(
        MANIFEST_COMP_MAGIC.byteLength + compressed.byteLength
      );
      enveloped.set(MANIFEST_COMP_MAGIC, 0);
      enveloped.set(compressed, MANIFEST_COMP_MAGIC.byteLength);
      payloadToEncrypt = enveloped;
    }
  }

  const bindingId = options?.vaultId ?? options?.repoId;
  if (bindingId) {
    const aad = `CLOUDFACE_MANIFEST_V2:${bindingId}:${seq}`;
    const encrypted = await encryptBytes(key, payloadToEncrypt, aad);
    const out = new Uint8Array(8 + encrypted.byteLength);
    out.set(MANIFEST_V2_MAGIC, 0);
    new DataView(out.buffer).setUint32(4, seq, false);
    out.set(encrypted, 8);
    return out;
  }

  return encryptBytes(key, payloadToEncrypt, MANIFEST_AAD);
}

export async function decryptManifest(
  key: CryptoKey,
  payload: Uint8Array,
  options?: { repoId?: string; vaultId?: string; minSeq?: number }
): Promise<VaultManifest> {
  let plainBytes: Uint8Array;
  let expectedSeq: number | null = null;

  if (payload.byteLength >= 8 && hasMagicPrefix(payload, MANIFEST_V2_MAGIC)) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const seq = view.getUint32(4, false);
    if (options?.minSeq !== undefined && seq < options.minSeq) {
      throw new Error(
        "Posible rollback detectado: la versión del índice de bóveda es anterior a la ya verificada."
      );
    }
    const bindingId = options?.vaultId ?? options?.repoId ?? "";
    const aad = `CLOUDFACE_MANIFEST_V2:${bindingId}:${seq}`;
    plainBytes = await decryptBytes(key, payload.subarray(8), aad);
    expectedSeq = seq;
  } else {
    if (options?.minSeq !== undefined) {
      throw new Error(
        "Posible downgrade detectado: el índice de bóveda usa formato heredado sin número de secuencia (CFM2 requerido)."
      );
    }
    plainBytes = await decryptBytes(key, payload, MANIFEST_AAD);
  }

  const jsonBytes = hasMagicPrefix(plainBytes, MANIFEST_COMP_MAGIC)
    ? await gzipDecompress(plainBytes.subarray(MANIFEST_COMP_MAGIC.byteLength))
    : plainBytes;
  const parsed = JSON.parse(decoder.decode(jsonBytes));
  const manifest = validateManifestFast(parsed);
  if (
    expectedSeq !== null &&
    manifest.seq !== undefined &&
    manifest.seq !== expectedSeq
  ) {
    throw new Error("Inconsistencia de secuencia en el índice de bóveda.");
  }
  return manifest;
}
