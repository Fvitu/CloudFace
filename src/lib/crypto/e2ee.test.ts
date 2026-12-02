import { describe, expect, it } from "vitest";
import {
  createEmptyManifest,
  decryptBytes,
  decryptFileChunked,
  decryptManifest,
  deriveMasterKey,
  encryptBytes,
  encryptFileChunked,
  encryptManifest,
  generateSalt,
} from "./e2ee";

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
});
