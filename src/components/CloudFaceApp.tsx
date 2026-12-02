"use client";

import React, { useEffect, useState } from "react";
import { MotionConfig, motion } from "motion/react";
import { Cloud } from "lucide-react";
import { HfSessionInfo, VaultManifest, VaultMeta } from "@/lib/vault/types";
import { CloudDashboard } from "./CloudDashboard";
import { ToastProvider } from "./ToastProvider";
import { VaultSetupScreen } from "./VaultSetupScreen";

type AppState =
  | { status: "booting" }
  | { status: "locked"; session: HfSessionInfo }
  | {
      status: "unlocked";
      session: HfSessionInfo;
      key: CryptoKey;
      meta: VaultMeta;
      manifest: VaultManifest;
    };

function CloudFaceShell() {
  const [state, setState] = useState<AppState>({ status: "booting" });

  useEffect(() => {
    let active = true;
    async function checkSession() {
      try {
        const res = await fetch("/api/hf/session", {
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          throw new Error("Session check failed");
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

  async function handleDisconnect() {
    await fetch("/api/hf/disconnect", { method: "POST" });
    setState({ status: "locked", session: { connected: false } });
  }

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
            Iniciando CloudFace...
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
        onUnlocked={({ key, meta, manifest }) =>
          setState({
            status: "unlocked",
            session: state.session,
            key,
            meta,
            manifest,
          })
        }
      />
    );
  }

  return (
    <CloudDashboard
      session={state.session}
      masterKey={state.key}
      initialManifest={state.manifest}
      onLockVault={() =>
        setState({ status: "locked", session: state.session })
      }
      onDisconnect={handleDisconnect}
    />
  );
}

export function CloudFaceApp() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <CloudFaceShell />
      </ToastProvider>
    </MotionConfig>
  );
}
