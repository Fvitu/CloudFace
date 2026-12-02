import { describe, expect, it } from "vitest";
import {
  cloneItemsIntoFolder,
  getFolderTreeOptions,
  getUniqueCopyName,
  hasDuplicateFileName,
  hasDuplicateFolderName,
  validateMoveOperation,
} from "./operations";
import { buildVaultUrl, parseVaultUrl } from "./url-state";
import { VaultFile, VaultFolder, VaultManifest } from "./types";

function makeFolder(overrides: Partial<VaultFolder> & { id: string; name: string }): VaultFolder {
  return {
    parentId: null,
    color: "#3B82F6",
    starred: false,
    trashed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeFile(overrides: Partial<VaultFile> & { id: string; name: string }): VaultFile {
  return {
    blobId: overrides.id,
    extension: ".txt",
    mimeType: "text/plain",
    size: 128,
    encryptedSize: 156,
    folderId: null,
    starred: false,
    trashed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("vault operations", () => {
  it("prevents duplicate folder names in the same directory (case-insensitive & trimmed)", () => {
    const folders = [
      makeFolder({ id: "f1", name: "Documentos", parentId: null }),
      makeFolder({ id: "f2", name: "Fotos", parentId: "f1" }),
      makeFolder({ id: "f3", name: "Papelera", parentId: null, trashed: true }),
    ];

    expect(hasDuplicateFolderName(folders, "  documentos ", null)).toBe(true);
    expect(hasDuplicateFolderName(folders, "Documentos", "f1")).toBe(false);
    expect(hasDuplicateFolderName(folders, "Fotos", "f1")).toBe(true);
    expect(hasDuplicateFolderName(folders, "Fotos", "f1", "f2")).toBe(false);
    // Trashed folders do not block reusing the name
    expect(hasDuplicateFolderName(folders, "Papelera", null)).toBe(false);
  });

  it("prevents duplicate file names in the same directory", () => {
    const files = [
      makeFile({ id: "a1", name: "Notas.md", folderId: null }),
      makeFile({ id: "a2", name: "Borrador.md", folderId: "f1" }),
    ];

    expect(hasDuplicateFileName(files, "notas.md", null)).toBe(true);
    expect(hasDuplicateFileName(files, "notas.md", "f1")).toBe(false);
    expect(hasDuplicateFileName(files, "notas.md", null, "a1")).toBe(false);
  });

  it("blocks moving folders into themselves, descendants, or destinations with same folder name", () => {
    const folders = [
      makeFolder({ id: "f1", name: "Proyectos", parentId: null }),
      makeFolder({ id: "f2", name: "Web", parentId: "f1" }),
      makeFolder({ id: "f3", name: "Web", parentId: null }),
    ];
    const manifest: VaultManifest = {
      canary: "CLOUDFACE_E2EE_V1",
      version: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      folders,
      files: [],
    };

    expect(
      validateMoveOperation(manifest, [{ kind: "folder", id: "f1" }], "f2").valid
    ).toBe(false);

    expect(
      validateMoveOperation(manifest, [{ kind: "folder", id: "f2" }], null).valid
    ).toBe(false);

    expect(
      validateMoveOperation(manifest, [{ kind: "folder", id: "f2" }], "f3").valid
    ).toBe(true);
  });

  it("builds depth-first folder tree options", () => {
    const folders = [
      makeFolder({ id: "f1", name: "B", parentId: null }),
      makeFolder({ id: "f2", name: "A", parentId: null }),
      makeFolder({ id: "f3", name: "SubA", parentId: "f2" }),
    ];

    const tree = getFolderTreeOptions(folders);
    expect(tree.map((t) => [t.folder.name, t.depth])).toEqual([
      ["A", 0],
      ["SubA", 1],
      ["B", 0],
    ]);
  });

  it("generates unique copy names preserving extensions", () => {
    const existing = new Set(["informe.pdf", "informe (copia).pdf"]);
    expect(getUniqueCopyName(existing, "informe.pdf", false)).toBe(
      "informe (copia 2).pdf"
    );
    expect(getUniqueCopyName(new Set(), "informe.pdf", false)).toBe(
      "informe.pdf"
    );
    expect(getUniqueCopyName(new Set(["proyectos"]), "Proyectos", true)).toBe(
      "Proyectos (copia)"
    );
  });

  it("clones folders recursively and files into target directory without infinite recursion", () => {
    const f1 = makeFolder({ id: "f1", name: "Docs", parentId: null });
    const f2 = makeFolder({ id: "f2", name: "Sub", parentId: "f1" });
    const a1 = makeFile({ id: "a1", name: "readme.md", folderId: "f1" });

    const manifest: VaultManifest = {
      canary: "CLOUDFACE_E2EE_V1",
      version: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      folders: [f1, f2],
      files: [a1],
    };

    let seq = 0;
    const { manifest: next, createdKeys } = cloneItemsIntoFolder(
      manifest,
      [{ kind: "folder", id: "f1" }],
      null,
      () => `copy-${++seq}`
    );

    expect(createdKeys).toEqual(["folder:copy-1"]);
    expect(next.folders).toHaveLength(4);
    expect(next.files).toHaveLength(2);
    const copiedRoot = next.folders.find((f) => f.id === "copy-1");
    expect(copiedRoot?.name).toBe("Docs (copia)");
    const copiedFile = next.files.find((f) => f.id === "copy-2");
    expect(copiedFile?.folderId).toBe("copy-1");
    expect(copiedFile?.blobId).toBe("a1");
    const copiedSub = next.folders.find((f) => f.id === "copy-3");
    expect(copiedSub?.parentId).toBe("copy-1");
  });

  it("builds and parses vault URLs for sections and folders", () => {
    const validUuid = "123e4567-e89b-42d3-a456-426614174000";
    const folders = [
      makeFolder({ id: validUuid, name: "Trabajo", parentId: null }),
    ];

    expect(buildVaultUrl("drive", null)).toBe("/");
    expect(buildVaultUrl("drive", validUuid)).toBe(`/drive/${validUuid}`);
    expect(buildVaultUrl("recent", null)).toBe("/recent");
    expect(buildVaultUrl("starred", null)).toBe("/starred");
    expect(buildVaultUrl("trash", null)).toBe("/trash");

    expect(parseVaultUrl("/", folders)).toEqual({
      section: "drive",
      folderId: null,
    });
    expect(parseVaultUrl("/trash", folders)).toEqual({
      section: "trash",
      folderId: null,
    });
    expect(parseVaultUrl(`/drive/${validUuid}`, folders)).toEqual({
      section: "drive",
      folderId: validUuid,
    });
    // Non-existent folder falls back to drive root
    expect(
      parseVaultUrl("/drive/223e4567-e89b-42d3-a456-426614174000", folders)
    ).toEqual({
      section: "drive",
      folderId: null,
    });
  });
});
