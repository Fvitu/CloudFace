import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  isSafeZipEntryName,
  safeLoadZip,
  safeReadZipEntryBytes,
} from "./safe-zip";

describe("safe-zip", () => {
  it("detects path traversal and absolute paths", () => {
    expect(isSafeZipEntryName("docs/readme.txt")).toBe(true);
    expect(isSafeZipEntryName("../etc/passwd")).toBe(false);
    expect(isSafeZipEntryName("a/../../b")).toBe(false);
    expect(isSafeZipEntryName("/etc/passwd")).toBe(false);
    expect(isSafeZipEntryName("C:\\Windows\\system32")).toBe(false);
  });

  it("rejects archives exceeding entry count limit", async () => {
    const zip = new JSZip();
    for (let i = 0; i < 6; i++) {
      zip.file(`file-${i}.txt`, "hello");
    }
    const bytes = await zip.generateAsync({ type: "uint8array" });

    await expect(safeLoadZip(bytes, { maxEntries: 5 })).rejects.toThrow(
      /límite de 5 entradas/i
    );
    const ok = await safeLoadZip(bytes, { maxEntries: 10 });
    expect(Object.keys(ok.files)).toHaveLength(6);
  });

  it("enforces actual decompressed byte limit on entry read", async () => {
    const zip = new JSZip();
    zip.file("big.txt", "a".repeat(2048));
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const loaded = await safeLoadZip(bytes);
    const entry = loaded.file("big.txt");
    expect(entry).not.toBeNull();

    await expect(safeReadZipEntryBytes(entry!, 1024)).rejects.toThrow(/excede el máximo/i);
    const content = await safeReadZipEntryBytes(entry!, 4096);
    expect(content.byteLength).toBe(2048);
  });
});
