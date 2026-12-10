import {
  hasDuplicateFileName,
  hasDuplicateFolderName,
  normalizeItemName,
} from "./operations";
import { VaultFile, VaultFolder } from "./types";

export interface UploadEntryInput {
  file: File;
  relativePath: string;
}

export interface DroppedUploadScan {
  files: UploadEntryInput[];
  directories: string[];
}

export interface PlannedFileUpload {
  file: File;
  uniqueName: string;
  displayPath: string;
  folderId: string | null;
  taskId: string;
}

export interface FolderUploadPlan {
  newFolders: VaultFolder[];
  queuedFiles: PlannedFileUpload[];
  emptyDirIds: Set<string>;
}

function sanitizePathSegments(rawPath: string): string[] {
  return rawPath
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
}

/**
 * Extracts normalized relative file paths and parent directories from a FileList
 * (typically from `<input type="file" webkitdirectory />` or standard `<input type="file" multiple />`).
 */
export function extractFolderUploadFromFileList(
  fileList: FileList | File[]
): DroppedUploadScan {
  const files: UploadEntryInput[] = [];
  const dirSet = new Set<string>();

  for (const file of Array.from(fileList)) {
    const rawPath = file.webkitRelativePath || file.name;
    const segments = sanitizePathSegments(rawPath);
    if (segments.length === 0) continue;

    if (segments.length > 1) {
      for (let i = 1; i < segments.length; i++) {
        dirSet.add(segments.slice(0, i).join("/"));
      }
    }

    files.push({
      file,
      relativePath: segments.join("/"),
    });
  }

  return {
    files,
    directories: Array.from(dirSet),
  };
}

/**
 * Synchronously captures FileSystemEntry items (or fallback Files) during a `drop` event
 * before the browser clears `DataTransfer`.
 */
export function captureDroppedEntries(dataTransfer: DataTransfer): {
  entries: FileSystemEntry[];
  fallbackFiles: File[];
} {
  const entries: FileSystemEntry[] = [];
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry) {
        entries.push(entry);
      }
    }
  }

  if (entries.length > 0) {
    return { entries, fallbackFiles: [] };
  }

  const fallbackFiles = dataTransfer.files
    ? Array.from(dataTransfer.files)
    : [];
  return { entries: [], fallbackFiles };
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntry
): Promise<FileSystemEntry[]> {
  const reader = dirEntry.createReader();
  const allEntries: FileSystemEntry[] = [];

  return new Promise((resolve, reject) => {
    function readNextBatch() {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(allEntries);
          } else {
            allEntries.push(...batch);
            readNextBatch();
          }
        },
        (err) => reject(err)
      );
    }
    readNextBatch();
  });
}

/**
 * Recursively traverses dropped FileSystemEntry trees, preserving empty directories
 * and reading all nested files.
 */
export async function scanDroppedEntries(
  entries: FileSystemEntry[],
  fallbackFiles: File[] = []
): Promise<DroppedUploadScan> {
  if (entries.length === 0) {
    return extractFolderUploadFromFileList(fallbackFiles);
  }

  const files: UploadEntryInput[] = [];
  const directories: string[] = [];

  async function walk(entry: FileSystemEntry, parentPath: string) {
    const cleanSegments = sanitizePathSegments(entry.name);
    if (cleanSegments.length === 0) return;
    const cleanName = cleanSegments.join("_");
    const currentPath = parentPath ? `${parentPath}/${cleanName}` : cleanName;

    if (entry.isFile) {
      const file = await readFileEntry(entry as FileSystemFileEntry);
      files.push({ file, relativePath: currentPath });
      return;
    }

    if (entry.isDirectory) {
      directories.push(currentPath);
      const children = await readAllDirectoryEntries(
        entry as FileSystemDirectoryEntry
      );
      for (const child of children) {
        await walk(child, currentPath);
      }
    }
  }

  for (const entry of entries) {
    await walk(entry, "");
  }

  return { files, directories };
}

function getUniqueFolderName(
  knownFolders: VaultFolder[],
  rawName: string,
  parentId: string | null
): string {
  if (!hasDuplicateFolderName(knownFolders, rawName, parentId)) {
    return rawName;
  }
  let counter = 1;
  let candidate = `${rawName} (${counter})`;
  while (hasDuplicateFolderName(knownFolders, candidate, parentId)) {
    counter += 1;
    candidate = `${rawName} (${counter})`;
  }
  return candidate;
}

function getUniqueFileNameInFolder(
  knownFiles: VaultFile[],
  rawName: string,
  folderId: string | null
): string {
  if (!hasDuplicateFileName(knownFiles, rawName, folderId)) {
    return rawName;
  }
  const lastDot = rawName.lastIndexOf(".");
  const base = lastDot > 0 ? rawName.slice(0, lastDot) : rawName;
  const ext = lastDot > 0 ? rawName.slice(lastDot) : "";
  let counter = 1;
  let candidate = `${base} (${counter})${ext}`;
  while (hasDuplicateFileName(knownFiles, candidate, folderId)) {
    counter += 1;
    candidate = `${base} (${counter})${ext}`;
  }
  return candidate;
}

/**
 * Builds the folder hierarchy and file upload queue for an imported folder/files batch,
 * disambiguating top-level folder names and per-folder file names against existing vault items.
 */
export function buildFolderUploadPlan(params: {
  scan: DroppedUploadScan;
  existingFolders: VaultFolder[];
  existingFiles: VaultFile[];
  targetFolderId: string | null;
  defaultFolderColor: string;
  now?: string;
  createId?: () => string;
}): FolderUploadPlan {
  const {
    scan,
    existingFolders,
    existingFiles,
    targetFolderId,
    defaultFolderColor,
    now = new Date().toISOString(),
    createId = () => crypto.randomUUID(),
  } = params;

  const knownFolders: VaultFolder[] = [...existingFolders];
  const knownFiles: VaultFile[] = [...existingFiles];
  const newFolders: VaultFolder[] = [];
  const dirKeyToId = new Map<string, string>();
  const dirIdToDisplaySegments = new Map<string, string[]>();
  const foldersWithFiles = new Set<string>();

  function ensureDirectoryPath(segments: string[]): string | null {
    if (segments.length === 0) return targetFolderId;

    let currentParentId = targetFolderId;
    let currentNormPath = "";
    let currentDisplaySegments: string[] = [];

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const normSeg = normalizeItemName(seg);
      currentNormPath = currentNormPath ? `${currentNormPath}/${normSeg}` : normSeg;

      const existingId = dirKeyToId.get(currentNormPath);
      if (existingId) {
        currentParentId = existingId;
        currentDisplaySegments = dirIdToDisplaySegments.get(existingId) ?? [
          ...currentDisplaySegments,
          seg,
        ];
        continue;
      }

      // Disambiguate top-level imported folder against existing folders in targetFolderId
      // (and also any deeper level if somehow colliding with an existing sibling).
      const uniqueFolderName = getUniqueFolderName(
        knownFolders,
        seg,
        currentParentId
      );
      const folderId = createId();
      const folder: VaultFolder = {
        id: folderId,
        name: uniqueFolderName,
        parentId: currentParentId,
        color: defaultFolderColor,
        starred: false,
        trashed: false,
        createdAt: now,
        updatedAt: now,
      };

      knownFolders.push(folder);
      newFolders.push(folder);
      dirKeyToId.set(currentNormPath, folderId);
      currentDisplaySegments = [...currentDisplaySegments, uniqueFolderName];
      dirIdToDisplaySegments.set(folderId, currentDisplaySegments);
      currentParentId = folderId;
    }

    return currentParentId;
  }

  for (const dirPath of scan.directories) {
    const segments = sanitizePathSegments(dirPath);
    if (segments.length > 0) {
      ensureDirectoryPath(segments);
    }
  }

  const queuedFiles: PlannedFileUpload[] = [];

  for (const entry of scan.files) {
    const segments = sanitizePathSegments(entry.relativePath);
    if (segments.length === 0) continue;

    const fileName = segments[segments.length - 1];
    const dirSegments = segments.slice(0, -1);
    const fileFolderId =
      dirSegments.length > 0
        ? ensureDirectoryPath(dirSegments)
        : targetFolderId;

    if (fileFolderId) {
      let cursor: string | null = fileFolderId;
      const newFolderMap = new Map(newFolders.map((f) => [f.id, f]));
      while (cursor && newFolderMap.has(cursor)) {
        foldersWithFiles.add(cursor);
        cursor = newFolderMap.get(cursor)?.parentId ?? null;
      }
    }

    const uniqueName = getUniqueFileNameInFolder(
      knownFiles,
      fileName,
      fileFolderId
    );
    const taskId = createId();

    knownFiles.push({
      id: taskId,
      blobId: taskId,
      name: uniqueName,
      extension: "",
      mimeType: entry.file.type || "application/octet-stream",
      size: entry.file.size,
      encryptedSize: entry.file.size,
      folderId: fileFolderId,
      starred: false,
      trashed: false,
      createdAt: now,
      updatedAt: now,
    });

    const displayDir =
      fileFolderId && dirIdToDisplaySegments.has(fileFolderId)
        ? dirIdToDisplaySegments.get(fileFolderId)!
        : dirSegments;
    const displayPath =
      displayDir.length > 0
        ? `${displayDir.join("/")}/${uniqueName}`
        : uniqueName;

    queuedFiles.push({
      file: entry.file,
      uniqueName,
      displayPath,
      folderId: fileFolderId,
      taskId,
    });
  }

  const emptyDirIds = new Set(
    newFolders.filter((f) => !foldersWithFiles.has(f.id)).map((f) => f.id)
  );

  return {
    newFolders,
    queuedFiles,
    emptyDirIds,
  };
}

/**
 * Filters newly created folders to only those that either contain at least one
 * successfully uploaded file (or are an ancestor of one) or were genuinely empty
 * directories in the source tree.
 */
export function selectFoldersToPersist(
  plan: FolderUploadPlan,
  uploadedRecords: VaultFile[]
): VaultFolder[] {
  if (plan.newFolders.length === 0) return [];

  const newFolderById = new Map(plan.newFolders.map((f) => [f.id, f]));
  const keepIds = new Set<string>(plan.emptyDirIds);

  // Also keep ancestors of emptyDirIds
  for (const emptyId of plan.emptyDirIds) {
    let cursor = newFolderById.get(emptyId)?.parentId ?? null;
    while (cursor && newFolderById.has(cursor)) {
      keepIds.add(cursor);
      cursor = newFolderById.get(cursor)?.parentId ?? null;
    }
  }

  for (const record of uploadedRecords) {
    let cursor = record.folderId;
    while (cursor && newFolderById.has(cursor)) {
      keepIds.add(cursor);
      cursor = newFolderById.get(cursor)?.parentId ?? null;
    }
  }

  return plan.newFolders.filter((f) => keepIds.has(f.id));
}
