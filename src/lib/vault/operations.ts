import { VaultFile, VaultFolder, VaultManifest } from "./types";

export function normalizeItemName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Checks whether another active (non-trashed) folder in the same parent directory
 * already has the same normalized name.
 */
export function hasDuplicateFolderName(
  folders: VaultFolder[],
  candidateName: string,
  parentId: string | null,
  excludeFolderId?: string
): boolean {
  const normalized = normalizeItemName(candidateName);
  if (!normalized) return false;

  return folders.some(
    (f) =>
      !f.trashed &&
      f.id !== excludeFolderId &&
      f.parentId === parentId &&
      normalizeItemName(f.name) === normalized
  );
}

/**
 * Checks whether another active (non-trashed) file in the same directory
 * already has the same normalized name.
 */
export function hasDuplicateFileName(
  files: VaultFile[],
  candidateName: string,
  folderId: string | null,
  excludeFileId?: string
): boolean {
  const normalized = normalizeItemName(candidateName);
  if (!normalized) return false;

  return files.some(
    (f) =>
      !f.trashed &&
      f.id !== excludeFileId &&
      f.folderId === folderId &&
      normalizeItemName(f.name) === normalized
  );
}

/**
 * Returns true if targetFolderId is one of movingFolderIds or a descendant of any of them.
 */
export function isTargetInsideMovingFolders(
  folders: VaultFolder[],
  targetFolderId: string | null,
  movingFolderIds: Set<string>
): boolean {
  if (!targetFolderId || movingFolderIds.size === 0) return false;
  if (movingFolderIds.has(targetFolderId)) return true;

  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const visited = new Set<string>();
  let cursor: string | null = targetFolderId;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    if (movingFolderIds.has(cursor)) return true;
    cursor = folderMap.get(cursor)?.parentId ?? null;
  }
  return false;
}

export interface MoveValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates moving folders/files into targetFolderId against cycle and duplicate-folder rules.
 */
export function validateMoveOperation(
  manifest: VaultManifest,
  items: Array<{ kind: "file" | "folder"; id: string }>,
  targetFolderId: string | null
): MoveValidationResult {
  const movingFolderIds = new Set(
    items.filter((i) => i.kind === "folder").map((i) => i.id)
  );

  if (isTargetInsideMovingFolders(manifest.folders, targetFolderId, movingFolderIds)) {
    return {
      valid: false,
      error: "No puedes mover una carpeta dentro de sí misma o de una subcarpeta.",
    };
  }

  for (const folderId of movingFolderIds) {
    const folder = manifest.folders.find((f) => f.id === folderId);
    if (!folder || folder.parentId === targetFolderId) continue;

    if (
      hasDuplicateFolderName(
        manifest.folders,
        folder.name,
        targetFolderId,
        folder.id
      )
    ) {
      return {
        valid: false,
        error: `Ya existe una carpeta llamada "${folder.name}" en el destino.`,
      };
    }
  }

  return { valid: true };
}

export interface FolderTreeOption {
  folder: VaultFolder;
  depth: number;
}

/**
 * Flattens active folders into depth-first hierarchical order for move/navigation lists.
 */
export function getFolderTreeOptions(folders: VaultFolder[]): FolderTreeOption[] {
  const active = folders.filter((f) => !f.trashed);
  const byParent = new Map<string | null, VaultFolder[]>();

  for (const folder of active) {
    const key = folder.parentId;
    const list = byParent.get(key) ?? [];
    list.push(folder);
    byParent.set(key, list);
  }

  for (const list of byParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const result: FolderTreeOption[] = [];
  const visited = new Set<string>();

  function walk(parentId: string | null, depth: number) {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push({ folder: child, depth });
      walk(child.id, depth + 1);
    }
  }

  walk(null, 0);

  // Include any orphan folders whose parent no longer exists
  for (const folder of active) {
    if (!visited.has(folder.id)) {
      result.push({ folder, depth: 0 });
    }
  }

  return result;
}

/**
 * Generates a unique name for a copied file or folder in the target directory.
 * Example: "doc.pdf" -> "doc (copia).pdf" -> "doc (copia 2).pdf"
 */
export function getUniqueCopyName(
  existingNormalizedNames: Set<string>,
  originalName: string,
  isFolder: boolean
): string {
  const trimmed = originalName.trim();
  if (!existingNormalizedNames.has(normalizeItemName(trimmed))) {
    return trimmed;
  }

  let stem = trimmed;
  let ext = "";
  if (!isFolder) {
    const dotIdx = trimmed.lastIndexOf(".");
    if (dotIdx > 0) {
      stem = trimmed.slice(0, dotIdx);
      ext = trimmed.slice(dotIdx);
    }
  }

  const firstCandidate = `${stem} (copia)${ext}`;
  if (!existingNormalizedNames.has(normalizeItemName(firstCandidate))) {
    return firstCandidate;
  }

  let counter = 2;
  while (true) {
    const candidate = `${stem} (copia ${counter})${ext}`;
    if (!existingNormalizedNames.has(normalizeItemName(candidate))) {
      return candidate;
    }
    counter += 1;
  }
}

/**
 * Clones the selected files and folders (recursively) into `targetFolderId`.
 * Returns the updated manifest and the newly created item selection keys (`file:<id>` / `folder:<id>`).
 */
export function cloneItemsIntoFolder(
  manifest: VaultManifest,
  items: Array<{ kind: "file" | "folder"; id: string }>,
  targetFolderId: string | null,
  generateId: () => string = () => crypto.randomUUID(),
  now: string = new Date().toISOString()
): { manifest: VaultManifest; createdKeys: string[] } {
  const newFolders: VaultFolder[] = [];
  const newFiles: VaultFile[] = [];
  const createdKeys: string[] = [];

  const existingFolderNames = new Set(
    manifest.folders
      .filter((f) => !f.trashed && f.parentId === targetFolderId)
      .map((f) => normalizeItemName(f.name))
  );
  const existingFileNames = new Set(
    manifest.files
      .filter((f) => !f.trashed && f.folderId === targetFolderId)
      .map((f) => normalizeItemName(f.name))
  );

  // Snapshot active source items before inserting clones so pasting a folder inside itself cannot recurse
  const activeFolders = manifest.folders.filter((f) => !f.trashed);
  const activeFiles = manifest.files.filter((f) => !f.trashed);
  const folderById = new Map(activeFolders.map((f) => [f.id, f]));
  const fileById = new Map(activeFiles.map((f) => [f.id, f]));

  function cloneFolderRecursive(
    sourceFolder: VaultFolder,
    destParentId: string | null,
    destNames: Set<string> | null
  ) {
    const name = destNames
      ? getUniqueCopyName(destNames, sourceFolder.name, true)
      : sourceFolder.name;
    if (destNames) {
      destNames.add(normalizeItemName(name));
    }

    const newFolderId = generateId();
    newFolders.push({
      ...sourceFolder,
      id: newFolderId,
      name,
      parentId: destParentId,
      starred: false,
      trashed: false,
      createdAt: now,
      updatedAt: now,
    });
    if (destParentId === targetFolderId) {
      createdKeys.push(`folder:${newFolderId}`);
    }

    const childFiles = activeFiles.filter((f) => f.folderId === sourceFolder.id);
    for (const cf of childFiles) {
      const newFileId = generateId();
      newFiles.push({
        ...cf,
        id: newFileId,
        folderId: newFolderId,
        starred: false,
        trashed: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    const childFolders = activeFolders.filter(
      (f) => f.parentId === sourceFolder.id
    );
    for (const sub of childFolders) {
      cloneFolderRecursive(sub, newFolderId, null);
    }
  }

  for (const item of items) {
    if (item.kind === "folder") {
      const folder = folderById.get(item.id);
      if (!folder) continue;
      cloneFolderRecursive(folder, targetFolderId, existingFolderNames);
    } else {
      const file = fileById.get(item.id);
      if (!file) continue;
      const name = getUniqueCopyName(existingFileNames, file.name, false);
      existingFileNames.add(normalizeItemName(name));
      const newFileId = generateId();
      newFiles.push({
        ...file,
        id: newFileId,
        name,
        folderId: targetFolderId,
        starred: false,
        trashed: false,
        createdAt: now,
        updatedAt: now,
      });
      createdKeys.push(`file:${newFileId}`);
    }
  }

  return {
    manifest: {
      ...manifest,
      folders: [...manifest.folders, ...newFolders],
      files: [...manifest.files, ...newFiles],
    },
    createdKeys,
  };
}
