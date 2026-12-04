import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveMasterKey, encryptFileChunked } from "@/lib/crypto/e2ee";
import type { VaultFile } from "./types";
import { DecryptedPreviewCache } from "./preview-cache";

describe("DecryptedPreviewCache", () => {
  it("evicts least recently used entries when exceeding maxEntries or maxTotalBytes", () => {
    const cache = new DecryptedPreviewCache({
      maxEntries: 2,
      maxTotalBytes: 1000,
    });

    cache.set({
      blobId: "b1",
      plainBytes: new Uint8Array(300),
      objectUrl: "",
      mimeType: "image/png",
      size: 300,
      cachedAt: 1,
    });
    cache.set({
      blobId: "b2",
      plainBytes: new Uint8Array(300),
      objectUrl: "",
      mimeType: "image/png",
      size: 300,
      cachedAt: 2,
    });

    // Touch b1 so b2 becomes least recently used
    expect(cache.get("b1")?.blobId).toBe("b1");

    cache.set({
      blobId: "b3",
      plainBytes: new Uint8Array(300),
      objectUrl: "",
      mimeType: "image/png",
      size: 300,
      cachedAt: 3,
    });

    expect(cache.has("b1")).toBe(true);
    expect(cache.has("b2")).toBe(false);
    expect(cache.has("b3")).toBe(true);
    expect(cache.bytesUsed).toBe(600);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.bytesUsed).toBe(0);
  });

  it("invalidates individual entries cleanly", () => {
    const cache = new DecryptedPreviewCache();
    cache.set({
      blobId: "b1",
      plainBytes: new Uint8Array(100),
      objectUrl: "",
      mimeType: "text/plain",
      size: 100,
      textSnippet: "hola",
      cachedAt: 1,
    });

    expect(cache.has("b1")).toBe(true);
    cache.invalidate("b1");
    expect(cache.has("b1")).toBe(false);
    expect(cache.bytesUsed).toBe(0);
  });

  describe("in-flight abort isolation", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("keeps shared in-flight fetch alive when one of multiple callers aborts", async () => {
      const salt = new Uint8Array(16).fill(7);
      const key = await deriveMasterKey("test-password-123", salt, 100_000);
      const blobId = "11111111-1111-4111-8111-111111111111";
      const plain = new TextEncoder().encode("contenido de prueba");
      const encrypted = await encryptFileChunked(key, plain, blobId);

      const file: VaultFile = {
        id: "f1",
        blobId,
        cipherFormat: "CF02",
        name: "nota.txt",
        extension: ".txt",
        mimeType: "text/plain",
        size: plain.byteLength,
        encryptedSize: encrypted.byteLength,
        folderId: null,
        starred: false,
        trashed: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      let resolveFetch!: (res: Response) => void;
      let fetchSignal: AbortSignal | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: unknown, init?: RequestInit) => {
          fetchSignal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          });
        })
      );

      const cache = new DecryptedPreviewCache();
      const caller1Controller = new AbortController();
      const caller2Controller = new AbortController();

      const p1 = cache.getOrLoad(file, key, { signal: caller1Controller.signal });
      const p2 = cache.getOrLoad(file, key, { signal: caller2Controller.signal });

      // First caller aborts (e.g. thumbnail unmounted); modal caller2 is still active
      caller1Controller.abort();
      await expect(p1).rejects.toThrow("Descarga cancelada");
      expect(fetchSignal?.aborted).toBe(false);

      resolveFetch(new Response(new Uint8Array(encrypted), { status: 200 }));
      const entry = await p2;
      expect(entry.plainBytes).toEqual(plain);
      expect(cache.has(blobId)).toBe(true);
    });

    it("aborts underlying fetch when the only caller aborts", async () => {
      const salt = new Uint8Array(16).fill(8);
      const key = await deriveMasterKey("test-password-123", salt, 100_000);
      const blobId = "22222222-2222-4222-8222-222222222222";

      const file: VaultFile = {
        id: "f2",
        blobId,
        cipherFormat: "CF02",
        name: "otro.txt",
        extension: ".txt",
        mimeType: "text/plain",
        size: 10,
        encryptedSize: 40,
        folderId: null,
        starred: false,
        trashed: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      let fetchSignal: AbortSignal | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: unknown, init?: RequestInit) => {
          fetchSignal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
            });
          });
        })
      );

      const cache = new DecryptedPreviewCache();
      const controller = new AbortController();
      const p = cache.getOrLoad(file, key, { signal: controller.signal });

      controller.abort();
      await expect(p).rejects.toThrow("Descarga cancelada");
      expect(fetchSignal?.aborted).toBe(true);
    });
  });
});
