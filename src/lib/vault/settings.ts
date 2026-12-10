import { z } from "zod";
import { SortDirection, SortField, ViewMode } from "./types";

export const SETTINGS_STORAGE_KEY = "cloudface_app_settings_v1";

export const CommitMessageModeSchema = z.enum([
  "descriptive",
  "minimal",
  "custom",
]);
export type CommitMessageMode = z.infer<typeof CommitMessageModeSchema>;

export const ToastFilterModeSchema = z.enum(["all", "important", "errors"]);
export type ToastFilterMode = z.infer<typeof ToastFilterModeSchema>;

export const LanguagePreferenceSchema = z.enum(["auto", "en", "es"]);
export type LanguagePreference = z.infer<typeof LanguagePreferenceSchema>;

export const AppSettingsSchema = z.object({
  version: z.literal(1).default(1),
  language: LanguagePreferenceSchema.default("auto"),
  commitMessages: z
    .object({
      mode: CommitMessageModeSchema.default("minimal"),
      prefix: z.string().max(40).default("CloudFace"),
      customSyncMessage: z.string().max(80).default("sync encrypted vault"),
    })
    .default({
      mode: "minimal",
      prefix: "CloudFace",
      customSyncMessage: "sync encrypted vault",
    }),
  notifications: z
    .object({
      toastMode: ToastFilterModeSchema.default("all"),
      toastDurationMs: z
        .number()
        .int()
        .min(1500)
        .max(10000)
        .default(4200),
      soundEnabled: z.boolean().default(true),
      confirmBeforeTrash: z.boolean().default(false),
      confirmBeforeDisconnect: z.boolean().default(true),
    })
    .default({
      toastMode: "all",
      toastDurationMs: 4200,
      soundEnabled: true,
      confirmBeforeTrash: false,
      confirmBeforeDisconnect: true,
    }),
  quotas: z
    .object({
      storageWarningThresholdPct: z.number().int().min(50).max(99).default(85),
      commitWarningRemaining: z.number().int().min(5).max(64).default(20),
      customVaultQuotaGb: z.number().min(1).max(10000).nullable().default(null),
    })
    .default({
      storageWarningThresholdPct: 85,
      commitWarningRemaining: 20,
      customVaultQuotaGb: null,
    }),
  explorer: z
    .object({
      defaultViewMode: z.enum(["grid", "preview", "list"]).default("grid"),
      defaultSortField: z
        .enum(["name", "updatedAt", "size"])
        .default("updatedAt"),
      defaultSortDir: z.enum(["asc", "desc"]).default("desc"),
      previewCacheMaxMb: z.number().int().min(25).max(1024).default(150),
      inactivityLockMinutes: z.number().int().min(0).max(240).default(15),
    })
    .default({
      defaultViewMode: "grid",
      defaultSortField: "updatedAt",
      defaultSortDir: "desc",
      previewCacheMaxMb: 150,
      inactivityLockMinutes: 15,
    }),
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const DEFAULT_APP_SETTINGS: AppSettings = AppSettingsSchema.parse({});

export type CommitActionType =
  | "sync_vault"
  | "init_vault"
  | "upload_blob"
  | "delete_blob"
  | "delete_blobs"
  | "add_files"
  | "create_folder"
  | "rename_item"
  | "move_items"
  | "copy_items"
  | "toggle_star"
  | "trash_items"
  | "restore_items"
  | "permanent_delete"
  | "update_file"
  | "undo"
  | "redo";

const DESCRIPTIVE_ACTION_LABELS: Record<CommitActionType, string> = {
  sync_vault: "sync encrypted vault",
  init_vault: "initialize zero-knowledge vault",
  upload_blob: "upload encrypted blob",
  delete_blob: "delete encrypted blob",
  delete_blobs: "delete encrypted blobs",
  add_files: "add encrypted file(s)",
  create_folder: "create folder",
  rename_item: "rename item",
  move_items: "move items",
  copy_items: "copy items",
  toggle_star: "toggle star",
  trash_items: "move to trash",
  restore_items: "restore from trash",
  permanent_delete: "permanent delete",
  update_file: "update file",
  undo: "undo",
  redo: "redo",
};

const MINIMAL_ACTION_LABELS: Record<CommitActionType, string> = {
  sync_vault: "sync vault",
  init_vault: "init vault",
  upload_blob: "upload blob",
  delete_blob: "prune blob",
  delete_blobs: "prune blobs",
  add_files: "sync vault",
  create_folder: "sync vault",
  rename_item: "sync vault",
  move_items: "sync vault",
  copy_items: "sync vault",
  toggle_star: "sync vault",
  trash_items: "sync vault",
  restore_items: "sync vault",
  permanent_delete: "sync vault",
  update_file: "sync vault",
  undo: "sync vault",
  redo: "sync vault",
};

export function formatCommitTitle(
  settings: AppSettings,
  action: CommitActionType,
  detail?: string
): string {
  const rawPrefix = settings.commitMessages.prefix.trim();
  const prefix = rawPrefix.length > 0 ? rawPrefix : "CloudFace";
  const mode = settings.commitMessages.mode;

  let body: string;
  if (mode === "minimal") {
    body = MINIMAL_ACTION_LABELS[action];
  } else if (mode === "custom") {
    const customSync =
      settings.commitMessages.customSyncMessage.trim() || "sync encrypted vault";
    if (
      action === "upload_blob" ||
      action === "delete_blob" ||
      action === "delete_blobs" ||
      action === "init_vault"
    ) {
      body = DESCRIPTIVE_ACTION_LABELS[action];
    } else {
      body = detail ? `${customSync} (${detail})` : customSync;
    }
  } else {
    const base = DESCRIPTIVE_ACTION_LABELS[action];
    body = detail ? `${base}: ${detail}` : base;
  }

  const full = rawPrefix.length > 0 ? `${prefix}: ${body}` : body;
  return full.slice(0, 120);
}

export function loadAppSettings(): AppSettings {
  if (typeof window === "undefined") {
    return DEFAULT_APP_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_APP_SETTINGS;
    const parsed = AppSettingsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return DEFAULT_APP_SETTINGS;
    }
    return parsed.data;
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

export function saveAppSettings(settings: AppSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export type ExplorerDefaults = {
  viewMode: ViewMode;
  sortField: SortField;
  sortDir: SortDirection;
};
