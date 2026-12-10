import { z } from "zod";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const REPO_NAME_REGEX = /^[a-zA-Z0-9._-]{1,96}$/;

export const VaultMetaSchema = z.object({
  version: z.literal(1),
  kdf: z.literal("PBKDF2-SHA256"),
  iterations: z.number().int().min(100_000).max(2_000_000),
  salt: z.string().min(16),
  createdAt: z.string(),
  vaultId: z.string().uuid().optional(),
  previousRepoIds: z.array(z.string().min(1).max(160)).max(20).optional(),
});

export type VaultMeta = z.infer<typeof VaultMetaSchema>;

export function getManifestBindingId(
  meta: Pick<VaultMeta, "vaultId"> | undefined,
  repoId?: string
): string | undefined {
  return meta?.vaultId ?? repoId;
}

export function getManifestSeqKey(
  meta: Pick<VaultMeta, "vaultId"> | undefined,
  repoId?: string
): string | undefined {
  return meta?.vaultId ?? repoId;
}

export const MIN_NEW_VAULT_KDF_ITERATIONS = 600_000;

export const NewVaultMetaSchema = VaultMetaSchema.extend({
  iterations: z
    .number()
    .int()
    .min(MIN_NEW_VAULT_KDF_ITERATIONS)
    .max(2_000_000),
});

export const BlobCipherFormatSchema = z.enum(["CF01", "CF02", "CF03"]);
export type BlobCipherFormat = z.infer<typeof BlobCipherFormatSchema>;

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export const VaultFilePartSchema = z.object({
  partIndex: z.number().int().nonnegative(),
  blobId: z.string().uuid(),
  plainSize: z.number().int().nonnegative(),
  encryptedSize: z.number().int().nonnegative(),
  sha256: z.string().regex(SHA256_HEX_REGEX),
});

export type VaultFilePart = z.infer<typeof VaultFilePartSchema>;

export const VaultFolderSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(255),
  parentId: z.string().uuid().nullable().default(null),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#3B82F6"),
  starred: z.boolean().default(false),
  trashed: z.boolean().default(false),
  desktopSynced: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type VaultFolder = z.infer<typeof VaultFolderSchema>;

export const VaultFileSchema = z.object({
  id: z.string().uuid(),
  blobId: z.string().uuid(),
  cipherFormat: BlobCipherFormatSchema.optional(),
  name: z.string().min(1).max(255),
  extension: z.string().max(32),
  mimeType: z.string().max(128),
  size: z.number().int().nonnegative(),
  encryptedSize: z.number().int().nonnegative(),
  sha256: z.string().regex(SHA256_HEX_REGEX).optional(),
  partSize: z.number().int().positive().optional(),
  parts: z.array(VaultFilePartSchema).min(1).optional(),
  folderId: z.string().uuid().nullable().default(null),
  starred: z.boolean().default(false),
  trashed: z.boolean().default(false),
  desktopSynced: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type VaultFile = z.infer<typeof VaultFileSchema>;

export const VaultManifestSchema = z.object({
  canary: z.literal("CLOUDFACE_E2EE_V1"),
  version: z.literal(1),
  seq: z.number().int().nonnegative().optional(),
  updatedAt: z.string(),
  folders: z.array(VaultFolderSchema),
  files: z.array(VaultFileSchema),
});

export type VaultManifest = z.infer<typeof VaultManifestSchema>;

export type RepoVisibility = "private" | "public";

export interface HfDatasetSummary {
  id: string;
  name: string;
  private: boolean;
  usedBytes: number;
  updatedAt?: string;
}

export interface HfSessionInfo {
  connected: boolean;
  username?: string;
  repoId?: string;
  repoPrivate?: boolean;
  oauthEnabled?: boolean;
}

export interface HfAccountStorageInfo {
  activeRepoId: string;
  activeRepoPrivate: boolean;
  activeRepoUsedBytes: number;
  usedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  privateUsedBytes: number;
  privateQuotaBytes: number;
  privateRepoCount: number;
  publicUsedBytes: number;
  publicQuotaBytes: number;
  publicDatasetCount: number;
  isPro: boolean;
  fetchedAt: string;
}

export interface HfRecentCommit {
  oid: string;
  title: string;
  date: string;
  author?: string;
}

export interface HfRateLimitBucket {
  name: string;
  remaining: number | null;
  limit: number | null;
  resetSeconds: number | null;
  windowSeconds: number | null;
}

export interface HfApiUsageInfo {
  repoId: string;
  commitsLimitPerHour: number;
  commitsUsedLastHour: number;
  commitsRemaining: number;
  windowMinutes: number;
  oldestCommitInWindowAt: string | null;
  nextSlotReleaseAt: string | null;
  recentCommits: HfRecentCommit[];
  apiRateLimit: HfRateLimitBucket | null;
  fetchedAt: string;
}

export type SortField = "name" | "updatedAt" | "size";
export type SortDirection = "asc" | "desc";
export type ViewMode = "grid" | "preview" | "list";
export type NavSection = "drive" | "recent" | "starred" | "trash";

export function isMultipartFile(file: Pick<VaultFile, "cipherFormat" | "parts">): boolean {
  return file.cipherFormat === "CF03" || (Array.isArray(file.parts) && file.parts.length > 0);
}

export function collectFileBlobIds(file: Pick<VaultFile, "blobId" | "parts">): string[] {
  if (Array.isArray(file.parts) && file.parts.length > 0) {
    return file.parts.map((p) => p.blobId);
  }
  return [file.blobId];
}

export interface UploadTask {
  id: string;
  fileName: string;
  size: number;
  stage: "encrypting" | "uploading" | "syncing" | "paused" | "done" | "error";
  progress: number; // 0 to 100
  error?: string;
  bytesUploaded?: number;
  currentPart?: number;
  totalParts?: number;
  speedBps?: number;
  etaSeconds?: number;
  isMultipart?: boolean;
  uploadId?: string;
}
