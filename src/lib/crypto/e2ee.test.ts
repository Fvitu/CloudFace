import { describe, expect, it } from "vitest";
import {
  createEmptyManifest,
  decryptBytes,
  decryptEncryptedStream,
  decryptFileChunked,
  decryptManifest,
  deriveMasterKey,
  encryptBytes,
  encryptFileChunked,
  encryptFileToBlob,
  encryptManifest,
  encryptPartCF03,
  generateSalt,
} from "./e2ee";
import { NewVaultMetaSchema, VaultMetaSchema } from "@/lib/vault/types";

describe("CloudFace E2EE Web Crypto Engine", () => {
  it("encrypts and decrypts bytes with AAD and rejects tampering", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("super-secret-passphrase", salt, 100_000);
    const plaintext = new TextEncoder().encode("CloudFace Zero-Knowledge Test");

    const encrypted = await encryptBytes(key, plaintext, "test-aad");
    expect(encrypted.byteLength).toBeGreaterThan(plaintext.byteLength);

    const decrypted = await decryptBytes(key, encrypted, "test-aad");
    expect(new TextDecoder().decode(decrypted)).toBe(
      "CloudFace Zero-Knowledge Test"
    );

    // Wrong AAD must fail
    await expect(
      decryptBytes(key, encrypted, "wrong-aad")
    ).rejects.toThrow();

    // Tampered ciphertext must fail
    const tampered = new Uint8Array(encrypted);
    tampered[tampered.byteLength - 1] ^= 0xff;
    await expect(decryptBytes(key, tampered, "test-aad")).rejects.toThrow();
  });

  it("rejects wrong master password when decrypting manifest", async () => {
    const salt = generateSalt(16);
    const rightKey = await deriveMasterKey("correct-horse-battery", salt, 100_000);
    const wrongKey = await deriveMasterKey("wrong-password", salt, 100_000);

    const manifest = createEmptyManifest();
    manifest.folders.push({
      id: crypto.randomUUID(),
      name: "Documentos Privados",
      parentId: null,
      color: "#3B82F6",
      starred: true,
      trashed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const encrypted = await encryptManifest(rightKey, manifest);
    const decrypted = await decryptManifest(rightKey, encrypted);
    expect(decrypted.folders).toHaveLength(1);
    expect(decrypted.folders[0].name).toBe("Documentos Privados");

    await expect(decryptManifest(wrongKey, encrypted)).rejects.toThrow();
  });

  it("encrypts and decrypts 0-byte and multi-megabyte chunked files", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("chunk-test-password", salt, 100_000);
    const blobId = crypto.randomUUID();

    // 0-byte file
    const empty = new Uint8Array(0);
    const encEmpty = await encryptFileChunked(key, empty, blobId);
    const decEmpty = await decryptFileChunked(key, encEmpty, blobId);
    expect(decEmpty.byteLength).toBe(0);

    // 9 MiB file (spans 2 chunks since CHUNK_SIZE_BYTES = 8 MiB)
    const large = new Uint8Array(9 * 1024 * 1024);
    for (let i = 0; i < large.length; i += 4096) {
      large[i] = i & 0xff;
    }

    const encLarge = await encryptFileChunked(key, large, blobId);
    const decLarge = await decryptFileChunked(key, encLarge, blobId);
    expect(decLarge.byteLength).toBe(large.byteLength);
    expect(decLarge[0]).toBe(large[0]);
    expect(decLarge[8 * 1024 * 1024]).toBe(large[8 * 1024 * 1024]);

    // Wrong blobId must fail AAD verification
    await expect(
      decryptFileChunked(key, encLarge, crypto.randomUUID())
    ).rejects.toThrow();
  });

  it("encrypts a Blob into a CF02 Blob without contiguous full-file allocation", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("blob-test-password", salt, 100_000);
    const blobId = crypto.randomUUID();

    // 0-byte Blob
    const emptyBlob = new Blob([]);
    const encEmptyBlob = await encryptFileToBlob(key, emptyBlob, blobId);
    const decEmpty = await decryptFileChunked(
      key,
      new Uint8Array(await encEmptyBlob.arrayBuffer()),
      blobId,
      undefined,
      "CF02"
    );
    expect(decEmpty.byteLength).toBe(0);

    // 9 MiB Blob (2 chunks)
    const largeBytes = new Uint8Array(9 * 1024 * 1024);
    for (let i = 0; i < largeBytes.length; i += 4096) {
      largeBytes[i] = (i * 7) & 0xff;
    }
    const progressValues: number[] = [];
    const encLargeBlob = await encryptFileToBlob(
      key,
      new Blob([largeBytes]),
      blobId,
      (pct) => progressValues.push(pct)
    );
    expect(progressValues).toEqual([50, 100]);

    const decLarge = await decryptFileChunked(
      key,
      new Uint8Array(await encLargeBlob.arrayBuffer()),
      blobId,
      undefined,
      "CF02"
    );
    expect(decLarge.byteLength).toBe(largeBytes.byteLength);
    expect(decLarge[0]).toBe(largeBytes[0]);
    expect(decLarge[8 * 1024 * 1024]).toBe(largeBytes[8 * 1024 * 1024]);

    // AbortSignal cancels encryption
    const controller = new AbortController();
    controller.abort(new DOMException("Cancelled", "AbortError"));
    await expect(
      encryptFileToBlob(key, new Blob([largeBytes]), blobId, undefined, controller.signal)
    ).rejects.toThrow();
  });

  it("compresses large manifests transparently and stays backward compatible with raw JSON", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("manifest-compression-test", salt, 100_000);
    const now = new Date().toISOString();

    // Build a manifest with >2,000 entries to exercise both CFZ1 compression and fast validation
    const manifest = createEmptyManifest();
    const sharedBlobId = crypto.randomUUID();
    for (let i = 0; i < 2_200; i++) {
      manifest.files.push({
        id: crypto.randomUUID(),
        blobId: sharedBlobId,
        name: `documento-repetitivo-${i}.pdf`,
        extension: "pdf",
        mimeType: "application/pdf",
        size: 1024 * 64,
        encryptedSize: 1024 * 65,
        folderId: null,
        starred: false,
        trashed: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    const rawJsonSize = new TextEncoder().encode(JSON.stringify(manifest)).byteLength;
    const encrypted = await encryptManifest(key, manifest);
    // Compressed encrypted payload should be dramatically smaller than raw JSON
    expect(encrypted.byteLength).toBeLessThan(rawJsonSize / 3);

    const decrypted = await decryptManifest(key, encrypted);
    expect(decrypted.files).toHaveLength(2_200);
    expect(decrypted.files[2_199].name).toBe("documento-repetitivo-2199.pdf");

    // Simulate legacy uncompressed manifest encrypted directly with AES-GCM + MANIFEST_AAD
    const legacyManifest = createEmptyManifest();
    legacyManifest.folders.push({
      id: crypto.randomUUID(),
      name: "Legado",
      parentId: null,
      color: "#3B82F6",
      starred: false,
      trashed: false,
      createdAt: now,
      updatedAt: now,
    });
    const legacyEncrypted = await encryptBytes(
      key,
      new TextEncoder().encode(JSON.stringify(legacyManifest)),
      "CLOUDFACE_MANIFEST_V1"
    );
    const legacyDecrypted = await decryptManifest(key, legacyEncrypted);
    expect(legacyDecrypted.folders).toHaveLength(1);
    expect(legacyDecrypted.folders[0].name).toBe("Legado");
  });

  it("rejects weak KDF iterations or short salts", async () => {
    await expect(
      deriveMasterKey("Secret123!", generateSalt(16), 1_000)
    ).rejects.toThrow();
    await expect(
      deriveMasterKey("Secret123!", generateSalt(8), 600_000)
    ).rejects.toThrow();
  });

  it("enforces CF02 chunkCount/truncation binding and CFM2 repoId/minSeq rollback protection", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("VaultPass#2026", salt, 100_000);
    const blobId = crypto.randomUUID();
    const bigPayload = new Uint8Array(8 * 1024 * 1024 + 512);
    bigPayload.fill(0x5a);

    const encrypted = await encryptFileChunked(key, bigPayload, blobId);
    // Magic must be CF02
    expect(String.fromCharCode(...encrypted.subarray(0, 4))).toBe("CF02");

    // Truncation attack: drop second chunk and forge chunkCount = 1 in header
    const view = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength);
    const firstChunkCipherLen = view.getUint32(8 + 12, false);
    const truncated = encrypted.slice(0, 8 + 12 + 4 + firstChunkCipherLen);
    new DataView(truncated.buffer).setUint32(4, 1, false);
    await expect(decryptFileChunked(key, truncated, blobId)).rejects.toThrow();

    // Manifest CFM2 repoId binding & minSeq rollback check
    const manifest = createEmptyManifest();
    manifest.seq = 5;
    const encManifest = await encryptManifest(key, manifest, {
      repoId: "user/vault-a",
    });
    const decManifest = await decryptManifest(key, encManifest, {
      repoId: "user/vault-a",
      minSeq: 5,
    });
    expect(decManifest.seq).toBe(5);

    await expect(
      decryptManifest(key, encManifest, { repoId: "user/vault-b" })
    ).rejects.toThrow();
    await expect(
      decryptManifest(key, encManifest, { repoId: "user/vault-a", minSeq: 6 })
    ).rejects.toThrow();

    // Downgrade attack: reject legacy v1 manifest when minSeq is already known
    const v1Encrypted = await encryptBytes(
      key,
      new TextEncoder().encode(JSON.stringify(manifest)),
      "CLOUDFACE_MANIFEST_V1"
    );
    await expect(
      decryptManifest(key, v1Encrypted, { repoId: "user/vault-a", minSeq: 1 })
    ).rejects.toThrow(/downgrade/i);
  });

  it("enforces recorded cipherFormat (CF01/CF02) and 600k minimum iterations for new vaults", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("VaultPass#2026", salt, 100_000);
    const blobId = crypto.randomUUID();
    const payload = new TextEncoder().encode("contenido de prueba");

    const encV2 = await encryptFileChunked(key, payload, blobId);
    // Expected CF02 succeeds, expected CF01 rejects CF02 blob
    const decV2 = await decryptFileChunked(key, encV2, blobId, undefined, "CF02");
    expect(new TextDecoder().decode(decV2)).toBe("contenido de prueba");
    await expect(
      decryptFileChunked(key, encV2, blobId, undefined, "CF01")
    ).rejects.toThrow(/Unexpected encryption format|Formato de cifrado inesperado/);

    // Craft a legacy CF01 blob (header CF01 + chunkCount=1 + iv + len + cipher with AAD `${blobId}:0`)
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const subtle = crypto.subtle;
    const cipherBuf = await subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(`${blobId}:0`),
      },
      key,
      payload
    );
    const cipherBytes = new Uint8Array(cipherBuf);
    const cf01 = new Uint8Array(8 + 12 + 4 + cipherBytes.byteLength);
    cf01.set(new TextEncoder().encode("CF01"), 0);
    const cf01View = new DataView(cf01.buffer);
    cf01View.setUint32(4, 1, false);
    cf01.set(iv, 8);
    cf01View.setUint32(20, cipherBytes.byteLength, false);
    cf01.set(cipherBytes, 24);

    // Legacy entry without cipherFormat accepts CF01, but entry expecting CF02 rejects CF01
    const decLegacy = await decryptFileChunked(key, cf01, blobId);
    expect(new TextDecoder().decode(decLegacy)).toBe("contenido de prueba");
    await expect(
      decryptFileChunked(key, cf01, blobId, undefined, "CF02")
    ).rejects.toThrow(/Unexpected encryption format|Formato de cifrado inesperado/);

    // New vaults require >= 600,000 iterations, while existing vaults accept >= 100,000
    const baseMeta = {
      version: 1 as const,
      kdf: "PBKDF2-SHA256" as const,
      salt: "A".repeat(24),
      createdAt: new Date().toISOString(),
    };
    expect(() =>
      VaultMetaSchema.parse({ ...baseMeta, iterations: 100_000 })
    ).not.toThrow();
    expect(() =>
      NewVaultMetaSchema.parse({ ...baseMeta, iterations: 100_000 })
    ).toThrow();
    expect(() =>
      NewVaultMetaSchema.parse({ ...baseMeta, iterations: 600_000 })
    ).not.toThrow();
  });

  it("preserves desktopSynced and cipherFormat in large manifests (>2000 items)", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("LargeVault#2026", salt, 100_000);
    const manifest = createEmptyManifest();
    const now = new Date().toISOString();

    manifest.folders.push({
      id: crypto.randomUUID(),
      name: "SyncedRoot",
      parentId: null,
      color: "#3B82F6",
      starred: false,
      trashed: false,
      desktopSynced: true,
      createdAt: now,
      updatedAt: now,
    });

    for (let i = 0; i < 2005; i++) {
      manifest.files.push({
        id: crypto.randomUUID(),
        blobId: crypto.randomUUID(),
        cipherFormat: "CF02",
        name: `item-${i}.txt`,
        extension: ".txt",
        mimeType: "text/plain",
        size: 10,
        encryptedSize: 42,
        folderId: manifest.folders[0].id,
        starred: false,
        trashed: false,
        desktopSynced: i === 0 ? true : undefined,
        createdAt: now,
        updatedAt: now,
      });
    }

    const enc = await encryptManifest(key, manifest, { repoId: "user/large" });
    const dec = await decryptManifest(key, enc, { repoId: "user/large" });

    expect(dec.folders[0].desktopSynced).toBe(true);
    expect(dec.files[0].cipherFormat).toBe("CF02");
    expect(dec.files[0].desktopSynced).toBe(true);
  });

  it("encrypts CF03 multipart parts and decrypts via streaming with strict AAD checks", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("cf03-stream-password", salt, 100_000);
    const rootBlobId = crypto.randomUUID();
    const partBlobId = crypto.randomUUID();
    const plain = new Uint8Array(64 * 1024 + 17);
    for (let i = 0; i < plain.length; i++) {
      plain[i] = (i * 13) & 0xff;
    }

    const encrypted = await encryptPartCF03(key, plain, {
      rootBlobId,
      partBlobId,
      partIndex: 0,
      totalParts: 2,
    });
    expect(encrypted.plainSize).toBe(plain.byteLength);
    expect(encrypted.sha256).toMatch(/^[0-9a-f]{64}$/);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let off = 0; off < encrypted.encryptedBytes.byteLength; off += 137) {
          controller.enqueue(
            encrypted.encryptedBytes.subarray(
              off,
              Math.min(off + 137, encrypted.encryptedBytes.byteLength)
            )
          );
        }
        controller.close();
      },
    });

    const outChunks: Uint8Array[] = [];
    for await (const chunk of decryptEncryptedStream(key, stream, {
      blobId: partBlobId,
      expectedFormat: "CF03",
      rootBlobId,
      partBlobId,
      expectedPartIndex: 0,
      expectedTotalParts: 2,
    })) {
      outChunks.push(chunk);
    }
    const reassembled = new Uint8Array(
      outChunks.reduce((sum, c) => sum + c.byteLength, 0)
    );
    let offset = 0;
    for (const c of outChunks) {
      reassembled.set(c, offset);
      offset += c.byteLength;
    }
    expect(reassembled).toEqual(plain);

    const badStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encrypted.encryptedBytes);
        controller.close();
      },
    });
    await expect(
      (async () => {
        for await (const _ of decryptEncryptedStream(key, badStream, {
          blobId: partBlobId,
          expectedFormat: "CF03",
          rootBlobId,
          partBlobId,
          expectedPartIndex: 1,
          expectedTotalParts: 2,
        })) {
          // consume
        }
      })()
    ).rejects.toThrow();
  });

  it("binds CFM2 manifest AAD to immutable vaultId across repo renames", async () => {
    const salt = generateSalt(16);
    const key = await deriveMasterKey("VaultRenamePass#2026", salt, 100_000);
    const vaultId = crypto.randomUUID();
    const manifest = createEmptyManifest();
    manifest.seq = 3;

    const encrypted = await encryptManifest(key, manifest, {
      vaultId,
      repoId: "alice/old-vault-name",
    });

    const decryptedAfterRename = await decryptManifest(key, encrypted, {
      vaultId,
      repoId: "alice/new-vault-name",
      minSeq: 3,
    });
    expect(decryptedAfterRename.seq).toBe(3);

    await expect(
      decryptManifest(key, encrypted, {
        vaultId: crypto.randomUUID(),
        repoId: "alice/new-vault-name",
      })
    ).rejects.toThrow();
  });
});
