import { describe, expect, it } from "vitest";
import {
  buildFolderUploadPlan,
  extractFolderUploadFromFileList,
  scanDroppedEntries,
  selectFoldersToPersist,
} from "./folder-upload";
import { VaultFile, VaultFolder } from "./types";

function makeFile(name: string, webkitRelativePath = ""): File {
  const file = new File(["hello"], name, { type: "text/plain" });
  if (webkitRelativePath) {
    Object.defineProperty(file, "webkitRelativePath", {
      value: webkitRelativePath,
      configurable: true,
    });
  }
  return file;
}

function makeFolder(
  overrides: Partial<VaultFolder> & { id: string; name: string }
): VaultFolder {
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

function makeVaultFile(
  overrides: Partial<VaultFile> & { id: string; name: string }
): VaultFile {
  return {
    blobId: overrides.id,
    extension: ".txt",
    mimeType: "text/plain",
    size: 5,
    encryptedSize: 32,
    folderId: null,
    starred: false,
    trashed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("folder-upload", () => {
  it("extracts files and parent directories from FileList with webkitRelativePath", () => {
    const files = [
      makeFile("readme.md", "Project/readme.md"),
      makeFile("index.ts", "Project/src/index.ts"),
      makeFile("Button.tsx", "Project/src/components/Button.tsx"),
    ];

    const scan = extractFolderUploadFromFileList(files);
    expect(scan.directories).toEqual([
      "Project",
      "Project/src",
      "Project/src/components",
    ]);
    expect(scan.files.map((f) => f.relativePath)).toEqual([
      "Project/readme.md",
      "Project/src/index.ts",
      "Project/src/components/Button.tsx",
    ]);
  });

  it("scans dropped FileSystemEntry trees including multi-batch readEntries and empty directories", async () => {
    const fileEntry = (name: string): FileSystemFileEntry =>
      ({
        isFile: true,
        isDirectory: false,
        name,
        file: (cb: (f: File) => void) => cb(makeFile(name)),
      }) as unknown as FileSystemFileEntry;

    const dirEntry = (
      name: string,
      batches: FileSystemEntry[][]
    ): FileSystemDirectoryEntry => {
      let idx = 0;
      return {
        isFile: false,
        isDirectory: true,
        name,
        createReader: () => ({
          readEntries: (cb: (entries: FileSystemEntry[]) => void) => {
            cb(batches[idx++] ?? []);
          },
        }),
      } as unknown as FileSystemDirectoryEntry;
    };

    const rootTree = dirEntry("Archive", [
      [fileEntry("top.txt"), dirEntry("empty-sub", [[]])],
      [dirEntry("nested", [[fileEntry("deep.txt")]])],
      [],
    ]);

    const scan = await scanDroppedEntries([rootTree, fileEntry("loose.txt")]);
    expect(scan.directories).toEqual([
      "Archive",
      "Archive/empty-sub",
      "Archive/nested",
    ]);
    expect(scan.files.map((f) => f.relativePath)).toEqual([
      "Archive/top.txt",
      "Archive/nested/deep.txt",
      "loose.txt",
    ]);
  });

  it("builds nested folders, disambiguates duplicate root folder and file names", () => {
    let seq = 0;
    const createId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

    const existingFolders = [makeFolder({ id: "f-existing", name: "Docs", parentId: null })];
    const existingFiles = [makeVaultFile({ id: "a-existing", name: "loose.txt", folderId: null })];

    const plan = buildFolderUploadPlan({
      scan: {
        directories: ["Docs", "Docs/Sub", "Docs/Empty"],
        files: [
          { file: makeFile("note.txt"), relativePath: "Docs/note.txt" },
          { file: makeFile("note.txt"), relativePath: "Docs/note.txt" },
          { file: makeFile("deep.txt"), relativePath: "Docs/Sub/deep.txt" },
          { file: makeFile("loose.txt"), relativePath: "loose.txt" },
        ],
      },
      existingFolders,
      existingFiles,
      targetFolderId: null,
      defaultFolderColor: "#3B82F6",
      now: "2026-12-09T00:00:00.000Z",
      createId,
    });

    expect(plan.newFolders.map((f) => ({ id: f.id, name: f.name, parentId: f.parentId }))).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", name: "Docs (1)", parentId: null },
      {
        id: "00000000-0000-4000-8000-000000000002",
        name: "Sub",
        parentId: "00000000-0000-4000-8000-000000000001",
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        name: "Empty",
        parentId: "00000000-0000-4000-8000-000000000001",
      },
    ]);

    expect(
      plan.queuedFiles.map((q) => ({
        uniqueName: q.uniqueName,
        displayPath: q.displayPath,
        folderId: q.folderId,
      }))
    ).toEqual([
      {
        uniqueName: "note.txt",
        displayPath: "Docs (1)/note.txt",
        folderId: "00000000-0000-4000-8000-000000000001",
      },
      {
        uniqueName: "note (1).txt",
        displayPath: "Docs (1)/note (1).txt",
        folderId: "00000000-0000-4000-8000-000000000001",
      },
      {
        uniqueName: "deep.txt",
        displayPath: "Docs (1)/Sub/deep.txt",
        folderId: "00000000-0000-4000-8000-000000000002",
      },
      {
        uniqueName: "loose (1).txt",
        displayPath: "loose (1).txt",
        folderId: null,
      },
    ]);

    // Empty folder ID is tracked
    expect(plan.emptyDirIds.has("00000000-0000-4000-8000-000000000003")).toBe(true);
    expect(plan.emptyDirIds.has("00000000-0000-4000-8000-000000000002")).toBe(false);

    // If Sub's file failed to upload, Sub is pruned while Docs (1) and Empty are kept
    const persisted = selectFoldersToPersist(plan, [
      makeVaultFile({
        id: "u1",
        name: "note.txt",
        folderId: "00000000-0000-4000-8000-000000000001",
      }),
    ]);
    expect(persisted.map((f) => f.name)).toEqual(["Docs (1)", "Empty"]);
  });
});
