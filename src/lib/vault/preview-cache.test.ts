import { describe, expect, it } from "vitest";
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
});
