"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { MotionConfig, motion } from "motion/react";
import { Cloud } from "lucide-react";
import { HfSessionInfo, VaultManifest, VaultMeta } from "@/lib/vault/types";
import {
  clearStoredMinSeq,
  getStoredMinSeq,
  recordVerifiedManifestSeq,
} from "@/lib/vault/seq-store";
import { ensureUnlockedVaultHasVaultId } from "@/lib/vault/unlock-migration";
import { SettingsProvider, useI18n } from "./SettingsContext";
import { SonnerToaster } from "./SonnerToaster";
import { VaultSetupScreen } from "./VaultSetupScreen";

const CloudDashboard = dynamic(
  () => import("./CloudDashboard").then((m) => m.CloudDashboard),
  { ssr: false }
);

interface UnlockedVaultRecord {
  instanceId: string;
  key: CryptoKey;
  meta: VaultMeta;
  manifest: VaultManifest;
}

type AppState =
  | { status: "booting" }
  | { status: "locked"; session: HfSessionInfo }
  | {
      status: "unlocked";
      instanceId: string;
      session: HfSessionInfo;
      key: CryptoKey;
      meta: VaultMeta;
      manifest: VaultManifest;
    };

function CloudFaceShell() {
  const { m } = useI18n();
  const [state, setState] = useState<AppState>({ status: "booting" });
  const unlockedVaultsRef = useRef<Map<string, UnlockedVaultRecord>>(new Map());
  const [unlockedRepoIds, setUnlockedRepoIds] = useState<string[]>([]);

  const syncUnlockedIds = useCallback(() => {
    setUnlockedRepoIds(Array.from(unlockedVaultsRef.current.keys()));
  }, []);

  useEffect(() => {
    let active = true;
    async function checkSession() {
      try {
        const res = await fetch("/api/hf/session", {
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          throw new Error(m.app.sessionCheckFailed);
        }
        const data: HfSessionInfo = await res.json();
        if (active) {
          setState({ status: "locked", session: data });
        }
      } catch {
        if (active) {
          setState({ status: "locked", session: { connected: false } });
        }
      }
    }
    checkSession();
    return () => {
      active = false;
    };
  }, []);

  const purgeServiceWorkerPreviews = useCallback(() => {
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "PURGE_PREVIEWS" });
    }
  }, []);

  const handleDisconnect = useCallback(async () => {
    unlockedVaultsRef.current.clear();
    syncUnlockedIds();
    purgeServiceWorkerPreviews();
    await fetch("/api/hf/disconnect", { method: "POST" });
    setState({ status: "locked", session: { connected: false } });
  }, [syncUnlockedIds, purgeServiceWorkerPreviews]);

  const handleManifestChange = useCallback(
    (repoId: string, updatedManifest: VaultManifest) => {
      const existing = unlockedVaultsRef.current.get(repoId);
      if (existing) {
        unlockedVaultsRef.current.set(repoId, {
          ...existing,
          manifest: updatedManifest,
        });
      }
    },
    []
  );

  const handleSwitchToUnlockedVault = useCallback(
    async (repoId: string): Promise<boolean> => {
      const cached = unlockedVaultsRef.current.get(repoId);
      if (!cached) return false;

      const res = await fetch("/api/hf/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "No se pudo cambiar de dataset.");
      }

      if (typeof window !== "undefined" && window.location.pathname !== "/") {
        window.history.replaceState(null, "", "/");
      }

      setState({
        status: "unlocked",
        instanceId: cached.instanceId,
        session: {
          connected: true,
          username: data.username,
          repoId: data.repoId,
          repoPrivate: data.repoPrivate,
        },
        key: cached.key,
        meta: cached.meta,
        manifest: cached.manifest,
      });
      return true;
    },
    []
  );

  const handleLockVault = useCallback(async (targetRepoId?: string) => {
    const repoIdToLock =
      targetRepoId ??
      (state.status === "unlocked" ? state.session.repoId : undefined);
    if (repoIdToLock) {
      unlockedVaultsRef.current.delete(repoIdToLock);
    } else {
      unlockedVaultsRef.current.clear();
    }
    syncUnlockedIds();
    purgeServiceWorkerPreviews();

    if (
      targetRepoId &&
      state.status === "unlocked" &&
      targetRepoId !== state.session.repoId
    ) {
      return;
    }

    const nextRepoId = unlockedVaultsRef.current.keys().next().value as
      | string
      | undefined;
    if (nextRepoId) {
      try {
        const switched = await handleSwitchToUnlockedVault(nextRepoId);
        if (switched) return;
      } catch {
        // Fallback to locked screen if switching failed
      }
    }

    setState((prev) =>
      prev.status === "unlocked"
        ? { status: "locked", session: prev.session }
        : prev
    );
  }, [state, syncUnlockedIds, handleSwitchToUnlockedVault, purgeServiceWorkerPreviews]);

  const handleVaultDeleted = useCallback(
    async (deletedRepoId: string, fallbackRepoId?: string) => {
      unlockedVaultsRef.current.delete(deletedRepoId);
      syncUnlockedIds();

      const wasActive =
        state.status === "unlocked" && state.session.repoId === deletedRepoId;
      if (!wasActive) return;

      const nextUnlockedId = unlockedVaultsRef.current.keys().next().value as
        | string
        | undefined;
      if (nextUnlockedId) {
        try {
          const switched = await handleSwitchToUnlockedVault(nextUnlockedId);
          if (switched) return;
        } catch {
          // Continue to locked/fallback
        }
      }

      if (fallbackRepoId) {
        try {
          const res = await fetch("/api/hf/switch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ repoId: fallbackRepoId }),
          });
          const data = await res.json();
          if (res.ok) {
            setState({
              status: "locked",
              session: {
                connected: true,
                username: data.username,
                repoId: data.repoId,
                repoPrivate: data.repoPrivate,
              },
            });
            return;
          }
        } catch {
          // Fallback to disconnect below
        }
      }

      await handleDisconnect();
    },
    [state, syncUnlockedIds, handleSwitchToUnlockedVault, handleDisconnect]
  );

  const handleActivateVault = useCallback(
    async (payload: {
      repoId: string;
      repoPrivate?: boolean;
      key: CryptoKey;
      meta: VaultMeta;
      manifest: VaultManifest;
    }) => {
      const res = await fetch("/api/hf/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoId: payload.repoId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "No se pudo activar el dataset.");
      }

      const instanceId =
        unlockedVaultsRef.current.get(data.repoId)?.instanceId ??
        crypto.randomUUID();
      unlockedVaultsRef.current.set(data.repoId, {
        instanceId,
        key: payload.key,
        meta: payload.meta,
        manifest: payload.manifest,
      });
      syncUnlockedIds();

      if (typeof window !== "undefined" && window.location.pathname !== "/") {
        window.history.replaceState(null, "", "/");
      }

      setState({
        status: "unlocked",
        instanceId,
        session: {
          connected: true,
          username: data.username,
          repoId: data.repoId,
          repoPrivate: data.repoPrivate ?? payload.repoPrivate,
        },
        key: payload.key,
        meta: payload.meta,
        manifest: payload.manifest,
      });
    },
    [syncUnlockedIds]
  );

  const handleRepoRenamed = useCallback(
    (oldRepoId: string, newRepoId: string) => {
      const existing = unlockedVaultsRef.current.get(oldRepoId);
      if (existing) {
        unlockedVaultsRef.current.delete(oldRepoId);
        unlockedVaultsRef.current.set(newRepoId, existing);
        syncUnlockedIds();

        const oldSeq = getStoredMinSeq(oldRepoId);
        if (oldSeq !== undefined) {
          recordVerifiedManifestSeq(existing.meta.vaultId ?? newRepoId, oldSeq);
          clearStoredMinSeq(oldRepoId);
        }

        if (!existing.meta.vaultId) {
          void ensureUnlockedVaultHasVaultId({
            key: existing.key,
            manifest: existing.manifest,
            meta: existing.meta,
            repoId: newRepoId,
          }).then((updatedMeta) => {
            if (!updatedMeta.vaultId) return;
            const current = unlockedVaultsRef.current.get(newRepoId);
            if (current && current.instanceId === existing.instanceId) {
              unlockedVaultsRef.current.set(newRepoId, {
                ...current,
                meta: updatedMeta,
              });
            }
            setState((prev) => {
              if (
                prev.status !== "unlocked" ||
                prev.session.repoId !== newRepoId
              ) {
                return prev;
              }
              return { ...prev, meta: updatedMeta };
            });
          });
        }
      }
      setState((prev) => {
        if (prev.status !== "unlocked" || prev.session.repoId !== oldRepoId) {
          return prev;
        }
        return {
          ...prev,
          session: {
            ...prev.session,
            repoId: newRepoId,
          },
        };
      });
    },
    [syncUnlockedIds]
  );

  const handleRepoVisibilityChanged = useCallback(
    (repoId: string, isPrivate: boolean) => {
      setState((prev) => {
        if (prev.status !== "unlocked" || prev.session.repoId !== repoId) {
          return prev;
        }
        return {
          ...prev,
          session: {
            ...prev.session,
            repoPrivate: isPrivate,
          },
        };
      });
    },
    []
  );

  if (state.status === "booting") {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#090B10]">
        <motion.div
          initial={{ opacity: 0, transform: "scale(0.95)" }}
          animate={{ opacity: 1, transform: "scale(1)" }}
          transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
          className="flex flex-col items-center gap-3.5"
        >
          <div className="relative flex items-center justify-center w-12 h-12 rounded-2xl bg-[#151926] border border-[#23293B] shadow-xl">
            <Cloud className="w-6 h-6 text-blue-400" suppressHydrationWarning />
            <span className="absolute inset-0 rounded-2xl ring-2 ring-blue-500/30 animate-pulse" />
          </div>
          <p className="text-xs font-medium text-[#94A3B8]">
            {m.app.booting}
          </p>
        </motion.div>
      </div>
    );
  }

  if (state.status === "locked") {
    return (
      <VaultSetupScreen
        session={state.session}
        onSessionChange={(session) => setState({ status: "locked", session })}
        onUnlocked={({ key, meta, manifest }) => {
          const instanceId = crypto.randomUUID();
          if (state.session.repoId) {
            unlockedVaultsRef.current.set(state.session.repoId, {
              instanceId,
              key,
              meta,
              manifest,
            });
            syncUnlockedIds();
          }
          setState({
            status: "unlocked",
            instanceId,
            session: state.session,
            key,
            meta,
            manifest,
          });
        }}
      />
    );
  }

  return (
    <CloudDashboard
      key={state.instanceId}
      session={state.session}
      masterKey={state.key}
      vaultMeta={state.meta}
      initialManifest={state.manifest}
      unlockedRepoIds={unlockedRepoIds}
      onManifestChange={(updated) => {
        if (state.session.repoId) {
          handleManifestChange(state.session.repoId, updated);
        }
      }}
      onSwitchToUnlockedVault={handleSwitchToUnlockedVault}
      onActivateVault={handleActivateVault}
      onRepoRenamed={handleRepoRenamed}
      onRepoVisibilityChanged={handleRepoVisibilityChanged}
      onVaultDeleted={handleVaultDeleted}
      onLockVault={handleLockVault}
      onDisconnect={handleDisconnect}
    />
  );
}

export function CloudFaceApp() {
  return (
    <MotionConfig reducedMotion="user">
      <SettingsProvider>
        <SonnerToaster />
        <CloudFaceShell />
      </SettingsProvider>
    </MotionConfig>
  );
}
