"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowDownAZ,
  ArrowUp,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Cloud,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  Globe,
  HardDrive,
  Images,
  KeyRound,
  Keyboard,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Menu,
  Monitor,
  Palette,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  Settings,
  Sparkles,
  RotateCcw,
  Scissors,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  createEmptyManifest,
  DEFAULT_KDF_ITERATIONS,
  deriveMasterKey,
  extractManifestSeq,
  fromBase64,
  generateSalt,
  toBase64,
} from "@/lib/crypto/e2ee";
import {
  decryptManifestOffMainThread,
  encryptManifestOffMainThread,
} from "@/lib/crypto/manifest-client";
import {
  FOLDER_COLORS,
  formatBytes,
  formatRelativeDate,
  generateSecurePassword,
  getPasswordStrength,
} from "@/lib/vault/formatters";
import {
  cloneItemsIntoFolder,
  getFolderTreeOptions,
  hasDuplicateFileName,
  hasDuplicateFolderName,
  validateMoveOperation,
} from "@/lib/vault/operations";
import {
  buildFolderUploadPlan,
  captureDroppedEntries,
  DroppedUploadScan,
  extractFolderUploadFromFileList,
  scanDroppedEntries,
  selectFoldersToPersist,
} from "@/lib/vault/folder-upload";
import {
  DecryptedPreviewCache,
  MAX_PREVIEW_SIZE_BYTES,
} from "@/lib/vault/preview-cache";
import {
  DIRECT_S3_SINGLE_THRESHOLD_BYTES,
  MULTIPART_PART_SIZE_BYTES,
  uploadLargeFileMultipart,
  uploadSingleBlobDirectToS3,
} from "@/lib/vault/multipart-upload";
import {
  downloadFileStreaming,
  STREAM_DOWNLOAD_THRESHOLD_BYTES,
} from "@/lib/vault/streaming-download";
import {
  deleteUploadSession,
  doesFileMatchUploadSession,
  findMatchingResumableSession,
  listPendingSessionsForRepo,
  type PersistedUploadSession,
} from "@/lib/vault/upload-checkpoint-store";
import {
  EMPTY_VAULT_HISTORY,
  popRedoEntry,
  popUndoEntry,
  pushHistoryEntry,
  VaultHistoryState,
} from "@/lib/vault/history";
import { detectIsMac, formatShortcut } from "@/lib/vault/shortcuts";
import {
  clearStoredMinSeq,
  getStoredMinSeq,
  recordVerifiedManifestSeq,
} from "@/lib/vault/seq-store";
import {
  clearPendingManifest,
  evaluatePendingManifestRestore,
  getPendingManifest,
  savePendingManifest,
} from "@/lib/vault/pending-manifest-store";
import { buildVaultUrl, parseVaultUrl } from "@/lib/vault/url-state";
import {
  collectFileBlobIds,
  HfAccountStorageInfo,
  HfDatasetSummary,
  HfSessionInfo,
  isMultipartFile,
  NavSection,
  NewVaultMetaSchema,
  REPO_NAME_REGEX,
  RepoVisibility,
  SortDirection,
  SortField,
  UploadTask,
  VaultFile,
  VaultFolder,
  VaultManifest,
  VaultMeta,
  VaultMetaSchema,
  ViewMode,
  getManifestSeqKey,
} from "@/lib/vault/types";
import { decryptVaultManifestWithFallback } from "@/lib/vault/unlock-migration";
import { CustomSelect, CustomSelectOption } from "./CustomSelect";
import { FileIcon } from "./FileIcon";
import dynamic from "next/dynamic";

const FilePreviewModal = dynamic(
  () => import("./FilePreviewModal").then((m) => m.FilePreviewModal),
  { ssr: false }
);
const FilePreviewThumbnailCard = dynamic(
  () =>
    import("./FilePreviewThumbnailCard").then(
      (m) => m.FilePreviewThumbnailCard
    ),
  { ssr: false }
);
const ShortcutsModal = dynamic(
  () => import("./ShortcutsModal").then((m) => m.ShortcutsModal),
  { ssr: false }
);
const SettingsModal = dynamic(
  () => import("./SettingsModal").then((m) => m.SettingsModal),
  { ssr: false }
);
import { useI18n, useSettings } from "./SettingsContext";
import { formatCommitTitle } from "@/lib/vault/settings";
import { StarButton } from "./StarButton";
import { getFriendlyErrorMessage } from "@/lib/errors";
import { toast } from "@/lib/toast";
import {
  playPermanentDeleteSound,
  playRedoSound,
  playRestoreSound,
  playStarSound,
  playTrashSound,
  playUndoSound,
} from "@/lib/audio/ui-sounds";

interface CloudDashboardProps {
  session: HfSessionInfo;
  masterKey: CryptoKey;
  vaultMeta?: VaultMeta;
  initialManifest: VaultManifest;
  unlockedRepoIds: string[];
  onManifestChange: (manifest: VaultManifest) => void;
  onSwitchToUnlockedVault: (repoId: string) => Promise<boolean>;
  onActivateVault: (payload: {
    repoId: string;
    repoPrivate?: boolean;
    key: CryptoKey;
    meta: VaultMeta;
    manifest: VaultManifest;
  }) => Promise<void>;
  onRepoRenamed: (oldRepoId: string, newRepoId: string) => void;
  onRepoVisibilityChanged: (repoId: string, isPrivate: boolean) => void;
  onVaultDeleted: (deletedRepoId: string, fallbackRepoId?: string) => Promise<void>;
  onLockVault: (repoId?: string) => void;
  onDisconnect: () => void;
}

type ActiveModal =
  | { type: "none" }
  | { type: "new-folder" }
  | {
      type: "rename";
      kind: "file" | "folder";
      id: string;
      currentName: string;
      currentColor?: string;
    }
  | { type: "move"; items: Array<{ kind: "file" | "folder"; id: string }> }
  | {
      type: "confirm-trash";
      items: Array<{ kind: "file" | "folder"; id: string }>;
    }
  | {
      type: "confirm-permanent-delete";
      items: Array<{ kind: "file" | "folder"; id: string }>;
      isEmptyTrash?: boolean;
    }
  | { type: "preview"; file: VaultFile }
  | { type: "shortcuts" }
  | { type: "settings" }
  | { type: "create-dataset" }
  | { type: "unlock-dataset"; dataset: HfDatasetSummary }
  | { type: "delete-dataset"; dataset: HfDatasetSummary };

interface ClipboardState {
  mode: "copy" | "cut";
  items: Array<{ kind: "file" | "folder"; id: string }>;
}

interface ContextMenuState {
  x: number;
  y: number;
  target: { kind: "file" | "folder"; id: string } | null;
}

interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DragMoveState {
  items: Array<{ kind: "file" | "folder"; id: string }>;
  itemKeys: Set<string>;
  x: number;
  y: number;
  targetFolderId: string | null | undefined;
  targetLabel: string | null;
}

export function CloudDashboard({
  session,
  masterKey,
  vaultMeta,
  initialManifest,
  unlockedRepoIds,
  onManifestChange,
  onSwitchToUnlockedVault,
  onActivateVault,
  onRepoRenamed,
  onRepoVisibilityChanged,
  onVaultDeleted,
  onLockVault,
  onDisconnect,
}: CloudDashboardProps) {
  const { settings } = useSettings();
  const { locale, m, t } = useI18n();
  const sortOptions = useMemo<CustomSelectOption<SortField>[]>(
    () => [
      { value: "updatedAt", label: m.dashboard.sortDate, icon: <Calendar className="w-3.5 h-3.5" /> },
      { value: "name", label: m.dashboard.sortName, icon: <ArrowDownAZ className="w-3.5 h-3.5" /> },
      { value: "size", label: m.dashboard.sortSize, icon: <HardDrive className="w-3.5 h-3.5" /> },
    ],
    [m.dashboard.sortDate, m.dashboard.sortName, m.dashboard.sortSize]
  );
  const [manifest, setManifest] = useState<VaultManifest>(initialManifest);
  const manifestRef = useRef<VaultManifest>(initialManifest);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastSyncedManifestRef = useRef<{ seq: number; updatedAt: string }>({
    seq: initialManifest.seq ?? 0,
    updatedAt: initialManifest.updatedAt,
  });
  const lastVaultEtagRef = useRef<string | null>(null);
  const refreshVaultEtag = useCallback(async (repoId?: string) => {
    try {
      const q = repoId ? `&repoId=${encodeURIComponent(repoId)}` : "";
      const res = await fetch(`/api/hf/vault?part=etag${q}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { etag?: string | null };
        if (data.etag) {
          lastVaultEtagRef.current = data.etag;
        }
      }
    } catch {
      // Best-effort ETag cache
    }
  }, []);

  useEffect(() => {
    lastVaultEtagRef.current = null;
    void refreshVaultEtag(session.repoId);
  }, [refreshVaultEtag, session.repoId]);
  const pendingMutationCountRef = useRef(0);
  const pendingSaveGenRef = useRef(0);
  const isUnloadingRef = useRef(false);
  const [pendingMutationCount, setPendingMutationCount] = useState(0);
  const [deletingBlobsCount, setDeletingBlobsCount] = useState(0);
  const [previewSaving, setPreviewSaving] = useState(false);
  const [history, setHistory] = useState<VaultHistoryState>(EMPTY_VAULT_HISTORY);
  const historyRef = useRef<VaultHistoryState>(EMPTY_VAULT_HISTORY);

  // Shared in-memory decrypted file cache (cleared when locking/disconnecting)
  const [previewCache] = useState(
    () =>
      new DecryptedPreviewCache({
        maxTotalBytes: settings.explorer.previewCacheMaxMb * 1024 * 1024,
      })
  );

  useEffect(() => {
    previewCache.configure({
      maxTotalBytes: settings.explorer.previewCacheMaxMb * 1024 * 1024,
    });
  }, [previewCache, settings.explorer.previewCacheMaxMb]);

  const [initialRoute] = useState(() =>
    typeof window !== "undefined"
      ? parseVaultUrl(window.location.pathname, initialManifest.folders)
      : { section: "drive" as NavSection, folderId: null }
  );
  const [isMac] = useState(() => detectIsMac());

  const [section, setSection] = useState<NavSection>(initialRoute.section);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(
    initialRoute.folderId
  );
  const [viewMode, setViewMode] = useState<ViewMode>(
    () => settings.explorer.defaultViewMode
  );
  const [sortField, setSortField] = useState<SortField>(
    () => settings.explorer.defaultSortField
  );
  const [sortDir, setSortDir] = useState<SortDirection>(
    () => settings.explorer.defaultSortDir
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const [resumableSessions, setResumableSessions] = useState<
    PersistedUploadSession[]
  >([]);
  const [uploadQueueMinimized, setUploadQueueMinimized] = useState(false);
  const resumeFileInputRef = useRef<HTMLInputElement>(null);
  const resumeTargetSessionRef = useRef<PersistedUploadSession | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [hfStorage, setHfStorage] = useState<HfAccountStorageInfo | null>(null);
  const [hfStorageLoading, setHfStorageLoading] = useState(true);
  const [datasets, setDatasets] = useState<HfDatasetSummary[]>([]);
  const [datasetsLoading, setDatasetsLoading] = useState(true);
  const [unitsExpanded, setUnitsExpanded] = useState(true);
  const [switchingDatasetId, setSwitchingDatasetId] = useState<string | null>(
    null
  );
  const [modal, setModal] = useState<ActiveModal>({ type: "none" });
  const [recentlyCreatedId, setRecentlyCreatedId] = useState<string | null>(null);

  // Create/Unlock/Delete Dataset modal states
  const [newDatasetName, setNewDatasetName] = useState("");
  const [newDatasetVisibility, setNewDatasetVisibility] =
    useState<RepoVisibility>("private");
  const [datasetPassword, setDatasetPassword] = useState("");
  const [datasetConfirmPassword, setDatasetConfirmPassword] = useState("");
  const [datasetAckNoRecovery, setDatasetAckNoRecovery] = useState(false);
  const [datasetShowPassword, setDatasetShowPassword] = useState(false);
  const [datasetBusy, setDatasetBusy] = useState(false);
  const [datasetError, setDatasetError] = useState<string | null>(null);
  const [fileRenderLimitState, setFileRenderLimitState] = useState<{
    scope: string;
    limit: number;
  }>({ scope: "", limit: 200 });
  const uploadCancelMapRef = useRef<Map<string, () => void>>(new Map());
  const cancelledUploadIdsRef = useRef<Set<string>>(new Set());
  const [deleteDatasetConfirmChecked, setDeleteDatasetConfirmChecked] =
    useState(false);
  const [unlockTargetMeta, setUnlockTargetMeta] = useState<VaultMeta | null>(
    null
  );
  const [unlockTargetChecking, setUnlockTargetChecking] = useState(false);

  // Modal form states
  const [folderNameInput, setFolderNameInput] = useState("");
  const [folderColorInput, setFolderColorInput] = useState<string>(
    FOLDER_COLORS[0].value
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalShaking, setModalShaking] = useState(false);
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null);

  // Marquee drag-selection state
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const [dragMoveState, setDragMoveState] = useState<DragMoveState | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const mainScrollRef = useRef<HTMLElement>(null);
  const dragCounterRef = useRef(0);
  const suppressClickAfterMarqueeRef = useRef(false);
  const shortcutHandlersRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const navigateTo = useCallback(
    (
      nextSection: NavSection,
      nextFolderId: string | null,
      options?: { replace?: boolean }
    ) => {
      const resolvedFolderId = nextSection === "drive" ? nextFolderId : null;
      setSection(nextSection);
      setCurrentFolderId(resolvedFolderId);
      setSelectedIds(new Set());
      setContextMenu(null);

      if (typeof window !== "undefined") {
        const targetPath = buildVaultUrl(nextSection, resolvedFolderId);
        if (window.location.pathname !== targetPath) {
          if (options?.replace) {
            window.history.replaceState(null, "", targetPath);
          } else {
            window.history.pushState(null, "", targetPath);
          }
        }
      }
    },
    []
  );

  // Sync canonical URL on mount and handle browser Back/Forward navigation
  useEffect(() => {
    const canonical = buildVaultUrl(initialRoute.section, initialRoute.folderId);
    if (window.location.pathname !== canonical) {
      window.history.replaceState(null, "", canonical);
    }

    function handlePopState() {
      const parsed = parseVaultUrl(
        window.location.pathname,
        manifestRef.current.folders
      );
      setSection(parsed.section);
      setCurrentFolderId(parsed.folderId);
      setSelectedIds(new Set());
      setContextMenu(null);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [initialRoute]);

  // Select filename without extension when opening rename modal
  useEffect(() => {
    if (modal.type !== "rename") return;
    const raf = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      if (modal.kind === "folder") {
        input.setSelectionRange(0, input.value.length);
      } else {
        const lastDot = input.value.lastIndexOf(".");
        const end = lastDot > 0 ? lastDot : input.value.length;
        input.setSelectionRange(0, end);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [modal]);

  // Close context menu on outside click or scroll
  useEffect(() => {
    if (!contextMenu) return;
    function closeMenu() {
      setContextMenu(null);
    }
    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
    };
  }, [contextMenu]);

  // Load pending resumable upload sessions from IndexedDB for this repo
  const refreshResumableSessions = useCallback(async () => {
    if (!session.repoId) return;
    try {
      const list = await listPendingSessionsForRepo(session.repoId);
      setResumableSessions(list);
    } catch {
      // Ignore IndexedDB errors in restricted contexts
    }
  }, [session.repoId]);

  useEffect(() => {
    if (!session.repoId) return;
    let active = true;
    listPendingSessionsForRepo(session.repoId)
      .then((list) => {
        if (active) setResumableSessions(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session.repoId]);

  // Wipe decrypted in-memory cache on unmount
  useEffect(() => {
    return () => {
      previewCache.clear();
    };
  }, [previewCache]);

  const refreshHfStorage = useCallback(async () => {
    if (!session.connected) return;
    try {
      const res = await fetch("/api/hf/storage", {
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return;
      const data: HfAccountStorageInfo = await res.json();
      setHfStorage(data);
    } catch {
      // Keep previous value or silent fallback if offline/rate-limited
    } finally {
      setHfStorageLoading(false);
    }
  }, [session.connected]);

  const refreshDatasets = useCallback(async () => {
    if (!session.connected) return;
    try {
      const res = await fetch("/api/hf/datasets", {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.datasets)) {
        setDatasets(data.datasets);
      }
    } catch {
      // Keep existing list on transient error
    } finally {
      setDatasetsLoading(false);
    }
  }, [session.connected]);

  useEffect(() => {
    let active = true;
    async function loadInitialStorage() {
      if (!session.connected) {
        if (active) {
          setHfStorageLoading(false);
          setDatasetsLoading(false);
        }
        return;
      }
      try {
        const [storageRes, datasetsRes] = await Promise.all([
          fetch("/api/hf/storage", {
            cache: "no-store",
            signal: AbortSignal.timeout(12_000),
          }),
          fetch("/api/hf/datasets", {
            cache: "no-store",
            signal: AbortSignal.timeout(15_000),
          }),
        ]);
        if (storageRes.ok) {
          const data: HfAccountStorageInfo = await storageRes.json();
          if (active) setHfStorage(data);
        }
        if (datasetsRes.ok) {
          const dsData = await datasetsRes.json();
          if (active && Array.isArray(dsData?.datasets)) {
            setDatasets(dsData.datasets);
          }
        }
      } catch {
        // Silent fallback if offline or rate-limited
      } finally {
        if (active) {
          setHfStorageLoading(false);
          setDatasetsLoading(false);
        }
      }
    }
    void loadInitialStorage();
    return () => {
      active = false;
    };
  }, [session.connected, session.repoId]);

  const handleLock = useCallback(
    (repoId?: string) => {
      if (!repoId || repoId === session.repoId) {
        previewCache.clear();
      }
      onLockVault(repoId);
    },
    [previewCache, onLockVault, session.repoId]
  );

  const handleDisconnectAll = useCallback(() => {
    previewCache.clear();
    if (typeof window !== "undefined" && window.location.pathname !== "/") {
      window.history.replaceState(null, "", "/");
    }
    onDisconnect();
  }, [previewCache, onDisconnect]);

  // Automatic inactivity lock (Zero-Knowledge memory protection)
  useEffect(() => {
    const minutes = settings.explorer.inactivityLockMinutes;
    if (!minutes || minutes <= 0) return;

    const timeoutMs = minutes * 60_000;
    let timerId: number | undefined;

    const resetTimer = () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        toast.info(m.dashboard.autoLockTitle, {
          description: t(m.dashboard.autoLockDesc, { minutes }),
        });
        handleLock();
      }, timeoutMs);
    };

    const events: Array<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
    ];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }
    resetTimer();

    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
    };
  }, [settings.explorer.inactivityLockMinutes, handleLock]);

  // Global keyboard shortcuts (delegated to ref for always-fresh state)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      shortcutHandlersRef.current(e);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  /**
   * Applies an optimistic update to the manifest immediately and serializes the encrypted
   * PUT to Hugging Face, rolling back automatically if the network commit fails.
   */
  const persistManifest = useCallback(
    async (
      updater: (current: VaultManifest) => VaultManifest,
      commitTitle: string,
      historyLabel?: string,
      options?: { skipRemoteMerge?: boolean }
    ) => {
      const previous = manifestRef.current;
      const baseSeq = previous.seq ?? 0;
      let latestOptimistic: VaultManifest = {
        ...updater(previous),
        seq: baseSeq + 1,
        updatedAt: new Date().toISOString(),
      };
      manifestRef.current = latestOptimistic;
      setManifest(latestOptimistic);
      onManifestChange(latestOptimistic);

      pendingMutationCountRef.current += 1;
      setPendingMutationCount(pendingMutationCountRef.current);

      const baseSynced = lastSyncedManifestRef.current;
      const saveGen = ++pendingSaveGenRef.current;
      if (session.repoId) {
        const targetRepoId = session.repoId;
        void (async () => {
          try {
            const encryptedPending = await encryptManifestOffMainThread(
              masterKey,
              latestOptimistic,
              { vaultId: vaultMeta?.vaultId, repoId: targetRepoId }
            );
            if (
              saveGen === pendingSaveGenRef.current &&
              pendingMutationCountRef.current > 0
            ) {
              await savePendingManifest({
                repoId: targetRepoId,
                baseSyncedSeq: baseSynced.seq,
                baseUpdatedAt: baseSynced.updatedAt,
                encryptedManifest: encryptedPending,
                commitTitle,
                updatedAt: new Date().toISOString(),
              });
            }
          } catch {
            // Best-effort local encrypted checkpoint
          }
        })();
      }

      const previousHistory = historyRef.current;
      if (historyLabel) {
        const nextHistory = pushHistoryEntry(previousHistory, {
          label: historyLabel,
          before: previous,
          after: latestOptimistic,
        });
        historyRef.current = nextHistory;
        setHistory(nextHistory);
      }

      const task = persistQueueRef.current.then(async () => {
        setSyncing(true);
        try {
          let manifestToSave = latestOptimistic;

          // Check if another client (e.g., CloudFace Desktop) updated vault.enc concurrently
          if (!options?.skipRemoteMerge) {
            const checkHeaders: HeadersInit = {};
            if (lastVaultEtagRef.current) {
              checkHeaders["If-None-Match"] = lastVaultEtagRef.current;
            }
            const checkRes = await fetch("/api/hf/vault?part=enc", {
              cache: "no-store",
              headers: checkHeaders,
            });
            if (checkRes.status === 304) {
              // Remote vault.enc matches our cached ETag; no download needed.
            } else if (checkRes.ok) {
              const newEtag = checkRes.headers.get("etag");
              if (newEtag) {
                lastVaultEtagRef.current = newEtag;
              }
              const remoteEncBytes = new Uint8Array(
                await checkRes.arrayBuffer()
              );
              const remoteSeq = extractManifestSeq(remoteEncBytes);
              if (remoteSeq !== null && remoteSeq > baseSeq) {
                const seqKey = getManifestSeqKey(vaultMeta, session.repoId);
                const storedMinSeq =
                  getStoredMinSeq(vaultMeta?.vaultId) ??
                  getStoredMinSeq(session.repoId);
                const remoteLatest = await decryptManifestOffMainThread(
                  masterKey,
                  remoteEncBytes,
                  {
                    vaultId: vaultMeta?.vaultId,
                    repoId: session.repoId,
                    minSeq: storedMinSeq,
                  }
                );
                recordVerifiedManifestSeq(seqKey, remoteLatest.seq);
                lastSyncedManifestRef.current = {
                  seq: remoteLatest.seq ?? remoteSeq,
                  updatedAt: remoteLatest.updatedAt,
                };
                manifestToSave = {
                  ...updater(remoteLatest),
                  seq: (remoteLatest.seq ?? remoteSeq) + 1,
                  updatedAt: new Date().toISOString(),
                };
                latestOptimistic = manifestToSave;
                manifestRef.current = manifestToSave;
                setManifest(manifestToSave);
                onManifestChange(manifestToSave);
              }
            }
          }

          const encrypted = await encryptManifestOffMainThread(
            masterKey,
            manifestToSave,
            { vaultId: vaultMeta?.vaultId, repoId: session.repoId }
          );
          const formData = new FormData();
          formData.append(
            "vaultEnc",
            new Blob([encrypted as Uint8Array<ArrayBuffer>], {
              type: "application/octet-stream",
            }),
            "vault.enc"
          );
          formData.append("commitTitle", commitTitle);
          const res = await fetch("/api/hf/vault", {
            method: "PUT",
            body: formData,
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error ?? m.dashboard.errSyncVault);
          }
          recordVerifiedManifestSeq(session.repoId, manifestToSave.seq);
          lastSyncedManifestRef.current = {
            seq: manifestToSave.seq ?? 0,
            updatedAt: manifestToSave.updatedAt,
          };
          lastVaultEtagRef.current = null;
          void refreshVaultEtag(session.repoId);
          return manifestToSave;
        } catch (err) {
          manifestRef.current = previous;
          setManifest(previous);
          onManifestChange(previous);
          if (historyLabel) {
            historyRef.current = previousHistory;
            setHistory(previousHistory);
          }
          throw err;
        } finally {
          setSyncing(false);
          pendingMutationCountRef.current = Math.max(
            0,
            pendingMutationCountRef.current - 1
          );
          setPendingMutationCount(pendingMutationCountRef.current);
          if (
            pendingMutationCountRef.current === 0 &&
            !isUnloadingRef.current &&
            session.repoId
          ) {
            void clearPendingManifest(session.repoId).catch(() => {});
          }
        }
      });

      persistQueueRef.current = task.then(
        () => {},
        () => {}
      );
      return await task;
    },
    [masterKey, onManifestChange, refreshVaultEtag, session.repoId]
  );

  const handleUndo = useCallback(async () => {
    const prevHistory = historyRef.current;
    const { entry, nextState } = popUndoEntry(prevHistory);
    if (!entry) return;

    playUndoSound();
    historyRef.current = nextState;
    setHistory(nextState);
    setSelectedIds(new Set());

    try {
      await persistManifest(
        () => entry.before,
        formatCommitTitle(settings, "undo", entry.label),
        undefined,
        { skipRemoteMerge: true }
      );
      if (
        currentFolderId &&
        !entry.before.folders.some(
          (f) => f.id === currentFolderId && !f.trashed
        )
      ) {
        navigateTo("drive", null, { replace: true });
      }
      toast.info(t(m.dashboard.toastUndone, { label: entry.label }));
    } catch (err: unknown) {
      historyRef.current = prevHistory;
      setHistory(prevHistory);
      toast.error(m.dashboard.toastUndoErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }, [currentFolderId, m.dashboard.toastNetworkErr, m.dashboard.toastUndoErr, m.dashboard.toastUndone, navigateTo, persistManifest, settings, t]);

  const handleRedo = useCallback(async () => {
    const prevHistory = historyRef.current;
    const { entry, nextState } = popRedoEntry(prevHistory);
    if (!entry) return;

    playRedoSound();
    historyRef.current = nextState;
    setHistory(nextState);
    setSelectedIds(new Set());

    try {
      await persistManifest(
        () => entry.after,
        formatCommitTitle(settings, "redo", entry.label),
        undefined,
        { skipRemoteMerge: true }
      );
      if (
        currentFolderId &&
        !entry.after.folders.some(
          (f) => f.id === currentFolderId && !f.trashed
        )
      ) {
        navigateTo("drive", null, { replace: true });
      }
      toast.info(t(m.dashboard.toastRedone, { label: entry.label }));
    } catch (err: unknown) {
      historyRef.current = prevHistory;
      setHistory(prevHistory);
      toast.error(m.dashboard.toastRedoErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }, [currentFolderId, m.dashboard.toastNetworkErr, m.dashboard.toastRedoErr, m.dashboard.toastRedone, navigateTo, persistManifest, settings, t]);

  async function handleRefreshFromHf() {
    setSyncing(true);
    try {
      const headers: HeadersInit = {};
      if (lastVaultEtagRef.current) {
        headers["If-None-Match"] = lastVaultEtagRef.current;
      }
      const res = await fetch("/api/hf/vault?part=enc", {
        cache: "no-store",
        headers,
      });
      if (res.status === 304) {
        toast.success(m.dashboard.toastVaultSynced, {
          description: m.dashboard.toastVaultSyncedDesc,
        });
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? m.dashboard.errReadRemoteVault);
      }
      const newEtag = res.headers.get("etag");
      if (newEtag) {
        lastVaultEtagRef.current = newEtag;
      }
      const encBytes = new Uint8Array(await res.arrayBuffer());
      const seqKey = getManifestSeqKey(vaultMeta, session.repoId);
      const storedMinSeq =
        getStoredMinSeq(vaultMeta?.vaultId) ?? getStoredMinSeq(session.repoId);
      const effectiveMinSeq =
        storedMinSeq !== undefined
          ? Math.max(manifestRef.current.seq ?? 0, storedMinSeq)
          : manifestRef.current.seq;
      const decrypted = await decryptManifestOffMainThread(masterKey, encBytes, {
        vaultId: vaultMeta?.vaultId,
        repoId: session.repoId,
        minSeq: effectiveMinSeq,
      });
      recordVerifiedManifestSeq(seqKey, decrypted.seq);
      lastSyncedManifestRef.current = {
        seq: decrypted.seq ?? 0,
        updatedAt: decrypted.updatedAt,
      };
      manifestRef.current = decrypted;
      setManifest(decrypted);
      onManifestChange(decrypted);
      historyRef.current = EMPTY_VAULT_HISTORY;
      setHistory(EMPTY_VAULT_HISTORY);
      toast.success(m.dashboard.toastVaultSynced, {
        description: m.dashboard.toastVaultSyncedDesc,
      });
    } catch (err: unknown) {
      toast.error(m.dashboard.toastSyncErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    } finally {
      setSyncing(false);
    }
  }

  // Breadcrumb trail for current folder
  const breadcrumbs = useMemo(() => {
    const trail: VaultFolder[] = [];
    let cursor = currentFolderId;
    const folderMap = new Map(manifest.folders.map((f) => [f.id, f]));
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const folder = folderMap.get(cursor);
      if (!folder) break;
      trail.unshift(folder);
      cursor = folder.parentId;
    }
    return trail;
  }, [currentFolderId, manifest.folders]);

  const folderTreeOptions = useMemo(
    () => getFolderTreeOptions(manifest.folders),
    [manifest.folders]
  );

  // Visible folders & files based on section, folder, search, and sort
  const { visibleFolders, visibleFiles } = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    let folders = manifest.folders.filter((f) => {
      if (section === "trash") return f.trashed;
      if (f.trashed) return false;
      if (query) return f.name.toLowerCase().includes(query);
      if (section === "starred") return f.starred;
      if (section === "recent") return false;
      return f.parentId === currentFolderId;
    });

    let files = manifest.files.filter((f) => {
      if (section === "trash") return f.trashed;
      if (f.trashed) return false;
      if (query) return f.name.toLowerCase().includes(query);
      if (section === "starred") return f.starred;
      if (section === "recent") return true;
      return f.folderId === currentFolderId;
    });

    const dir = sortDir === "asc" ? 1 : -1;

    folders = [...folders].sort((a, b) => {
      if (sortField === "name") return a.name.localeCompare(b.name) * dir;
      return (
        (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) *
        dir
      );
    });

    files = [...files].sort((a, b) => {
      if (section === "recent" && !query) {
        return (
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
      }
      if (sortField === "name") return a.name.localeCompare(b.name) * dir;
      if (sortField === "size") return (a.size - b.size) * dir;
      return (
        (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) *
        dir
      );
    });

    if (section === "recent" && !query) {
      files = files.slice(0, 30);
    }

    return { visibleFolders: folders, visibleFiles: files };
  }, [
    manifest.folders,
    manifest.files,
    section,
    currentFolderId,
    searchQuery,
    sortField,
    sortDir,
  ]);

  const currentFileScope = `${currentFolderId ?? ""}:${section}:${searchQuery}`;
  const fileRenderLimit =
    fileRenderLimitState.scope === currentFileScope
      ? fileRenderLimitState.limit
      : 200;

  const displayedFiles = useMemo(
    () => visibleFiles.slice(0, fileRenderLimit),
    [visibleFiles, fileRenderLimit]
  );
  const remainingFilesCount = Math.max(
    0,
    visibleFiles.length - displayedFiles.length
  );

  const stats = useMemo(() => {
    const activeFiles = manifest.files.filter((f) => !f.trashed);
    const trashCount =
      manifest.files.filter((f) => f.trashed).length +
      manifest.folders.filter((f) => f.trashed).length;
    return {
      activeCount: activeFiles.length,
      trashCount,
    };
  }, [manifest]);

  const hfStorageMetrics = useMemo(() => {
    if (!hfStorage || hfStorage.quotaBytes <= 0) {
      return {
        percentLabel: "0%",
        barWidth: 0,
        barClass: "bg-emerald-500",
        badgeClass: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20",
      };
    }

    const rawPercent = (hfStorage.usedBytes / hfStorage.quotaBytes) * 100;
    const percentLabel =
      hfStorage.usedBytes > 0 && rawPercent < 1
        ? "<1%"
        : `${Math.round(rawPercent)}%`;
    const barWidth =
      hfStorage.usedBytes <= 0
        ? 0
        : Math.min(100, Math.max(2, rawPercent));

    if (rawPercent >= settings.quotas.storageWarningThresholdPct) {
      return {
        percentLabel,
        barWidth,
        barClass: "bg-red-500",
        badgeClass: "text-red-400 bg-red-500/10 border-red-500/25",
      };
    }
    if (rawPercent >= Math.max(40, settings.quotas.storageWarningThresholdPct - 25)) {
      return {
        percentLabel,
        barWidth,
        barClass: "bg-amber-400",
        badgeClass: "text-amber-300 bg-amber-500/10 border-amber-500/25",
      };
    }
    return {
      percentLabel,
      barWidth,
      barClass: "bg-emerald-500",
      badgeClass: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20",
    };
  }, [hfStorage, settings.quotas.storageWarningThresholdPct]);

  const isActiveDatasetPrivate =
    hfStorage?.activeRepoPrivate ?? session.repoPrivate ?? true;

  const hasBusyTransfer = useMemo(
    () =>
      syncing ||
      pendingMutationCount > 0 ||
      deletingBlobsCount > 0 ||
      previewSaving ||
      uploadTasks.some(
        (t) =>
          t.stage === "encrypting" ||
          t.stage === "uploading" ||
          t.stage === "syncing"
      ),
    [
      syncing,
      pendingMutationCount,
      deletingBlobsCount,
      previewSaving,
      uploadTasks,
    ]
  );

  const hasBusyTransferRef = useRef(hasBusyTransfer);
  useEffect(() => {
    hasBusyTransferRef.current = hasBusyTransfer;
  }, [hasBusyTransfer]);

  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (!hasBusyTransferRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    }
    function handlePageHide() {
      isUnloadingRef.current = true;
    }
    function handlePageShow() {
      isUnloadingRef.current = false;
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  const restoredPendingForRepoRef = useRef<string | null>(null);
  useEffect(() => {
    const targetRepoId = session.repoId;
    if (!targetRepoId || restoredPendingForRepoRef.current === targetRepoId) {
      return;
    }
    restoredPendingForRepoRef.current = targetRepoId;
    let active = true;

    async function checkAndRestorePendingManifest() {
      if (!targetRepoId) return;
      try {
        const pending = await getPendingManifest(targetRepoId);
        if (!pending || !active) return;

        let decryptedPending: VaultManifest;
        try {
          decryptedPending = await decryptManifestOffMainThread(
            masterKey,
            pending.encryptedManifest,
            { vaultId: vaultMeta?.vaultId, repoId: targetRepoId }
          );
        } catch {
          if (vaultMeta?.vaultId) {
            try {
              decryptedPending = await decryptManifestOffMainThread(
                masterKey,
                pending.encryptedManifest,
                { repoId: targetRepoId }
              );
            } catch {
              await clearPendingManifest(targetRepoId);
              return;
            }
          } else {
            await clearPendingManifest(targetRepoId);
            return;
          }
        }
        if (!active) return;

        const decision = evaluatePendingManifestRestore(
          manifestRef.current,
          pending,
          decryptedPending
        );

        if (decision.action === "already_synced") {
          await clearPendingManifest(targetRepoId);
          return;
        }

        if (decision.action === "conflict_external") {
          await clearPendingManifest(targetRepoId);
          toast.warning(m.dashboard.toastVaultSynced, {
            description: m.dashboard.toastExternalUpdate,
          });
          return;
        }

        await persistManifest(
          () => decision.manifestToPersist,
          pending.commitTitle,
          undefined,
          { skipRemoteMerge: true }
        );
        if (active) {
          toast.success(m.dashboard.toastVaultSynced, {
            description: m.dashboard.toastRecoveredPending,
          });
        }
      } catch {
        // Ignore restore errors; user keeps the verified remote manifest
      }
    }

    void checkAndRestorePendingManifest();
    return () => {
      active = false;
    };
  }, [masterKey, persistManifest, session.repoId]);

  function openCreateDatasetModal() {
    if (hasBusyTransfer) {
      toast.info(m.dashboard.toastBusyOpTitle, {
        description: m.dashboard.toastBusyOpSwitch,
      });
      return;
    }
    setNewDatasetName("");
    setNewDatasetVisibility("private");
    setDatasetPassword("");
    setDatasetConfirmPassword("");
    setDatasetAckNoRecovery(false);
    setDatasetShowPassword(false);
    setDatasetError(null);
    setModal({ type: "create-dataset" });
  }

  async function handleSelectDataset(dataset: HfDatasetSummary) {
    if (dataset.id === session.repoId) {
      setMobileNavOpen(false);
      return;
    }
    if (hasBusyTransfer) {
      toast.info(m.dashboard.toastBusyOpTitle, {
        description: m.dashboard.toastBusyOpSwitch,
      });
      return;
    }

    if (unlockedRepoIds.includes(dataset.id)) {
      setSwitchingDatasetId(dataset.id);
      try {
        const switched = await onSwitchToUnlockedVault(dataset.id);
        if (switched) {
          previewCache.clear();
          setMobileNavOpen(false);
          toast.success(m.dashboard.toastDriveSwitchedTitle, {
            description: t(m.dashboard.toastActiveDatasetDesc, { id: dataset.id }),
          });
          return;
        }
      } catch (err: unknown) {
        toast.error(m.dashboard.toastSwitchDriveErrTitle, {
          description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
        });
        return;
      } finally {
        setSwitchingDatasetId(null);
      }
    }

    setDatasetPassword("");
    setDatasetConfirmPassword("");
    setDatasetAckNoRecovery(false);
    setDatasetShowPassword(false);
    setDatasetError(null);
    setUnlockTargetMeta(null);
    setUnlockTargetChecking(true);
    setMobileNavOpen(false);
    setModal({ type: "unlock-dataset", dataset });

    try {
      const res = await fetch(
        `/api/hf/vault?part=meta&repoId=${encodeURIComponent(dataset.id)}`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? m.dashboard.errQueryVault);
      }
      setUnlockTargetMeta(data.exists ? VaultMetaSchema.parse(data.meta) : null);
    } catch (err: unknown) {
      setDatasetError(
        err instanceof Error ? err.message : m.dashboard.errVerifyVault
      );
    } finally {
      setUnlockTargetChecking(false);
    }
  }

  async function handleCreateDatasetSubmit(e: React.FormEvent) {
    e.preventDefault();
    setDatasetError(null);

    const slug = newDatasetName.trim();
    if (!REPO_NAME_REGEX.test(slug)) {
      setDatasetError(m.dashboard.errInvalidDatasetName);
      return;
    }
    if (datasetPassword.length < 8) {
      setDatasetError(m.dashboard.errPasswordMin);
      return;
    }
    if (datasetPassword !== datasetConfirmPassword) {
      setDatasetError(m.dashboard.errPasswordsMismatch);
      return;
    }
    if (!datasetAckNoRecovery) {
      setDatasetError(m.dashboard.errAckNoRecovery);
      return;
    }

    setDatasetBusy(true);
    try {
      const createRes = await fetch("/api/hf/datasets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: slug,
          visibility: newDatasetVisibility,
        }),
      });
      const createData = await createRes.json();
      if (!createRes.ok) {
        throw new Error(
          createData.error ?? "No se pudo crear el dataset en Hugging Face."
        );
      }
      const created: HfDatasetSummary = createData.dataset;

      const salt = generateSalt(16);
      const meta: VaultMeta = NewVaultMetaSchema.parse({
        version: 1,
        kdf: "PBKDF2-SHA256",
        iterations: DEFAULT_KDF_ITERATIONS,
        salt: toBase64(salt),
        createdAt: new Date().toISOString(),
        vaultId: globalThis.crypto.randomUUID(),
      });
      const key = await deriveMasterKey(datasetPassword, salt, meta.iterations);
      const emptyManifest = createEmptyManifest();
      const encrypted = await encryptManifestOffMainThread(key, emptyManifest, {
        vaultId: meta.vaultId,
        repoId: created.id,
      });

      const formData = new FormData();
      formData.append(
        "vaultEnc",
        new Blob([encrypted as Uint8Array<ArrayBuffer>], {
          type: "application/octet-stream",
        }),
        "vault.enc"
      );
      formData.append("meta", JSON.stringify(meta));
      formData.append("repoId", created.id);
      formData.append(
        "commitTitle",
        formatCommitTitle(settings, "init_vault")
      );

      const vaultRes = await fetch("/api/hf/vault", {
        method: "PUT",
        body: formData,
      });
      const vaultData = await vaultRes.json();
      if (!vaultRes.ok) {
        throw new Error(
          vaultData.error ?? m.dashboard.errInitVault
        );
      }
      recordVerifiedManifestSeq(created.id, emptyManifest.seq);

      previewCache.clear();
      await onActivateVault({
        repoId: created.id,
        repoPrivate: created.private,
        key,
        meta,
        manifest: emptyManifest,
      });

      setDatasetPassword("");
      setDatasetConfirmPassword("");
      setModal({ type: "none" });
      toast.success(
        created.private
          ? m.dashboard.toastPrivateDatasetCreated
          : m.dashboard.toastPublicDatasetCreated,
        {
          description: created.id,
        }
      );
    } catch (err: unknown) {
      setDatasetError(
        err instanceof Error ? err.message : "Error al crear el dataset."
      );
    } finally {
      setDatasetBusy(false);
    }
  }

  async function handleUnlockDatasetSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (modal.type !== "unlock-dataset") return;
    setDatasetError(null);

    const target = modal.dataset;
    if (!datasetPassword) {
      setDatasetError(m.dashboard.errEnterPassword);
      return;
    }

    if (!unlockTargetMeta) {
      if (datasetPassword.length < 8) {
        setDatasetError(m.dashboard.errPasswordMin);
        return;
      }
      if (datasetPassword !== datasetConfirmPassword) {
        setDatasetError(m.dashboard.errPasswordsMismatch);
        return;
      }
    }

    setDatasetBusy(true);
    try {
      if (unlockTargetMeta) {
        const salt = fromBase64(unlockTargetMeta.salt);
        const [key, encRes] = await Promise.all([
          deriveMasterKey(datasetPassword, salt, unlockTargetMeta.iterations),
          fetch(
            `/api/hf/vault?part=enc&repoId=${encodeURIComponent(target.id)}`,
            { cache: "no-store" }
          ),
        ]);
        if (!encRes.ok) {
          const errData = await encRes.json().catch(() => ({}));
          throw new Error(
            errData.error ?? m.dashboard.errDownloadEncryptedIndex
          );
        }
        const encBytes = new Uint8Array(await encRes.arrayBuffer());
        const { manifest: decryptedManifest, meta: resolvedMeta } =
          await decryptVaultManifestWithFallback({
            key,
            encBytes,
            meta: unlockTargetMeta,
            repoId: target.id,
            username: session.username,
          });

        previewCache.clear();
        await onActivateVault({
          repoId: target.id,
          repoPrivate: target.private,
          key,
          meta: resolvedMeta,
          manifest: decryptedManifest,
        });
      } else {
        const salt = generateSalt(16);
        const meta: VaultMeta = NewVaultMetaSchema.parse({
          version: 1,
          kdf: "PBKDF2-SHA256",
          iterations: DEFAULT_KDF_ITERATIONS,
          salt: toBase64(salt),
          createdAt: new Date().toISOString(),
          vaultId: globalThis.crypto.randomUUID(),
        });
        const key = await deriveMasterKey(
          datasetPassword,
          salt,
          meta.iterations
        );
        const emptyManifest = createEmptyManifest();
        const encrypted = await encryptManifestOffMainThread(
          key,
          emptyManifest,
          { vaultId: meta.vaultId, repoId: target.id }
        );

        const formData = new FormData();
        formData.append(
          "vaultEnc",
          new Blob([encrypted as Uint8Array<ArrayBuffer>], {
            type: "application/octet-stream",
          }),
          "vault.enc"
        );
        formData.append("meta", JSON.stringify(meta));
        formData.append("repoId", target.id);
        formData.append(
          "commitTitle",
          formatCommitTitle(settings, "init_vault")
        );

        const res = await fetch("/api/hf/vault", {
          method: "PUT",
          body: formData,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            data.error ?? m.dashboard.errInitVault
          );
        }
        recordVerifiedManifestSeq(
          getManifestSeqKey(meta, target.id),
          emptyManifest.seq
        );

        previewCache.clear();
        await onActivateVault({
          repoId: target.id,
          repoPrivate: target.private,
          key,
          meta,
          manifest: emptyManifest,
        });
      }

      setDatasetPassword("");
      setDatasetConfirmPassword("");
      setModal({ type: "none" });
      toast.success(m.dashboard.toastDriveUnlockedTitle, {
        description: t(m.dashboard.toastActiveDatasetDesc, { id: target.id }),
      });
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "OperationError") {
        setDatasetError(m.dashboard.errWrongPassword);
      } else {
        setDatasetError(
          getFriendlyErrorMessage(err, m.dashboard.errVerifyVault, locale)
        );
      }
    } finally {
      setDatasetBusy(false);
    }
  }

  function openDeleteDatasetModal(dataset: HfDatasetSummary) {
    if (hasBusyTransfer) {
      toast.info(m.dashboard.toastBusyOpTitle, {
        description: m.dashboard.toastBusyOpDelete,
      });
      return;
    }
    setDatasetPassword("");
    setDatasetShowPassword(false);
    setDatasetError(null);
    setDeleteDatasetConfirmChecked(false);
    setMobileNavOpen(false);
    setModal({ type: "delete-dataset", dataset });
  }

  async function handleDeleteDatasetSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (modal.type !== "delete-dataset") return;
    setDatasetError(null);

    if (!deleteDatasetConfirmChecked) {
      setDatasetError(m.dashboard.errAckDeleteDataset);
      return;
    }
    if (!datasetPassword) {
      setDatasetError(m.dashboard.errEnterDatasetPassword);
      return;
    }

    const target = modal.dataset;
    setDatasetBusy(true);
    try {
      const metaRes = await fetch(
        `/api/hf/vault?part=meta&repoId=${encodeURIComponent(target.id)}`,
        { cache: "no-store" }
      );
      const metaData = await metaRes.json();
      if (!metaRes.ok) {
        throw new Error(metaData.error ?? m.dashboard.errQueryVault);
      }

      if (metaData.exists && metaData.meta) {
        const meta = VaultMetaSchema.parse(metaData.meta);
        const salt = fromBase64(meta.salt);
        const [key, encRes] = await Promise.all([
          deriveMasterKey(datasetPassword, salt, meta.iterations),
          fetch(
            `/api/hf/vault?part=enc&repoId=${encodeURIComponent(target.id)}`,
            { cache: "no-store" }
          ),
        ]);
        if (!encRes.ok) {
          const errData = await encRes.json().catch(() => ({}));
          throw new Error(
            errData.error ?? m.dashboard.errDownloadIndex
          );
        }
        const encBytes = new Uint8Array(await encRes.arrayBuffer());
        await decryptVaultManifestWithFallback({
          key,
          encBytes,
          meta,
          repoId: target.id,
          username: session.username,
          skipMigration: true,
        });
      }

      const delRes = await fetch("/api/hf/datasets", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoId: target.id }),
      });
      const delData = await delRes.json();
      if (!delRes.ok) {
        throw new Error(
          delData.error ?? "No se pudo eliminar el dataset en Hugging Face."
        );
      }
      clearStoredMinSeq(target.id);
      void clearPendingManifest(target.id).catch(() => {});

      const remainingDatasets = datasets.filter((d) => d.id !== target.id);
      setDatasets(remainingDatasets);
      setDatasetPassword("");
      setDeleteDatasetConfirmChecked(false);
      setModal({ type: "none" });
      toast.success(m.dashboard.toastDatasetDeleted, {
        description: t(m.dashboard.toastDatasetDeletedDesc, { id: target.id }),
      });
      void refreshHfStorage();
      await onVaultDeleted(target.id, remainingDatasets[0]?.id);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "OperationError") {
        setDatasetError(m.dashboard.errWrongPassword);
      } else {
        setDatasetError(
          getFriendlyErrorMessage(err, m.dashboard.errVerifyVault, locale)
        );
      }
    } finally {
      setDatasetBusy(false);
    }
  }

  // Marquee rubber-band selection handler on empty explorer background
  function handleMainPointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || modal.type !== "none") return;

    const mainEl = mainScrollRef.current;
    if (!mainEl) return;

    // Ignore clicks on scrollbars
    const mainRect = mainEl.getBoundingClientRect();
    if (
      e.clientX > mainRect.left + mainEl.clientWidth ||
      e.clientY > mainRect.top + mainEl.clientHeight
    ) {
      return;
    }

    const target = e.target as HTMLElement;
    if (
      target.closest(
        "button, a, input, textarea, [data-sel-key], [data-no-marquee]"
      )
    ) {
      return;
    }

    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (e.pointerType === "touch") {
      const startX = e.clientX;
      const startY = e.clientY;
      const startScrollTop = mainEl.scrollTop;
      const startScrollLeft = mainEl.scrollLeft;
      let moved = false;

      function onTouchMove(moveEvent: PointerEvent) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 7) {
          moved = true;
        }
      }

      function onTouchEnd(endEvent: PointerEvent) {
        window.removeEventListener("pointermove", onTouchMove);
        window.removeEventListener("pointerup", onTouchEnd);
        window.removeEventListener("pointercancel", onTouchEnd);
        if (
          endEvent.type === "pointerup" &&
          !moved &&
          mainEl &&
          mainEl.scrollTop === startScrollTop &&
          mainEl.scrollLeft === startScrollLeft &&
          !additive
        ) {
          setSelectedIds(new Set());
        }
      }

      window.addEventListener("pointermove", onTouchMove);
      window.addEventListener("pointerup", onTouchEnd);
      window.addEventListener("pointercancel", onTouchEnd);
      return;
    }

    const initialSelection = additive
      ? new Set(selectedIds)
      : new Set<string>();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startContentX = e.clientX - mainRect.left + mainEl.scrollLeft;
    const startContentY = e.clientY - mainRect.top + mainEl.scrollTop;

    const selectableNodes = Array.from(
      mainEl.querySelectorAll<HTMLElement>("[data-sel-key]")
    );

    let currentClientX = startClientX;
    let currentClientY = startClientY;
    let hasDragged = false;
    let rafId: number | null = null;

    function updateMarquee() {
      if (!mainEl) return;
      const rect = mainEl.getBoundingClientRect();
      const currContentX = currentClientX - rect.left + mainEl.scrollLeft;
      const currContentY = currentClientY - rect.top + mainEl.scrollTop;

      const boxLeft = Math.max(0, Math.min(startContentX, currContentX));
      const boxTop = Math.max(0, Math.min(startContentY, currContentY));
      const boxRight = Math.max(startContentX, currContentX);
      const boxBottom = Math.max(startContentY, currContentY);

      setMarqueeBox({
        left: boxLeft,
        top: boxTop,
        width: boxRight - boxLeft,
        height: boxBottom - boxTop,
      });

      // Convert box to viewport coordinates for crisp AABB intersection
      const vLeft = Math.min(startClientX, currentClientX);
      const vTop = Math.min(startClientY, currentClientY);
      const vRight = Math.max(startClientX, currentClientX);
      const vBottom = Math.max(startClientY, currentClientY);

      const nextSelected = new Set(initialSelection);
      for (const itemEl of selectableNodes) {
        const key = itemEl.dataset.selKey;
        if (!key) continue;
        const itemRect = itemEl.getBoundingClientRect();
        const intersects =
          vLeft < itemRect.right &&
          vRight > itemRect.left &&
          vTop < itemRect.bottom &&
          vBottom > itemRect.top;

        if (intersects) {
          if (additive && initialSelection.has(key)) {
            nextSelected.delete(key);
          } else {
            nextSelected.add(key);
          }
        }
      }
      setSelectedIds(nextSelected);
    }

    function autoScrollLoop() {
      if (!hasDragged || !mainEl) return;
      const rect = mainEl.getBoundingClientRect();
      const edge = 42;
      let scrolled = false;
      if (currentClientY < rect.top + edge) {
        mainEl.scrollTop -= 10;
        scrolled = true;
      } else if (currentClientY > rect.bottom - edge) {
        mainEl.scrollTop += 10;
        scrolled = true;
      }
      if (scrolled) {
        updateMarquee();
      }
      rafId = requestAnimationFrame(autoScrollLoop);
    }

    function onPointerMove(moveEvent: PointerEvent) {
      currentClientX = moveEvent.clientX;
      currentClientY = moveEvent.clientY;
      const dx = currentClientX - startClientX;
      const dy = currentClientY - startClientY;

      if (!hasDragged && Math.hypot(dx, dy) > 5) {
        hasDragged = true;
        document.body.classList.add("select-none");
        rafId = requestAnimationFrame(autoScrollLoop);
      }

      if (hasDragged) {
        updateMarquee();
      }
    }

    function onPointerUp() {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.classList.remove("select-none");
      setMarqueeBox(null);

      if (hasDragged) {
        suppressClickAfterMarqueeRef.current = true;
        setTimeout(() => {
          suppressClickAfterMarqueeRef.current = false;
        }, 80);
      } else if (!additive) {
        setSelectedIds(new Set());
      }
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  }

  function highlightNewItem(id: string) {
    setRecentlyCreatedId(id);
    setTimeout(() => {
      setRecentlyCreatedId((curr) => (curr === id ? null : curr));
    }, 1800);
  }

  // Upload & Encrypt files
  const cancelUploadTask = useCallback((taskId: string) => {
    cancelledUploadIdsRef.current.add(taskId);
    uploadCancelMapRef.current.get(taskId)?.();
    setUploadTasks((prev) =>
      prev.map((t) =>
        t.id === taskId ? { ...t, stage: "error", error: "Subida cancelada." } : t
      )
    );
  }, []);

  const dismissUploadTask = useCallback((taskId: string) => {
    setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
  }, []);

  const dismissUploadQueue = useCallback(() => {
    setUploadTasks((prev) => {
      const active = prev.filter(
        (t) =>
          t.stage === "encrypting" ||
          t.stage === "uploading" ||
          t.stage === "syncing"
      );
      if (active.length === 0) {
        return [];
      }
      setUploadQueueMinimized(true);
      return active;
    });
  }, []);

  async function handleUploadFiles(fileList: FileList | File[]) {
    const scan = extractFolderUploadFromFileList(fileList);
    await executeUploadScan(scan);
  }

  async function handleDropUpload(
    entries: FileSystemEntry[],
    fallbackFiles: File[]
  ) {
    try {
      const scan = await scanDroppedEntries(entries, fallbackFiles);
      await executeUploadScan(scan);
    } catch (err: unknown) {
      toast.error(m.dashboard.toastDropScanErr, {
        description:
          err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function executeUploadScan(scan: DroppedUploadScan) {
    if (scan.files.length === 0 && scan.directories.length === 0) return;

    const targetFolderId = section === "drive" ? currentFolderId : null;
    const plan = buildFolderUploadPlan({
      scan,
      existingFolders: manifestRef.current.folders,
      existingFiles: manifestRef.current.files,
      targetFolderId,
      defaultFolderColor: FOLDER_COLORS[0].value,
    });

    const queuedEntries = plan.queuedFiles;
    const uploadedRecords: VaultFile[] = [];

    if (queuedEntries.length > 0) {
      setUploadQueueMinimized(false);
      setUploadTasks((prev) => [
        ...prev,
        ...queuedEntries.map(({ file, displayPath, taskId }) => ({
          id: taskId,
          fileName: displayPath,
          size: file.size,
          stage: "encrypting" as const,
          progress: 0,
        })),
      ]);
    }

    const UPLOAD_CONCURRENCY = 2;
    let nextQueueIdx = 0;

    async function processOneUpload() {
      while (true) {
        const idx = nextQueueIdx++;
        if (idx >= queuedEntries.length) break;
        const { file, uniqueName, folderId: fileFolderId, taskId } =
          queuedEntries[idx];

        if (cancelledUploadIdsRef.current.has(taskId)) {
          cancelledUploadIdsRef.current.delete(taskId);
          setUploadTasks((prev) =>
            prev.map((t) =>
              t.id === taskId
                ? { ...t, stage: "error", error: "Subida cancelada." }
                : t
            )
          );
          continue;
        }

        try {
          const commitTitle = formatCommitTitle(
            settings,
            "upload_blob",
            taskId
          );

          if (file.size > MULTIPART_PART_SIZE_BYTES) {
            const repoId = session.repoId ?? "";
            const matchingSession = repoId
              ? await findMatchingResumableSession(repoId, file)
              : null;
            const abortController = new AbortController();
            uploadCancelMapRef.current.set(taskId, () =>
              abortController.abort()
            );

            const record = await uploadLargeFileMultipart({
              file,
              repoId,
              uniqueName: matchingSession?.fileName ?? uniqueName,
              folderId: matchingSession?.folderId ?? fileFolderId,
              masterKey,
              commitTitle,
              existingSession: matchingSession,
              signal: abortController.signal,
              onProgress: (info) => {
                setUploadTasks((prev) =>
                  prev.map((t) =>
                    t.id === taskId
                      ? {
                          ...t,
                          stage: info.stage,
                          progress: info.progress,
                          bytesUploaded: info.bytesUploaded,
                          currentPart: info.currentPart,
                          totalParts: info.totalParts,
                          speedBps: info.speedBps,
                          etaSeconds: info.etaSeconds,
                          isMultipart: true,
                        }
                      : t
                  )
                );
              },
            });
            uploadedRecords.push(record);
            void refreshResumableSessions();
          } else if (file.size > DIRECT_S3_SINGLE_THRESHOLD_BYTES) {
            const abortController = new AbortController();
            uploadCancelMapRef.current.set(taskId, () =>
              abortController.abort()
            );

            const record = await uploadSingleBlobDirectToS3({
              file,
              uniqueName,
              folderId: fileFolderId,
              masterKey,
              commitTitle,
              signal: abortController.signal,
              onProgress: (info) => {
                setUploadTasks((prev) =>
                  prev.map((t) =>
                    t.id === taskId
                      ? {
                          ...t,
                          stage: info.stage,
                          progress: info.progress,
                          bytesUploaded: info.bytesUploaded,
                          speedBps: info.speedBps,
                          etaSeconds: info.etaSeconds,
                        }
                      : t
                  )
                );
              },
            });
            uploadedRecords.push(record);
          } else {
            const blobId = crypto.randomUUID();
            const encryptAbort = new AbortController();
            uploadCancelMapRef.current.set(taskId, () => encryptAbort.abort());

            const { encryptFileToBlobOffMainThread } = await import(
              "@/lib/crypto/file-worker-client"
            );
            const encryptedBlob = await encryptFileToBlobOffMainThread(
              masterKey,
              file,
              blobId,
              (pct) => {
                setUploadTasks((prev) =>
                  prev.map((t) =>
                    t.id === taskId
                      ? {
                          ...t,
                          stage: "encrypting",
                          progress: Math.min(20, Math.round(pct * 0.2)),
                        }
                      : t
                  )
                );
              },
              encryptAbort.signal
            );

            if (cancelledUploadIdsRef.current.has(taskId)) {
              throw new Error(m.dashboard.errUploadCancelled);
            }

            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId ? { ...t, stage: "uploading", progress: 20 } : t
              )
            );

            const smallCommitTitle = formatCommitTitle(
              settings,
              "upload_blob",
              blobId
            );

            await new Promise<void>((resolve, reject) => {
              const xhr = new XMLHttpRequest();
              uploadCancelMapRef.current.set(taskId, () => xhr.abort());
              xhr.open("POST", "/api/hf/blob");
              xhr.setRequestHeader("Content-Type", "application/octet-stream");
              xhr.setRequestHeader("X-Blob-Id", blobId);
              xhr.setRequestHeader("X-Commit-Title", smallCommitTitle);
              xhr.setRequestHeader("X-Stream-Progress", "1");

              let processedOffset = 0;
              let sawDone = false;
              let streamError: string | null = null;

              const updateUploadProgress = (nextPct: number) => {
                setUploadTasks((prev) =>
                  prev.map((t) =>
                    t.id === taskId
                      ? {
                          ...t,
                          stage: "uploading",
                          progress: Math.max(t.progress, nextPct),
                        }
                      : t
                  )
                );
              };

              const consumeStreamLines = (flushRemainder = false) => {
                const chunk = xhr.responseText.slice(processedOffset);
                if (!chunk) return;
                const lastNewline = chunk.lastIndexOf("\n");
                const completePart = flushRemainder
                  ? chunk
                  : lastNewline >= 0
                    ? chunk.slice(0, lastNewline + 1)
                    : "";
                if (!completePart) return;
                processedOffset += completePart.length;

                for (const rawLine of completePart.split("\n")) {
                  const line = rawLine.trim();
                  if (!line) continue;
                  try {
                    const event = JSON.parse(line) as
                      | { type: "progress"; progress: number }
                      | { type: "done"; ok: boolean; blobId?: string }
                      | { type: "error"; error?: string };
                    if (
                      event.type === "progress" &&
                      typeof event.progress === "number"
                    ) {
                      const hfPct = Math.min(
                        99,
                        Math.max(30, 30 + Math.round(event.progress * 69))
                      );
                      updateUploadProgress(hfPct);
                    } else if (event.type === "done" && event.ok) {
                      sawDone = true;
                    } else if (event.type === "error") {
                      streamError =
                        event.error ?? "Fallo al subir blob cifrado.";
                    }
                  } catch {
                    // Ignore malformed partial line
                  }
                }
              };

              xhr.upload.onprogress = (ev) => {
                if (!ev.lengthComputable || ev.total <= 0) return;
                const localPct = Math.min(
                  30,
                  Math.max(20, 20 + Math.round((ev.loaded / ev.total) * 10))
                );
                updateUploadProgress(localPct);
              };
              xhr.onprogress = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                  consumeStreamLines(false);
                }
              };
              xhr.onload = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                  consumeStreamLines(true);
                  if (streamError) {
                    reject(new Error(streamError));
                    return;
                  }
                  if (sawDone) {
                    resolve();
                    return;
                  }
                  reject(
                    new Error(m.dashboard.errUploadInterrupted)
                  );
                  return;
                }
                try {
                  const data = JSON.parse(xhr.responseText);
                  reject(
                    new Error(data.error ?? m.dashboard.errUploadBlobFailed)
                  );
                } catch {
                  reject(new Error(m.dashboard.errUploadBlobFailed));
                }
              };
              xhr.onerror = () => {
                reject(new Error(m.dashboard.errUploadBlobNetwork));
              };
              xhr.onabort = () => {
                reject(new Error(m.dashboard.errUploadCancelled));
              };
              xhr.send(encryptedBlob);
            });

            const extMatch = uniqueName.match(/(\.[^.]+)$/);
            const now = new Date().toISOString();

            const record: VaultFile = {
              id: crypto.randomUUID(),
              blobId,
              cipherFormat: "CF02",
              name: uniqueName,
              extension: extMatch ? extMatch[1].toLowerCase() : "",
              mimeType: file.type || "application/octet-stream",
              size: file.size,
              encryptedSize: encryptedBlob.size,
              folderId: fileFolderId,
              starred: false,
              trashed: false,
              createdAt: now,
              updatedAt: now,
            };
            uploadedRecords.push(record);
          }

          setUploadTasks((prev) =>
            prev.map((t) =>
              t.id === taskId ? { ...t, stage: "done", progress: 100 } : t
            )
          );
        } catch (err: unknown) {
          const msg = getFriendlyErrorMessage(err, "Error de subida.");
          setUploadTasks((prev) =>
            prev.map((t) =>
              t.id === taskId ? { ...t, stage: "error", error: msg } : t
            )
          );
          if (!cancelledUploadIdsRef.current.has(taskId)) {
            toast.error(t(m.dashboard.toastUploadFileErr, { name: file.name }), {
              description: msg,
            });
          }
        } finally {
          uploadCancelMapRef.current.delete(taskId);
          cancelledUploadIdsRef.current.delete(taskId);
        }
      }
    }

    if (queuedEntries.length > 0) {
      await Promise.all(
        Array.from(
          { length: Math.min(UPLOAD_CONCURRENCY, queuedEntries.length) },
          () => processOneUpload()
        )
      );
    }

    const foldersToPersist = selectFoldersToPersist(plan, uploadedRecords);
    const shouldPersist =
      uploadedRecords.length > 0 ||
      (queuedEntries.length === 0 && foldersToPersist.length > 0);

    if (shouldPersist) {
      try {
        await persistManifest(
          (curr) => ({
            ...curr,
            folders:
              foldersToPersist.length > 0
                ? [...curr.folders, ...foldersToPersist]
                : curr.folders,
            files:
              uploadedRecords.length > 0
                ? [...curr.files, ...uploadedRecords]
                : curr.files,
          }),
          formatCommitTitle(
            settings,
            "add_files",
            foldersToPersist.length > 0
              ? `${foldersToPersist.length} carpeta(s), ${uploadedRecords.length} archivo(s)`
              : `${uploadedRecords.length} archivo(s)`
          ),
          foldersToPersist.length > 0
            ? "importar carpeta"
            : uploadedRecords.length === 1
              ? "subir archivo"
              : "subir archivos"
        );
        if (foldersToPersist.length > 0) {
          highlightNewItem(foldersToPersist[0].id);
        } else if (uploadedRecords.length > 0) {
          highlightNewItem(uploadedRecords[uploadedRecords.length - 1].id);
        }

        if (foldersToPersist.length > 0 && uploadedRecords.length > 0) {
          toast.success(
            t(m.dashboard.toastFolderAndFilesUploaded, {
              folders: foldersToPersist.length,
              files: uploadedRecords.length,
            }),
            { description: m.dashboard.toastBackupUpdatedDesc }
          );
        } else if (foldersToPersist.length > 0) {
          toast.success(
            t(m.dashboard.toastFoldersImported, {
              folders: foldersToPersist.length,
            }),
            { description: m.dashboard.toastBackupUpdatedDesc }
          );
        } else {
          toast.success(
            uploadedRecords.length === 1
              ? m.dashboard.toastFileEncryptedUploaded
              : t(m.dashboard.toastFilesEncryptedUploaded, {
                  count: uploadedRecords.length,
                }),
            {
              description: m.dashboard.toastBackupUpdatedDesc,
            }
          );
        }
        void refreshHfStorage();
        void refreshDatasets();
      } catch (err: unknown) {
        toast.error(m.dashboard.toastIndexUpdateErr, {
          description:
            err instanceof Error ? err.message : m.dashboard.toastTrySyncDesc,
        });
      }
    }

    setTimeout(() => {
      setUploadTasks((prev) => prev.filter((t) => t.stage !== "done"));
    }, 3500);
  }

  async function handleDownloadFile(file: VaultFile) {
    try {
      if (
        isMultipartFile(file) ||
        file.size > STREAM_DOWNLOAD_THRESHOLD_BYTES ||
        file.size > MAX_PREVIEW_SIZE_BYTES
      ) {
        toast.info(m.dashboard.toastStreamDownloadStart, {
          description: file.name,
        });
        await downloadFileStreaming(file, masterKey);
        toast.success(m.dashboard.toastDownloadComplete, { description: file.name });
        return;
      }

      const cached = previewCache.get(file.blobId);
      let plainBytes = cached?.plainBytes;

      if (!plainBytes) {
        toast.info(m.dashboard.toastDecryptingFile, {
          description: file.name,
        });
        const entry = await previewCache.getOrLoad(file, masterKey);
        plainBytes = entry.plainBytes;
      }

      const copy = new Uint8Array(plainBytes.byteLength);
      copy.set(plainBytes);
      const blob = new Blob([copy], {
        type: file.mimeType || "application/octet-stream",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      toast.error(m.dashboard.toastDownloadErr, {
        description:
          err instanceof Error ? err.message : m.dashboard.errCouldNotDecrypt,
      });
    }
  }

  function triggerModalValidationError(message: string) {
    setModalError(message);
    setModalShaking(true);
    setTimeout(() => setModalShaking(false), 260);
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    const name = folderNameInput.trim();
    if (!name) {
      triggerModalValidationError(m.dashboard.errEnterFolderName);
      return;
    }

    const targetParentId = section === "drive" ? currentFolderId : null;
    if (
      hasDuplicateFolderName(manifestRef.current.folders, name, targetParentId)
    ) {
      triggerModalValidationError(
        t(m.dashboard.errDuplicateFolder, { name })
      );
      return;
    }

    const now = new Date().toISOString();
    const newFolder: VaultFolder = {
      id: crypto.randomUUID(),
      name,
      parentId: targetParentId,
      color: folderColorInput,
      starred: false,
      trashed: false,
      createdAt: now,
      updatedAt: now,
    };

    // Close modal immediately and update optimistically with rollback on failure
    setModal({ type: "none" });
    setModalError(null);
    setFolderNameInput("");
    highlightNewItem(newFolder.id);

    try {
      await persistManifest(
        (curr) => ({ ...curr, folders: [...curr.folders, newFolder] }),
        formatCommitTitle(settings, "create_folder"),
        "crear carpeta"
      );
      toast.success(m.dashboard.toastFolderCreated, { description: name });
    } catch (err: unknown) {
      toast.error(m.dashboard.toastCreateFolderErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (modal.type !== "rename") return;
    const name = folderNameInput.trim();
    if (!name) {
      triggerModalValidationError(m.dashboard.errEmptyName);
      return;
    }

    if (modal.kind === "folder") {
      const targetFolder = manifestRef.current.folders.find(
        (f) => f.id === modal.id
      );
      const parentId = targetFolder?.parentId ?? null;
      if (
        hasDuplicateFolderName(
          manifestRef.current.folders,
          name,
          parentId,
          modal.id
        )
      ) {
        triggerModalValidationError(
          t(m.dashboard.errDuplicateFolder, { name })
        );
        return;
      }
    } else {
      const targetFile = manifestRef.current.files.find(
        (f) => f.id === modal.id
      );
      const folderId = targetFile?.folderId ?? null;
      if (
        hasDuplicateFileName(
          manifestRef.current.files,
          name,
          folderId,
          modal.id
        )
      ) {
        triggerModalValidationError(
          t(m.dashboard.errDuplicateFile, { name })
        );
        return;
      }
    }

    const renameKind = modal.kind;
    const renameId = modal.id;
    const nextColor = folderColorInput;
    const now = new Date().toISOString();

    // Close modal immediately and apply optimistic update
    setModal({ type: "none" });
    setModalError(null);

    try {
      await persistManifest(
        (curr) =>
          renameKind === "folder"
            ? {
                ...curr,
                folders: curr.folders.map((f) =>
                  f.id === renameId
                    ? { ...f, name, color: nextColor, updatedAt: now }
                    : f
                ),
              }
            : {
                ...curr,
                files: curr.files.map((f) =>
                  f.id === renameId ? { ...f, name, updatedAt: now } : f
                ),
              },
        formatCommitTitle(settings, "rename_item"),
        "renombrar"
      );
      toast.success(m.dashboard.toastItemUpdated);
    } catch (err: unknown) {
      toast.error(m.dashboard.toastRenameErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function handleToggleStar(kind: "file" | "folder", id: string) {
    const currentStarred =
      kind === "folder"
        ? manifestRef.current.folders.find((f) => f.id === id)?.starred ?? false
        : manifestRef.current.files.find((f) => f.id === id)?.starred ?? false;
    playStarSound(!currentStarred);

    try {
      await persistManifest(
        (curr) =>
          kind === "folder"
            ? {
                ...curr,
                folders: curr.folders.map((f) =>
                  f.id === id ? { ...f, starred: !f.starred } : f
                ),
              }
            : {
                ...curr,
                files: curr.files.map((f) =>
                  f.id === id ? { ...f, starred: !f.starred } : f
                ),
              },
        formatCommitTitle(settings, "toggle_star"),
        "favorito"
      );
    } catch (err: unknown) {
      toast.error(m.dashboard.toastStarErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function executeTrashItems(
    items: Array<{ kind: "file" | "folder"; id: string }>,
    trashed: boolean
  ) {
    const fileIds = new Set(
      items.filter((i) => i.kind === "file").map((i) => i.id)
    );
    const folderIds = new Set(
      items.filter((i) => i.kind === "folder").map((i) => i.id)
    );

    setSelectedIds(new Set());
    if (trashed) {
      playTrashSound();
    } else {
      playRestoreSound();
    }
    try {
      const now = new Date().toISOString();
      await persistManifest(
        (curr) => ({
          ...curr,
          folders: curr.folders.map((f) =>
            folderIds.has(f.id) ? { ...f, trashed, updatedAt: now } : f
          ),
          files: curr.files.map((f) =>
            fileIds.has(f.id) ? { ...f, trashed, updatedAt: now } : f
          ),
        }),
        formatCommitTitle(
          settings,
          trashed ? "trash_items" : "restore_items"
        ),
        trashed ? "mover a papelera" : "restaurar"
      );
      toast.info(trashed ? m.dashboard.toastMovedToTrash : m.dashboard.toastItemsRestored);
    } catch (err: unknown) {
      toast.error(m.dashboard.toastTrashErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function handleTrashItems(
    items: Array<{ kind: "file" | "folder"; id: string }>,
    trashed: boolean
  ) {
    if (trashed && settings.notifications.confirmBeforeTrash && items.length > 0) {
      setModal({ type: "confirm-trash", items });
      return;
    }
    await executeTrashItems(items, trashed);
  }

  function requestPermanentDelete(
    items: Array<{ kind: "file" | "folder"; id: string }>,
    isEmptyTrash = false
  ) {
    if (items.length === 0) return;
    setModal({
      type: "confirm-permanent-delete",
      items,
      isEmptyTrash,
    });
  }

  async function handlePermanentDelete(
    items: Array<{ kind: "file" | "folder"; id: string }>
  ) {
    playPermanentDeleteSound();
    const directFileIds = new Set(
      items.filter((i) => i.kind === "file").map((i) => i.id)
    );
    const rootFolderIds = new Set(
      items.filter((i) => i.kind === "folder").map((i) => i.id)
    );

    const allFolderIds = new Set(rootFolderIds);
    let added = true;
    while (added) {
      added = false;
      for (const f of manifestRef.current.folders) {
        if (
          f.parentId &&
          allFolderIds.has(f.parentId) &&
          !allFolderIds.has(f.id)
        ) {
          allFolderIds.add(f.id);
          added = true;
        }
      }
    }

    const filesToDelete = manifestRef.current.files.filter(
      (f) =>
        directFileIds.has(f.id) || (f.folderId && allFolderIds.has(f.folderId))
    );
    const fileIdsToDelete = new Set(filesToDelete.map((f) => f.id));
    const remainingBlobIds = new Set(
      manifestRef.current.files
        .filter((f) => !fileIdsToDelete.has(f.id))
        .flatMap((f) => collectFileBlobIds(f))
    );
    const blobIdsToDelete = Array.from(
      new Set(
        filesToDelete
          .flatMap((f) => collectFileBlobIds(f))
          .filter((bId) => !remainingBlobIds.has(bId))
      )
    );

    try {
      if (blobIdsToDelete.length > 0) {
        setDeletingBlobsCount((c) => c + 1);
        try {
          const DELETE_BATCH_SIZE = 2000;
          for (let i = 0; i < blobIdsToDelete.length; i += DELETE_BATCH_SIZE) {
            const batch = blobIdsToDelete.slice(i, i + DELETE_BATCH_SIZE);
            const res = await fetch("/api/hf/blobs/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                blobIds: batch,
                commitTitle: formatCommitTitle(
                  settings,
                  "delete_blobs",
                  `${batch.length} blob(s)`
                ),
              }),
            });
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.error ?? "Error al eliminar blobs de HF.");
            }
          }
        } finally {
          setDeletingBlobsCount((c) => Math.max(0, c - 1));
        }
      }

      for (const blobId of blobIdsToDelete) {
        previewCache.invalidate(blobId);
      }

      setSelectedIds(new Set());
      historyRef.current = EMPTY_VAULT_HISTORY;
      setHistory(EMPTY_VAULT_HISTORY);
      await persistManifest(
        (curr) => ({
          ...curr,
          folders: curr.folders.filter((f) => !allFolderIds.has(f.id)),
          files: curr.files.filter((f) => !fileIdsToDelete.has(f.id)),
        }),
        formatCommitTitle(settings, "permanent_delete")
      );
      toast.success(m.dashboard.toastPermDeleted, {
        description: m.dashboard.toastPermDeletedDesc,
      });
      if (blobIdsToDelete.length > 0) {
        void refreshHfStorage();
        void refreshDatasets();
      }
    } catch (err: unknown) {
      toast.error(m.dashboard.toastDeleteErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function moveItemsToFolder(
    items: Array<{ kind: "file" | "folder"; id: string }>,
    targetId: string | null
  ): Promise<boolean> {
    const validation = validateMoveOperation(
      manifestRef.current,
      items,
      targetId
    );
    if (!validation.valid) {
      toast.error(m.dashboard.toastInvalidMove, {
        description: validation.error,
      });
      return false;
    }

    const fileIds = new Set(
      items.filter((i) => i.kind === "file").map((i) => i.id)
    );
    const folderIds = new Set(
      items.filter((i) => i.kind === "folder").map((i) => i.id)
    );

    setSelectedIds(new Set());

    try {
      const now = new Date().toISOString();
      await persistManifest(
        (curr) => ({
          ...curr,
          folders: curr.folders.map((f) =>
            folderIds.has(f.id) ? { ...f, parentId: targetId, updatedAt: now } : f
          ),
          files: curr.files.map((f) =>
            fileIds.has(f.id) ? { ...f, folderId: targetId, updatedAt: now } : f
          ),
        }),
        formatCommitTitle(settings, "move_items"),
        "mover"
      );
      toast.success(m.dashboard.toastItemsMoved);
      return true;
    } catch (err: unknown) {
      toast.error(m.dashboard.toastMoveErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
      return false;
    }
  }

  async function handleMoveSubmit() {
    if (modal.type !== "move") return;
    const items = modal.items;
    const targetId = moveTargetId;
    setModal({ type: "none" });
    await moveItemsToFolder(items, targetId);
  }

  function handleItemPointerDown(
    e: React.PointerEvent,
    kind: "file" | "folder",
    id: string
  ) {
    if (e.pointerType === "touch") return;
    if (e.button !== 0 || modal.type !== "none" || section === "trash") return;
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, textarea")) return;

    const selKey = `${kind}:${id}`;
    const initialSelectedItems: Array<{ kind: "file" | "folder"; id: string }> = [];
    if (selectedIds.has(selKey)) {
      for (const key of selectedIds) {
        const [k, itemId] = key.split(":");
        if ((k === "file" || k === "folder") && itemId) {
          initialSelectedItems.push({ kind: k, id: itemId });
        }
      }
    }
    const startX = e.clientX;
    const startY = e.clientY;
    let isDragging = false;
    let dragItems: Array<{ kind: "file" | "folder"; id: string }> = [];
    let itemKeys = new Set<string>();
    let latestTargetId: string | null | undefined = undefined;

    function resolveDropTarget(clientX: number, clientY: number): {
      targetFolderId: string | null | undefined;
      targetLabel: string | null;
    } {
      const els = document.elementsFromPoint(clientX, clientY);
      for (const el of els) {
        const dropEl = (el as HTMLElement).closest?.(
          "[data-drop-folder-id]"
        ) as HTMLElement | null;
        if (!dropEl) continue;
        const rawId = dropEl.getAttribute("data-drop-folder-id");
        if (!rawId) continue;
        const candidateId = rawId === "__root__" ? null : rawId;
        if (section === "drive" && candidateId === currentFolderId) {
          continue;
        }
        const validation = validateMoveOperation(
          manifestRef.current,
          dragItems,
          candidateId
        );
        if (!validation.valid) continue;
        const label =
          candidateId === null
            ? m.dashboard.navMyCloud
            : manifestRef.current.folders.find((f) => f.id === candidateId)
                ?.name ?? m.common.folder;
        return { targetFolderId: candidateId, targetLabel: label };
      }
      return { targetFolderId: undefined, targetLabel: null };
    }

    function onPointerMove(moveEvent: PointerEvent) {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      if (!isDragging) {
        if (Math.hypot(dx, dy) < 7) return;
        isDragging = true;
        document.body.classList.add("select-none");

        if (initialSelectedItems.length > 0) {
          dragItems = initialSelectedItems;
          itemKeys = new Set(
            initialSelectedItems.map((i) => `${i.kind}:${i.id}`)
          );
        } else {
          dragItems = [{ kind, id }];
          itemKeys = new Set([selKey]);
          setSelectedIds(new Set([selKey]));
        }
      }

      const resolved = resolveDropTarget(moveEvent.clientX, moveEvent.clientY);
      latestTargetId = resolved.targetFolderId;

      setDragMoveState({
        items: dragItems,
        itemKeys,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
        targetFolderId: resolved.targetFolderId,
        targetLabel: resolved.targetLabel,
      });
    }

    function onPointerUp() {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      document.body.classList.remove("select-none");

      if (isDragging) {
        suppressClickAfterMarqueeRef.current = true;
        setTimeout(() => {
          suppressClickAfterMarqueeRef.current = false;
        }, 80);
        setDragMoveState(null);
        if (latestTargetId !== undefined) {
          void moveItemsToFolder(dragItems, latestTargetId);
        }
      }
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  }

  function toggleSelect(key: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function openFolder(folder: VaultFolder) {
    if (suppressClickAfterMarqueeRef.current || folder.trashed) return;
    navigateTo("drive", folder.id);
  }

  function handleFolderClick(e: React.MouseEvent, folder: VaultFolder) {
    if (suppressClickAfterMarqueeRef.current) return;
    setContextMenu(null);
    const selKey = `folder:${folder.id}`;
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      toggleSelect(selKey);
      return;
    }
    setSelectedIds(new Set([selKey]));
  }

  function openFilePreview(file: VaultFile) {
    if (suppressClickAfterMarqueeRef.current) return;
    setModal({ type: "preview", file });
  }

  function handleFileClick(e: React.MouseEvent, file: VaultFile) {
    if (suppressClickAfterMarqueeRef.current) return;
    setContextMenu(null);
    const selKey = `file:${file.id}`;
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      toggleSelect(selKey);
      return;
    }
    setSelectedIds(new Set([selKey]));
  }

  function openRenameModalForItem(item: { kind: "file" | "folder"; id: string }) {
    if (item.kind === "folder") {
      const folder = manifestRef.current.folders.find((f) => f.id === item.id);
      if (!folder) return;
      setFolderNameInput(folder.name);
      setFolderColorInput(folder.color);
      setModalError(null);
      setModal({
        type: "rename",
        kind: "folder",
        id: folder.id,
        currentName: folder.name,
        currentColor: folder.color,
      });
    } else {
      const file = manifestRef.current.files.find((f) => f.id === item.id);
      if (!file) return;
      setFolderNameInput(file.name);
      setModalError(null);
      setModal({
        type: "rename",
        kind: "file",
        id: file.id,
        currentName: file.name,
      });
    }
  }

  function handleCopyItems(items: Array<{ kind: "file" | "folder"; id: string }>) {
    if (items.length === 0) return;
    setClipboard({ mode: "copy", items });
    toast.info(t(m.dashboard.toastCopiedItems, { count: items.length }), {
      description: t(m.dashboard.toastCopiedItemsDesc, { shortcut: formatShortcut("paste", isMac) }),
    });
  }

  function handleCutItems(items: Array<{ kind: "file" | "folder"; id: string }>) {
    if (items.length === 0 || section === "trash") return;
    setClipboard({ mode: "cut", items });
    toast.info(t(m.dashboard.toastCutItems, { count: items.length }), {
      description: t(m.dashboard.toastCutItemsDesc, { shortcut: formatShortcut("paste", isMac) }),
    });
  }

  async function handlePasteItems() {
    if (!clipboard || clipboard.items.length === 0) return;
    if (section !== "drive") {
      toast.error(m.dashboard.toastCannotPasteHere, {
        description: m.dashboard.toastCannotPasteHereDesc,
      });
      return;
    }

    const activeClipboard = clipboard;
    if (activeClipboard.mode === "cut") {
      const validation = validateMoveOperation(
        manifestRef.current,
        activeClipboard.items,
        currentFolderId
      );
      if (!validation.valid) {
        toast.error(m.dashboard.toastCouldNotMove, {
          description: validation.error,
        });
        return;
      }

      const fileIds = new Set(
        activeClipboard.items.filter((i) => i.kind === "file").map((i) => i.id)
      );
      const folderIds = new Set(
        activeClipboard.items.filter((i) => i.kind === "folder").map((i) => i.id)
      );

      setClipboard(null);
      setSelectedIds(
        new Set(activeClipboard.items.map((i) => `${i.kind}:${i.id}`))
      );

      try {
        await persistManifest(
          (curr) => ({
            ...curr,
            folders: curr.folders.map((f) =>
              folderIds.has(f.id) ? { ...f, parentId: currentFolderId } : f
            ),
            files: curr.files.map((f) =>
              fileIds.has(f.id) ? { ...f, folderId: currentFolderId } : f
            ),
          }),
          formatCommitTitle(settings, "move_items"),
          "mover"
        );
        toast.success(m.dashboard.toastItemsMoved);
      } catch (err: unknown) {
        toast.error(m.dashboard.toastMoveErr, {
          description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
        });
      }
      return;
    }

    // Copy mode
    const { manifest: nextManifest, createdKeys } = cloneItemsIntoFolder(
      manifestRef.current,
      activeClipboard.items,
      currentFolderId
    );
    if (createdKeys.length === 0) return;

    setSelectedIds(new Set(createdKeys));
    try {
      await persistManifest(
        () => nextManifest,
        formatCommitTitle(settings, "copy_items"),
        "pegar"
      );
      toast.success(t(m.dashboard.toastPastedItems, { count: createdKeys.length }));
    } catch (err: unknown) {
      toast.error(m.dashboard.toastPasteErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  async function handleBulkToggleStar(
    items: Array<{ kind: "file" | "folder"; id: string }>
  ) {
    if (items.length === 0 || section === "trash") return;
    const folderIds = new Set(
      items.filter((i) => i.kind === "folder").map((i) => i.id)
    );
    const fileIds = new Set(
      items.filter((i) => i.kind === "file").map((i) => i.id)
    );
    const anyUnstarred =
      manifestRef.current.folders.some(
        (f) => folderIds.has(f.id) && !f.starred
      ) ||
      manifestRef.current.files.some((f) => fileIds.has(f.id) && !f.starred);
    const nextStarred = anyUnstarred;
    playStarSound(nextStarred);

    try {
      await persistManifest(
        (curr) => ({
          ...curr,
          folders: curr.folders.map((f) =>
            folderIds.has(f.id) ? { ...f, starred: nextStarred } : f
          ),
          files: curr.files.map((f) =>
            fileIds.has(f.id) ? { ...f, starred: nextStarred } : f
          ),
        }),
        formatCommitTitle(settings, "toggle_star"),
        "favorito"
      );
    } catch (err: unknown) {
      toast.error(m.dashboard.toastStarErr, {
        description: err instanceof Error ? err.message : m.dashboard.toastNetworkErr,
      });
    }
  }

  function openItemContextMenu(
    e: React.MouseEvent,
    kind: "file" | "folder",
    id: string
  ) {
    e.preventDefault();
    e.stopPropagation();
    const selKey = `${kind}:${id}`;
    if (!selectedIds.has(selKey)) {
      setSelectedIds(new Set([selKey]));
    }
    const menuWidth = 232;
    const menuHeight = 360;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setContextMenu({
      x: Math.max(8, x),
      y: Math.max(8, y),
      target: { kind, id },
    });
  }

  function openBackgroundContextMenu(e: React.MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-sel-key]")) return;
    e.preventDefault();
    const menuWidth = 232;
    const menuHeight = 240;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setContextMenu({
      x: Math.max(8, x),
      y: Math.max(8, y),
      target: null,
    });
  }

  const cutKeySet = useMemo(() => {
    if (!clipboard || clipboard.mode !== "cut") return new Set<string>();
    return new Set(clipboard.items.map((i) => `${i.kind}:${i.id}`));
  }, [clipboard]);

  const selectedItems = useMemo(() => {
    const items: Array<{ kind: "file" | "folder"; id: string }> = [];
    for (const key of selectedIds) {
      const [kind, id] = key.split(":");
      if ((kind === "file" || kind === "folder") && id) {
        items.push({ kind, id });
      }
    }
    return items;
  }, [selectedIds]);

  const selectedFilesList = useMemo(() => {
    const fileIdSet = new Set(
      selectedItems.filter((i) => i.kind === "file").map((i) => i.id)
    );
    return manifest.files.filter((f) => fileIdSet.has(f.id));
  }, [selectedItems, manifest.files]);

  // Keep latest keyboard shortcut handler in ref via effect (React 19 compiler-safe)
  useEffect(() => {
    shortcutHandlersRef.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const isTyping =
      target?.tagName === "INPUT" ||
      target?.tagName === "TEXTAREA" ||
      target?.tagName === "SELECT" ||
      Boolean(target?.isContentEditable);

    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();

    if (e.key === "Escape") {
      if (contextMenu) {
        e.preventDefault();
        setContextMenu(null);
        return;
      }
      if (modal.type !== "none") {
        // Preview modal handles its own Escape
        if (modal.type !== "preview") {
          e.preventDefault();
          setModalError(null);
          setModal({ type: "none" });
        }
        return;
      }
      if (isTyping && target instanceof HTMLElement) {
        target.blur();
        return;
      }
      if (selectedIds.size > 0) {
        setSelectedIds(new Set());
      } else if (clipboard) {
        setClipboard(null);
      }
      return;
    }

    // Do not intercept typing in inputs/modals except Mod+F to focus search when no modal is open
    if (isTyping || modal.type !== "none") {
      if (mod && !e.shiftKey && !e.altKey && key === "f" && modal.type === "none") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
      return;
    }

    // Help modal: ?
    if (e.key === "?" || (e.shiftKey && key === "/")) {
      e.preventDefault();
      setModal({ type: "shortcuts" });
      return;
    }

    // Undo: Mod+Z
    if (mod && !e.shiftKey && !e.altKey && key === "z") {
      e.preventDefault();
      handleUndo();
      return;
    }

    // Redo: Mod+Shift+Z or Mod+Y
    if (
      (mod && e.shiftKey && !e.altKey && key === "z") ||
      (mod && !e.shiftKey && !e.altKey && key === "y")
    ) {
      e.preventDefault();
      handleRedo();
      return;
    }

    // Search: / or Mod+F
    if (
      (e.key === "/" && !mod && !e.altKey) ||
      (mod && !e.shiftKey && !e.altKey && key === "f")
    ) {
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }

    // Select all: Mod+A
    if (mod && !e.shiftKey && !e.altKey && key === "a") {
      e.preventDefault();
      const allKeys = [
        ...visibleFolders.map((f) => `folder:${f.id}`),
        ...visibleFiles.map((f) => `file:${f.id}`),
      ];
      setSelectedIds(new Set(allKeys));
      return;
    }

    // Copy: Mod+C
    if (mod && !e.shiftKey && !e.altKey && key === "c") {
      const textSelected = window.getSelection()?.toString();
      if (textSelected) return;
      if (selectedItems.length > 0 && section !== "trash") {
        e.preventDefault();
        handleCopyItems(selectedItems);
      }
      return;
    }

    // Cut: Mod+X
    if (mod && !e.shiftKey && !e.altKey && key === "x") {
      const textSelected = window.getSelection()?.toString();
      if (textSelected) return;
      if (selectedItems.length > 0 && section !== "trash") {
        e.preventDefault();
        handleCutItems(selectedItems);
      }
      return;
    }

    // Paste: Mod+V
    if (mod && !e.shiftKey && !e.altKey && key === "v") {
      if (clipboard && section === "drive") {
        e.preventDefault();
        handlePasteItems();
      }
      return;
    }

    // Rename: F2
    if (e.key === "F2" && !mod && !e.altKey && !e.shiftKey) {
      if (selectedItems.length === 1 && section !== "trash") {
        e.preventDefault();
        openRenameModalForItem(selectedItems[0]);
      }
      return;
    }

    // Open folder / preview file: Enter or Space
    if (
      (e.key === "Enter" || e.key === " ") &&
      !mod &&
      !e.altKey &&
      !e.shiftKey
    ) {
      if (selectedItems.length === 1) {
        const item = selectedItems[0];
        if (item.kind === "folder" && e.key === "Enter") {
          const folder = visibleFolders.find((f) => f.id === item.id);
          if (folder) {
            e.preventDefault();
            openFolder(folder);
          }
        } else if (item.kind === "file") {
          const file = visibleFiles.find((f) => f.id === item.id);
          if (file) {
            e.preventDefault();
            openFilePreview(file);
          }
        }
      }
      return;
    }

    // Delete / Trash: Delete or Backspace (or Mod+Backspace on Mac)
    if (
      e.key === "Delete" ||
      (e.key === "Backspace" && (!e.altKey && !e.shiftKey))
    ) {
      if (selectedItems.length > 0) {
        e.preventDefault();
        if (section === "trash") {
          requestPermanentDelete(selectedItems);
        } else {
          handleTrashItems(selectedItems, true);
        }
      }
      return;
    }

    // Parent folder: Cmd+ArrowUp (Mac) or Alt+ArrowUp (Win/Linux)
    if (
      e.key === "ArrowUp" &&
      ((isMac && e.metaKey && !e.ctrlKey) || (!isMac && e.altKey && !e.metaKey))
    ) {
      if (section === "drive" && currentFolderId !== null) {
        e.preventDefault();
        const currentFolder = manifest.folders.find(
          (f) => f.id === currentFolderId
        );
        navigateTo("drive", currentFolder?.parentId ?? null);
      }
      return;
    }

    // Shift-based actions (safe from browser collisions)
    if (e.shiftKey && !mod && !e.altKey) {
      if (key === "n") {
        e.preventDefault();
        setFolderNameInput("");
        setFolderColorInput(FOLDER_COLORS[0].value);
        setModalError(null);
        setModal({ type: "new-folder" });
        return;
      }
      if (key === "u") {
        e.preventDefault();
        fileInputRef.current?.click();
        return;
      }
      if (key === "m" && selectedItems.length > 0 && section !== "trash") {
        e.preventDefault();
        setMoveTargetId(currentFolderId);
        setModal({ type: "move", items: selectedItems });
        return;
      }
      if (key === "s" && selectedItems.length > 0 && section !== "trash") {
        e.preventDefault();
        handleBulkToggleStar(selectedItems);
        return;
      }
      if (key === "d" && selectedFilesList.length === 1) {
        e.preventDefault();
        handleDownloadFile(selectedFilesList[0]);
        return;
      }
      if (key === "r" && selectedItems.length > 0 && section === "trash") {
        e.preventDefault();
        handleTrashItems(selectedItems, false);
        return;
      }
      if (key === "l") {
        e.preventDefault();
        handleLock();
        return;
      }
    }

    // Single-key navigation & view shortcuts (no modifiers)
    if (!mod && !e.altKey && !e.shiftKey) {
      if (key === "1") {
        e.preventDefault();
        navigateTo("drive", null);
      } else if (key === "2") {
        e.preventDefault();
        navigateTo("recent", null);
      } else if (key === "3") {
        e.preventDefault();
        navigateTo("starred", null);
      } else if (key === "4") {
        e.preventDefault();
        navigateTo("trash", null);
      } else if (key === "v") {
        e.preventDefault();
        setViewMode((prev) =>
          prev === "grid" ? "preview" : prev === "preview" ? "list" : "grid"
        );
      } else if (key === "r") {
        e.preventDefault();
        handleRefreshFromHf();
      }
    }
    };
  });

  // Drag & Drop file upload handlers
  function onDragEnter(e: React.DragEvent) {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDraggingOver(true);
    }
  }

  function onDragLeave(e: React.DragEvent) {
    e.preventDefault();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDraggingOver(false);
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingOver(false);
    const { entries, fallbackFiles } = captureDroppedEntries(e.dataTransfer);
    if (entries.length > 0 || fallbackFiles.length > 0) {
      void handleDropUpload(entries, fallbackFiles);
    }
  }

  const SidebarContent = (
    <div className="flex flex-col h-full bg-[#10131C] border-r border-[#23293B] w-64 shrink-0">
      {/* Logo */}
      <div className="flex items-center justify-between px-5 h-16 border-b border-[#23293B]">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-blue-600/15 border border-blue-500/30 shrink-0">
            <Cloud className="w-4 h-4 text-blue-400" />
          </div>
          <span className="text-base font-semibold tracking-tight text-[#F1F5F9]">
            CloudFace
          </span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-mono text-emerald-400">
          <ShieldCheck className="w-3 h-3" />
          E2EE
        </span>
      </div>

      {/* Navigation + Shared Drives */}
      <nav className="flex-1 px-3 pt-3 space-y-1 overflow-y-auto">
        {[
          { id: "drive" as const, label: m.dashboard.navMyCloud, icon: HardDrive, shortcut: "1" },
          { id: "recent" as const, label: m.dashboard.navRecent, icon: Clock, shortcut: "2" },
          { id: "starred" as const, label: m.dashboard.navStarred, icon: Star, shortcut: "3" },
          {
            id: "trash" as const,
            label: m.dashboard.navTrash,
            icon: Trash2,
            shortcut: "4",
            badge: stats.trashCount > 0 ? stats.trashCount : undefined,
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              title={`${item.label} (${item.shortcut})`}
              onClick={() => {
                navigateTo(item.id, null);
                setMobileNavOpen(false);
              }}
              className={`cf-press cf-btn relative w-full flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium cursor-pointer ${
                active
                  ? "text-blue-300"
                  : "text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926]/70"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-nav-pill"
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-xl bg-blue-600/15 border border-blue-500/25 pointer-events-none"
                />
              )}
              <span className="relative z-10 flex items-center gap-3">
                <Icon className="w-4 h-4 cf-icon-motion cf-icon-pop" />
                <span>{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span className="relative z-10 rounded-full bg-[#1C2233] px-2 py-0.5 text-xs text-[#CBD5E1] tabular-nums">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}

        {/* Shared Drives / CloudFace Datasets */}
        <div className="pt-4 mt-3 border-t border-[#23293B]/70 space-y-2">
          <div className="flex items-center justify-between px-2">
            <button
              type="button"
              onClick={() => setUnitsExpanded((v) => !v)}
              aria-expanded={unitsExpanded}
              className="cf-press inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] hover:text-[#CBD5E1] cursor-pointer"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                  unitsExpanded ? "rotate-0" : "-rotate-90"
                }`}
              />
              <span>{m.dashboard.drivesHeading}</span>
            </button>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void refreshDatasets()}
                title={m.dashboard.refreshDrivesTitle}
                aria-label={m.dashboard.refreshDrivesTitle}
                className="cf-press cf-btn p-1 rounded-md text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926] cursor-pointer"
              >
                <RefreshCw
                  className={`w-3 h-3 ${
                    datasetsLoading ? "animate-spin" : "cf-icon-motion cf-icon-spin"
                  }`}
                />
              </button>
              <button
                type="button"
                onClick={openCreateDatasetModal}
                title={m.dashboard.newDriveTitle}
                aria-label={m.dashboard.newDriveTitle}
                className="cf-press cf-btn inline-flex items-center gap-1 rounded-md bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/30 px-1.5 py-0.5 text-[11px] font-medium text-blue-300 cursor-pointer"
              >
                <Plus className="w-3 h-3 cf-icon-motion cf-icon-pop" />
                <span>{m.dashboard.newDriveBtn}</span>
              </button>
            </div>
          </div>

          <AnimatePresence initial={false}>
            {unitsExpanded && (
              <motion.div
                key="sidebar-units-list"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
                className="overflow-hidden"
              >
                <div className="space-y-1 max-h-52 overflow-y-auto pr-0.5">
                  {datasetsLoading && datasets.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-[#94A3B8] flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                      <span>{m.dashboard.loadingDrives}</span>
                    </div>
                  ) : datasets.length === 0 ? (
                    <p className="px-3 py-1.5 text-[11px] text-[#94A3B8]">
                      {m.dashboard.noDrivesFound}
                    </p>
                  ) : (
                    datasets.map((ds) => {
                      const isActive = ds.id === session.repoId;
                      const isUnlockedInMemory = unlockedRepoIds.includes(ds.id);
                      const isSwitching = switchingDatasetId === ds.id;
                      return (
                        <div
                          key={ds.id}
                          className={`group flex items-center gap-1 rounded-xl border transition-colors ${
                            isActive
                              ? "bg-blue-600/15 border-blue-500/30 text-[#F1F5F9]"
                              : "border-transparent text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926]/80"
                          }`}
                        >
                          <button
                            type="button"
                            disabled={isSwitching}
                            onClick={() => void handleSelectDataset(ds)}
                            title={`${ds.id} (${ds.private ? m.common.privateLabel : m.common.publicLabel} · ${formatBytes(ds.usedBytes)} · ${isUnlockedInMemory ? m.dashboard.unlockedInMemory : m.dashboard.requiresUnlock})`}
                            className="cf-press flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 text-xs cursor-pointer text-left"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              {isSwitching ? (
                                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-400" />
                              ) : ds.private ? (
                                <Lock
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    isActive
                                      ? "text-emerald-400"
                                      : "text-emerald-500/80"
                                  }`}
                                />
                              ) : (
                                <Globe
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    isActive
                                      ? "text-amber-400"
                                      : "text-amber-500/80"
                                  }`}
                                />
                              )}
                              <span className="truncate font-medium">
                                {ds.name}
                              </span>
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              {isUnlockedInMemory ? (
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleLock(ds.id);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      handleLock(ds.id);
                                    }
                                  }}
                                  title={
                                    isActive
                                      ? t(m.dashboard.lockVaultShortcut, {
                                          shortcut: formatShortcut("lock", isMac),
                                        })
                                      : t(m.dashboard.lockDatasetTitle, {
                                          name: ds.name,
                                        })
                                  }
                                  aria-label={t(m.dashboard.lockDatasetTitle, {
                                    name: ds.name,
                                  })}
                                  className="group/lock inline-flex items-center justify-center rounded-full bg-emerald-500/15 border border-emerald-500/30 p-0.5 text-emerald-400 hover:bg-amber-500/20 hover:border-amber-500/40 hover:text-amber-400 transition-colors cursor-pointer"
                                >
                                  <Unlock className="w-2.5 h-2.5 group-hover/lock:hidden" />
                                  <Lock className="w-2.5 h-2.5 hidden group-hover/lock:block" />
                                </span>
                              ) : (
                                <span
                                  title={m.dashboard.requiresUnlock}
                                  className="inline-flex items-center justify-center rounded-full bg-[#1C2233] border border-[#23293B] p-0.5 text-[#94A3B8]"
                                >
                                  <KeyRound className="w-2.5 h-2.5" />
                                </span>
                              )}
                              <span className="text-[10px] font-mono text-[#94A3B8] tabular-nums">
                                {formatBytes(ds.usedBytes)}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteDatasetModal(ds)}
                            title={t(m.dashboard.deleteDatasetTitle, { name: ds.name })}
                            aria-label={t(m.dashboard.deleteDatasetTitle, { name: ds.name })}
                            className="cf-press shrink-0 mr-1.5 p-1 rounded-lg text-[#94A3B8] hover:text-red-400 hover:bg-red-500/15 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </nav>

      {/* Vault & Repo Status Footer */}
      <div className="p-4 border-t border-[#23293B] space-y-3 bg-[#0D1017]">
        <div className="space-y-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">{m.settings.activeDatasetLabel}</span>
              <span
                className={`inline-flex items-center gap-1 font-medium ${
                  isActiveDatasetPrivate
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              >
                {isActiveDatasetPrivate ? (
                  <>
                    <Lock className="w-3 h-3" />
                    <span>{m.common.privateLabel}</span>
                  </>
                ) : (
                  <>
                    <Globe className="w-3 h-3" />
                    <span>{m.common.publicLabel}</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs font-mono text-[#CBD5E1] truncate">
              {session.repoId}
            </p>
            <p className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
              <Database className="w-3 h-3 text-blue-400 shrink-0" />
              <span>{stats.activeCount} {m.common.files.toLowerCase()}</span>
            </p>
          </div>

          <div
            className="pt-2 border-t border-[#23293B]/60 space-y-1.5"
            title={
              hfStorage
                ? isActiveDatasetPrivate
                  ? `${formatBytes(hfStorage.usedBytes)} / ${formatBytes(hfStorage.quotaBytes)} (${hfStorage.privateRepoCount})`
                  : t(m.dashboard.hfPublicUsageTitle, {
                      used: formatBytes(hfStorage.usedBytes),
                      quota: formatBytes(hfStorage.quotaBytes),
                      count: hfStorage.publicDatasetCount,
                    })
                : m.settings.storageQuotasTitle
            }
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-[#94A3B8] min-w-0 truncate">
                <HardDrive className="w-3 h-3 text-[#94A3B8] shrink-0" />
                <span className="truncate">
                  {isActiveDatasetPrivate
                    ? m.dashboard.hfAccountPrivate
                    : m.dashboard.hfAccountPublic}
                </span>
              </span>
              {hfStorage && (
                <span
                  className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums ${hfStorageMetrics.badgeClass}`}
                >
                  {hfStorageMetrics.percentLabel}
                </span>
              )}
            </div>
            <div className="h-1.5 w-full rounded-full bg-[#1C2233] overflow-hidden">
              {hfStorageLoading && !hfStorage ? (
                <div className="h-full w-1/3 rounded-full bg-[#2A334B] animate-pulse" />
              ) : (
                <div
                  className={`h-full rounded-full transition-[width,background-color] duration-300 ${hfStorageMetrics.barClass}`}
                  style={{ width: `${hfStorageMetrics.barWidth}%` }}
                />
              )}
            </div>
            <div className="space-y-0.5">
              <p className="text-[11px] text-[#94A3B8] tabular-nums truncate">
                {hfStorage
                  ? t(m.dashboard.storageUsedOfQuota, {
                      used: formatBytes(hfStorage.usedBytes),
                      quota: formatBytes(hfStorage.quotaBytes),
                    })
                  : hfStorageLoading
                    ? m.dashboard.storageCalculating
                    : m.dashboard.storageUnavailable}
              </p>
              {hfStorage && (
                <p className="text-[10px] text-[#94A3B8] tabular-nums truncate">
                  {t(m.dashboard.storageRemainingInQuota, {
                    remaining: formatBytes(hfStorage.remainingBytes),
                    quota: formatBytes(hfStorage.quotaBytes),
                  })}
                </p>
              )}
              {hfStorage && settings.quotas.customVaultQuotaGb && (
                <p className="text-[10px] text-blue-300/90 tabular-nums truncate">
                  {t(m.dashboard.localQuota, {
                    used: formatBytes(hfStorage.activeRepoUsedBytes),
                    quota: settings.quotas.customVaultQuotaGb,
                  })}
                </p>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setMobileNavOpen(false);
            setModal({ type: "settings" });
          }}
          className="cf-press cf-btn w-full flex items-center justify-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] hover:text-[#F1F5F9] hover:border-[#334155] px-2.5 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5 cf-icon-motion cf-icon-spin text-blue-400" />
          <span>{m.dashboard.settingsBtn}</span>
        </button>
      </div>
    </div>
  );

  const explorerTransitionKey = `${section}:${currentFolderId ?? "root"}:${viewMode}`;

  return (
    <div
      className="relative flex h-dvh w-full bg-[#090B10] text-[#F1F5F9] overflow-hidden overscroll-none"
      onDragEnter={onDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) {
            handleUploadFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />
      {/* Hidden Folder Input */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        {...({
          webkitdirectory: "",
          directory: "",
        } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => {
          if (e.target.files?.length) {
            handleUploadFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex">{SidebarContent}</aside>

      {/* Mobile Sidebar Drawer */}
      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            key="mobile-nav-drawer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-40 lg:hidden flex"
          >
            <div
              onClick={() => setMobileNavOpen(false)}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            />
            <motion.div
              initial={{ transform: "translateX(-100%)" }}
              animate={{ transform: "translateX(0%)" }}
              exit={{ transform: "translateX(-100%)" }}
              transition={{ duration: 0.25, ease: [0.32, 0.72, 0, 1] }}
              className="relative z-10 flex h-full"
            >
              {SidebarContent}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
        {/* Top Bar */}
        <header className="px-3 sm:px-6 py-2.5 sm:py-0 sm:h-16 border-b border-[#23293B] bg-[#0D1017]/80 backdrop-blur-md flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3 shrink-0">
          <div className="contents sm:flex sm:items-center sm:gap-3 sm:min-w-0 sm:flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label={m.dashboard.openMenuAria}
              className="cf-press cf-btn order-1 sm:order-none lg:hidden p-2 rounded-lg text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926] cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5 cf-icon-motion cf-icon-pop" />
            </button>

            {/* Search */}
            <div className="relative order-3 sm:order-none w-full sm:flex-1 sm:max-w-md min-w-0">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(m.dashboard.searchPlaceholder, {
                  shortcut: formatShortcut("search", isMac),
                })}
                className="w-full rounded-xl border border-[#23293B] bg-[#151926] pl-10 pr-8 py-2 text-xs sm:text-sm text-[#F1F5F9] placeholder:text-[#94A3B8] focus:border-blue-500 focus:outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={m.dashboard.clearSearchAria}
                  className="cf-press cf-btn absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                >
                  <X className="w-4 h-4 cf-icon-motion cf-icon-pop" />
                </button>
              )}
            </div>
          </div>

          {/* Right Controls */}
          <div className="order-2 sm:order-none ml-auto sm:ml-0 flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div
              role="group"
              aria-label={m.dashboard.undoRedoGroupAria}
              className="flex items-center rounded-xl border border-[#23293B] bg-[#151926] p-0.5"
            >
              <button
                type="button"
                onClick={handleUndo}
                disabled={history.undoStack.length === 0}
                aria-label={m.dashboard.undoAria}
                title={
                  history.undoStack.length > 0
                    ? t(m.dashboard.undoWithLabel, {
                        label: history.undoStack[history.undoStack.length - 1].label,
                        shortcut: formatShortcut("undo", isMac),
                      })
                    : t(m.dashboard.undoTitle, {
                        shortcut: formatShortcut("undo", isMac),
                      })
                }
                className="cf-press cf-btn p-1.5 rounded-lg text-[#CBD5E1] hover:text-[#F1F5F9] hover:bg-[#1C2233] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={history.redoStack.length === 0}
                aria-label={m.dashboard.redoAria}
                title={
                  history.redoStack.length > 0
                    ? t(m.dashboard.redoWithLabel, {
                        label: history.redoStack[history.redoStack.length - 1].label,
                        shortcut: formatShortcut("redo", isMac),
                      })
                    : t(m.dashboard.redoTitle, {
                        shortcut: formatShortcut("redo", isMac),
                      })
                }
                className="cf-press cf-btn p-1.5 rounded-lg text-[#CBD5E1] hover:text-[#F1F5F9] hover:bg-[#1C2233] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setModal({ type: "shortcuts" })}
              aria-label={m.shortcuts.modalTitle}
              title={`${m.shortcuts.modalTitle} (${formatShortcut("help", isMac)})`}
              className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2.5 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
            >
              <Keyboard className="w-3.5 h-3.5 text-[#94A3B8]" />
              <kbd className="hidden md:inline-flex font-mono text-[10px] text-[#94A3B8]">
                ?
              </kbd>
            </button>

            <button
              type="button"
              onClick={handleRefreshFromHf}
              disabled={syncing}
              title={t(m.dashboard.syncTitle, {
                shortcut: formatShortcut("sync", isMac),
              })}
              className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 cf-icon-motion ${
                  syncing ? "animate-spin text-blue-400" : "cf-icon-spin"
                }`}
              />
              <span className="hidden sm:inline">{m.dashboard.syncBtn}</span>
            </button>

            {/* View Mode Switcher: Grid | Preview | List */}
            <div
              role="group"
              aria-label={m.dashboard.viewModeGroupAria}
              className="flex items-center rounded-xl border border-[#23293B] bg-[#151926] p-0.5"
            >
              {(
                [
                  { id: "grid" as const, label: m.dashboard.viewGrid, icon: LayoutGrid },
                  { id: "preview" as const, label: m.dashboard.viewPreview, icon: Images },
                  { id: "list" as const, label: m.dashboard.viewList, icon: List },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                const active = viewMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setViewMode(mode.id)}
                    aria-label={mode.label}
                    title={mode.label}
                    className={`cf-press cf-btn relative p-1.5 rounded-lg cursor-pointer ${
                      active
                        ? "text-[#F1F5F9]"
                        : "text-[#94A3B8] hover:text-[#CBD5E1]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="view-mode-pill"
                        transition={{
                          type: "spring",
                          stiffness: 450,
                          damping: 35,
                        }}
                        className="absolute inset-0 rounded-lg bg-[#23293B] pointer-events-none"
                      />
                    )}
                    <Icon className="relative z-10 w-4 h-4 cf-icon-motion cf-icon-pop" />
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {/* Subheader: Breadcrumbs + Sort + Empty Trash */}
        <div className="px-4 sm:px-6 py-3 border-b border-[#23293B]/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5 text-sm min-w-0">
            {section === "drive" ? (
              <>
                <button
                  type="button"
                  data-drop-folder-id="__root__"
                  onClick={() => navigateTo("drive", null)}
                  className={`cf-press font-medium transition-all cursor-pointer ${
                    dragMoveState?.targetFolderId === null
                      ? "rounded-md bg-blue-500/20 px-1.5 py-0.5 text-blue-300 ring-2 ring-blue-400/70"
                      : currentFolderId === null
                        ? "text-[#F1F5F9]"
                        : "text-[#94A3B8] hover:text-[#F1F5F9]"
                  }`}
                >
                  {m.dashboard.navMyCloud}
                </button>
                <AnimatePresence initial={false}>
                  {breadcrumbs.map((folder) => (
                    <motion.span
                      key={folder.id}
                      initial={{ opacity: 0, transform: "translateX(-6px)" }}
                      animate={{ opacity: 1, transform: "translateX(0px)" }}
                      exit={{ opacity: 0, transform: "translateX(-6px)" }}
                      transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                      className="inline-flex items-center gap-1.5 min-w-0"
                    >
                      <ChevronRight className="w-4 h-4 text-[#475569] shrink-0" />
                      <button
                        type="button"
                        data-drop-folder-id={folder.id}
                        onClick={() => navigateTo("drive", folder.id)}
                        className={`cf-press font-medium truncate max-w-[160px] transition-all cursor-pointer ${
                          dragMoveState?.targetFolderId === folder.id
                            ? "rounded-md bg-blue-500/20 px-1.5 py-0.5 text-blue-300 ring-2 ring-blue-400/70"
                            : "text-[#CBD5E1] hover:text-[#F1F5F9]"
                        }`}
                      >
                        {folder.name}
                      </button>
                    </motion.span>
                  ))}
                </AnimatePresence>
              </>
            ) : (
              <span className="font-medium text-[#F1F5F9]">
                {section === "recent" && m.dashboard.recentFilesTitle}
                {section === "starred" && m.dashboard.navStarred}
                {section === "trash" && m.dashboard.navTrash}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {clipboard && section === "drive" && (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-xs text-blue-200">
                <span>
                  {clipboard.items.length}{" "}
                  {clipboard.mode === "cut" ? "cut" : "copied"}
                </span>
                <button
                  type="button"
                  onClick={handlePasteItems}
                  title={t(m.dashboard.pasteHereTitle, {
                    shortcut: formatShortcut("paste", isMac),
                  })}
                  className="cf-press inline-flex items-center gap-1 rounded bg-blue-600 hover:bg-blue-500 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>{m.dashboard.pasteBtn}</span>
                  <kbd className="hidden sm:inline font-mono text-[10px] text-blue-100">
                    {formatShortcut("paste", isMac)}
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={() => setClipboard(null)}
                  aria-label={m.dashboard.cancelClipboardAria}
                  title={m.dashboard.cancelEscTitle}
                  className="cf-press p-0.5 text-blue-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {section === "trash" && stats.trashCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const trashedItems: Array<{
                    kind: "file" | "folder";
                    id: string;
                  }> = [
                    ...manifest.folders
                      .filter((f) => f.trashed)
                      .map((f) => ({ kind: "folder" as const, id: f.id })),
                    ...manifest.files
                      .filter((f) => f.trashed)
                      .map((f) => ({ kind: "file" as const, id: f.id })),
                  ];
                  requestPermanentDelete(trashedItems, true);
                }}
                className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 px-3 py-1.5 text-xs font-medium text-red-300 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 cf-icon-motion cf-icon-tilt" />
                <span>{m.dashboard.emptyTrashBtn}</span>
              </button>
            )}

            {section !== "trash" && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setFolderNameInput("");
                    setFolderColorInput(FOLDER_COLORS[0].value);
                    setModalError(null);
                    setModal({ type: "new-folder" });
                  }}
                  aria-label={m.dashboard.modalNewFolder}
                  title={`${m.dashboard.modalNewFolder} (${formatShortcut("newFolder", isMac)})`}
                  className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-blue-400 cf-icon-motion cf-icon-tilt" />
                  <span className="hidden sm:inline">{m.dashboard.modalNewFolder}</span>
                </button>
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  aria-label={m.dashboard.uploadFolderBtn}
                  title={m.dashboard.uploadFolderTitle}
                  className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                >
                  <FolderUp className="w-3.5 h-3.5 text-blue-400 cf-icon-motion cf-icon-lift" />
                  <span className="hidden sm:inline">{m.dashboard.uploadFolderBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={m.dashboard.uploadFilesBtn}
                  title={t(m.dashboard.uploadFilesTitle, {
                    shortcut: formatShortcut("upload", isMac),
                  })}
                  className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-600 hover:bg-blue-500 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer shadow-sm"
                >
                  <Upload className="w-3.5 h-3.5 cf-icon-motion cf-icon-lift" />
                  <span className="hidden sm:inline">{m.dashboard.uploadFilesBtn}</span>
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-xs">
              <CustomSelect
                value={sortField}
                options={sortOptions}
                onChange={setSortField}
                ariaLabel={m.dashboard.sortByAria}
                align="right"
              />
              <button
                type="button"
                onClick={() =>
                  setSortDir((d) => (d === "asc" ? "desc" : "asc"))
                }
                aria-label={m.dashboard.toggleSortDirAria}
                title={sortDir === "asc" ? m.dashboard.sortAscending : m.dashboard.sortDescending}
                className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] p-1.5 text-[#CBD5E1] cursor-pointer"
              >
                {sortDir === "asc" ? (
                  <ArrowUp className="w-3.5 h-3.5 cf-icon-motion cf-icon-lift" />
                ) : (
                  <ArrowDown className="w-3.5 h-3.5 cf-icon-motion cf-icon-down" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Explorer Area with Rubber-Band Marquee Selection */}
        <main
          ref={mainScrollRef}
          onPointerDown={handleMainPointerDown}
          onContextMenu={openBackgroundContextMenu}
          className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain relative"
        >
          <div className="relative min-h-full p-4 sm:p-6 pb-28">
            {/* Marquee Selection Rectangle */}
            {marqueeBox && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-30 rounded-md border border-blue-400/85 bg-blue-500/15 shadow-[0_0_0_1px_rgba(59,130,246,0.2)]"
                style={{
                  left: marqueeBox.left,
                  top: marqueeBox.top,
                  width: marqueeBox.width,
                  height: marqueeBox.height,
                }}
              />
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={explorerTransitionKey}
                initial={{ opacity: 0, transform: "translateY(8px)" }}
                animate={{ opacity: 1, transform: "translateY(0px)" }}
                exit={{ opacity: 0, transform: "translateY(-6px)" }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="space-y-6"
              >
                {visibleFolders.length === 0 && visibleFiles.length === 0 ? (
                  <div className="h-full min-h-[340px] flex flex-col items-center justify-center text-center px-4">
                    <motion.div
                      initial={{ opacity: 0, transform: "scale(0.94)" }}
                      animate={{ opacity: 1, transform: "scale(1)" }}
                      transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
                      className="w-16 h-16 rounded-2xl border border-[#23293B] bg-[#10131C] flex items-center justify-center mb-4"
                    >
                      <Cloud className="w-8 h-8 text-[#475569]" />
                    </motion.div>
                    <h3 className="text-base font-medium text-[#F1F5F9]">
                      {searchQuery
                        ? "—"
                        : section === "trash"
                          ? m.dashboard.emptyTrashTitle
                          : m.dashboard.emptyFolderTitle}
                    </h3>
                    <p className="text-sm text-[#94A3B8] mt-1 max-w-sm">
                      {searchQuery
                        ? m.dashboard.emptySearchDesc
                        : section === "trash"
                          ? m.dashboard.emptyTrashDesc
                          : m.dashboard.emptyFolderDesc}
                    </p>
                    {!searchQuery && section === "drive" && (
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="cf-press cf-btn inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-sm font-medium text-white cursor-pointer"
                        >
                          <Upload className="w-4 h-4 cf-icon-motion cf-icon-lift" />
                          <span>{m.dashboard.uploadFirstFileBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => folderInputRef.current?.click()}
                          className="cf-press cf-btn inline-flex items-center gap-2 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-4 py-2 text-sm font-medium text-[#CBD5E1] cursor-pointer"
                        >
                          <FolderUp className="w-4 h-4 text-blue-400 cf-icon-motion cf-icon-lift" />
                          <span>{m.dashboard.uploadFolderBtn}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : viewMode === "grid" || viewMode === "preview" ? (
                  <>
                    {/* Folders Grid */}
                    {visibleFolders.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-medium text-[#94A3B8]">
                          {t(m.dashboard.foldersHeading, { count: visibleFolders.length })}
                        </h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5">
                          {visibleFolders.map((folder, index) => {
                            const selKey = `folder:${folder.id}`;
                            const isSelected = selectedIds.has(selKey);
                            const isCut = cutKeySet.has(selKey);
                            const isNew = recentlyCreatedId === folder.id;
                            const isDragging = dragMoveState?.itemKeys.has(selKey) ?? false;
                            const isDropTarget = dragMoveState?.targetFolderId === folder.id;
                            return (
                              <motion.div
                                key={folder.id}
                                layout="position"
                                data-sel-key={selKey}
                                data-drop-folder-id={
                                  section !== "trash" ? folder.id : undefined
                                }
                                initial={{
                                  opacity: 0,
                                  transform: "translateY(8px) scale(0.97)",
                                }}
                                animate={{
                                  opacity: 1,
                                  transform: "translateY(0px) scale(1)",
                                }}
                                transition={{
                                  layout: {
                                    duration: 0.28,
                                    ease: [0.23, 1, 0.32, 1],
                                  },
                                  duration: 0.22,
                                  delay: Math.min(index, 10) * 0.024,
                                  ease: [0.23, 1, 0.32, 1],
                                }}
                                onPointerDown={(e) =>
                                  handleItemPointerDown(e, "folder", folder.id)
                                }
                                onClick={(e) => handleFolderClick(e, folder)}
                                onDoubleClick={() => openFolder(folder)}
                                onContextMenu={(e) =>
                                  openItemContextMenu(e, "folder", folder.id)
                                }
                                className={`group cf-folder-card cf-card-lift relative flex items-center justify-between gap-3 rounded-xl border p-3.5 cursor-pointer select-none transition-all ${
                                  isDragging
                                    ? "opacity-45 scale-[0.98]"
                                    : isCut
                                      ? "opacity-55"
                                      : ""
                                } ${
                                  isDropTarget
                                    ? "border-blue-400 bg-blue-500/15 ring-2 ring-blue-400/70 scale-[1.02]"
                                    : isSelected
                                      ? "border-blue-500 bg-blue-950/25 ring-1 ring-blue-500/40"
                                      : isNew
                                        ? "border-blue-400/70 bg-[#151926] ring-2 ring-blue-500/35"
                                        : "border-[#23293B] bg-[#151926] hover:bg-[#1C2233]"
                                }`}
                              >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                  <Folder
                                    className="w-5 h-5 shrink-0 cf-icon-motion cf-folder-icon"
                                    style={{
                                      color: folder.color,
                                      fill: `${folder.color}28`,
                                    }}
                                  />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <p className="text-sm font-medium text-[#F1F5F9] truncate">
                                        {folder.name}
                                      </p>
                                      {folder.desktopSynced && (
                                        <span
                                          title={m.dashboard.syncedWithDesktop}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0"
                                        >
                                          <Monitor className="w-2.5 h-2.5" />
                                          <span>Desktop</span>
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-xs text-[#94A3B8]">
                                      {formatRelativeDate(folder.updatedAt)}
                                    </p>
                                  </div>
                                </div>

                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  className="flex items-center gap-1 shrink-0"
                                >
                                  <StarButton
                                    starred={folder.starred}
                                    onToggle={() =>
                                      handleToggleStar("folder", folder.id)
                                    }
                                    ariaLabel={m.dashboard.starAria}
                                    className={`p-1.5 rounded-lg transition-opacity ${
                                      folder.starred
                                        ? "text-amber-400 opacity-100"
                                        : "text-[#94A3B8] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9]"
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFolderNameInput(folder.name);
                                      setFolderColorInput(folder.color);
                                      setModalError(null);
                                      setModal({
                                        type: "rename",
                                        kind: "folder",
                                        id: folder.id,
                                        currentName: folder.name,
                                        currentColor: folder.color,
                                      });
                                    }}
                                    aria-label={m.dashboard.editFolderAria}
                                    className="cf-press cf-btn p-1.5 rounded-lg text-[#94A3B8] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] transition-opacity cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5 cf-icon-motion cf-icon-tilt" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => toggleSelect(selKey)}
                                    aria-label={m.dashboard.selectFolderAria}
                                    className={`cf-press w-5 h-5 rounded-md border flex items-center justify-center transition-colors cursor-pointer ${
                                      isSelected
                                        ? "bg-blue-600 border-blue-500 text-white"
                                        : "border-[#334155] text-transparent opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                                    }`}
                                  >
                                    <Check className="w-3 h-3" />
                                  </button>
                                </div>
                              </motion.div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Files Section: Standard Grid OR Thumbnail Preview Grid */}
                    {visibleFiles.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-medium text-[#94A3B8]">
                          {t(m.dashboard.filesHeading, { count: visibleFiles.length })}
                        </h2>

                        {viewMode === "preview" ? (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                            {displayedFiles.map((file, index) => (
                              <FilePreviewThumbnailCard
                                key={file.id}
                                file={file}
                                masterKey={masterKey}
                                previewCache={previewCache}
                                isSelected={selectedIds.has(`file:${file.id}`)}
                                isCut={cutKeySet.has(`file:${file.id}`)}
                                isNew={recentlyCreatedId === file.id}
                                isDragging={
                                  dragMoveState?.itemKeys.has(`file:${file.id}`) ??
                                  false
                                }
                                index={index}
                                onDragPointerDown={(e) =>
                                  handleItemPointerDown(e, "file", file.id)
                                }
                                onSelectClick={handleFileClick}
                                onPreview={openFilePreview}
                                onContextMenu={(e, f) =>
                                  openItemContextMenu(e, "file", f.id)
                                }
                                onToggleSelect={toggleSelect}
                                onToggleStar={(id) =>
                                  handleToggleStar("file", id)
                                }
                                onDownload={handleDownloadFile}
                                onRename={(f) => {
                                  setFolderNameInput(f.name);
                                  setModalError(null);
                                  setModal({
                                    type: "rename",
                                    kind: "file",
                                    id: f.id,
                                    currentName: f.name,
                                  });
                                }}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5">
                            {displayedFiles.map((file, index) => {
                              const selKey = `file:${file.id}`;
                              const isSelected = selectedIds.has(selKey);
                              const isCut = cutKeySet.has(selKey);
                              const isNew = recentlyCreatedId === file.id;
                              const isDragging =
                                dragMoveState?.itemKeys.has(selKey) ?? false;
                              return (
                                <motion.div
                                  key={file.id}
                                  layout="position"
                                  data-sel-key={selKey}
                                  onPointerDown={(e) =>
                                    handleItemPointerDown(e, "file", file.id)
                                  }
                                  onClick={(e) => handleFileClick(e, file)}
                                  onDoubleClick={() => openFilePreview(file)}
                                  onContextMenu={(e) =>
                                    openItemContextMenu(e, "file", file.id)
                                  }
                                  initial={{
                                    opacity: 0,
                                    transform: "translateY(8px) scale(0.97)",
                                  }}
                                  animate={{
                                    opacity: 1,
                                    transform: "translateY(0px) scale(1)",
                                  }}
                                  transition={{
                                    layout: {
                                      duration: 0.28,
                                      ease: [0.23, 1, 0.32, 1],
                                    },
                                    duration: 0.22,
                                    delay: Math.min(index, 10) * 0.024,
                                    ease: [0.23, 1, 0.32, 1],
                                  }}
                                  className={`group cf-file-card cf-card-lift flex flex-col justify-between rounded-xl border p-4 cursor-pointer select-none ${
                                    isDragging
                                      ? "opacity-45 scale-[0.98]"
                                      : isCut
                                        ? "opacity-55"
                                        : ""
                                  } ${
                                    isSelected
                                      ? "border-blue-500 bg-blue-950/25 ring-1 ring-blue-500/40"
                                      : isNew
                                        ? "border-blue-400/70 bg-[#151926] ring-2 ring-blue-500/35"
                                        : "border-[#23293B] bg-[#151926] hover:bg-[#1C2233]"
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-3 min-w-0 flex-1 text-left">
                                      <div className="w-10 h-10 rounded-xl bg-[#0D1017] border border-[#23293B] flex items-center justify-center shrink-0">
                                        <FileIcon
                                          extension={file.extension}
                                          mimeType={file.mimeType}
                                          className="w-5 h-5 cf-icon-motion cf-file-icon"
                                        />
                                      </div>
                                      <div className="min-w-0">
                                        <p className="text-sm font-medium text-[#F1F5F9] truncate">
                                          {file.name}
                                        </p>
                                        <p className="text-xs text-[#94A3B8]">
                                          {formatBytes(file.size)}
                                        </p>
                                      </div>
                                    </div>

                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleSelect(selKey);
                                      }}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      aria-label={m.dashboard.selectFileAria}
                                      className={`cf-press w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                        isSelected
                                          ? "bg-blue-600 border-blue-500 text-white"
                                          : "border-[#334155] text-transparent opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
                                      }`}
                                    >
                                      <Check className="w-3 h-3" />
                                    </button>
                                  </div>

                                  <div className="mt-4 pt-3 border-t border-[#23293B]/60 flex items-center justify-between text-xs text-[#94A3B8]">
                                    <span>
                                      {formatRelativeDate(file.updatedAt)}
                                    </span>
                                    <div
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      className="flex items-center gap-1"
                                    >
                                      <StarButton
                                        starred={file.starred}
                                        onToggle={() =>
                                          handleToggleStar("file", file.id)
                                        }
                                        ariaLabel="Favorito"
                                        className={`p-1 rounded-md transition-opacity opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto ${
                                          file.starred
                                            ? "text-amber-400"
                                            : "hover:text-[#F1F5F9]"
                                        }`}
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleDownloadFile(file)}
                                        aria-label={m.dashboard.downloadDecryptedAria}
                                        className="cf-press cf-btn p-1 rounded-md opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] transition-opacity cursor-pointer"
                                      >
                                        <Download className="w-3.5 h-3.5 cf-icon-motion cf-icon-down" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setFolderNameInput(file.name);
                                          setModalError(null);
                                          setModal({
                                            type: "rename",
                                            kind: "file",
                                            id: file.id,
                                            currentName: file.name,
                                          });
                                        }}
                                        aria-label={m.dashboard.renameAria}
                                        className="cf-press cf-btn p-1 rounded-md opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] transition-opacity cursor-pointer"
                                      >
                                        <Pencil className="w-3.5 h-3.5 cf-icon-motion cf-icon-tilt" />
                                      </button>
                                    </div>
                                  </div>
                                </motion.div>
                              );
                            })}
                          </div>
                        )}
                        {remainingFilesCount > 0 && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              onClick={() =>
                                setFileRenderLimitState({
                                  scope: currentFileScope,
                                  limit: fileRenderLimit + 200,
                                })
                              }
                              className="cf-press rounded-xl border border-[#23293B] bg-[#10131C] hover:bg-[#151926] px-4 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                            >
                              {t(m.dashboard.showMoreFiles, { count: remainingFilesCount })}
                            </button>
                          </div>
                        )}
                      </section>
                    )}
                  </>
                ) : (
                  /* List View */
                  <div className="rounded-xl border border-[#23293B] bg-[#10131C] overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#23293B] text-xs font-medium text-[#94A3B8]">
                          <th className="py-3 px-4 w-10"></th>
                          <th className="py-3 px-2">{m.dashboard.colName}</th>
                          <th className="py-3 px-4 hidden sm:table-cell">
                            {m.dashboard.colSize}
                          </th>
                          <th className="py-3 px-4 hidden md:table-cell">
                            {m.dashboard.colModified}
                          </th>
                          <th className="py-3 px-4 text-right">{m.dashboard.colActions}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#23293B]/60 text-sm">
                        {visibleFolders.map((folder) => {
                          const selKey = `folder:${folder.id}`;
                          const isSelected = selectedIds.has(selKey);
                          const isCut = cutKeySet.has(selKey);
                          const isDragging =
                            dragMoveState?.itemKeys.has(selKey) ?? false;
                          const isDropTarget =
                            dragMoveState?.targetFolderId === folder.id;
                          return (
                            <motion.tr
                              key={folder.id}
                              layout="position"
                              transition={{
                                layout: {
                                  duration: 0.26,
                                  ease: [0.23, 1, 0.32, 1],
                                },
                              }}
                              data-sel-key={selKey}
                              data-drop-folder-id={
                                section !== "trash" ? folder.id : undefined
                              }
                              onPointerDown={(e) =>
                                handleItemPointerDown(e, "folder", folder.id)
                              }
                              onClick={(e) => handleFolderClick(e, folder)}
                              onDoubleClick={() => openFolder(folder)}
                              onContextMenu={(e) =>
                                openItemContextMenu(e, "folder", folder.id)
                              }
                              className={`cf-folder-card hover:bg-[#151926] transition-colors cursor-pointer select-none ${
                                isDragging
                                  ? "opacity-45"
                                  : isCut
                                    ? "opacity-55"
                                    : ""
                              } ${
                                isDropTarget
                                  ? "bg-blue-500/15 ring-1 ring-inset ring-blue-400"
                                  : isSelected
                                    ? "bg-blue-950/20"
                                    : ""
                              }`}
                            >
                              <td className="py-2.5 px-4">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleSelect(selKey);
                                  }}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  aria-label={m.dashboard.selectFolderAria}
                                  className={`cf-press w-4 h-4 rounded border flex items-center justify-center cursor-pointer ${
                                    isSelected
                                      ? "bg-blue-600 border-blue-500 text-white"
                                      : "border-[#334155] text-transparent"
                                  }`}
                                >
                                  <Check className="w-3 h-3" />
                                </button>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="flex items-center gap-3 font-medium text-[#F1F5F9]">
                                  <Folder
                                    className="w-4 h-4 shrink-0 cf-icon-motion cf-folder-icon"
                                    style={{
                                      color: folder.color,
                                      fill: `${folder.color}28`,
                                    }}
                                  />
                                  <span className="truncate">
                                    {folder.name}
                                  </span>
                                  {folder.desktopSynced && (
                                    <span
                                      title={m.dashboard.syncedWithDesktop}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0"
                                    >
                                      <Monitor className="w-2.5 h-2.5" />
                                      <span>Desktop</span>
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-4 text-xs text-[#94A3B8] hidden sm:table-cell">
                                —
                              </td>
                              <td className="py-2.5 px-4 text-xs text-[#94A3B8] hidden md:table-cell">
                                {formatRelativeDate(folder.updatedAt)}
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1"
                                >
                                  <StarButton
                                    starred={folder.starred}
                                    onToggle={() =>
                                      handleToggleStar("folder", folder.id)
                                    }
                                    ariaLabel={m.dashboard.starAria}
                                    iconClassName="w-4 h-4"
                                    className={`p-1.5 rounded-lg ${
                                      folder.starred
                                        ? "text-amber-400"
                                        : "text-[#94A3B8] hover:text-[#F1F5F9]"
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFolderNameInput(folder.name);
                                      setFolderColorInput(folder.color);
                                      setModalError(null);
                                      setModal({
                                        type: "rename",
                                        kind: "folder",
                                        id: folder.id,
                                        currentName: folder.name,
                                        currentColor: folder.color,
                                      });
                                    }}
                                    aria-label={m.dashboard.editFolderAria}
                                    className="cf-press cf-btn p-1.5 rounded-lg text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                                  >
                                    <Pencil className="w-4 h-4 cf-icon-motion cf-icon-tilt" />
                                  </button>
                                </div>
                              </td>
                            </motion.tr>
                          );
                        })}

                        {displayedFiles.map((file) => {
                          const selKey = `file:${file.id}`;
                          const isSelected = selectedIds.has(selKey);
                          const isCut = cutKeySet.has(selKey);
                          const isDragging =
                            dragMoveState?.itemKeys.has(selKey) ?? false;
                          return (
                            <motion.tr
                              key={file.id}
                              layout="position"
                              transition={{
                                layout: {
                                  duration: 0.26,
                                  ease: [0.23, 1, 0.32, 1],
                                },
                              }}
                              data-sel-key={selKey}
                              onPointerDown={(e) =>
                                handleItemPointerDown(e, "file", file.id)
                              }
                              onClick={(e) => handleFileClick(e, file)}
                              onDoubleClick={() => openFilePreview(file)}
                              onContextMenu={(e) =>
                                openItemContextMenu(e, "file", file.id)
                              }
                              className={`group cf-file-card hover:bg-[#151926] transition-colors cursor-pointer select-none ${
                                isDragging
                                  ? "opacity-45"
                                  : isCut
                                    ? "opacity-55"
                                    : ""
                              } ${
                                isSelected ? "bg-blue-950/20" : ""
                              }`}
                            >
                              <td className="py-2.5 px-4">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleSelect(selKey);
                                  }}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  aria-label={m.dashboard.selectFileAria}
                                  className={`cf-press w-4 h-4 rounded border flex items-center justify-center cursor-pointer ${
                                    isSelected
                                      ? "bg-blue-600 border-blue-500 text-white"
                                      : "border-[#334155] text-transparent"
                                  }`}
                                >
                                  <Check className="w-3 h-3" />
                                </button>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="flex items-center gap-3 font-medium text-[#F1F5F9] text-left">
                                  <FileIcon
                                    extension={file.extension}
                                    mimeType={file.mimeType}
                                    className="w-4 h-4 shrink-0 cf-icon-motion cf-file-icon"
                                  />
                                  <span className="truncate max-w-[240px] sm:max-w-md">
                                    {file.name}
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 px-4 text-xs text-[#94A3B8] hidden sm:table-cell">
                                {formatBytes(file.size)}
                              </td>
                              <td className="py-2.5 px-4 text-xs text-[#94A3B8] hidden md:table-cell">
                                {formatRelativeDate(file.updatedAt)}
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1"
                                >
                                  <StarButton
                                    starred={file.starred}
                                    onToggle={() =>
                                      handleToggleStar("file", file.id)
                                    }
                                    ariaLabel="Favorito"
                                    iconClassName="w-4 h-4"
                                    className={`p-1.5 rounded-lg transition-opacity opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto ${
                                      file.starred
                                        ? "text-amber-400"
                                        : "text-[#94A3B8] hover:text-[#F1F5F9]"
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadFile(file)}
                                    aria-label={m.dashboard.downloadDecryptedAria}
                                    className="cf-press cf-btn p-1.5 rounded-lg text-[#94A3B8] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] transition-opacity cursor-pointer"
                                  >
                                    <Download className="w-4 h-4 cf-icon-motion cf-icon-down" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFolderNameInput(file.name);
                                      setModalError(null);
                                      setModal({
                                        type: "rename",
                                        kind: "file",
                                        id: file.id,
                                        currentName: file.name,
                                      });
                                    }}
                                    aria-label={m.dashboard.renameAria}
                                    className="cf-press cf-btn p-1.5 rounded-lg text-[#94A3B8] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] transition-opacity cursor-pointer"
                                  >
                                    <Pencil className="w-4 h-4 cf-icon-motion cf-icon-tilt" />
                                  </button>
                                </div>
                              </td>
                            </motion.tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {remainingFilesCount > 0 && (
                      <div className="flex justify-center border-t border-[#23293B] py-3">
                        <button
                          type="button"
                          onClick={() =>
                            setFileRenderLimitState({
                              scope: currentFileScope,
                              limit: fileRenderLimit + 200,
                            })
                          }
                          className="cf-press rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-4 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                        >
                          {t(m.dashboard.showMoreFiles, { count: remainingFilesCount })}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>

        {/* Drag & Drop Overlay */}
        <AnimatePresence>
          {isDraggingOver && (
            <motion.div
              key="drag-upload-overlay"
              initial={{ opacity: 0, transform: "scale(0.985)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.985)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              className="absolute inset-0 z-30 bg-blue-950/75 backdrop-blur-sm border-2 border-dashed border-blue-400 m-3 rounded-2xl flex flex-col items-center justify-center pointer-events-none"
            >
              <motion.div
                animate={{
                  transform: [
                    "translateY(0px)",
                    "translateY(-6px)",
                    "translateY(0px)",
                  ],
                }}
                transition={{
                  duration: 1.6,
                  repeat: Infinity,
                  ease: "easeInOut",
                }}
                className="w-16 h-16 rounded-2xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center mb-3 shadow-2xl"
              >
                <Upload className="w-8 h-8 text-blue-300" />
              </motion.div>
              <p className="text-lg font-medium text-white">
                {m.dashboard.dropOverlayText}
              </p>
              <p className="text-xs text-blue-200 mt-1">
                AES-256-GCM en el navegador antes de subir
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Hidden input for resuming interrupted multipart uploads */}
        <input
          ref={resumeFileInputRef}
          type="file"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            const target = resumeTargetSessionRef.current;
            resumeTargetSessionRef.current = null;
            if (!file || !target) return;

            const check = doesFileMatchUploadSession(file, target);
            if (!check.matches) {
              toast.error(m.dashboard.toastResumeIncompatibleTitle, {
                description: check.reason,
              });
              return;
            }
            await handleUploadFiles([file]);
          }}
        />

        {/* Upload Progress Queue */}
        <AnimatePresence>
          {(uploadTasks.length > 0 || resumableSessions.length > 0) && (
            <motion.div
              key="upload-queue"
              initial={{ opacity: 0, transform: "translateY(16px) scale(0.96)" }}
              animate={{ opacity: 1, transform: "translateY(0px) scale(1)" }}
              exit={{ opacity: 0, transform: "translateY(16px) scale(0.96)" }}
              transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
              className="fixed bottom-4 left-4 lg:left-72 z-40 w-80 rounded-2xl border border-[#23293B] bg-[#151926]/95 backdrop-blur-md p-4 shadow-2xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#F1F5F9]">
                <span className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-blue-400" />
                  <span className="truncate">{m.dashboard.uploadQueueTitle}</span>
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="rounded-full bg-[#090B10] px-2 py-0.5 text-[11px] font-mono text-[#94A3B8] tabular-nums">
                    {uploadQueueMinimized &&
                    uploadTasks.some(
                      (t) =>
                        t.stage === "encrypting" ||
                        t.stage === "uploading" ||
                        t.stage === "syncing"
                    )
                      ? `${
                          uploadTasks.filter(
                            (t) =>
                              t.stage === "encrypting" ||
                              t.stage === "uploading" ||
                              t.stage === "syncing"
                          ).length
                        } · ${Math.round(
                          uploadTasks.reduce((sum, t) => sum + t.progress, 0) /
                            uploadTasks.length
                        )}%`
                      : uploadTasks.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setUploadQueueMinimized((prev) => !prev)}
                    title={
                      uploadQueueMinimized
                        ? m.dashboard.uploadQueueExpandTitle
                        : m.dashboard.uploadQueueMinimizeTitle
                    }
                    aria-label={
                      uploadQueueMinimized
                        ? m.dashboard.uploadQueueExpandAria
                        : m.dashboard.uploadQueueMinimizeAria
                    }
                    className="rounded-md p-1 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233] transition-colors cursor-pointer"
                  >
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-200 ${
                        uploadQueueMinimized ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={dismissUploadQueue}
                    title={
                      uploadTasks.some(
                        (t) =>
                          t.stage === "encrypting" ||
                          t.stage === "uploading" ||
                          t.stage === "syncing"
                      )
                        ? m.dashboard.uploadQueueMinimizeClearTitle
                        : m.dashboard.uploadQueueDismissTitle
                    }
                    aria-label={m.dashboard.uploadQueueDismissAria}
                    className="rounded-md p-1 text-[#94A3B8] hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {!uploadQueueMinimized && (
                <div className="space-y-3 max-h-52 overflow-y-auto pr-0.5">
                  <AnimatePresence initial={false}>
                    {uploadTasks.map((task) => (
                      <motion.div
                        key={task.id}
                        initial={{ opacity: 0, transform: "translateY(6px)" }}
                        animate={{ opacity: 1, transform: "translateY(0px)" }}
                        exit={{ opacity: 0, transform: "translateY(-4px)" }}
                        transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                        className="space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-[#CBD5E1] truncate min-w-0 flex-1">
                            {task.fileName}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap text-[11px] font-medium tabular-nums ${
                              task.stage === "error"
                                ? "text-red-400"
                                : task.stage === "done"
                                  ? "text-emerald-400"
                                  : "text-blue-300"
                            }`}
                          >
                            {(task.stage === "encrypting" ||
                              task.stage === "uploading" ||
                              task.stage === "syncing") && (
                              <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
                            )}
                            {task.stage === "done" && (
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                            )}
                            {task.stage === "encrypting" &&
                              (task.totalParts && task.totalParts > 1
                                ? t(m.dashboard.uploadStageEncryptingPart, {
                                    current: task.currentPart ?? 1,
                                    total: task.totalParts,
                                  })
                                : t(m.dashboard.uploadStageEncrypting, {
                                    progress: task.progress,
                                  }))}
                            {task.stage === "uploading" &&
                              (task.totalParts && task.totalParts > 1
                                ? t(m.dashboard.uploadStageUploadingPart, {
                                    current: task.currentPart ?? 1,
                                    total: task.totalParts,
                                    progress: task.progress,
                                  })
                                : t(m.dashboard.uploadStageUploading, {
                                    progress: task.progress,
                                  }))}
                            {task.stage === "syncing" && m.dashboard.uploadStageSyncing}
                            {task.stage === "done" && m.dashboard.uploadStageDone}
                            {task.stage === "error" && m.dashboard.uploadStageError}
                            {(task.stage === "encrypting" ||
                              task.stage === "uploading") && (
                              <button
                                type="button"
                                onClick={() => cancelUploadTask(task.id)}
                                title={m.dashboard.cancelUploadTitle}
                                aria-label={t(m.dashboard.cancelUploadAria, {
                                  name: task.fileName,
                                })}
                                className="ml-1 rounded p-0.5 text-[#94A3B8] hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                            {(task.stage === "done" ||
                              task.stage === "error") && (
                              <button
                                type="button"
                                onClick={() => dismissUploadTask(task.id)}
                                title={m.dashboard.uploadDismissBtn}
                                aria-label={t(m.dashboard.uploadDismissAria, {
                                  name: task.fileName,
                                })}
                                className="ml-1 rounded p-0.5 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233] transition-colors cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[#090B10] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-200 ${
                              task.stage === "error"
                                ? "bg-red-500"
                                : task.stage === "done"
                                  ? "bg-emerald-500"
                                  : "bg-blue-500 cf-shimmer-bar"
                            }`}
                            style={{ width: `${task.progress}%` }}
                          />
                        </div>
                      </motion.div>
                    ))}
                    {resumableSessions
                      .filter(
                        (s) =>
                          !uploadTasks.some(
                            (t) =>
                              t.fileName === s.fileName &&
                              (t.stage === "encrypting" ||
                                t.stage === "uploading" ||
                                t.stage === "syncing")
                          )
                      )
                      .map((s) => {
                        const pct = Math.round(
                          (s.completedParts.length / Math.max(1, s.totalParts)) *
                            100
                        );
                        return (
                          <div
                            key={s.uploadId}
                            className="rounded-xl border border-[#23293B] bg-[#0D1017] p-2.5 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="text-[#CBD5E1] truncate min-w-0 flex-1">
                                {s.fileName}
                              </span>
                              <span className="text-[11px] font-mono text-amber-300 shrink-0">
                                {s.completedParts.length}/{s.totalParts} · {pct}%
                              </span>
                            </div>
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  resumeTargetSessionRef.current = s;
                                  resumeFileInputRef.current?.click();
                                }}
                                className="rounded-md bg-blue-600/90 hover:bg-blue-500 px-2 py-1 text-[11px] font-medium text-white cursor-pointer"
                              >
                                {m.dashboard.uploadResumeBtn}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await deleteUploadSession(s.uploadId);
                                  void refreshResumableSessions();
                                }}
                                className="rounded-md border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-red-400 cursor-pointer"
                              >
                                {m.dashboard.uploadDismissBtn}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </AnimatePresence>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Modals */}
      <AnimatePresence>
        {(modal.type === "new-folder" || modal.type === "rename") && (
          <motion.div
            key="modal-folder-rename"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => {
              setModalError(null);
              setModal({ type: "none" });
            }}
          >
            <motion.form
              key="folder-rename-form"
              role="dialog"
              aria-modal="true"
              aria-label={
                modal.type === "new-folder" ? m.dashboard.modalNewFolder : m.dashboard.modalRename
              }
              initial={{ opacity: 0, transform: "scale(0.96)" }}
              animate={
                modalShaking
                  ? {
                      opacity: 1,
                      transform: [
                        "translateX(-6px) scale(1)",
                        "translateX(5px) scale(1)",
                        "translateX(-3px) scale(1)",
                        "translateX(0px) scale(1)",
                      ],
                    }
                  : { opacity: 1, transform: "scale(1)" }
              }
              exit={{ opacity: 0, transform: "scale(0.96)" }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={
                modal.type === "new-folder"
                  ? handleCreateFolder
                  : handleRenameSubmit
              }
              className="w-full max-w-sm rounded-2xl border border-[#23293B] bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <h3 className="text-base font-medium text-[#F1F5F9]">
                {modal.type === "new-folder"
                  ? m.dashboard.modalNewFolder
                  : modal.kind === "folder"
                    ? m.dashboard.modalRename
                    : m.dashboard.modalRenameFile}
              </h3>

              <div className="space-y-2">
                <div className="flex items-center gap-2.5">
                  {(modal.type === "new-folder" ||
                    (modal.type === "rename" && modal.kind === "folder")) && (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#23293B] bg-[#090B10]">
                      <Folder
                        className="w-5 h-5"
                        style={{
                          color: folderColorInput,
                          fill: `${folderColorInput}28`,
                        }}
                      />
                    </div>
                  )}
                  <input
                    ref={renameInputRef}
                    type="text"
                    value={folderNameInput}
                    onChange={(e) => {
                      setFolderNameInput(e.target.value);
                      if (modalError) setModalError(null);
                    }}
                    placeholder={m.dashboard.modalNamePlaceholder}
                    autoFocus
                    required
                    className={`w-full rounded-xl border bg-[#090B10] px-3.5 py-2.5 text-sm text-[#F1F5F9] focus:outline-none transition-colors ${
                      modalError
                        ? "border-red-500/70 focus:border-red-400"
                        : "border-[#23293B] focus:border-blue-500"
                    }`}
                  />
                </div>
                {modalError && (
                  <p
                    role="alert"
                    className="flex items-start gap-1.5 text-xs text-red-300"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-400" />
                    <span>{modalError}</span>
                  </p>
                )}
              </div>

              {(modal.type === "new-folder" ||
                (modal.type === "rename" && modal.kind === "folder")) && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-[#94A3B8]">{m.dashboard.folderColorLabel}</p>
                    <span className="text-[11px] font-mono text-[#94A3B8]">
                      {FOLDER_COLORS.find(
                        (c) =>
                          c.value.toLowerCase() ===
                          folderColorInput.toLowerCase()
                      )?.name ?? folderColorInput.toUpperCase()}
                    </span>
                  </div>
                  <div className="grid grid-cols-7 gap-2">
                    {FOLDER_COLORS.map((c) => {
                      const active =
                        folderColorInput.toLowerCase() ===
                        c.value.toLowerCase();
                      return (
                        <button
                          key={c.value}
                          type="button"
                          onClick={() => setFolderColorInput(c.value)}
                          aria-label={c.name}
                          title={c.name}
                          className={`cf-press w-7 h-7 rounded-full transition-transform cursor-pointer ${
                            active
                              ? "ring-2 ring-white ring-offset-2 ring-offset-[#10131C] scale-110"
                              : "hover:scale-110"
                          }`}
                          style={{ backgroundColor: c.value }}
                        />
                      );
                    })}
                    {/* Custom color picker swatch */}
                    <label
                      title={m.dashboard.customColorTitle}
                      className="cf-press relative w-7 h-7 rounded-full border border-dashed border-[#475569] bg-[#151926] hover:border-[#94A3B8] flex items-center justify-center cursor-pointer overflow-hidden"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#CBD5E1]" />
                      <input
                        type="color"
                        value={folderColorInput}
                        onChange={(e) => setFolderColorInput(e.target.value)}
                        aria-label={m.dashboard.chooseCustomColorAria}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setModal({ type: "none" });
                  }}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="submit"
                  className="cf-press rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                >
                  {m.common.save}
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}

        {modal.type === "move" && (
          <motion.div
            key="modal-move"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => setModal({ type: "none" })}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label={t(m.dashboard.modalMoveTitle, { count: modal.items.length })}
              initial={{ opacity: 0, transform: "scale(0.96)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.96)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-[#23293B] bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <h3 className="text-base font-medium text-[#F1F5F9]">
                {t(m.dashboard.modalMoveTitle, { count: modal.items.length })}
              </h3>
              <div className="max-h-60 overflow-y-auto space-y-1 border border-[#23293B] rounded-xl p-2 bg-[#090B10]">
                <button
                  type="button"
                  onClick={() => setMoveTargetId(null)}
                  className={`cf-press w-full flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium cursor-pointer ${
                    moveTargetId === null
                      ? "bg-blue-600/20 text-blue-300"
                      : "text-[#CBD5E1] hover:bg-[#151926]"
                  }`}
                >
                  <HardDrive className="w-4 h-4" />
                  <span>{m.dashboard.modalRootMyCloud}</span>
                </button>
                {folderTreeOptions.map(({ folder: f, depth }) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setMoveTargetId(f.id)}
                    style={{ paddingLeft: `${12 + depth * 14}px` }}
                    className={`cf-press w-full flex items-center gap-2 pr-3 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                      moveTargetId === f.id
                        ? "bg-blue-600/20 text-blue-300"
                        : "text-[#CBD5E1] hover:bg-[#151926]"
                    }`}
                  >
                    <Folder
                      className="w-4 h-4 shrink-0"
                      style={{ color: f.color, fill: `${f.color}28` }}
                    />
                    <span className="truncate">{f.name}</span>
                  </button>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModal({ type: "none" })}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="button"
                  onClick={handleMoveSubmit}
                  className="cf-press rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                >
                  {m.dashboard.modalMoveHereBtn}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}

        {modal.type === "confirm-trash" && (
          <motion.div
            key="modal-confirm-trash"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => setModal({ type: "none" })}
          >
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-trash-title"
              initial={{ opacity: 0, transform: "scale(0.95) translateY(6px)" }}
              animate={{ opacity: 1, transform: "scale(1) translateY(0px)" }}
              exit={{ opacity: 0, transform: "scale(0.95) translateY(6px)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-amber-500/30 bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5 text-amber-400" />
                </div>
                <div className="min-w-0 space-y-1">
                  <h3
                    id="confirm-trash-title"
                    className="text-base font-medium text-[#F1F5F9]"
                  >
                    {modal.items.length === 1
                      ? m.dashboard.modalTrashOneTitle
                      : t(m.dashboard.modalTrashManyTitle, {
                          count: modal.items.length,
                        })}
                  </h3>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    {m.dashboard.modalTrashDesc}
                  </p>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setModal({ type: "none" })}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const items = modal.items;
                    setModal({ type: "none" });
                    void executeTrashItems(items, true);
                  }}
                  className="cf-press rounded-xl bg-amber-600 hover:bg-amber-500 px-4 py-2 text-xs font-medium text-white cursor-pointer shadow-sm"
                >
                  {m.dashboard.modalMoveToTrashBtn}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}

        {modal.type === "confirm-permanent-delete" && (
          <motion.div
            key="modal-confirm-permanent-delete"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => setModal({ type: "none" })}
          >
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-delete-title"
              aria-describedby="confirm-delete-desc"
              initial={{ opacity: 0, transform: "scale(0.95) translateY(6px)" }}
              animate={{ opacity: 1, transform: "scale(1) translateY(0px)" }}
              exit={{ opacity: 0, transform: "scale(0.95) translateY(6px)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-red-500/30 bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5 text-red-400" />
                </div>
                <div className="min-w-0 space-y-1">
                  <h3
                    id="confirm-delete-title"
                    className="text-base font-medium text-[#F1F5F9]"
                  >
                    {modal.isEmptyTrash
                      ? m.dashboard.modalEmptyTrashTitle
                      : modal.items.length === 1
                        ? m.dashboard.modalPermDeleteOneTitle
                        : t(m.dashboard.modalPermDeleteManyTitle, {
                            count: modal.items.length,
                          })}
                  </h3>
                  <p
                    id="confirm-delete-desc"
                    className="text-xs text-[#94A3B8] leading-relaxed"
                  >
                    {modal.isEmptyTrash
                      ? t(m.dashboard.modalPermDeleteTrashCount, {
                          count: modal.items.length,
                        })
                      : modal.items.length === 1
                        ? (() => {
                            const item = modal.items[0];
                            const itemName =
                              item.kind === "folder"
                                ? manifest.folders.find((f) => f.id === item.id)
                                    ?.name
                                : manifest.files.find((f) => f.id === item.id)
                                    ?.name;
                            return itemName
                              ? t(m.dashboard.modalPermDeleteNamed, {
                                  name: itemName,
                                })
                              : m.dashboard.modalPermDeleteSingle;
                          })()
                        : t(m.dashboard.modalPermDeleteMany, {
                            count: modal.items.length,
                          })}{" "}
                    {m.dashboard.modalPermDeleteWarning}
                  </p>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setModal({ type: "none" })}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const items = modal.items;
                    setModal({ type: "none" });
                    void handlePermanentDelete(items);
                  }}
                  className="cf-press rounded-xl bg-red-600 hover:bg-red-500 px-4 py-2 text-xs font-medium text-white cursor-pointer shadow-sm"
                >
                  {modal.isEmptyTrash
                    ? m.dashboard.emptyTrashBtn
                    : m.dashboard.modalPermDeleteBtn}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}

        {modal.type === "preview" && (
          <FilePreviewModal
            key="modal-preview"
            file={modal.file}
            files={visibleFiles}
            masterKey={masterKey}
            previewCache={previewCache}
            onSelectFile={(nextFile) =>
              setModal({ type: "preview", file: nextFile })
            }
            onClose={() => setModal({ type: "none" })}
            onSavingChange={setPreviewSaving}
            onFileUpdated={async (updatedFile, oldBlobId) => {
              await persistManifest(
                (curr) => ({
                  ...curr,
                  files: curr.files.map((f) =>
                    f.id === updatedFile.id ? updatedFile : f
                  ),
                }),
                formatCommitTitle(settings, "update_file")
              );
              const stillReferenced = manifestRef.current.files.some(
                (f) => f.blobId === oldBlobId
              );
              if (!stillReferenced) {
                const delTitle = encodeURIComponent(
                  formatCommitTitle(settings, "delete_blob", oldBlobId)
                );
                fetch(`/api/hf/blob/${oldBlobId}?commitTitle=${delTitle}`, {
                  method: "DELETE",
                }).catch(() => {});
              }
              historyRef.current = EMPTY_VAULT_HISTORY;
              setHistory(EMPTY_VAULT_HISTORY);
              setModal({ type: "preview", file: updatedFile });
            }}
          />
        )}

        {modal.type === "shortcuts" && (
          <ShortcutsModal
            key="modal-shortcuts"
            isMac={isMac}
            onClose={() => setModal({ type: "none" })}
          />
        )}

        {modal.type === "settings" && (
          <SettingsModal
            key="modal-settings"
            session={session}
            vaultMeta={vaultMeta}
            manifest={manifest}
            datasets={datasets}
            hfStorage={hfStorage}
            hfStorageLoading={hfStorageLoading}
            previewCacheBytes={previewCache.bytesUsed}
            previewCacheCount={previewCache.size}
            hasBusyTransfer={hasBusyTransfer}
            onClose={() => setModal({ type: "none" })}
            onRefreshStorage={refreshHfStorage}
            onRefreshDatasets={refreshDatasets}
            onRepoRenamed={onRepoRenamed}
            onRepoVisibilityChanged={onRepoVisibilityChanged}
            onOpenCreateDataset={openCreateDatasetModal}
            onOpenShortcuts={() => setModal({ type: "shortcuts" })}
            onClearPreviewCache={() => previewCache.clear()}
            onApplyExplorerDefaults={(nextView, nextSortField, nextSortDir) => {
              setViewMode(nextView);
              setSortField(nextSortField);
              setSortDir(nextSortDir);
            }}
            onLockVault={() => {
              setModal({ type: "none" });
              handleLock();
            }}
            onDisconnect={() => {
              setModal({ type: "none" });
              handleDisconnectAll();
            }}
          />
        )}

        {modal.type === "create-dataset" && (
          <motion.div
            key="modal-create-dataset"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => {
              if (!datasetBusy) {
                setDatasetError(null);
                setModal({ type: "none" });
              }
            }}
          >
            <motion.form
              role="dialog"
              aria-modal="true"
              aria-label={m.dashboard.modalCreateDatasetAria}
              initial={{ opacity: 0, transform: "scale(0.96)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.96)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleCreateDatasetSubmit}
              className="w-full max-w-md rounded-2xl border border-[#23293B] bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center">
                    <Database className="w-4 h-4 text-blue-400" />
                  </div>
                  <div>
                    <h3 className="text-base font-medium text-[#F1F5F9]">
                      {m.dashboard.modalCreateDatasetTitle}
                    </h3>
                    <p className="text-xs text-[#94A3B8]">
                      {session.username}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={datasetBusy}
                  onClick={() => setModal({ type: "none" })}
                  className="p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="new-dataset-name"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  {m.dashboard.modalDatasetNameLabel}
                </label>
                <input
                  id="new-dataset-name"
                  type="text"
                  value={newDatasetName}
                  onChange={(e) => {
                    setNewDatasetName(e.target.value);
                    if (datasetError) setDatasetError(null);
                  }}
                  placeholder="my-personal-vault"
                  autoFocus
                  required
                  className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 text-sm font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                />
                {newDatasetName.trim() && (
                  <p className="text-[11px] font-mono text-[#94A3B8] truncate">
                    {session.username}/{newDatasetName.trim()}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#CBD5E1]">
                  {m.settings.visibilityTitle}
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewDatasetVisibility("private")}
                    className={`cf-press flex flex-col items-start gap-1 rounded-xl border p-3 text-left cursor-pointer ${
                      newDatasetVisibility === "private"
                        ? "border-emerald-500/50 bg-emerald-500/10"
                        : "border-[#23293B] bg-[#090B10] hover:border-[#334155]"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-[#F1F5F9]">
                      <Lock className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{m.common.privateLabel}</span>
                    </span>
                    <span className="text-[11px] text-[#94A3B8]">
                      {hfStorage?.isPro ? "1 TB" : "100 GB"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewDatasetVisibility("public")}
                    className={`cf-press flex flex-col items-start gap-1 rounded-xl border p-3 text-left cursor-pointer ${
                      newDatasetVisibility === "public"
                        ? "border-amber-500/50 bg-amber-500/10"
                        : "border-[#23293B] bg-[#090B10] hover:border-[#334155]"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-[#F1F5F9]">
                      <Globe className="w-3.5 h-3.5 text-amber-400" />
                      <span>{m.common.publicLabel}</span>
                    </span>
                    <span className="text-[11px] text-[#94A3B8]">
                      6.9 TB
                    </span>
                  </button>
                </div>
                {newDatasetVisibility === "public" && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 leading-relaxed">
                    AES-256-GCM · {m.dashboard.modalCreateDatasetPublicNote}
                  </p>
                )}
              </div>

              <div className="space-y-3 pt-1 border-t border-[#23293B]/70">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="new-dataset-password"
                      className="block text-xs font-medium text-[#CBD5E1]"
                    >
                      {m.dashboard.modalMasterPasswordE2ee}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const generated = generateSecurePassword(64);
                        setDatasetPassword(generated);
                        setDatasetConfirmPassword(generated);
                        setDatasetShowPassword(true);
                        setDatasetError(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20 hover:text-blue-200 transition-colors cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>{m.setup.generate64}</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="new-dataset-password"
                      type={datasetShowPassword ? "text" : "password"}
                      value={datasetPassword}
                      onChange={(e) => setDatasetPassword(e.target.value)}
                      placeholder="••••••••••••••••"
                      autoComplete="new-password"
                      required
                      className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 pr-10 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setDatasetShowPassword((v) => !v)}
                      aria-label={
                        datasetShowPassword
                          ? m.dashboard.modalHidePassword
                          : m.dashboard.modalShowPassword
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                    >
                      {datasetShowPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {(() => {
                  const strength = getPasswordStrength(datasetPassword, locale);
                  return (
                    <div className="space-y-1">
                      <div className="grid grid-cols-4 gap-1.5">
                        {[1, 2, 3, 4].map((level) => (
                          <div
                            key={level}
                            className="h-1 rounded-full transition-colors duration-200"
                            style={{
                              backgroundColor:
                                strength.score >= level
                                  ? strength.color
                                  : "#1E293B",
                            }}
                          />
                        ))}
                      </div>
                      <p className="text-[11px] text-[#94A3B8] flex justify-between">
                        <span>{m.setup.passwordStrength}</span>
                        <span style={{ color: strength.color }}>
                          {strength.label}
                        </span>
                      </p>
                    </div>
                  );
                })()}

                <div className="space-y-1.5">
                  <label
                    htmlFor="new-dataset-confirm"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    {m.dashboard.modalConfirmMasterPassword}
                  </label>
                  <input
                    id="new-dataset-confirm"
                    type={datasetShowPassword ? "text" : "password"}
                    value={datasetConfirmPassword}
                    onChange={(e) => setDatasetConfirmPassword(e.target.value)}
                    placeholder="••••••••••••••••"
                    autoComplete="new-password"
                    required
                    className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <label className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-2.5 text-[11px] leading-relaxed text-[#CBD5E1] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={datasetAckNoRecovery}
                    onChange={(e) => setDatasetAckNoRecovery(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#334155] bg-[#090B10] text-blue-600 focus:ring-2 focus:ring-blue-500/40"
                  />
                  <span>
                    <strong className="text-amber-300">Zero-Knowledge</strong>:{" "}
                    {m.dashboard.modalAckCreatePrefix}{" "}
                    <strong className="text-amber-300">
                      {m.dashboard.modalAckCreateStrong}
                    </strong>
                    .
                  </span>
                </label>
              </div>

              {datasetError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                >
                  {datasetError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={datasetBusy}
                  onClick={() => setModal({ type: "none" })}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={datasetBusy || !datasetAckNoRecovery}
                  className="cf-press inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                >
                  {datasetBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {datasetBusy ? m.dashboard.modalCreatingInit : m.dashboard.modalCreateAndOpen}
                  </span>
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}

        {modal.type === "unlock-dataset" && (
          <motion.div
            key="modal-unlock-dataset"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => {
              if (!datasetBusy) {
                setDatasetError(null);
                setModal({ type: "none" });
              }
            }}
          >
            <motion.form
              role="dialog"
              aria-modal="true"
              aria-label={m.dashboard.unlockDatasetAria}
              initial={{ opacity: 0, transform: "scale(0.96)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.96)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleUnlockDatasetSubmit}
              className="w-full max-w-sm rounded-2xl border border-[#23293B] bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {modal.dataset.private ? (
                      <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Globe className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <h3 className="text-base font-medium text-[#F1F5F9] truncate">
                      {modal.dataset.name}
                    </h3>
                  </div>
                  <p className="text-xs font-mono text-[#94A3B8] truncate mt-0.5">
                    {modal.dataset.id}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={datasetBusy}
                  onClick={() => setModal({ type: "none" })}
                  className="p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {unlockTargetChecking ? (
                <div className="py-6 flex flex-col items-center gap-2.5 text-center">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
                  <p className="text-xs text-[#94A3B8]">
                    {m.dashboard.modalCheckingVault}
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="unlock-dataset-password"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        {unlockTargetMeta
                          ? m.dashboard.modalDatasetMasterPassword
                          : m.setup.createPasswordTitle}
                      </label>
                      {!unlockTargetMeta && (
                        <button
                          type="button"
                          onClick={() => {
                            const generated = generateSecurePassword(64);
                            setDatasetPassword(generated);
                            setDatasetConfirmPassword(generated);
                            setDatasetShowPassword(true);
                            setDatasetError(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20 hover:text-blue-200 transition-colors cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>{m.setup.generate64}</span>
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="unlock-dataset-password"
                        type={datasetShowPassword ? "text" : "password"}
                        value={datasetPassword}
                        onChange={(e) => {
                          setDatasetPassword(e.target.value);
                          if (datasetError) setDatasetError(null);
                        }}
                        placeholder="••••••••••••••••"
                        autoComplete={
                          unlockTargetMeta ? "current-password" : "new-password"
                        }
                        autoFocus
                        required
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 pr-10 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setDatasetShowPassword((v) => !v)}
                        aria-label={
                          datasetShowPassword
                            ? m.dashboard.modalHidePassword
                            : m.dashboard.modalShowPassword
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                      >
                        {datasetShowPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {!unlockTargetMeta && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="unlock-dataset-confirm"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        {m.dashboard.modalConfirmMasterPassword}
                      </label>
                      <input
                        id="unlock-dataset-confirm"
                        type={datasetShowPassword ? "text" : "password"}
                        value={datasetConfirmPassword}
                        onChange={(e) =>
                          setDatasetConfirmPassword(e.target.value)
                        }
                        placeholder="••••••••••••••••"
                        autoComplete="new-password"
                        required
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                      />
                    </div>
                  )}

                  {datasetError && (
                    <p
                      role="alert"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                    >
                      {datasetError}
                    </p>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={datasetBusy}
                      onClick={() => setModal({ type: "none" })}
                      className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                    >
                      {m.common.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={datasetBusy}
                      className="cf-press inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                    >
                      {datasetBusy && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      )}
                      <span>
                        {datasetBusy
                          ? m.dashboard.modalUnlockingBtn
                          : unlockTargetMeta
                            ? m.setup.unlockVaultBtn
                            : m.setup.initVaultBtn}
                      </span>
                    </button>
                  </div>
                </>
              )}
            </motion.form>
          </motion.div>
        )}

        {modal.type === "delete-dataset" && (
          <motion.div
            key="modal-delete-dataset"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            onClick={() => {
              if (!datasetBusy) {
                setDatasetError(null);
                setModal({ type: "none" });
              }
            }}
          >
            <motion.form
              role="alertdialog"
              aria-modal="true"
              aria-label={m.dashboard.modalDeleteDatasetAria}
              initial={{ opacity: 0, transform: "scale(0.96)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.96)" }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleDeleteDatasetSubmit}
              className="w-full max-w-md rounded-2xl border border-red-500/30 bg-[#10131C] p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center">
                    <AlertTriangle className="w-4 h-4 text-red-400" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-medium text-[#F1F5F9]">
                      {m.dashboard.modalDeleteDatasetTitle}
                    </h3>
                    <p className="text-xs font-mono text-[#94A3B8] truncate">
                      {modal.dataset.id}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={datasetBusy}
                  onClick={() => setModal({ type: "none" })}
                  className="p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-200 leading-relaxed">
                {m.dashboard.modalDeleteDatasetWarning}
              </div>

              <label className="flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteDatasetConfirmChecked}
                  onChange={(e) => {
                    setDeleteDatasetConfirmChecked(e.target.checked);
                    if (datasetError) setDatasetError(null);
                  }}
                  className="sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    deleteDatasetConfirmChecked
                      ? "border-red-500 bg-red-500 text-white"
                      : "border-[#334155] bg-[#090B10] text-transparent"
                  }`}
                >
                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                </span>
                <span>
                  <strong className="font-mono text-[#F1F5F9]">
                    {modal.dataset.name}
                  </strong>
                </span>
              </label>

              <div className="space-y-1.5">
                <label
                  htmlFor="delete-dataset-password"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  {m.dashboard.modalDatasetMasterPassword}
                </label>
                <div className="relative">
                  <input
                    id="delete-dataset-password"
                    type={datasetShowPassword ? "text" : "password"}
                    value={datasetPassword}
                    onChange={(e) => {
                      setDatasetPassword(e.target.value);
                      if (datasetError) setDatasetError(null);
                    }}
                    placeholder="••••••••••••••••"
                    autoComplete="current-password"
                    required
                    className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 pr-10 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-red-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setDatasetShowPassword((v) => !v)}
                    aria-label={
                      datasetShowPassword
                        ? m.dashboard.modalHidePassword
                        : m.dashboard.modalShowPassword
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                  >
                    {datasetShowPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {datasetError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                >
                  {datasetError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={datasetBusy}
                  onClick={() => setModal({ type: "none" })}
                  className="cf-press rounded-xl border border-[#23293B] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#151926] cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={
                    datasetBusy ||
                    !deleteDatasetConfirmChecked ||
                    !datasetPassword
                  }
                  className="cf-press inline-flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                >
                  {datasetBusy && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>
                    {datasetBusy ? m.dashboard.modalDeletingBtn : m.dashboard.modalDeleteDatasetPermBtn}
                  </span>
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Right-click Context Menu */}
      {contextMenu && (
        <div
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 w-58 rounded-xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-md p-1.5 shadow-2xl text-xs"
        >
          {contextMenu.target ? (
            section !== "trash" ? (
              <>
                {selectedItems.length === 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = selectedItems[0];
                      setContextMenu(null);
                      if (item.kind === "folder") {
                        const folder = visibleFolders.find(
                          (f) => f.id === item.id
                        );
                        if (folder) openFolder(folder);
                      } else {
                        const file = visibleFiles.find((f) => f.id === item.id);
                        if (file) openFilePreview(file);
                      }
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Eye className="w-3.5 h-3.5 text-blue-400" />
                      <span>
                        {selectedItems[0].kind === "folder"
                          ? "Abrir"
                          : "Vista previa"}
                      </span>
                    </span>
                    <kbd className="font-mono text-[10px] text-[#94A3B8]">
                      {formatShortcut("open", isMac)}
                    </kbd>
                  </button>
                )}

                {selectedFilesList.length === 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const file = selectedFilesList[0];
                      setContextMenu(null);
                      handleDownloadFile(file);
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Download className="w-3.5 h-3.5 text-[#94A3B8]" />
                      <span>{m.dashboard.ctxDownload}</span>
                    </span>
                    <kbd className="font-mono text-[10px] text-[#94A3B8]">
                      {formatShortcut("download", isMac)}
                    </kbd>
                  </button>
                )}

                {selectedItems.length === 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = selectedItems[0];
                      setContextMenu(null);
                      openRenameModalForItem(item);
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Pencil className="w-3.5 h-3.5 text-[#94A3B8]" />
                      <span>{m.dashboard.ctxRename}</span>
                    </span>
                    <kbd className="font-mono text-[10px] text-[#94A3B8]">
                      {formatShortcut("rename", isMac)}
                    </kbd>
                  </button>
                )}

                <div className="my-1 border-t border-[#23293B]" />

                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    handleCopyItems(items);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Copy className="w-3.5 h-3.5 text-[#94A3B8]" />
                    <span>{m.dashboard.ctxCopy}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-[#94A3B8]">
                    {formatShortcut("copy", isMac)}
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    handleCutItems(items);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Scissors className="w-3.5 h-3.5 text-[#94A3B8]" />
                    <span>{m.dashboard.ctxCut}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-[#94A3B8]">
                    {formatShortcut("cut", isMac)}
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    setMoveTargetId(currentFolderId);
                    setModal({ type: "move", items });
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <FolderInput className="w-3.5 h-3.5 text-[#94A3B8]" />
                    <span>{m.dashboard.ctxMoveTo}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-[#94A3B8]">
                    {formatShortcut("move", isMac)}
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    handleBulkToggleStar(items);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Star className="w-3.5 h-3.5 text-amber-400" />
                    <span>{m.dashboard.navStarred}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-[#94A3B8]">
                    {formatShortcut("star", isMac)}
                  </kbd>
                </button>

                <div className="my-1 border-t border-[#23293B]" />

                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    handleTrashItems(items, true);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-red-300 hover:bg-red-500/15 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{m.dashboard.ctxMoveToTrash}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-red-300/70">
                    {formatShortcut("delete", isMac)}
                  </kbd>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    handleTrashItems(items, false);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <RotateCcw className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{m.dashboard.ctxRestore}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-[#94A3B8]">
                    {formatShortcut("restore", isMac)}
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const items = [...selectedItems];
                    setContextMenu(null);
                    requestPermanentDelete(items);
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-red-300 hover:bg-red-500/15 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{m.dashboard.ctxPermDelete}</span>
                  </span>
                  <kbd className="font-mono text-[10px] text-red-300/70">
                    {formatShortcut("delete", isMac)}
                  </kbd>
                </button>
              </>
            )
          ) : (
            <>
              {section === "drive" && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      setFolderNameInput("");
                      setFolderColorInput(FOLDER_COLORS[0].value);
                      setModalError(null);
                      setModal({ type: "new-folder" });
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <FolderPlus className="w-3.5 h-3.5 text-blue-400" />
                      <span>{m.dashboard.modalNewFolder}</span>
                    </span>
                    <kbd className="font-mono text-[10px] text-[#94A3B8]">
                      {formatShortcut("newFolder", isMac)}
                    </kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Upload className="w-3.5 h-3.5 text-blue-400" />
                      <span>{m.dashboard.uploadFilesBtn}</span>
                    </span>
                    <kbd className="font-mono text-[10px] text-[#94A3B8]">
                      {formatShortcut("upload", isMac)}
                    </kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      folderInputRef.current?.click();
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <FolderUp className="w-3.5 h-3.5 text-blue-400" />
                      <span>{m.dashboard.uploadFolderBtn}</span>
                    </span>
                  </button>
                  {clipboard && (
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        handlePasteItems();
                      }}
                      className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-blue-300 hover:bg-[#1C2233] cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <ClipboardPaste className="w-3.5 h-3.5" />
                        <span>{t(m.dashboard.ctxPasteCount, { count: clipboard.items.length })}</span>
                      </span>
                      <kbd className="font-mono text-[10px] text-[#94A3B8]">
                        {formatShortcut("paste", isMac)}
                      </kbd>
                    </button>
                  )}
                  <div className="my-1 border-t border-[#23293B]" />
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  setSelectedIds(
                    new Set([
                      ...visibleFolders.map((f) => `folder:${f.id}`),
                      ...visibleFiles.map((f) => `file:${f.id}`),
                    ])
                  );
                }}
                className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>{m.dashboard.ctxSelectAll}</span>
                </span>
                <kbd className="font-mono text-[10px] text-[#94A3B8]">
                  {formatShortcut("selectAll", isMac)}
                </kbd>
              </button>
              {(history.undoStack.length > 0 || history.redoStack.length > 0) && (
                <>
                  {history.undoStack.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        handleUndo();
                      }}
                      className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Undo2 className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                        <span className="truncate">
                          {t(m.dashboard.ctxUndoWithLabel, {
                            label: history.undoStack[history.undoStack.length - 1].label,
                          })}
                        </span>
                      </span>
                      <kbd className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                        {formatShortcut("undo", isMac)}
                      </kbd>
                    </button>
                  )}
                  {history.redoStack.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        handleRedo();
                      }}
                      className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Redo2 className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                        <span className="truncate">
                          {t(m.dashboard.ctxRedoWithLabel, {
                            label: history.redoStack[history.redoStack.length - 1].label,
                          })}
                        </span>
                      </span>
                      <kbd className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                        {formatShortcut("redo", isMac)}
                      </kbd>
                    </button>
                  )}
                  <div className="my-1 border-t border-[#23293B]" />
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  handleRefreshFromHf();
                }}
                className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span>{m.dashboard.ctxSync}</span>
                </span>
                <kbd className="font-mono text-[10px] text-[#94A3B8]">
                  {formatShortcut("sync", isMac)}
                </kbd>
              </button>
            </>
          )}
        </div>
      )}

      {/* Cursor-following Drag-to-Move Floating Stack */}
      <AnimatePresence>
        {dragMoveState && (
          <motion.div
            key="drag-move-ghost"
            initial={{
              opacity: 0,
              scale: 0.9,
              x: dragMoveState.x + 14,
              y: dragMoveState.y + 14,
            }}
            animate={{
              opacity: 1,
              scale: 1,
              x: dragMoveState.x + 14,
              y: dragMoveState.y + 14,
            }}
            exit={{
              opacity: 0,
              scale: 0.88,
              x: dragMoveState.x + 14,
              y: dragMoveState.y + 14,
            }}
            transition={{
              x: { type: "spring", stiffness: 550, damping: 36, mass: 0.45 },
              y: { type: "spring", stiffness: 550, damping: 36, mass: 0.45 },
              opacity: { duration: 0.14 },
              scale: { duration: 0.14 },
            }}
            className="fixed top-0 left-0 z-50 pointer-events-none select-none"
          >
            <div>
              <div className="relative">
                {dragMoveState.items.length > 1 && (
                  <div className="absolute inset-0 translate-x-1.5 translate-y-1.5 -rotate-3 rounded-xl border border-blue-500/35 bg-[#151926]/85 shadow-lg" />
                )}
                <div className="relative flex items-center gap-2.5 rounded-xl border border-blue-500/60 bg-[#10131C]/95 backdrop-blur-md px-3 py-2 shadow-2xl min-w-[160px] max-w-[240px]">
                  {(() => {
                    const first = dragMoveState.items[0];
                    if (first?.kind === "folder") {
                      const folder = manifest.folders.find(
                        (f) => f.id === first.id
                      );
                      return (
                        <>
                          <Folder
                            className="w-4 h-4 shrink-0"
                            style={{
                              color: folder?.color ?? "#3B82F6",
                              fill: `${folder?.color ?? "#3B82F6"}28`,
                            }}
                          />
                          <span className="text-xs font-medium text-[#F1F5F9] truncate">
                            {dragMoveState.items.length === 1
                              ? folder?.name ?? m.common.folder
                              : t(m.dashboard.dragItemsCount, { count: dragMoveState.items.length })}
                          </span>
                        </>
                      );
                    }
                    const file = manifest.files.find((f) => f.id === first?.id);
                    return (
                      <>
                        <FileIcon
                          extension={file?.extension ?? ""}
                          mimeType={file?.mimeType ?? "application/octet-stream"}
                          className="w-4 h-4 shrink-0"
                        />
                        <span className="text-xs font-medium text-[#F1F5F9] truncate">
                          {dragMoveState.items.length === 1
                            ? file?.name ?? m.common.file
                            : t(m.dashboard.dragItemsCount, { count: dragMoveState.items.length })}
                        </span>
                      </>
                    );
                  })()}
                  {dragMoveState.items.length > 1 && (
                    <span className="ml-auto rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                      {dragMoveState.items.length}
                    </span>
                  )}
                </div>
              </div>
              {dragMoveState.targetLabel && (
                <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg border border-blue-400/50 bg-blue-600/90 px-2.5 py-1 text-[11px] font-medium text-white shadow-lg">
                  <FolderInput className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[180px]">
                    {t(m.dashboard.dragMoveTo, {
                      target: dragMoveState.targetLabel,
                    })}
                  </span>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Bulk Selection Bar (centered across full page) */}
      <AnimatePresence>
        {selectedItems.length > 0 && (
          <motion.div
            key="bulk-selection-bar"
            initial={{ opacity: 0, transform: "translateY(12px) scale(0.96)" }}
            animate={{ opacity: 1, transform: "translateY(0px) scale(1)" }}
            exit={{ opacity: 0, transform: "translateY(12px) scale(0.96)" }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="pointer-events-auto absolute bottom-5 left-1/2 -translate-x-1/2 z-30 w-[calc(100%-1rem)] sm:w-auto sm:max-w-[calc(100%-2rem)] rounded-2xl border border-blue-500/40 bg-[#10131C]/95 backdrop-blur-md px-3 sm:px-4 py-2.5 flex flex-nowrap items-center justify-between gap-2 sm:gap-3 shadow-2xl"
          >
            <span className="text-xs font-medium text-blue-200 whitespace-nowrap truncate">
              {selectedItems.length}
            </span>
            <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2 shrink-0">
              {section !== "trash" ? (
                <>
                  {selectedFilesList.length === 1 && (
                    <button
                      type="button"
                      onClick={() => handleDownloadFile(selectedFilesList[0])}
                      aria-label={m.dashboard.ctxDownload}
                      title={t(m.dashboard.barDownloadTitle, {
                        shortcut: formatShortcut("download", isMac),
                      })}
                      className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                    >
                      <Download className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-down" />
                      <span className="hidden sm:inline">{m.dashboard.ctxDownload}</span>
                    </button>
                  )}
                  {selectedItems.length === 1 && (
                    <button
                      type="button"
                      onClick={() => openRenameModalForItem(selectedItems[0])}
                      aria-label={m.dashboard.ctxRename}
                      title={t(m.dashboard.barRenameTitle, {
                        shortcut: formatShortcut("rename", isMac),
                      })}
                      className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                    >
                      <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-tilt" />
                      <span className="hidden sm:inline">{m.dashboard.ctxRename}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopyItems(selectedItems)}
                    aria-label={m.dashboard.ctxCopy}
                    title={t(m.dashboard.barCopyTitle, {
                      shortcut: formatShortcut("copy", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                  >
                    <Copy className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">{m.dashboard.ctxCopy}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCutItems(selectedItems)}
                    aria-label={m.dashboard.ctxCut}
                    title={t(m.dashboard.barCutTitle, {
                      shortcut: formatShortcut("cut", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                  >
                    <Scissors className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">{m.dashboard.ctxCut}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoveTargetId(currentFolderId);
                      setModal({ type: "move", items: selectedItems });
                    }}
                    aria-label={m.dashboard.barMoveBtn}
                    title={t(m.dashboard.barMoveTitle, {
                      shortcut: formatShortcut("move", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                  >
                    <FolderInput className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-right" />
                    <span className="hidden sm:inline">{m.dashboard.barMoveBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTrashItems(selectedItems, true)}
                    aria-label={m.dashboard.ctxMoveToTrash}
                    title={t(m.dashboard.barTrashTitle, {
                      shortcut: formatShortcut("delete", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 p-2 sm:px-2.5 sm:py-1.5 text-xs text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-tilt" />
                    <span className="hidden sm:inline">{m.dashboard.barTrashBtn}</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleTrashItems(selectedItems, false)}
                    aria-label={m.dashboard.ctxRestore}
                    title={t(m.dashboard.barRestoreTitle, {
                      shortcut: formatShortcut("restore", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-[#151926] hover:bg-[#1C2233] border border-[#23293B] p-2 sm:px-2.5 sm:py-1.5 text-xs text-[#F1F5F9] cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-spin" />
                    <span className="hidden sm:inline">{m.dashboard.ctxRestore}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => requestPermanentDelete(selectedItems)}
                    aria-label={m.dashboard.ctxPermDelete}
                    title={t(m.dashboard.barPermDeleteTitle, {
                      shortcut: formatShortcut("delete", isMac),
                    })}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 p-2 sm:px-2.5 sm:py-1.5 text-xs text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 cf-icon-motion cf-icon-tilt" />
                    <span className="hidden sm:inline">{m.dashboard.ctxPermDelete}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                aria-label={m.dashboard.deselectAllAria}
                title={m.dashboard.deselectEscTitle}
                className="cf-press cf-btn p-1.5 sm:p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
              >
                <X className="w-4 h-4 cf-icon-motion cf-icon-pop" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
