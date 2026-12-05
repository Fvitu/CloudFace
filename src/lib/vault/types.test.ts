import { describe, expect, it } from "vitest";
import { VaultManifestSchema } from "./types";

describe("VaultManifestSchema", () => {
  it("normalizes omitted parentId and folderId to null for desktop-synced manifests", () => {
    const folderId = "11111111-1111-4111-8111-111111111111";
    const fileId = "22222222-2222-4222-8222-222222222222";
    const blobId = "33333333-3333-4333-8333-333333333333";

    const parsed = VaultManifestSchema.parse({
      canary: "CLOUDFACE_E2EE_V1",
      version: 1,
      updatedAt: "2026-12-04T22:00:00.000Z",
      folders: [
        {
          id: folderId,
          name: "RootFolder",
          createdAt: "2026-12-04T22:00:00.000Z",
          updatedAt: "2026-12-04T22:00:00.000Z",
        },
      ],
      files: [
        {
          id: fileId,
          blobId,
          name: "note.txt",
          extension: "txt",
          mimeType: "text/plain",
          size: 12,
          encryptedSize: 40,
          createdAt: "2026-12-04T22:00:00.000Z",
          updatedAt: "2026-12-04T22:00:00.000Z",
        },
      ],
    });

    expect(parsed.folders[0].parentId).toBeNull();
    expect(parsed.files[0].folderId).toBeNull();
  });
});
