"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Eye,
  FolderCog,
  GitCommitHorizontal,
  Globe,
  HardDrive,
  Keyboard,
  KeyRound,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  formatBytes,
  formatRelativeDate,
} from "@/lib/vault/formatters";
import {
  CommitMessageMode,
  DEFAULT_APP_SETTINGS,
  formatCommitTitle,
  ToastFilterMode,
} from "@/lib/vault/settings";
import {
  HfAccountStorageInfo,
  HfApiUsageInfo,
  HfDatasetSummary,
  HfSessionInfo,
  REPO_NAME_REGEX,
  SortDirection,
  SortField,
  VaultManifest,
  VaultMeta,
  ViewMode,
} from "@/lib/vault/types";
import { CustomSlider, CustomSwitch } from "./CustomControls";
import { useI18n, useSettings } from "./SettingsContext";
import { getFriendlyErrorMessage } from "@/lib/errors";
import { detectDeviceLocale, type LanguagePreference } from "@/lib/i18n";
import { toast } from "@/lib/toast";

export type SettingsTabId =
  | "repos"
  | "api"
  | "messages"
  | "explorer"
  | "session";

interface SettingsModalProps {
  session: HfSessionInfo;
  vaultMeta?: VaultMeta;
  manifest: VaultManifest;
  datasets: HfDatasetSummary[];
  hfStorage: HfAccountStorageInfo | null;
  hfStorageLoading: boolean;
  previewCacheBytes: number;
  previewCacheCount: number;
  hasBusyTransfer: boolean;
  onClose: () => void;
  onRefreshStorage: () => Promise<void>;
  onRefreshDatasets: () => Promise<void>;
  onRepoRenamed: (oldRepoId: string, newRepoId: string) => void;
  onRepoVisibilityChanged: (repoId: string, isPrivate: boolean) => void;
  onOpenCreateDataset: () => void;
  onOpenShortcuts: () => void;
  onClearPreviewCache: () => void;
  onApplyExplorerDefaults: (
    viewMode: ViewMode,
    sortField: SortField,
    sortDir: SortDirection
  ) => void;
  onLockVault: () => void;
  onDisconnect: () => void;
}

const TAB_DEFS: Array<{
  id: SettingsTabId;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "repos", icon: Database },
  { id: "api", icon: Activity },
  { id: "messages", icon: MessageSquareText },
  { id: "explorer", icon: SlidersHorizontal },
  { id: "session", icon: ShieldCheck },
];

function formatCountdown(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.ceil((Date.parse(targetIso) - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function SettingsModal({
  session,
  vaultMeta,
  manifest,
  datasets,
  hfStorage,
  hfStorageLoading,
  previewCacheBytes,
  previewCacheCount,
  hasBusyTransfer,
  onClose,
  onRefreshStorage,
  onRefreshDatasets,
  onRepoRenamed,
  onRepoVisibilityChanged,
  onOpenCreateDataset,
  onOpenShortcuts,
  onClearPreviewCache,
  onApplyExplorerDefaults,
  onLockVault,
  onDisconnect,
}: SettingsModalProps) {
  const { settings, updateSettings, resetSettings } = useSettings();
  const { locale, languagePreference, setLanguagePreference, m, t } = useI18n();
  const detectedLocale = useMemo(() => detectDeviceLocale(), []);

  const [activeTab, setActiveTab] = useState<SettingsTabId>("repos");

  // Repository management state
  const [selectedRepoId, setSelectedRepoId] = useState<string>(
    session.repoId ?? ""
  );
  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === selectedRepoId) ?? null,
    [datasets, selectedRepoId]
  );
  const initialSlug = useMemo(() => {
    const id = selectedRepoId || session.repoId || "";
    return id.includes("/") ? id.split("/").slice(1).join("/") : id;
  }, [selectedRepoId, session.repoId]);

  const [renameInput, setRenameInput] = useState<string>(initialSlug);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);

  // Live API & commits usage state
  const [usage, setUsage] = useState<HfApiUsageInfo | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Disconnect confirmation state inside Settings
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);

  const loadUsage = useCallback(async (repoIdToCheck?: string) => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const target = repoIdToCheck || session.repoId || "";
      const query = target ? `?repoId=${encodeURIComponent(target)}` : "";
      const res = await fetch(`/api/hf/usage${query}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? m.settings.errUsageFetch);
      }
      setUsage(data as HfApiUsageInfo);
      setNowMs(Date.now());
    } catch (err: unknown) {
      setUsageError(
        getFriendlyErrorMessage(
          err,
          m.settings.errUsageStatus,
          locale
        )
      );
    } finally {
      setUsageLoading(false);
    }
  }, [session.repoId, m.settings.errUsageFetch, m.settings.errUsageStatus, locale]);

  useEffect(() => {
    let active = true;
    async function init() {
      const target = session.repoId ?? "";
      const query = target ? `?repoId=${encodeURIComponent(target)}` : "";
      try {
        const res = await fetch(`/api/hf/usage${query}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(12_000),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error ?? m.settings.errUsageFetch);
        }
        if (active) {
          setUsage(data as HfApiUsageInfo);
          setNowMs(Date.now());
        }
      } catch (err: unknown) {
        if (active) {
          setUsageError(
            getFriendlyErrorMessage(
              err,
              m.settings.errUsageStatus,
              locale
            )
          );
        }
      } finally {
        if (active) {
          setUsageLoading(false);
        }
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [session.repoId, m.settings.errUsageFetch, m.settings.errUsageStatus, locale]);

  useEffect(() => {
    if (!usage?.nextSlotReleaseAt) return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [usage?.nextSlotReleaseAt]);

  function handleSelectRepoForManage(nextRepoId: string) {
    setSelectedRepoId(nextRepoId);
    const slug = nextRepoId.includes("/")
      ? nextRepoId.split("/").slice(1).join("/")
      : nextRepoId;
    setRenameInput(slug);
    setRepoError(null);
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    setRepoError(null);
    if (hasBusyTransfer) {
      setRepoError(m.settings.errWaitTransfers);
      return;
    }

    const trimmed = renameInput.trim();
    if (!REPO_NAME_REGEX.test(trimmed)) {
      setRepoError(m.settings.errInvalidRepoName);
      return;
    }

    const currentSlug = selectedRepoId.includes("/")
      ? selectedRepoId.split("/").slice(1).join("/")
      : selectedRepoId;
    if (trimmed === currentSlug) {
      setRepoError(m.settings.errSameRepoName);
      return;
    }

    setRenamingBusy(true);
    try {
      const res = await fetch("/api/hf/datasets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rename",
          repoId: selectedRepoId,
          newName: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? m.settings.errRenameRepo);
      }

      const oldId: string = data.fromRepoId;
      const newId: string = data.toRepoId;
      setSelectedRepoId(newId);
      setRenameInput(data.name ?? trimmed);
      onRepoRenamed(oldId, newId);
      await Promise.all([onRefreshDatasets(), onRefreshStorage()]);
      if (oldId === session.repoId) {
        void loadUsage(newId);
      }

      toast.success(m.settings.toastRepoRenamed, {
        description: `${oldId} → ${newId}`,
      });
    } catch (err: unknown) {
      setRepoError(
        getFriendlyErrorMessage(err, m.settings.errRenameGeneric, locale)
      );
    } finally {
      setRenamingBusy(false);
    }
  }

  async function handleVisibilityToggle(targetPrivate: boolean) {
    if (!selectedRepoId) return;
    setRepoError(null);
    setVisibilityBusy(true);
    try {
      const res = await fetch("/api/hf/datasets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "visibility",
          repoId: selectedRepoId,
          visibility: targetPrivate ? "private" : "public",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error ?? m.settings.errVisibility
        );
      }
      onRepoVisibilityChanged(selectedRepoId, targetPrivate);
      await Promise.all([onRefreshDatasets(), onRefreshStorage()]);
      toast.success(
        targetPrivate
          ? m.settings.toastRepoPrivate
          : m.settings.toastRepoPublic,
        {
          description: selectedRepoId,
        }
      );
    } catch (err: unknown) {
      setRepoError(
        getFriendlyErrorMessage(
          err,
          m.settings.errVisibilityGeneric,
          locale
        )
      );
    } finally {
      setVisibilityBusy(false);
    }
  }

  function handleExportManifestBackup() {
    const payload = {
      exportedAt: new Date().toISOString(),
      repoId: session.repoId,
      note: m.settings.backupNote,
      manifest,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeName = (session.repoId ?? "cloudface").replace(/[^a-zA-Z0-9._-]/g, "_");
    a.download = `${safeName}-manifest-backup.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success(m.settings.toastIndexExported, {
      description: m.settings.toastIndexExportedDesc,
    });
  }

  function handleDisconnectTrigger() {
    if (settings.notifications.confirmBeforeDisconnect && !confirmDisconnectOpen) {
      setActiveTab("session");
      setConfirmDisconnectOpen(true);
      return;
    }
    onDisconnect();
  }

  const activeRepoIsPrivate = useMemo(() => {
    if (selectedDataset) return selectedDataset.private;
    if (selectedRepoId === session.repoId) {
      return hfStorage?.activeRepoPrivate ?? session.repoPrivate ?? true;
    }
    return true;
  }, [selectedDataset, selectedRepoId, session.repoId, session.repoPrivate, hfStorage?.activeRepoPrivate]);

  // Commit usage computed display
  const commitLimit = usage?.commitsLimitPerHour ?? 128;
  const commitsUsed = usage?.commitsUsedLastHour ?? 0;
  const commitsRemaining = usage?.commitsRemaining ?? commitLimit;
  const commitsUsedPct = Math.min(
    100,
    Math.round((commitsUsed / commitLimit) * 100)
  );
  const isCommitLow =
    commitsRemaining <= settings.quotas.commitWarningRemaining;

  // Storage quota computed display (real HF vs optional custom soft quota)
  const customQuotaBytes = settings.quotas.customVaultQuotaGb
    ? settings.quotas.customVaultQuotaGb * 1024 * 1024 * 1024
    : null;
  const activeVaultBytes = hfStorage?.activeRepoUsedBytes ?? 0;
  const accountUsedBytes = hfStorage?.usedBytes ?? 0;
  const accountQuotaBytes = hfStorage?.quotaBytes ?? 0;
  const accountPct =
    accountQuotaBytes > 0
      ? Math.min(100, Math.round((accountUsedBytes / accountQuotaBytes) * 100))
      : 0;
  const customPct =
    customQuotaBytes && customQuotaBytes > 0
      ? Math.min(100, Math.round((activeVaultBytes / customQuotaBytes) * 100))
      : null;

  const commitPreviewSamples = useMemo(
    () => [
      {
        label: m.settings.sampleUpload,
        value: formatCommitTitle(
          settings,
          "upload_blob",
          "7a3f9c12-..."
        ),
      },
      {
        label: m.settings.sampleCreateFolder,
        value: formatCommitTitle(settings, "create_folder"),
      },
      {
        label: m.settings.sampleSyncVault,
        value: formatCommitTitle(settings, "sync_vault"),
      },
      {
        label: m.settings.sampleEmptyTrash,
        value: formatCommitTitle(
          settings,
          "delete_blobs",
          m.settings.sampleEmptyTrashDetail
        ),
      },
    ],
    [settings, m.settings]
  );

  const activeStats = useMemo(() => {
    const activeFiles = manifest.files.filter((f) => !f.trashed);
    const activeFolders = manifest.folders.filter((f) => !f.trashed);
    const totalPlainBytes = activeFiles.reduce((acc, f) => acc + f.size, 0);
    const totalEncBytes = activeFiles.reduce(
      (acc, f) => acc + f.encryptedSize,
      0
    );
    return {
      filesCount: activeFiles.length,
      foldersCount: activeFolders.length,
      totalPlainBytes,
      totalEncBytes,
    };
  }, [manifest]);

  return (
    <motion.div
      key="modal-settings"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-5"
      onClick={onClose}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        initial={{ opacity: 0, transform: "scale(0.96)" }}
        animate={{ opacity: 1, transform: "scale(1)" }}
        exit={{ opacity: 0, transform: "scale(0.96)" }}
        transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl h-[min(90vh,760px)] rounded-2xl border border-[#23293B] bg-[#10131C] shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-[#23293B] bg-[#0D1017] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
              <Settings className="w-4.5 h-4.5 text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2
                id="settings-modal-title"
                className="text-base font-semibold text-[#F1F5F9] truncate"
              >
                {m.settings.modalTitle}
              </h2>
              <p className="text-xs text-[#94A3B8] font-mono truncate">
                @{session.username ?? m.settings.userFallback} · {session.repoId ?? m.settings.noDataset}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                resetSettings();
                onApplyExplorerDefaults(
                  DEFAULT_APP_SETTINGS.explorer.defaultViewMode,
                  DEFAULT_APP_SETTINGS.explorer.defaultSortField,
                  DEFAULT_APP_SETTINGS.explorer.defaultSortDir
                );
                toast.info(m.settings.resetToastTitle, {
                  description: m.settings.resetToastDesc,
                });
              }}
              className="cf-press hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>{m.settings.resetBtn}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={m.settings.closeAria}
              className="cf-press cf-btn p-2 rounded-xl text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Tabs Bar */}
        <div className="md:hidden flex items-center gap-1.5 px-3 py-2.5 border-b border-[#23293B] bg-[#0D1017]/60 overflow-x-auto shrink-0">
          {TAB_DEFS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const tabCopy = m.settings.tabs[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`cf-press shrink-0 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
                  active
                    ? "bg-blue-600/20 border border-blue-500/35 text-blue-300"
                    : "border border-transparent text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tabCopy.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body: Left Rail + Content Area */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Desktop Left Rail */}
          <aside className="hidden md:flex flex-col w-60 shrink-0 border-r border-[#23293B] bg-[#0D1017]/70 p-3 justify-between">
            <div className="space-y-1">
              {TAB_DEFS.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                const tabCopy = m.settings.tabs[tab.id];
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`cf-press w-full flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
                      active
                        ? "bg-blue-600/15 border border-blue-500/30 text-[#F1F5F9]"
                        : "border border-transparent text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926]/80"
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 mt-0.5 shrink-0 ${
                        active ? "text-blue-400" : "text-[#94A3B8]"
                      }`}
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium leading-tight">
                        {tabCopy.label}
                      </span>
                      <span className="block text-[11px] text-[#94A3B8] truncate mt-0.5">
                        {tabCopy.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Quick Session / Exit Footer inside Rail */}
            <div className="pt-3 border-t border-[#23293B] space-y-2">
              <div className="rounded-xl border border-[#23293B] bg-[#151926]/70 px-3 py-2 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#94A3B8]">{m.settings.commitsPerHourShort}</span>
                  <span
                    className={`font-mono font-medium tabular-nums ${
                      isCommitLow ? "text-amber-400" : "text-emerald-400"
                    }`}
                  >
                    {usageLoading ? "..." : `${commitsRemaining}/${commitLimit}`}
                  </span>
                </div>
                <div className="h-1 rounded-full bg-[#1C2233] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-[width] duration-300 ${
                      isCommitLow ? "bg-amber-400" : "bg-emerald-500"
                    }`}
                    style={{
                      width: `${Math.max(4, Math.round((commitsRemaining / commitLimit) * 100))}%`,
                    }}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={onLockVault}
                className="cf-press w-full flex items-center justify-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span>{m.settings.lockVaultBtn}</span>
              </button>

              <button
                type="button"
                onClick={handleDisconnectTrigger}
                className="cf-press cf-btn w-full flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 px-3 py-2 text-xs font-medium text-red-300 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 cf-icon-motion cf-icon-right" />
                <span>{m.settings.signOutBtn}</span>
              </button>
            </div>
          </aside>

          {/* Main Scrollable Content */}
          <div className="flex-1 min-w-0 overflow-y-auto p-5 sm:p-6 space-y-6">
            {activeTab === "repos" && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F1F5F9]">
                      {m.settings.reposTitle}
                    </h3>
                    <p className="text-xs text-[#94A3B8] mt-0.5">
                      {m.settings.reposDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCreateDataset();
                    }}
                    className="cf-press inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 px-3 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{m.settings.newDatasetBtn}</span>
                  </button>
                </div>

                {/* Dataset selector */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#CBD5E1]">
                      {m.settings.selectRepoLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => void onRefreshDatasets()}
                      className="cf-press inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{m.settings.refreshListBtn}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {datasets.map((ds) => {
                      const isSelected = ds.id === selectedRepoId;
                      const isCurrentActive = ds.id === session.repoId;
                      return (
                        <button
                          key={ds.id}
                          type="button"
                          onClick={() => handleSelectRepoForManage(ds.id)}
                          className={`cf-press flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left cursor-pointer ${
                            isSelected
                              ? "border-blue-500/50 bg-blue-600/15 text-[#F1F5F9]"
                              : "border-[#23293B] bg-[#090B10]/70 text-[#94A3B8] hover:border-[#334155] hover:text-[#F1F5F9]"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {ds.private ? (
                              <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <Globe className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <p className="text-xs font-medium truncate">
                                {ds.name}
                              </p>
                              <p className="text-[10px] font-mono text-[#94A3B8] truncate">
                                {formatBytes(ds.usedBytes)}
                                {isCurrentActive ? ` · ${m.common.active}` : ""}
                              </p>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Rename Repo Form */}
                <form
                  onSubmit={handleRenameSubmit}
                  className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4"
                >
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0">
                      <Pencil className="w-4 h-4 text-blue-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.renameTitle}
                      </h4>
                      <p className="text-[11px] text-[#94A3B8] mt-0.5">
                        {m.settings.renameDesc}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-rename-repo"
                      className="block text-xs font-medium text-[#CBD5E1]"
                    >
                      {m.settings.newDatasetNameLabel}
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="flex-1 flex items-center rounded-xl border border-[#23293B] bg-[#090B10] px-3 focus-within:border-blue-500">
                        <span className="text-xs font-mono text-[#94A3B8] shrink-0 select-none">
                          {session.username}/
                        </span>
                        <input
                          id="settings-rename-repo"
                          type="text"
                          value={renameInput}
                          onChange={(e) => {
                            setRenameInput(e.target.value);
                            if (repoError) setRepoError(null);
                          }}
                          placeholder={m.settings.renamePlaceholder}
                          className="w-full bg-transparent py-2.5 pl-0.5 text-xs font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={renamingBusy || !selectedRepoId}
                        className="cf-press inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2.5 text-xs font-medium text-white cursor-pointer shrink-0"
                      >
                        {renamingBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderCog className="w-3.5 h-3.5" />
                        )}
                        <span>{m.settings.renameBtn}</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-[#94A3B8]">
                      {m.settings.renameHint}
                    </p>
                  </div>

                  {/* Visibility Control */}
                  <div className="pt-3 border-t border-[#23293B]/80 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-[#F1F5F9]">
                          {m.settings.visibilityTitle}
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          {t(m.settings.visibilityDesc, {
                            privateQuota: hfStorage?.isPro ? "1 TB" : "100 GB",
                          })}
                        </p>
                      </div>
                      {visibilityBusy && (
                        <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={visibilityBusy || activeRepoIsPrivate}
                        onClick={() => void handleVisibilityToggle(true)}
                        className={`cf-press flex items-start gap-2.5 rounded-xl border p-3 text-left cursor-pointer disabled:cursor-default ${
                          activeRepoIsPrivate
                            ? "border-emerald-500/50 bg-emerald-500/10"
                            : "border-[#23293B] bg-[#090B10] hover:border-[#334155]"
                        }`}
                      >
                        <Lock className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-xs font-medium text-[#F1F5F9]">
                            {m.common.privateLabel}{" "}
                            {activeRepoIsPrivate ? m.settings.currentTag : ""}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] mt-0.5">
                            {m.settings.privateDesc}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={visibilityBusy || !activeRepoIsPrivate}
                        onClick={() => void handleVisibilityToggle(false)}
                        className={`cf-press flex items-start gap-2.5 rounded-xl border p-3 text-left cursor-pointer disabled:cursor-default ${
                          !activeRepoIsPrivate
                            ? "border-amber-500/50 bg-amber-500/10"
                            : "border-[#23293B] bg-[#090B10] hover:border-[#334155]"
                        }`}
                      >
                        <Globe className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-xs font-medium text-[#F1F5F9]">
                            {m.common.publicLabel}{" "}
                            {!activeRepoIsPrivate ? m.settings.currentTag : ""}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] mt-0.5">
                            {m.settings.publicDesc}
                          </p>
                        </div>
                      </button>
                    </div>
                  </div>

                  {repoError && (
                    <div className="rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{repoError}</span>
                    </div>
                  )}
                </form>
              </div>
            )}

            {activeTab === "api" && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F1F5F9]">
                      {m.settings.apiTitle}
                    </h3>
                    <p className="text-xs text-[#94A3B8] mt-0.5">
                      {m.settings.apiDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={usageLoading}
                    onClick={() => {
                      void loadUsage(session.repoId);
                      void onRefreshStorage();
                    }}
                    className="cf-press inline-flex items-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        usageLoading ? "animate-spin text-blue-400" : ""
                      }`}
                    />
                    <span>{m.settings.refreshMetricsBtn}</span>
                  </button>
                </div>

                {/* Commits per hour (out of 128) */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                          isCommitLow
                            ? "bg-amber-500/15 border-amber-500/30 text-amber-400"
                            : "bg-emerald-500/15 border-emerald-500/30 text-emerald-400"
                        }`}
                      >
                        <GitCommitHorizontal className="w-4.5 h-4.5" />
                      </div>
                      <div>
                        <h4 className="text-xs font-semibold text-[#F1F5F9]">
                          {t(m.settings.commitsHourlyTitle, {
                            repoId: session.repoId ?? "",
                          })}
                        </h4>
                        <p className="text-[11px] text-[#94A3B8] mt-0.5">
                          {t(m.settings.commitsHourlyDesc, {
                            limit: commitLimit,
                          })}
                        </p>
                      </div>
                    </div>

                    <div className="text-right">
                      <p className="text-lg font-semibold font-mono text-[#F1F5F9] tabular-nums">
                        {usageLoading ? "--" : commitsRemaining}{" "}
                        <span className="text-xs font-normal text-[#94A3B8]">
                          {t(m.settings.remainingSuffix, { limit: commitLimit })}
                        </span>
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {usageLoading
                          ? m.settings.queryingHistory
                          : t(m.settings.usedLast60m, {
                              used: commitsUsed,
                              pct: commitsUsedPct,
                            })}
                      </p>
                    </div>
                  </div>

                  {/* Bar */}
                  <div className="space-y-1.5">
                    <div className="h-2.5 w-full rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width,background-color] duration-300 ${
                          commitsRemaining <= 10
                            ? "bg-red-500"
                            : isCommitLow
                              ? "bg-amber-400"
                              : "bg-emerald-500"
                        }`}
                        style={{
                          width: `${Math.max(
                            commitsRemaining > 0 ? 3 : 0,
                            Math.round((commitsRemaining / commitLimit) * 100)
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                      <span>
                        {usage?.nextSlotReleaseAt
                          ? t(m.settings.nextSlotIn, {
                              time: formatCountdown(usage.nextSlotReleaseAt, nowMs),
                            })
                          : m.settings.noRecentCommits}
                      </span>
                      {usage?.apiRateLimit ? (
                        <span className="font-mono text-[#94A3B8]">
                          Header RateLimit ({usage.apiRateLimit.name}):{" "}
                          {usage.apiRateLimit.remaining ?? "?"}
                          {usage.apiRateLimit.limit
                            ? `/${usage.apiRateLimit.limit}`
                            : ""}{" "}
                          {usage.apiRateLimit.resetSeconds !== null
                            ? `· reset ${usage.apiRateLimit.resetSeconds}s`
                            : ""}
                        </span>
                      ) : (
                        <span>{m.settings.hubApiOperational}</span>
                      )}
                    </div>
                  </div>

                  {usageError && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      {usageError}
                    </div>
                  )}

                  {/* Recent commits preview */}
                  {usage && usage.recentCommits.length > 0 && (
                    <div className="pt-2 border-t border-[#23293B]/70 space-y-2">
                      <p className="text-[11px] font-medium uppercase tracking-wider text-[#94A3B8]">
                        {m.settings.recentCommitsTitle}
                      </p>
                      <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                        {usage.recentCommits.map((c) => (
                          <div
                            key={c.oid}
                            className="flex items-center justify-between gap-3 rounded-xl border border-[#23293B]/70 bg-[#090B10]/70 px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono text-[10px] text-blue-400 bg-blue-500/10 border border-blue-500/20 rounded px-1.5 py-0.5 shrink-0">
                                {c.oid.slice(0, 7)}
                              </span>
                              <span className="text-[#CBD5E1] truncate">
                                {c.title}
                              </span>
                            </div>
                            <span className="text-[11px] text-[#94A3B8] shrink-0 tabular-nums">
                              {formatRelativeDate(c.date, locale)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Storage Quotas Breakdown */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <HardDrive className="w-4 h-4 text-blue-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.storageQuotasTitle}
                      </h4>
                    </div>
                    {hfStorage && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          hfStorage.isPro
                            ? "border-blue-500/30 bg-blue-500/15 text-blue-300"
                            : "border-[#334155] bg-[#090B10] text-[#94A3B8]"
                        }`}
                      >
                        {hfStorage.isPro ? m.settings.planPro : m.settings.planFree}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">{m.settings.activeDatasetLabel}</p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? formatBytes(activeVaultBytes)
                          : hfStorageLoading
                            ? m.settings.calculating
                            : m.settings.na}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {t(m.settings.activeStats, {
                          files: activeStats.filesCount,
                          folders: activeStats.foldersCount,
                        })}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.privateStorageLabel}
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? `${formatBytes(hfStorage.privateUsedBytes)} / ${formatBytes(hfStorage.privateQuotaBytes)}`
                          : m.settings.na}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {hfStorage
                          ? t(m.settings.privateReposCount, {
                              count: hfStorage.privateRepoCount,
                            })
                          : ""}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.publicDatasetsLabel}
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? `${formatBytes(hfStorage.publicUsedBytes)} / ${formatBytes(hfStorage.publicQuotaBytes)}`
                          : m.settings.na}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {hfStorage
                          ? t(m.settings.publicDatasetsCount, {
                              count: hfStorage.publicDatasetCount,
                            })
                          : ""}
                      </p>
                    </div>
                  </div>

                  {hfStorage && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#94A3B8]">
                          {t(m.settings.totalQuotaUsed, { pct: accountPct })}
                        </span>
                        <span className="font-mono text-[#CBD5E1] tabular-nums">
                          {t(m.settings.availableSuffix, {
                            size: formatBytes(hfStorage.remainingBytes),
                          })}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${
                            accountPct >= settings.quotas.storageWarningThresholdPct
                              ? "bg-red-500"
                              : accountPct >= 60
                                ? "bg-amber-400"
                                : "bg-emerald-500"
                          }`}
                          style={{ width: `${Math.max(accountUsedBytes > 0 ? 2 : 0, accountPct)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {customPct !== null && (
                    <div className="space-y-1.5 pt-2 border-t border-[#23293B]/60">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-blue-300">
                          {t(m.settings.customDatasetQuota, { pct: customPct })}
                        </span>
                        <span className="font-mono text-[#CBD5E1] tabular-nums">
                          {formatBytes(activeVaultBytes)} /{" "}
                          {settings.quotas.customVaultQuotaGb} GB
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${
                            customPct >= settings.quotas.storageWarningThresholdPct
                              ? "bg-amber-400"
                              : "bg-blue-500"
                          }`}
                          style={{ width: `${Math.max(activeVaultBytes > 0 ? 2 : 0, customPct)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Modifiable Quota & Alert Thresholds */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <h4 className="text-xs font-semibold text-[#F1F5F9]">
                    {m.settings.quotaThresholdsTitle}
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-storage-threshold"
                        className="flex items-center justify-between text-xs text-[#CBD5E1]"
                      >
                        <span>{m.settings.spaceAlertLabel}</span>
                        <span className="font-mono text-blue-400">
                          {settings.quotas.storageWarningThresholdPct}%
                        </span>
                      </label>
                      <CustomSlider
                        id="quota-storage-threshold"
                        min={50}
                        max={99}
                        value={settings.quotas.storageWarningThresholdPct}
                        ariaLabel={m.settings.spaceAlertLabel}
                        accent="blue"
                        onChange={(val) => {
                          updateSettings((prev) => ({
                            ...prev,
                            quotas: {
                              ...prev.quotas,
                              storageWarningThresholdPct: val,
                            },
                          }));
                        }}
                      />
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.spaceAlertHint}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-commit-warning"
                        className="flex items-center justify-between text-xs text-[#CBD5E1]"
                      >
                        <span>{m.settings.commitAlertLabel}</span>
                        <span className="font-mono text-amber-400">
                          ≤ {settings.quotas.commitWarningRemaining}
                        </span>
                      </label>
                      <CustomSlider
                        id="quota-commit-warning"
                        min={5}
                        max={64}
                        value={settings.quotas.commitWarningRemaining}
                        ariaLabel={m.settings.commitAlertLabel}
                        accent="amber"
                        onChange={(val) => {
                          updateSettings((prev) => ({
                            ...prev,
                            quotas: {
                              ...prev.quotas,
                              commitWarningRemaining: val,
                            },
                          }));
                        }}
                      />
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.commitAlertHint}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-custom-gb"
                        className="block text-xs text-[#CBD5E1]"
                      >
                        {m.settings.localQuotaLabel}
                      </label>
                      <input
                        id="quota-custom-gb"
                        type="number"
                        min={1}
                        max={10000}
                        placeholder={m.settings.localQuotaPlaceholder}
                        value={settings.quotas.customVaultQuotaGb ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          const num = raw === "" ? null : Number(raw);
                          updateSettings((prev) => ({
                            ...prev,
                            quotas: {
                              ...prev.quotas,
                              customVaultQuotaGb:
                                num !== null && Number.isFinite(num) && num >= 1
                                  ? Math.min(10000, Math.round(num))
                                  : null,
                            },
                          }));
                        }}
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3 py-2 text-xs font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                      />
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.localQuotaHint}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "messages" && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-[#F1F5F9]">
                    {m.settings.messagesTitle}
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    {m.settings.messagesDesc}
                  </p>
                </div>

                {/* Commit Messages */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-[#F1F5F9]">
                      {m.settings.commitMessagesHeading}
                    </h4>
                    <span className="text-[10px] font-mono text-[#94A3B8]">
                      {m.settings.hfGitHistory}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          id: "descriptive" as CommitMessageMode,
                          title: m.settings.commitModeDescriptive,
                          desc: m.settings.commitModeDescriptiveDesc,
                        },
                        {
                          id: "minimal" as CommitMessageMode,
                          title: m.settings.commitModeMinimal,
                          desc: m.settings.commitModeMinimalDesc,
                        },
                        {
                          id: "custom" as CommitMessageMode,
                          title: m.settings.commitModeCustom,
                          desc: m.settings.commitModeCustomDesc,
                        },
                      ] as const
                    ).map((opt) => {
                      const active = settings.commitMessages.mode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            updateSettings((prev) => ({
                              ...prev,
                              commitMessages: {
                                ...prev.commitMessages,
                                mode: opt.id,
                              },
                            }))
                          }
                          className={`cf-press rounded-xl border p-3 text-left cursor-pointer ${
                            active
                              ? "border-blue-500/50 bg-blue-600/15"
                              : "border-[#23293B] bg-[#090B10] hover:border-[#334155]"
                          }`}
                        >
                          <p className="text-xs font-medium text-[#F1F5F9]">
                            {opt.title}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] mt-1 leading-relaxed">
                            {opt.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="commit-prefix"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        {m.settings.commitPrefixLabel}
                      </label>
                      <input
                        id="commit-prefix"
                        type="text"
                        maxLength={40}
                        value={settings.commitMessages.prefix}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateSettings((prev) => ({
                            ...prev,
                            commitMessages: {
                              ...prev.commitMessages,
                              prefix: val,
                            },
                          }));
                        }}
                        placeholder="CloudFace"
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3 py-2 text-xs font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="commit-custom-sync"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        {m.settings.commitCustomSyncLabel}
                      </label>
                      <input
                        id="commit-custom-sync"
                        type="text"
                        maxLength={80}
                        disabled={settings.commitMessages.mode !== "custom"}
                        value={settings.commitMessages.customSyncMessage}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateSettings((prev) => ({
                            ...prev,
                            commitMessages: {
                              ...prev.commitMessages,
                              customSyncMessage: val,
                            },
                          }));
                        }}
                        placeholder="sync encrypted vault"
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3 py-2 text-xs font-mono text-[#F1F5F9] placeholder:text-[#475569] disabled:opacity-45 focus:border-blue-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Live Preview */}
                  <div className="rounded-xl border border-[#23293B] bg-[#090B10]/80 p-3 space-y-2">
                    <p className="text-[11px] font-medium text-[#94A3B8]">
                      {m.settings.commitPreviewLabel}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {commitPreviewSamples.map((sample) => (
                        <div
                          key={sample.label}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[#151926]/80 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="text-[#94A3B8] shrink-0">
                            {sample.label}:
                          </span>
                          <span className="font-mono text-[#CBD5E1] truncate">
                            {sample.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* App Notifications, Confirmations, and Sounds */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bell className="w-4 h-4 text-blue-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.notificationsHeading}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        toast.success(m.settings.testToastTitle, {
                          description: m.settings.testToastDesc,
                        })
                      }
                      className="cf-press inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>{m.settings.testToastBtn}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-[#CBD5E1]">
                        {m.settings.toastLevelLabel}
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: "all" as ToastFilterMode, label: m.settings.toastAll },
                            {
                              id: "important" as ToastFilterMode,
                              label: m.settings.toastImportant,
                            },
                            { id: "errors" as ToastFilterMode, label: m.settings.toastErrors },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateSettings((prev) => ({
                                ...prev,
                                notifications: {
                                  ...prev.notifications,
                                  toastMode: opt.id,
                                },
                              }))
                            }
                            className={`cf-press rounded-lg border py-2 text-xs font-medium cursor-pointer ${
                              settings.notifications.toastMode === opt.id
                                ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                                : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-[#CBD5E1]">
                        {m.settings.toastDurationLabel}
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { ms: 2500, label: "2.5 s" },
                          { ms: 4200, label: "4.2 s" },
                          { ms: 6500, label: "6.5 s" },
                        ].map((opt) => (
                          <button
                            key={opt.ms}
                            type="button"
                            onClick={() =>
                              updateSettings((prev) => ({
                                ...prev,
                                notifications: {
                                  ...prev.notifications,
                                  toastDurationMs: opt.ms,
                                },
                              }))
                            }
                            className={`cf-press rounded-lg border py-2 text-xs font-mono cursor-pointer ${
                              settings.notifications.toastDurationMs === opt.ms
                                ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                                : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Toggles */}
                  <div className="space-y-2 pt-1">
                    <label className="flex items-center justify-between gap-3 rounded-xl border border-[#23293B] bg-[#090B10]/70 px-3.5 py-2.5 cursor-pointer">
                      <span className="flex items-center gap-2.5">
                        {settings.notifications.soundEnabled ? (
                          <Volume2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <VolumeX className="w-4 h-4 text-[#94A3B8]" />
                        )}
                        <span>
                          <span className="block text-xs font-medium text-[#F1F5F9]">
                            {m.settings.soundEffectsLabel}
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            {m.settings.soundEffectsDesc}
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.soundEnabled}
                        accent="emerald"
                        ariaLabel={m.settings.soundEffectsLabel}
                        onChange={(checked) =>
                          updateSettings((prev) => ({
                            ...prev,
                            notifications: {
                              ...prev.notifications,
                              soundEnabled: checked,
                            },
                          }))
                        }
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 rounded-xl border border-[#23293B] bg-[#090B10]/70 px-3.5 py-2.5 cursor-pointer">
                      <span className="flex items-center gap-2.5">
                        <Trash2 className="w-4 h-4 text-amber-400" />
                        <span>
                          <span className="block text-xs font-medium text-[#F1F5F9]">
                            {m.settings.confirmTrashLabel}
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            {m.settings.confirmTrashDesc}
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.confirmBeforeTrash}
                        accent="amber"
                        ariaLabel={m.settings.confirmTrashLabel}
                        onChange={(checked) =>
                          updateSettings((prev) => ({
                            ...prev,
                            notifications: {
                              ...prev.notifications,
                              confirmBeforeTrash: checked,
                            },
                          }))
                        }
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 rounded-xl border border-[#23293B] bg-[#090B10]/70 px-3.5 py-2.5 cursor-pointer">
                      <span className="flex items-center gap-2.5">
                        <LogOut className="w-4 h-4 text-red-400" />
                        <span>
                          <span className="block text-xs font-medium text-[#F1F5F9]">
                            {m.settings.confirmDisconnectLabel}
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            {m.settings.confirmDisconnectDesc}
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.confirmBeforeDisconnect}
                        accent="red"
                        ariaLabel={m.settings.confirmDisconnectLabel}
                        onChange={(checked) =>
                          updateSettings((prev) => ({
                            ...prev,
                            notifications: {
                              ...prev.notifications,
                              confirmBeforeDisconnect: checked,
                            },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "explorer" && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-[#F1F5F9]">
                    {m.settings.explorerTitle}
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    {m.settings.explorerDesc}
                  </p>
                </div>

                {/* Interface Language */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-blue-400" />
                    <div>
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.languageTitle}
                      </h4>
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.languageDesc}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        {
                          id: "auto" as LanguagePreference,
                          label: t(m.settings.languageAuto, {
                            detected: detectedLocale.toUpperCase(),
                          }),
                        },
                        {
                          id: "en" as LanguagePreference,
                          label: m.settings.languageEnglish,
                        },
                        {
                          id: "es" as LanguagePreference,
                          label: m.settings.languageSpanish,
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setLanguagePreference(opt.id)}
                        className={`cf-press rounded-xl border py-2 px-3 text-xs font-medium cursor-pointer ${
                          languagePreference === opt.id
                            ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                            : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Default View & Sort */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <LayoutGrid className="w-4 h-4 text-blue-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.viewAndSortTitle}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onApplyExplorerDefaults(
                          settings.explorer.defaultViewMode,
                          settings.explorer.defaultSortField,
                          settings.explorer.defaultSortDir
                        );
                        toast.success(m.settings.viewAppliedTitle, {
                          description: m.settings.viewAppliedDesc,
                        });
                      }}
                      className="cf-press rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 cursor-pointer"
                    >
                      {m.settings.applyNowBtn}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1.5">
                      <span className="block text-xs text-[#CBD5E1]">
                        {m.settings.viewModeLabel}
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: "grid" as ViewMode, label: m.settings.viewGrid },
                            { id: "preview" as ViewMode, label: m.settings.viewPreview },
                            { id: "list" as ViewMode, label: m.settings.viewList },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateSettings((prev) => ({
                                ...prev,
                                explorer: {
                                  ...prev.explorer,
                                  defaultViewMode: opt.id,
                                },
                              }))
                            }
                            className={`cf-press rounded-lg border py-2 text-[11px] font-medium cursor-pointer ${
                              settings.explorer.defaultViewMode === opt.id
                                ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                                : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-xs text-[#CBD5E1]">
                        {m.settings.sortByLabel}
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: "updatedAt" as SortField, label: m.settings.sortDate },
                            { id: "name" as SortField, label: m.settings.sortName },
                            { id: "size" as SortField, label: m.settings.sortSize },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateSettings((prev) => ({
                                ...prev,
                                explorer: {
                                  ...prev.explorer,
                                  defaultSortField: opt.id,
                                },
                              }))
                            }
                            className={`cf-press rounded-lg border py-2 text-[11px] font-medium cursor-pointer ${
                              settings.explorer.defaultSortField === opt.id
                                ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                                : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-xs text-[#CBD5E1]">
                        {m.settings.directionLabel}
                      </span>
                      <div className="grid grid-cols-2 gap-1">
                        {(
                          [
                            { id: "desc" as SortDirection, label: m.settings.dirDesc },
                            { id: "asc" as SortDirection, label: m.settings.dirAsc },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateSettings((prev) => ({
                                ...prev,
                                explorer: {
                                  ...prev.explorer,
                                  defaultSortDir: opt.id,
                                },
                              }))
                            }
                            className={`cf-press rounded-lg border py-2 text-[11px] font-medium cursor-pointer ${
                              settings.explorer.defaultSortDir === opt.id
                                ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                                : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* In-Memory Zero-Knowledge Preview Cache */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Eye className="w-4 h-4 text-emerald-400" />
                      <div>
                        <h4 className="text-xs font-semibold text-[#F1F5F9]">
                          {m.settings.ramCacheTitle}
                        </h4>
                        <p className="text-[11px] text-[#94A3B8]">
                          {m.settings.ramCacheDesc}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={previewCacheCount === 0}
                      onClick={() => {
                        onClearPreviewCache();
                        toast.info(m.settings.cacheClearedTitle, {
                          description: m.settings.cacheClearedDesc,
                        });
                      }}
                      className="cf-press rounded-lg border border-[#23293B] bg-[#090B10] hover:bg-[#1C2233] disabled:opacity-45 px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                    >
                      {m.settings.clearRamBtn}
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#94A3B8]">
                        {t(m.settings.currentUsage, {
                          size: formatBytes(previewCacheBytes),
                          count: previewCacheCount,
                        })}
                      </span>
                      <span className="font-mono text-[#CBD5E1]">
                        {t(m.settings.capLabel, {
                          mb: settings.explorer.previewCacheMaxMb,
                        })}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-500 transition-[width] duration-300"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (previewCacheBytes /
                                (settings.explorer.previewCacheMaxMb * 1024 * 1024)) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-[#CBD5E1]">
                      {m.settings.maxRamLimitLabel}
                    </span>
                    <div className="grid grid-cols-4 gap-2">
                      {[50, 150, 300, 500].map((mb) => (
                        <button
                          key={mb}
                          type="button"
                          onClick={() =>
                            updateSettings((prev) => ({
                              ...prev,
                              explorer: {
                                ...prev.explorer,
                                previewCacheMaxMb: mb,
                              },
                            }))
                          }
                          className={`cf-press rounded-lg border py-2 text-xs font-mono cursor-pointer ${
                            settings.explorer.previewCacheMaxMb === mb
                              ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                              : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                          }`}
                        >
                          {mb} MB
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Inactivity auto-lock */}
                  <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-[#F1F5F9]">
                          {m.settings.autoLockTitle}
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          {m.settings.autoLockDesc}
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-blue-300 shrink-0">
                        {settings.explorer.inactivityLockMinutes === 0
                          ? m.settings.disabled
                          : `${settings.explorer.inactivityLockMinutes} min`}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {[5, 15, 30, 60, 0].map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          onClick={() =>
                            updateSettings((prev) => ({
                              ...prev,
                              explorer: {
                                ...prev.explorer,
                                inactivityLockMinutes: mins,
                              },
                            }))
                          }
                          className={`cf-press rounded-lg border py-2 text-xs font-mono cursor-pointer ${
                            settings.explorer.inactivityLockMinutes === mins
                              ? "border-blue-500/50 bg-blue-600/15 text-blue-300"
                              : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                          }`}
                        >
                          {mins === 0 ? m.settings.never : `${mins}m`}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Shortcuts link */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Keyboard className="w-4 h-4 text-blue-400 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.shortcutsTitle}
                      </p>
                      <p className="text-[11px] text-[#94A3B8]">
                        {m.settings.shortcutsDesc}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenShortcuts();
                    }}
                    className="cf-press rounded-xl border border-[#23293B] bg-[#090B10] hover:bg-[#1C2233] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                  >
                    {m.settings.viewShortcutsBtn}
                  </button>
                </div>
              </div>
            )}

            {activeTab === "session" && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-[#F1F5F9]">
                    {m.settings.sessionTitle}
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    {m.settings.sessionDesc}
                  </p>
                </div>

                {/* Crypto Specs */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        {m.settings.zkArchTitle}
                      </h4>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <CheckCircle2 className="w-3 h-3" />
                      {m.settings.nonExtractableKey}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        {m.settings.kdfLabel}
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1">
                        {vaultMeta?.kdf ?? "PBKDF2-SHA256"}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        {m.settings.iterationsLabel}
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1 tabular-nums">
                        {(vaultMeta?.iterations ?? 600_000).toLocaleString(
                          locale === "es" ? "es-ES" : "en-US"
                        )}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        {m.settings.cipherLabel}
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1">
                        AES-256-GCM
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        {m.settings.chunksLabel}
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1">
                        CF01 · 8 MiB
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#94A3B8]">
                    <span className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#94A3B8]" />
                      {vaultMeta?.createdAt
                        ? t(m.settings.vaultCreatedAt, {
                            date: formatRelativeDate(vaultMeta.createdAt, locale),
                          })
                        : t(m.settings.lastUpdatedAt, {
                            date: formatRelativeDate(manifest.updatedAt, locale),
                          })}
                    </span>
                    <button
                      type="button"
                      onClick={handleExportManifestBackup}
                      className="cf-press inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#090B10] hover:bg-[#1C2233] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-400" />
                      <span>{m.settings.exportIndexBtn}</span>
                    </button>
                  </div>
                </div>

                {/* Lock & Disconnect */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 flex flex-col justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
                        <KeyRound className="w-4 h-4 text-amber-400" />
                        <span>{m.settings.lockVaultBtn}</span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                        {m.settings.lockCardDesc}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onLockVault}
                      className="cf-press w-full flex items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-2 text-xs font-medium text-amber-300 cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      <span>{m.settings.lockNowBtn}</span>
                    </button>
                  </div>

                  <div className="rounded-2xl border border-red-500/30 bg-red-500/5 p-4 flex flex-col justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-red-300">
                        <LogOut className="w-4 h-4 text-red-400" />
                        <span>{m.settings.disconnectCardTitle}</span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                        {m.settings.disconnectCardDesc}
                      </p>
                    </div>

                    {confirmDisconnectOpen ? (
                      <div className="space-y-2">
                        <p className="text-[11px] font-medium text-red-200">
                          {m.settings.confirmDisconnectPrompt}
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDisconnectOpen(false)}
                            className="cf-press flex-1 rounded-xl border border-[#23293B] bg-[#151926] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1C2233] cursor-pointer"
                          >
                            {m.common.cancel}
                          </button>
                          <button
                            type="button"
                            onClick={onDisconnect}
                            className="cf-press flex-1 rounded-xl bg-red-600 hover:bg-red-500 px-3 py-2 text-xs font-medium text-white cursor-pointer"
                          >
                            {m.settings.yesSignOutBtn}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleDisconnectTrigger}
                        className="cf-press w-full flex items-center justify-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-500 px-3 py-2 text-xs font-medium text-white cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{m.settings.signOutBtn}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Mobile Bottom Bar (Lock + Sign out always accessible) */}
        <div className="md:hidden flex items-center justify-between gap-2 px-4 py-3 border-t border-[#23293B] bg-[#0D1017] shrink-0">
          <button
            type="button"
            onClick={onLockVault}
            className="cf-press flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] px-3 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
            <span>{m.settings.lockShortBtn}</span>
          </button>
          <button
            type="button"
            onClick={handleDisconnectTrigger}
            className="cf-press flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/15 px-3 py-2 text-xs font-medium text-red-300 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{m.settings.signOutBtn}</span>
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
