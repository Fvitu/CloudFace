"use client";

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  ChevronDown,
  Cloud,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  createEmptyManifest,
  DEFAULT_KDF_ITERATIONS,
  deriveMasterKey,
  fromBase64,
  generateSalt,
  toBase64,
} from "@/lib/crypto/e2ee";
import { encryptManifestOffMainThread } from "@/lib/crypto/manifest-client";
import {
  generateSecurePassword,
  getPasswordStrength,
} from "@/lib/vault/formatters";
import {
  getManifestSeqKey,
  HfDatasetSummary,
  HfSessionInfo,
  NewVaultMetaSchema,
  RepoVisibility,
  VaultManifest,
  VaultMeta,
  VaultMetaSchema,
} from "@/lib/vault/types";
import { getFriendlyErrorMessage } from "@/lib/errors";
import { getMessages } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { recordVerifiedManifestSeq } from "@/lib/vault/seq-store";
import { decryptVaultManifestWithFallback } from "@/lib/vault/unlock-migration";
import { CustomSelect } from "./CustomSelect";
import { useI18n } from "./SettingsContext";

interface VaultSetupScreenProps {
  session: HfSessionInfo;
  onSessionChange: (session: HfSessionInfo) => void;
  onUnlocked: (payload: {
    key: CryptoKey;
    meta: VaultMeta;
    manifest: VaultManifest;
  }) => void;
}

async function downloadEncryptedVaultBinary(
  signal?: AbortSignal,
  onProgress?: (percent: number | null) => void
): Promise<Uint8Array> {
  const res = await fetch("/api/hf/vault?part=enc", {
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(
      errData.error ?? getMessages().setup.errDownloadIndex
    );
  }

  const contentLengthHeader = res.headers.get("Content-Length");
  const totalLength = contentLengthHeader
    ? Number.parseInt(contentLengthHeader, 10)
    : 0;

  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    onProgress?.(100);
    return bytes;
  }

  const reader = res.body.getReader();
  if (Number.isFinite(totalLength) && totalLength > 0) {
    const target = new Uint8Array(totalLength);
    let received = 0;
    const overflowChunks: Uint8Array[] = [];
    let overflow = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (!overflow && received + value.byteLength <= totalLength) {
        target.set(value, received);
        received += value.byteLength;
      } else {
        if (!overflow) {
          overflow = true;
          if (received > 0) {
            overflowChunks.push(target.subarray(0, received));
          }
        }
        overflowChunks.push(value);
        received += value.byteLength;
      }
      onProgress?.(Math.min(100, Math.round((received / totalLength) * 100)));
    }

    if (!overflow) {
      return received === totalLength ? target : target.subarray(0, received);
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of overflowChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  onProgress?.(null);
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress?.(100);
  return merged;
}

export function VaultSetupScreen({
  session,
  onSessionChange,
  onUnlocked,
}: VaultSetupScreenProps) {
  const { locale, setLanguagePreference, m, t } = useI18n();
  // Step 1: HF Connection
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [repoName, setRepoName] = useState("cloudface-vault");
  const [repoVisibility, setRepoVisibility] =
    useState<RepoVisibility>("private");
  const [connecting, setConnecting] = useState(false);
  const [oauthRedirecting, setOauthRedirecting] = useState(false);
  const [showManualToken, setShowManualToken] = useState(
    session.oauthEnabled === false
  );

  // Step 2: E2EE Vault & dataset switcher
  const [accountDatasets, setAccountDatasets] = useState<HfDatasetSummary[]>([]);
  const [switchingRepo, setSwitchingRepo] = useState(false);
  const [checkingVault, setCheckingVault] = useState(false);
  const [vaultExists, setVaultExists] = useState<boolean | null>(null);
  const [remoteMeta, setRemoteMeta] = useState<VaultMeta | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [unlockStage, setUnlockStage] = useState<
    "idle" | "deriving" | "downloading" | "decrypting"
  >("idle");

  const remoteVaultEncRef = useRef<Uint8Array | null>(null);
  const encPrefetchRef = useRef<Promise<Uint8Array> | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [ackNoRecovery, setAckNoRecovery] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const oauthErr = new URLSearchParams(window.location.search).get(
      "oauth_error"
    );
    if (!oauthErr) return null;
    const errorMap: Record<string, string> = {
      access_denied: m.setup.oauthErrAccessDenied,
      invalid_state: m.setup.oauthErrInvalidState,
      token_exchange_failed: m.setup.oauthErrTokenExchange,
      oauth_not_configured: m.setup.oauthErrNotConfigured,
    };
    return errorMap[oauthErr] ?? m.setup.oauthErrTokenExchange;
  });
  const [showRenamedRepoHelp, setShowRenamedRepoHelp] = useState(false);
  const [previousRepoName, setPreviousRepoName] = useState("");

  const hasWebCrypto = useSyncExternalStore(
    () => () => {},
    () => Boolean(globalThis.crypto?.subtle),
    () => true
  );

  const strength = getPasswordStrength(password, locale);

  const isManualTokenOpen = showManualToken || session.oauthEnabled === false;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.has("oauth_error")) {
      window.history.replaceState(null, "", "/");
    }
  }, []);

  function handleOAuthConnect() {
    if (session.oauthEnabled === false || oauthRedirecting || connecting) return;
    setErrorMsg(null);
    setOauthRedirecting(true);
    const params = new URLSearchParams({
      repoName: repoName.trim() || "cloudface-vault",
      visibility: repoVisibility,
    });
    window.location.href = `/api/hf/oauth/start?${params.toString()}`;
  }

  const startBackgroundEncPrefetch = useCallback(
    (controller: AbortController) => {
      remoteVaultEncRef.current = null;
      setDownloadProgress(0);
      const promise = downloadEncryptedVaultBinary(
        controller.signal,
        (pct) => {
          if (!controller.signal.aborted) {
            setDownloadProgress(pct);
          }
        }
      ).then((bytes) => {
        remoteVaultEncRef.current = bytes;
        return bytes;
      });
      // Prevent unhandled rejection if user hasn't submitted yet or aborted
      promise.catch(() => {});
      encPrefetchRef.current = promise;
      return promise;
    },
    []
  );

  // When HF session is connected, inspect vault.meta.json first so password prompt shows immediately,
  // while pre-fetching vault.enc binary in the background.
  useEffect(() => {
    if (!session.connected) {
      return;
    }

    const controller = new AbortController();
    prefetchAbortRef.current = controller;
    let cancelled = false;

    async function inspectVault() {
      setCheckingVault(true);
      setErrorMsg(null);
      setDownloadProgress(null);
      remoteVaultEncRef.current = null;
      encPrefetchRef.current = null;

      try {
        const res = await fetch("/api/hf/vault?part=meta", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error ?? m.setup.errCheckVault);
        }
        if (cancelled) return;
        if (data.exists) {
          setVaultExists(true);
          setRemoteMeta(data.meta);
          startBackgroundEncPrefetch(controller);
        } else {
          setVaultExists(false);
        }
      } catch (err: unknown) {
        if (!cancelled && !(err instanceof DOMException && err.name === "AbortError")) {
          setErrorMsg(
            err instanceof Error ? err.message : m.setup.errVerifyVault
          );
        }
      } finally {
        if (!cancelled) setCheckingVault(false);
      }
    }

    inspectVault();
    return () => {
      cancelled = true;
      controller.abort();
      if (prefetchAbortRef.current === controller) {
        prefetchAbortRef.current = null;
      }
    };
  }, [session.connected, session.repoId, startBackgroundEncPrefetch]);

  useEffect(() => {
    if (!session.connected) {
      return;
    }
    let cancelled = false;
    fetch("/api/hf/datasets", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.datasets && Array.isArray(data.datasets)) {
          setAccountDatasets(data.datasets);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.connected, session.username]);

  async function handleSwitchDatasetOnLock(nextRepoId: string) {
    if (!nextRepoId || nextRepoId === session.repoId || switchingRepo) return;
    setSwitchingRepo(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/hf/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoId: nextRepoId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? m.setup.errSwitchDataset);
      }
      setPassword("");
      setConfirmPassword("");
      setPreviousRepoName("");
      setShowRenamedRepoHelp(false);
      onSessionChange({
        connected: true,
        username: data.username,
        repoId: data.repoId,
        repoPrivate: data.repoPrivate,
      });
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : m.setup.errSwitchDataset
      );
    } finally {
      setSwitchingRepo(false);
    }
  }

  async function handleConnectHf(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setConnecting(true);

    try {
      const res = await fetch("/api/hf/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          repoName,
          visibility: repoVisibility,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? m.setup.errConnectHf);
      }
      setToken("");
      toast.success(
        data.isNewRepo
          ? data.repoPrivate === false
            ? m.setup.toastPublicRepoCreated
            : m.setup.toastPrivateRepoCreated
          : m.setup.toastConnectedHf,
        {
          description: t(m.setup.toastActiveRepo, { repoId: data.repoId }),
        }
      );
      onSessionChange({
        connected: true,
        username: data.username,
        repoId: data.repoId,
        repoPrivate: data.repoPrivate,
      });
    } catch (err: unknown) {
      setErrorMsg(
        getFriendlyErrorMessage(err, m.setup.errConnectHf, locale)
      );
    } finally {
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = null;
    remoteVaultEncRef.current = null;
    encPrefetchRef.current = null;
    await fetch("/api/hf/disconnect", { method: "POST" });
    setPassword("");
    setConfirmPassword("");
    setErrorMsg(null);
    setVaultExists(null);
    setRemoteMeta(null);
    setDownloadProgress(null);
    setUnlockStage("idle");
    setAccountDatasets([]);
    onSessionChange({ connected: false });
  }

  async function ensureEncryptedVaultBytes(): Promise<Uint8Array> {
    if (remoteVaultEncRef.current) {
      return remoteVaultEncRef.current;
    }
    if (encPrefetchRef.current) {
      try {
        return await encPrefetchRef.current;
      } catch {
        // Retry once if background prefetch failed transiently
      }
    }
    const controller = new AbortController();
    prefetchAbortRef.current = controller;
    return startBackgroundEncPrefetch(controller);
  }

  async function handleVaultSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!password) {
      setErrorMsg(m.setup.errEnterPassword);
      return;
    }

    if (vaultExists === false) {
      if (password.length < 8) {
        setErrorMsg(m.setup.errPasswordMinLength);
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg(m.setup.errPasswordsMismatch);
        return;
      }
      if (!ackNoRecovery) {
        setErrorMsg(m.setup.errAckNoRecovery);
        return;
      }
    }

    setUnlocking(true);
    setUnlockStage("deriving");
    try {
      if (vaultExists && remoteMeta) {
        const validatedMeta = VaultMetaSchema.parse(remoteMeta);
        const salt = fromBase64(validatedMeta.salt);
        const keyPromise = deriveMasterKey(
          password,
          salt,
          validatedMeta.iterations
        );
        const encPromise = ensureEncryptedVaultBytes();

        // Update UI stage if key derivation finishes while vault.enc is still streaming
        keyPromise
          .then(() => {
            if (!remoteVaultEncRef.current) {
              setUnlockStage("downloading");
            }
          })
          .catch(() => {});

        const [key, encBytes] = await Promise.all([keyPromise, encPromise]);
        setUnlockStage("decrypting");

        const { manifest, meta: resolvedMeta } =
          await decryptVaultManifestWithFallback({
            key,
            encBytes,
            meta: validatedMeta,
            repoId: session.repoId ?? "",
            username: session.username,
            extraPreviousRepoName: previousRepoName,
          });
        remoteVaultEncRef.current = null;
        encPrefetchRef.current = null;
        setPassword("");
        setPreviousRepoName("");
        setShowRenamedRepoHelp(false);
        toast.success(m.setup.toastVaultUnlocked, {
          description: t(m.setup.toastVaultUnlockedDesc, {
            files: manifest.files.length,
            folders: manifest.folders.length,
          }),
        });
        onUnlocked({ key, meta: resolvedMeta, manifest });
      } else {
        // Initialize brand new E2EE vault
        const salt = generateSalt(16);
        const meta: VaultMeta = NewVaultMetaSchema.parse({
          version: 1,
          kdf: "PBKDF2-SHA256",
          iterations: DEFAULT_KDF_ITERATIONS,
          salt: toBase64(salt),
          createdAt: new Date().toISOString(),
          vaultId: globalThis.crypto.randomUUID(),
        });
        const key = await deriveMasterKey(password, salt, meta.iterations);
        const manifest = createEmptyManifest();
        const encrypted = await encryptManifestOffMainThread(key, manifest, {
          vaultId: meta.vaultId,
          repoId: session.repoId,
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
        formData.append(
          "commitTitle",
          "CloudFace: initialize zero-knowledge vault"
        );

        const res = await fetch("/api/hf/vault", {
          method: "PUT",
          body: formData,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error ?? m.setup.errInitVault);
        }

        recordVerifiedManifestSeq(
          getManifestSeqKey(meta, session.repoId),
          manifest.seq
        );

        setPassword("");
        setConfirmPassword("");
        toast.success(m.setup.toastVaultCreated, {
          description: m.setup.toastVaultCreatedDesc,
        });
        onUnlocked({ key, meta, manifest });
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "OperationError") {
        setErrorMsg(m.setup.errWrongPassword);
        if (vaultExists && remoteMeta && !remoteMeta.vaultId) {
          setShowRenamedRepoHelp(true);
        }
      } else {
        setErrorMsg(
          getFriendlyErrorMessage(err, m.setup.errUnlockVault, locale)
        );
      }
    } finally {
      setUnlocking(false);
      setUnlockStage("idle");
    }
  }

  return (
    <div className="relative min-h-dvh flex items-center justify-center p-4 sm:p-6 bg-[#090B10] overflow-hidden">
      {/* Subtle language toggle on lock/setup screen */}
      <div className="absolute top-4 right-4 z-20 flex items-center gap-1 rounded-xl border border-[#23293B] bg-[#10131C]/90 p-1 backdrop-blur-xs">
        {(["en", "es"] as const).map((lang) => {
          const active = locale === lang;
          return (
            <button
              key={lang}
              type="button"
              onClick={() => setLanguagePreference(lang)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium uppercase transition-colors cursor-pointer ${
                active
                  ? "bg-blue-600/20 text-blue-300 border border-blue-500/30"
                  : "text-[#94A3B8] hover:text-[#F1F5F9]"
              }`}
            >
              {lang}
            </button>
          );
        })}
      </div>

      {/* Subtle architectural radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-[-20%] left-1/2 -translate-x-1/2 w-[720px] h-[420px] rounded-full bg-blue-600/10 blur-[120px]"
      />

      <motion.div
        initial={{ opacity: 0, transform: "translateY(14px)" }}
        animate={{ opacity: 1, transform: "translateY(0px)" }}
        transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
        className="relative z-10 w-full max-w-md"
      >
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center mb-8">
          <motion.div
            initial={{ opacity: 0, transform: "scale(0.92)" }}
            animate={{ opacity: 1, transform: "scale(1)" }}
            transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
            className="relative flex items-center justify-center w-14 h-14 rounded-2xl bg-[#151926] border border-[#23293B] shadow-xl mb-4"
          >
            <Cloud className="w-7 h-7 text-blue-400" />
            <span className="absolute -bottom-1 -right-1 flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-500/15 border border-emerald-500/40">
              <Lock className="w-3.5 h-3.5 text-emerald-400" />
            </span>
          </motion.div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F1F5F9]">
            CloudFace
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1.5 max-w-sm">
            {m.setup.subtitle}
          </p>
        </div>

        {/* Main Card */}
        <div className="rounded-2xl border border-[#23293B] bg-[#10131C] p-6 sm:p-7 shadow-2xl">
          {!hasWebCrypto && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 space-y-2"
            >
              <p className="font-medium text-amber-100">
                {m.setup.secureContextTitle}
              </p>
              <p>
                {m.setup.secureContextBodyPrefix}{" "}
                <a
                  href="http://localhost:3000"
                  className="underline font-mono text-amber-100 hover:text-white"
                >
                  http://localhost:3000
                </a>{" "}
                {m.setup.secureContextBodySuffix}
              </p>
            </div>
          )}
          <AnimatePresence mode="wait">
          {!session.connected ? (
            <motion.form
              key="step-connect"
              initial={{ opacity: 0, transform: "translateY(8px)" }}
              animate={{ opacity: 1, transform: "translateY(0px)" }}
              exit={{ opacity: 0, transform: "translateY(-8px)" }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              onSubmit={handleConnectHf}
              className="space-y-5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  <span>{m.setup.step1Title}</span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="hf-repo"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  {m.setup.repoNameLabel}
                </label>
                <input
                  id="hf-repo"
                  type="text"
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  placeholder="cloudface-vault"
                  required
                  className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 text-sm font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none transition-colors"
                />
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setRepoVisibility("private")}
                    className={`cf-press flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium cursor-pointer ${
                      repoVisibility === "private"
                        ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                        : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{m.setup.privateQuota}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRepoVisibility("public")}
                    className={`cf-press flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium cursor-pointer ${
                      repoVisibility === "public"
                        ? "border-amber-500/50 bg-amber-500/10 text-amber-300"
                        : "border-[#23293B] bg-[#090B10] text-[#94A3B8] hover:text-[#F1F5F9]"
                    }`}
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>{m.setup.publicQuota}</span>
                  </button>
                </div>
                <p className="text-xs text-[#94A3B8]">
                  {t(m.setup.repoAutoCreateHint, {
                    visibility:
                      repoVisibility === "private"
                        ? m.setup.visibilityPrivate
                        : m.setup.visibilityPublic,
                  })}
                </p>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
                >
                  {errorMsg}
                </div>
              )}

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleOAuthConnect}
                  disabled={
                    session.oauthEnabled === false ||
                    oauthRedirecting ||
                    connecting
                  }
                  className="cf-press cf-btn w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-medium text-white cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>
                    {oauthRedirecting
                      ? m.setup.oauthRedirecting
                      : m.setup.oauthContinueBtn}
                  </span>
                  {!oauthRedirecting && (
                    <ArrowRight className="w-4 h-4 cf-icon-motion cf-icon-right" />
                  )}
                </button>
                {session.oauthEnabled === false && (
                  <p className="text-xs text-[#94A3B8] text-center">
                    {m.setup.oauthNotConfigured}
                  </p>
                )}
              </div>

              <div className="border-t border-[#23293B] pt-3">
                <button
                  type="button"
                  onClick={() => setShowManualToken((v) => !v)}
                  aria-expanded={isManualTokenOpen}
                  className="w-full flex items-center justify-between text-xs font-medium text-[#94A3B8] hover:text-[#F1F5F9] transition-colors cursor-pointer py-1"
                >
                  <span>{m.setup.manualTokenToggle}</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform duration-200 ${
                      isManualTokenOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {isManualTokenOpen && (
                  <div className="mt-3 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor="hf-token"
                          className="block text-xs font-medium text-[#CBD5E1]"
                        >
                          {m.setup.accessTokenLabel}
                        </label>
                        <a
                          href="https://huggingface.co/settings/tokens"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
                        >
                          {m.setup.createToken}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                      <div className="relative">
                        <input
                          id="hf-token"
                          type={showToken ? "text" : "password"}
                          value={token}
                          onChange={(e) => setToken(e.target.value)}
                          placeholder="hf_xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                          autoComplete="off"
                          required
                          className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 pr-10 text-sm font-mono text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowToken((v) => !v)}
                          aria-label={
                            showToken ? m.setup.hideToken : m.setup.showToken
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                        >
                          {showToken ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={connecting || oauthRedirecting}
                      className="cf-press cf-btn w-full flex items-center justify-center gap-2 rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-[#F1F5F9] cursor-pointer"
                    >
                      {connecting ? (
                        <span>{m.setup.verifyingAccount}</span>
                      ) : (
                        <>
                          <span>{m.setup.continueBtn}</span>
                          <ArrowRight className="w-4 h-4 cf-icon-motion cf-icon-right" />
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </motion.form>
          ) : (
            <motion.div
              key="step-unlock"
              initial={{ opacity: 0, transform: "translateY(8px)" }}
              animate={{ opacity: 1, transform: "translateY(0px)" }}
              exit={{ opacity: 0, transform: "translateY(-8px)" }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="space-y-5"
            >
              {/* Connected Repo Banner */}
              <div className="rounded-xl border border-[#23293B] bg-[#151926] px-3.5 py-2.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs text-[#94A3B8]">
                      {m.setup.connectedRepoLabel}
                    </p>
                    <p className="text-sm font-mono text-[#F1F5F9] truncate">
                      {session.repoId}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    title={m.setup.switchAccountOrRepo}
                    className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#10131C] hover:bg-[#1C2233] px-2.5 py-1.5 text-xs text-[#CBD5E1] cursor-pointer shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5 cf-icon-motion cf-icon-right" />
                    <span>{m.setup.signOut}</span>
                  </button>
                </div>
                {accountDatasets.length > 1 && (
                  <div className="pt-2 border-t border-[#23293B]/70 flex items-center gap-2">
                    <Database className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <CustomSelect
                      ariaLabel={m.setup.switchDriveAria}
                      value={session.repoId ?? ""}
                      disabled={switchingRepo || unlocking}
                      align="left"
                      className="w-full min-w-0"
                      buttonClassName="w-full justify-between font-mono bg-[#090B10] hover:bg-[#10131C]"
                      menuClassName="w-full max-h-60 overflow-y-auto"
                      options={accountDatasets.map((ds) => ({
                        value: ds.id,
                        label: `${ds.name} (${ds.private ? m.common.privateLabel : m.common.publicLabel})`,
                        icon: ds.private ? (
                          <Lock className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Globe className="w-3.5 h-3.5 text-amber-400" />
                        ),
                      }))}
                      onChange={(val) => void handleSwitchDatasetOnLock(val)}
                    />
                  </div>
                )}
              </div>

              {checkingVault ? (
                <div className="py-8 flex flex-col items-center gap-3 text-center">
                  <div className="w-6 h-6 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
                  <p className="text-sm text-[#94A3B8]">
                    {m.setup.checkingVault}
                  </p>
                </div>
              ) : (
                <form onSubmit={handleVaultSubmit} className="space-y-4">
                  <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>
                      {vaultExists
                        ? m.setup.unlockTitle
                        : m.setup.createPasswordTitle}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="master-password"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        {m.setup.masterPasswordLabel}
                      </label>
                      {vaultExists === false && (
                        <button
                          type="button"
                          onClick={() => {
                            const generated = generateSecurePassword(64);
                            setPassword(generated);
                            setConfirmPassword(generated);
                            setShowPassword(true);
                            setErrorMsg(null);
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
                        id="master-password"
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••••••••••"
                        autoComplete={
                          vaultExists ? "current-password" : "new-password"
                        }
                        autoFocus
                        required
                        className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 pr-10 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={
                          showPassword
                            ? m.setup.hidePassword
                            : m.setup.showPassword
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {vaultExists === false && (
                    <>
                      {/* Strength Meter */}
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-4 gap-1.5">
                          {[1, 2, 3, 4].map((level) => (
                            <div
                              key={level}
                              className="h-1.5 rounded-full transition-colors duration-200"
                              style={{
                                backgroundColor:
                                  strength.score >= level
                                    ? strength.color
                                    : "#1E293B",
                              }}
                            />
                          ))}
                        </div>
                        <p className="text-xs text-[#94A3B8] flex justify-between">
                          <span>{m.setup.passwordStrength}</span>
                          <span style={{ color: strength.color }}>
                            {strength.label}
                          </span>
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="confirm-password"
                          className="block text-xs font-medium text-[#CBD5E1]"
                        >
                          {m.setup.confirmMasterPassword}
                        </label>
                        <input
                          id="confirm-password"
                          type={showPassword ? "text" : "password"}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="••••••••••••••••"
                          autoComplete="new-password"
                          required
                          className="w-full rounded-xl border border-[#23293B] bg-[#090B10] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none transition-colors"
                        />
                      </div>

                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                        <p className="text-[11px] text-amber-200 leading-relaxed">
                          <strong className="font-semibold">Zero-Knowledge:</strong>{" "}
                          {m.setup.zeroKnowledgeWarning}
                        </p>
                        <label className="flex items-start gap-2 text-xs text-[#E2E8F0] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={ackNoRecovery}
                            onChange={(e) => setAckNoRecovery(e.target.checked)}
                            className="mt-0.5 rounded border-[#334155] bg-[#090B10] accent-amber-500 cursor-pointer"
                          />
                          <span>{m.setup.ackNoRecoveryLabel}</span>
                        </label>
                      </div>
                    </>
                  )}

                  {errorMsg && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
                    >
                      {errorMsg}
                    </div>
                  )}

                  {vaultExists && !remoteMeta?.vaultId && showRenamedRepoHelp && (
                    <div className="rounded-xl border border-[#23293B] bg-[#090B10]/80 p-3 space-y-2">
                      <p className="text-[11px] font-medium text-[#CBD5E1]">
                        {m.setup.renamedRepoToggle}
                      </p>
                      <div className="space-y-1">
                        <label
                          htmlFor="previous-repo-name"
                          className="block text-[11px] text-[#94A3B8]"
                        >
                          {m.setup.renamedRepoLabel}
                        </label>
                        <input
                          id="previous-repo-name"
                          type="text"
                          value={previousRepoName}
                          onChange={(e) => setPreviousRepoName(e.target.value)}
                          placeholder={m.setup.renamedRepoPlaceholder}
                          autoComplete="off"
                          className="w-full rounded-lg border border-[#23293B] bg-[#10131C] px-3 py-2 text-xs text-[#F1F5F9] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none transition-colors font-mono"
                        />
                      </div>
                      <p className="text-[10px] text-[#64748B]">
                        {m.setup.renamedRepoHint}
                      </p>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={unlocking}
                    className="cf-press cf-btn w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-white cursor-pointer"
                  >
                    {unlocking ? (
                      <span>
                        {unlockStage === "downloading"
                          ? downloadProgress !== null
                            ? t(m.setup.downloadingIndexPct, {
                                pct: downloadProgress,
                              })
                            : m.setup.downloadingIndex
                          : unlockStage === "decrypting"
                            ? m.setup.decryptingIndex
                            : m.setup.derivingKey}
                      </span>
                    ) : vaultExists ? (
                      <>
                        <Lock className="w-4 h-4 cf-icon-motion cf-icon-tilt" />
                        <span>{m.setup.unlockVaultBtn}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4 cf-icon-motion cf-icon-pop" />
                        <span>{m.setup.initVaultBtn}</span>
                      </>
                    )}
                  </button>
                </form>
              )}
            </motion.div>
          )}
          </AnimatePresence>
        </div>

        {/* Zero-Knowledge Guarantee Footer */}
        <p className="mt-5 text-center text-xs text-[#94A3B8] leading-relaxed">
          {m.setup.footerE2eeStart}{" "}
          <span className="text-[#94A3B8] font-mono">AES-256-GCM</span>{" "}
          {m.setup.footerE2eeAnd}{" "}
          <span className="text-[#94A3B8] font-mono">PBKDF2</span>{" "}
          {m.setup.footerE2eeEnd}
        </p>
      </motion.div>
    </div>
  );
}
