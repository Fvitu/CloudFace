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
import { useSettings } from "./SettingsContext";
import { getFriendlyErrorMessage } from "@/lib/errors";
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

const TABS: Array<{
  id: SettingsTabId;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "repos",
    label: "Repositorios",
    description: "Nombres y visibilidad HF",
    icon: Database,
  },
  {
    id: "api",
    label: "API y Cuotas",
    description: "Commits/h (128) y espacio",
    icon: Activity,
  },
  {
    id: "messages",
    label: "Mensajes y Avisos",
    description: "Commits, toasts y sonidos",
    icon: MessageSquareText,
  },
  {
    id: "explorer",
    label: "Explorador y Caché",
    description: "Vista, orden y RAM",
    icon: SlidersHorizontal,
  },
  {
    id: "session",
    label: "Seguridad y Salir",
    description: "Cifrado E2EE y sesión",
    icon: ShieldCheck,
  },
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
        throw new Error(data.error ?? "No se pudo consultar el uso de API.");
      }
      setUsage(data as HfApiUsageInfo);
      setNowMs(Date.now());
    } catch (err: unknown) {
      setUsageError(
        getFriendlyErrorMessage(
          err,
          "No se pudo obtener el estado de API de Hugging Face."
        )
      );
    } finally {
      setUsageLoading(false);
    }
  }, [session.repoId]);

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
          throw new Error(data.error ?? "No se pudo consultar el uso de API.");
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
              "No se pudo obtener el estado de API de Hugging Face."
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
  }, [session.repoId]);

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
      setRepoError(
        "Esperá a que terminen las subidas o sincronización antes de renombrar."
      );
      return;
    }

    const trimmed = renameInput.trim();
    if (!REPO_NAME_REGEX.test(trimmed)) {
      setRepoError(
        "Nombre inválido. Usa solo letras, números, puntos, guiones o guiones bajos."
      );
      return;
    }

    const currentSlug = selectedRepoId.includes("/")
      ? selectedRepoId.split("/").slice(1).join("/")
      : selectedRepoId;
    if (trimmed === currentSlug) {
      setRepoError("El nuevo nombre debe ser diferente al actual.");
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
        throw new Error(data.error ?? "No se pudo renombrar el repositorio.");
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

      toast.success("Repositorio renombrado", {
        description: `${oldId} → ${newId}`,
      });
    } catch (err: unknown) {
      setRepoError(
        getFriendlyErrorMessage(err, "Error al renombrar repositorio.")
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
          data.error ?? "No se pudo cambiar la visibilidad del repositorio."
        );
      }
      onRepoVisibilityChanged(selectedRepoId, targetPrivate);
      await Promise.all([onRefreshDatasets(), onRefreshStorage()]);
      toast.success(
        targetPrivate
          ? "Repositorio marcado como privado"
          : "Repositorio marcado como público",
        {
          description: selectedRepoId,
        }
      );
    } catch (err: unknown) {
      setRepoError(
        getFriendlyErrorMessage(
          err,
          "Error al cambiar visibilidad del repositorio."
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
      note: "Respaldo del índice descifrado de CloudFace. No contiene claves ni contraseña maestra.",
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
    toast.success("Índice exportado", {
      description: "Se descargó una copia JSON local del catálogo descifrado.",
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
        label: "Subir archivo cifrado",
        value: formatCommitTitle(
          settings,
          "upload_blob",
          "7a3f9c12-..."
        ),
      },
      {
        label: "Crear carpeta",
        value: formatCommitTitle(settings, "create_folder"),
      },
      {
        label: "Sincronizar índice",
        value: formatCommitTitle(settings, "sync_vault"),
      },
      {
        label: "Vaciar papelera",
        value: formatCommitTitle(settings, "delete_blobs", "4 archivo(s)"),
      },
    ],
    [settings]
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
                Ajustes de CloudFace
              </h2>
              <p className="text-xs text-[#94A3B8] font-mono truncate">
                @{session.username ?? "usuario"} · {session.repoId ?? "sin dataset"}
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
                toast.info("Preferencias restablecidas", {
                  description: "Se restauraron los valores predeterminados.",
                });
              }}
              className="cf-press hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Restablecer</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar ajustes"
              className="cf-press cf-btn p-2 rounded-xl text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Tabs Bar */}
        <div className="md:hidden flex items-center gap-1.5 px-3 py-2.5 border-b border-[#23293B] bg-[#0D1017]/60 overflow-x-auto shrink-0">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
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
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body: Left Rail + Content Area */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Desktop Left Rail */}
          <aside className="hidden md:flex flex-col w-60 shrink-0 border-r border-[#23293B] bg-[#0D1017]/70 p-3 justify-between">
            <div className="space-y-1">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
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
                        {tab.label}
                      </span>
                      <span className="block text-[11px] text-[#94A3B8] truncate mt-0.5">
                        {tab.description}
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
                  <span className="text-[#94A3B8]">Commits/h</span>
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
                <span>Bloquear bóveda</span>
              </button>

              <button
                type="button"
                onClick={handleDisconnectTrigger}
                className="cf-press cf-btn w-full flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 px-3 py-2 text-xs font-medium text-red-300 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 cf-icon-motion cf-icon-right" />
                <span>Salir</span>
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
                      Gestión de repositorios (Datasets)
                    </h3>
                    <p className="text-xs text-[#94A3B8] mt-0.5">
                      Renombra tus repositorios en Hugging Face o ajusta su visibilidad sin perder tus datos cifrados.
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
                    <span>Nuevo Dataset</span>
                  </button>
                </div>

                {/* Dataset selector */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#CBD5E1]">
                      Seleccionar repositorio a configurar
                    </span>
                    <button
                      type="button"
                      onClick={() => void onRefreshDatasets()}
                      className="cf-press inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Actualizar lista</span>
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
                                {isCurrentActive ? " · Activo" : ""}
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
                        Cambiar nombre del repositorio
                      </h4>
                      <p className="text-[11px] text-[#94A3B8] mt-0.5">
                        Mueve el Dataset en Hugging Face conservando todos los bloques cifrados y tu sesión activa.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-rename-repo"
                      className="block text-xs font-medium text-[#CBD5E1]"
                    >
                      Nuevo nombre del Dataset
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
                          placeholder="mi-nuevo-vault"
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
                        <span>Renombrar en HF</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-[#94A3B8]">
                      Solo letras, números, puntos, guiones y guiones bajos. Requiere permisos de escritura en tu token HF.
                    </p>
                  </div>

                  {/* Visibility Control */}
                  <div className="pt-3 border-t border-[#23293B]/80 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-[#F1F5F9]">
                          Visibilidad del repositorio
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          Cambia entre repositorio privado ({hfStorage?.isPro ? "1 TB" : "100 GB"} cuota total privada) o público (6.9 TB).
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
                            Privado {activeRepoIsPrivate ? "(Actual)" : ""}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] mt-0.5">
                            Oculto en Hugging Face. Solo accesible con tu token.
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
                            Público {!activeRepoIsPrivate ? "(Actual)" : ""}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] mt-0.5">
                            Hasta 6.9 TB. Los archivos siguen cifrados con E2EE, pero los blobs son visibles.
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
                      Uso de API y Cuotas de Hugging Face
                    </h3>
                    <p className="text-xs text-[#94A3B8] mt-0.5">
                      Monitoriza tus commits por hora (límite de 128/h), headers de rate-limit y cuotas de almacenamiento.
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
                    <span>Actualizar métricas</span>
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
                          Commits por hora en {session.repoId}
                        </h4>
                        <p className="text-[11px] text-[#94A3B8] mt-0.5">
                          Hugging Face limita las escrituras en repositorios a {commitLimit} commits por ventana deslizante de 60 minutos.
                        </p>
                      </div>
                    </div>

                    <div className="text-right">
                      <p className="text-lg font-semibold font-mono text-[#F1F5F9] tabular-nums">
                        {usageLoading ? "--" : commitsRemaining}{" "}
                        <span className="text-xs font-normal text-[#94A3B8]">
                          / {commitLimit} restantes
                        </span>
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {usageLoading
                          ? "Consultando historial..."
                          : `${commitsUsed} usados en los últimos 60 min (${commitsUsedPct}%)`}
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
                          ? `Próximo slot liberado en ${formatCountdown(usage.nextSlotReleaseAt, nowMs)}`
                          : "Sin commits en la última hora (capacidad completa)"}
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
                        <span>
                          API Hub (ventana 5 min): operativa sin límite activo
                        </span>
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
                        Últimos commits registrados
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
                              {formatRelativeDate(c.date)}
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
                        Cuotas de almacenamiento en Hugging Face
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
                        Plan {hfStorage.isPro ? "HF Pro" : "HF Gratuito"}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">Dataset activo</p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? formatBytes(activeVaultBytes)
                          : hfStorageLoading
                            ? "Calculando..."
                            : "N/D"}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {activeStats.filesCount} archivos ·{" "}
                        {activeStats.foldersCount} carpetas
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">
                        Almacenamiento Privado HF
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? `${formatBytes(hfStorage.privateUsedBytes)} / ${formatBytes(hfStorage.privateQuotaBytes)}`
                          : "N/D"}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {hfStorage
                          ? `${hfStorage.privateRepoCount} repos privados`
                          : ""}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3 space-y-1">
                      <p className="text-[11px] text-[#94A3B8]">
                        Datasets Públicos HF
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] tabular-nums">
                        {hfStorage
                          ? `${formatBytes(hfStorage.publicUsedBytes)} / ${formatBytes(hfStorage.publicQuotaBytes)}`
                          : "N/D"}
                      </p>
                      <p className="text-[11px] text-[#94A3B8] tabular-nums">
                        {hfStorage
                          ? `${hfStorage.publicDatasetCount} datasets públicos`
                          : ""}
                      </p>
                    </div>
                  </div>

                  {hfStorage && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#94A3B8]">
                          Uso total de cuota activa ({accountPct}%)
                        </span>
                        <span className="font-mono text-[#CBD5E1] tabular-nums">
                          {formatBytes(hfStorage.remainingBytes)} disponibles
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
                          Cuota personal de este dataset ({customPct}%)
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
                    Parámetros de cuotas y alertas
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-storage-threshold"
                        className="flex items-center justify-between text-xs text-[#CBD5E1]"
                      >
                        <span>Alerta de espacio</span>
                        <span className="font-mono text-blue-400">
                          {settings.quotas.storageWarningThresholdPct}%
                        </span>
                      </label>
                      <CustomSlider
                        id="quota-storage-threshold"
                        min={50}
                        max={99}
                        value={settings.quotas.storageWarningThresholdPct}
                        ariaLabel="Alerta de espacio"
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
                        Marca en rojo la barra lateral al superar este porcentaje.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-commit-warning"
                        className="flex items-center justify-between text-xs text-[#CBD5E1]"
                      >
                        <span>Aviso commits/h</span>
                        <span className="font-mono text-amber-400">
                          ≤ {settings.quotas.commitWarningRemaining}
                        </span>
                      </label>
                      <CustomSlider
                        id="quota-commit-warning"
                        min={5}
                        max={64}
                        value={settings.quotas.commitWarningRemaining}
                        ariaLabel="Aviso commits por hora"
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
                        Resalta en ámbar cuando queden pocos commits de 128/h.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="quota-custom-gb"
                        className="block text-xs text-[#CBD5E1]"
                      >
                        Cuota local por dataset (GB)
                      </label>
                      <input
                        id="quota-custom-gb"
                        type="number"
                        min={1}
                        max={10000}
                        placeholder="Sin límite (HF)"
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
                        Límite suave opcional para controlar el tamaño de la bóveda.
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
                    Mensajes de Commit y Notificaciones
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    Configura cómo se escriben los commits en Hugging Face y el comportamiento de avisos y sonidos.
                  </p>
                </div>

                {/* Commit Messages */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-[#F1F5F9]">
                      Mensajes de commit en el repositorio
                    </h4>
                    <span className="text-[10px] font-mono text-[#94A3B8]">
                      Historial Git de Hugging Face
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          id: "descriptive" as CommitMessageMode,
                          title: "Descriptivo",
                          desc: "Indica la operación (crear carpeta, mover, subir).",
                        },
                        {
                          id: "minimal" as CommitMessageMode,
                          title: "Privado minimalista",
                          desc: "Mensajes genéricos (sync vault) para no revelar acciones.",
                        },
                        {
                          id: "custom" as CommitMessageMode,
                          title: "Personalizado",
                          desc: "Define tu propio texto de sincronización y prefijo.",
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
                        Prefijo de commit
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
                        Mensaje de sincronización personalizado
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
                      Vista previa de mensajes generados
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
                        Notificaciones, mensajes de confirmación y audio
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        toast.success("Notificación de prueba", {
                          description:
                            "Así se muestran los avisos con tu configuración actual.",
                        })
                      }
                      className="cf-press inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Probar aviso</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-[#CBD5E1]">
                        Nivel de avisos (Toasts)
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: "all" as ToastFilterMode, label: "Todos" },
                            {
                              id: "important" as ToastFilterMode,
                              label: "Importantes",
                            },
                            { id: "errors" as ToastFilterMode, label: "Errores" },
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
                        Duración de mensajes emergentes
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
                            Efectos de sonido de interfaz
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            Tonos sutiles al destacar, mover a papelera, deshacer o restaurar.
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.soundEnabled}
                        accent="emerald"
                        ariaLabel="Efectos de sonido de interfaz"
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
                            Confirmar antes de mover a la papelera
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            Muestra un aviso de confirmación antes de enviar archivos o carpetas a la papelera.
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.confirmBeforeTrash}
                        accent="amber"
                        ariaLabel="Confirmar antes de mover a la papelera"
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
                            Confirmar al salir de la cuenta
                          </span>
                          <span className="block text-[11px] text-[#94A3B8]">
                            Pide confirmación antes de cerrar la sesión de Hugging Face.
                          </span>
                        </span>
                      </span>
                      <CustomSwitch
                        checked={settings.notifications.confirmBeforeDisconnect}
                        accent="red"
                        ariaLabel="Confirmar al salir de la cuenta"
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
                    Explorador y Caché en Memoria
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    Personaliza la vista inicial, ordenamiento y la memoria asignada al descifrado temporal.
                  </p>
                </div>

                {/* Default View & Sort */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <LayoutGrid className="w-4 h-4 text-blue-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        Visualización y orden predeterminado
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
                        toast.success("Vista aplicada", {
                          description: "Se actualizó el explorador actual.",
                        });
                      }}
                      className="cf-press rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 cursor-pointer"
                    >
                      Aplicar ahora
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1.5">
                      <span className="block text-xs text-[#CBD5E1]">
                        Modo de vista
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: "grid" as ViewMode, label: "Grilla" },
                            { id: "preview" as ViewMode, label: "Previa" },
                            { id: "list" as ViewMode, label: "Lista" },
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
                        Ordenar por
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: "updatedAt" as SortField, label: "Fecha" },
                            { id: "name" as SortField, label: "Nombre" },
                            { id: "size" as SortField, label: "Tamaño" },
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
                        Dirección
                      </span>
                      <div className="grid grid-cols-2 gap-1">
                        {(
                          [
                            { id: "desc" as SortDirection, label: "Descendente" },
                            { id: "asc" as SortDirection, label: "Ascendente" },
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
                          Caché descifrada en memoria RAM
                        </h4>
                        <p className="text-[11px] text-[#94A3B8]">
                          Vive únicamente en memoria volátil del navegador mientras la bóveda está desbloqueada.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={previewCacheCount === 0}
                      onClick={() => {
                        onClearPreviewCache();
                        toast.info("Caché limpiada", {
                          description: "Se liberaron las vistas previas descifradas de RAM.",
                        });
                      }}
                      className="cf-press rounded-lg border border-[#23293B] bg-[#090B10] hover:bg-[#1C2233] disabled:opacity-45 px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                    >
                      Limpiar RAM
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#94A3B8]">
                        Uso actual: {formatBytes(previewCacheBytes)} ({previewCacheCount} archivos)
                      </span>
                      <span className="font-mono text-[#CBD5E1]">
                        Tope: {settings.explorer.previewCacheMaxMb} MB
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
                      Límite máximo de caché en RAM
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
                          Bloqueo automático por inactividad
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          Limpia la clave maestra y las previews en memoria tras inactividad.
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-blue-300 shrink-0">
                        {settings.explorer.inactivityLockMinutes === 0
                          ? "Desactivado"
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
                          {mins === 0 ? "Nunca" : `${mins}m`}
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
                        Atajos de teclado del explorador
                      </p>
                      <p className="text-[11px] text-[#94A3B8]">
                        Consulta la lista completa de combinaciones rápidas.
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
                    Ver atajos
                  </button>
                </div>
              </div>
            )}

            {activeTab === "session" && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-[#F1F5F9]">
                    Seguridad Zero-Knowledge y Sesión
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    Información criptográfica de la bóveda activa, respaldo local y opciones para bloquear o salir.
                  </p>
                </div>

                {/* Crypto Specs */}
                <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      <h4 className="text-xs font-semibold text-[#F1F5F9]">
                        Arquitectura Zero-Knowledge activa
                      </h4>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <CheckCircle2 className="w-3 h-3" />
                      Clave en RAM no extraíble
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        KDF
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1">
                        {vaultMeta?.kdf ?? "PBKDF2-SHA256"}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        Iteraciones
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1 tabular-nums">
                        {(vaultMeta?.iterations ?? 600_000).toLocaleString("es-ES")}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        Cifrado
                      </p>
                      <p className="text-xs font-mono text-[#F1F5F9] mt-1">
                        AES-256-GCM
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/70 p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        Bloques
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
                        ? `Bóveda creada ${formatRelativeDate(vaultMeta.createdAt)}`
                        : `Última actualización ${formatRelativeDate(manifest.updatedAt)}`}
                    </span>
                    <button
                      type="button"
                      onClick={handleExportManifestBackup}
                      className="cf-press inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#090B10] hover:bg-[#1C2233] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-400" />
                      <span>Exportar índice (.json)</span>
                    </button>
                  </div>
                </div>

                {/* Lock & Disconnect (Salir) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-[#23293B] bg-[#151926]/70 p-4 flex flex-col justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
                        <KeyRound className="w-4 h-4 text-amber-400" />
                        <span>Bloquear bóveda</span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                        Borra la clave maestra y la caché descifrada de la memoria del navegador, manteniendo conectada tu cuenta de Hugging Face.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onLockVault}
                      className="cf-press w-full flex items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-2 text-xs font-medium text-amber-300 cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      <span>Bloquear ahora</span>
                    </button>
                  </div>

                  <div className="rounded-2xl border border-red-500/30 bg-red-500/5 p-4 flex flex-col justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-red-300">
                        <LogOut className="w-4 h-4 text-red-400" />
                        <span>Salir y desconectar</span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                        Cierra todas las bóvedas desbloqueadas, limpia la memoria RAM y elimina la cookie de sesión de Hugging Face.
                      </p>
                    </div>

                    {confirmDisconnectOpen ? (
                      <div className="space-y-2">
                        <p className="text-[11px] font-medium text-red-200">
                          ¿Confirmás que querés salir de CloudFace?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDisconnectOpen(false)}
                            className="cf-press flex-1 rounded-xl border border-[#23293B] bg-[#151926] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1C2233] cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={onDisconnect}
                            className="cf-press flex-1 rounded-xl bg-red-600 hover:bg-red-500 px-3 py-2 text-xs font-medium text-white cursor-pointer"
                          >
                            Sí, salir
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
                        <span>Salir</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Mobile Bottom Bar (Lock + Salir always accessible) */}
        <div className="md:hidden flex items-center justify-between gap-2 px-4 py-3 border-t border-[#23293B] bg-[#0D1017] shrink-0">
          <button
            type="button"
            onClick={onLockVault}
            className="cf-press flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-[#23293B] bg-[#151926] px-3 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
            <span>Bloquear</span>
          </button>
          <button
            type="button"
            onClick={handleDisconnectTrigger}
            className="cf-press flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/15 px-3 py-2 text-xs font-medium text-red-300 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Salir</span>
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
