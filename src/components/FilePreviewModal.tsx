"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Lock,
  Maximize2,
  Minimize2,
  Printer,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import { encryptFileOffMainThread } from "@/lib/crypto/file-worker-client";
import { getPreviewKind } from "@/lib/vault/document-preview";
import {
  printHtmlDocument,
  printPdfBytes,
  printTextDocument,
} from "@/lib/vault/print";
import {
  formatBytes,
  getFileCategory,
  isTextEditable,
} from "@/lib/vault/formatters";
import {
  CachedDecryptedFile,
  DecryptedPreviewCache,
  MAX_PREVIEW_SIZE_BYTES,
} from "@/lib/vault/preview-cache";
import { downloadFileStreaming } from "@/lib/vault/streaming-download";
import { isMultipartFile, VaultFile } from "@/lib/vault/types";
import { AccessibleDialog } from "./AccessibleDialog";
import { FileIcon } from "./FileIcon";
import { useI18n } from "./SettingsContext";
import { toast } from "@/lib/toast";

const ArchiveViewer = dynamic(
  () => import("./ArchiveViewer").then((m) => m.ArchiveViewer),
  { ssr: false }
);
const AudioPlayer = dynamic(
  () => import("./AudioPlayer").then((m) => m.AudioPlayer),
  { ssr: false }
);
const DocumentViewer = dynamic(
  () => import("./DocumentViewer").then((m) => m.DocumentViewer),
  { ssr: false }
);
const FluidImageViewer = dynamic(
  () => import("./FluidImageViewer").then((m) => m.FluidImageViewer),
  { ssr: false }
);
const PdfViewer = dynamic(
  () => import("./PdfViewer").then((m) => m.PdfViewer),
  { ssr: false }
);
const PresentationViewer = dynamic(
  () => import("./PresentationViewer").then((m) => m.PresentationViewer),
  { ssr: false }
);
const SpreadsheetViewer = dynamic(
  () => import("./SpreadsheetViewer").then((m) => m.SpreadsheetViewer),
  { ssr: false }
);
const VideoPlayer = dynamic(
  () => import("./VideoPlayer").then((m) => m.VideoPlayer),
  { ssr: false }
);

interface FilePreviewModalProps {
  file: VaultFile;
  files: VaultFile[];
  masterKey: CryptoKey;
  previewCache: DecryptedPreviewCache;
  onSelectFile: (file: VaultFile) => void;
  onClose: () => void;
  onFileUpdated: (updatedFile: VaultFile, oldBlobId: string) => Promise<void>;
  onSavingChange?: (saving: boolean) => void;
}

interface FilePreviewSessionProps {
  file: VaultFile;
  files: VaultFile[];
  masterKey: CryptoKey;
  previewCache: DecryptedPreviewCache;
  isFullscreen: boolean;
  navDirection: 1 | -1;
  onToggleFullscreen: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  currentIndex: number;
  onClose: () => void;
  onFileUpdated: (updatedFile: VaultFile, oldBlobId: string) => Promise<void>;
  onSavingChange?: (saving: boolean) => void;
}

const LARGE_PREVIEW_THRESHOLD_BYTES = 30 * 1024 * 1024; // 30 MiB

function FilePreviewSession({
  file,
  files,
  masterKey,
  previewCache,
  isFullscreen,
  navDirection,
  onToggleFullscreen,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  currentIndex,
  onClose,
  onFileUpdated,
  onSavingChange,
}: FilePreviewSessionProps) {
  const { m } = useI18n();
  const category = getFileCategory(file.extension, file.mimeType);
  const previewKind = getPreviewKind(file.extension, file.mimeType);
  const editable = isTextEditable(file.extension, file.mimeType);
  const previewBlocked =
    isMultipartFile(file) || file.size > MAX_PREVIEW_SIZE_BYTES;

  const [initialEntry] = useState<CachedDecryptedFile | null>(() =>
    previewBlocked ? null : previewCache.get(file.blobId)
  );
  const [largeConfirmed, setLargeConfirmed] = useState<boolean>(
    () =>
      !previewBlocked &&
      (Boolean(initialEntry) || file.size <= LARGE_PREVIEW_THRESHOLD_BYTES)
  );
  const [loading, setLoading] = useState(
    () =>
      !previewBlocked &&
      !initialEntry &&
      file.size <= LARGE_PREVIEW_THRESHOLD_BYTES
  );
  const [streamingDownloadPct, setStreamingDownloadPct] = useState<number | null>(null);
  const [progress, setProgress] = useState(() => (initialEntry ? 100 : 0));
  const [error, setError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(
    () => initialEntry?.objectUrl ?? null
  );
  const [plainBytes, setPlainBytes] = useState<Uint8Array | null>(
    () => initialEntry?.plainBytes ?? null
  );
  const [textContent, setTextContent] = useState<string>(() =>
    initialEntry && editable
      ? new TextDecoder().decode(initialEntry.plainBytes)
      : ""
  );
  const [originalText, setOriginalText] = useState<string>(() =>
    initialEntry && editable
      ? new TextDecoder().decode(initialEntry.plainBytes)
      : ""
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    onSavingChange?.(saving);
    return () => {
      onSavingChange?.(false);
    };
  }, [saving, onSavingChange]);
  const [pdfThumbnailsOpen, setPdfThumbnailsOpen] = useState(false);
  const [docPrintContent, setDocPrintContent] = useState<{
    html?: string;
    text?: string;
    rawDocument?: boolean;
  } | null>(null);

  const handleDocContentReady = useCallback(
    (content: { html?: string; text?: string; rawDocument?: boolean }) => {
      setDocPrintContent(content);
    },
    []
  );

  // Load via shared in-memory cache only when not already cached and confirmed if large
  useEffect(() => {
    if (previewBlocked || initialEntry || !largeConfirmed) return;

    let active = true;
    const controller = new AbortController();
    previewCache
      .getOrLoad(file, masterKey, {
        signal: controller.signal,
        onProgress: (pct) => {
          if (active) setProgress(pct);
        },
      })
      .then((entry) => {
        if (!active) return;
        setPlainBytes(entry.plainBytes);
        setBlobUrl(entry.objectUrl);
        if (editable) {
          const decoded = new TextDecoder().decode(entry.plainBytes);
          setTextContent(decoded);
          setOriginalText(decoded);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : m.preview.errDecryptFile
          );
          setLoading(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [previewBlocked, initialEntry, largeConfirmed, file, masterKey, previewCache, editable]);

  async function handleOpenNewTab() {
    if (!plainBytes) return;
    const ext = file.extension.toLowerCase().replace(/^\./, "");
    let mime = file.mimeType || "application/octet-stream";
    if (ext === "svg") mime = "image/svg+xml";
    else if (ext === "pdf") mime = "application/pdf";
    else if (editable && mime === "application/octet-stream") {
      mime = "text/plain;charset=utf-8";
    }

    const copy = new Uint8Array(plainBytes.byteLength);
    copy.set(plainBytes);

    let swController =
      typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? navigator.serviceWorker.controller
        : null;

    if (!swController && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready.catch(() => null);
      swController = reg?.active ?? navigator.serviceWorker.controller;
    }

    if (swController) {
      const previewId = crypto.randomUUID();
      swController.postMessage({
        type: "REGISTER_PREVIEW",
        id: previewId,
        bytes: copy,
        mime,
        fileName: file.name,
      });
      const previewUrl = `/preview?id=${encodeURIComponent(previewId)}&name=${encodeURIComponent(file.name)}&mime=${encodeURIComponent(mime)}`;
      window.open(previewUrl, "_blank", "noopener,noreferrer");
      return;
    }

    const safeDirectBlobMimes = new Set([
      "application/pdf",
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/avif",
    ]);
    const baseMime = mime.split(";")[0].trim().toLowerCase();
    const safeMime =
      safeDirectBlobMimes.has(baseMime) ||
      baseMime.startsWith("video/") ||
      baseMime.startsWith("audio/")
        ? mime
        : "text/plain;charset=utf-8";

    const blob = new Blob([copy], { type: safeMime });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function handlePrint() {
    if (!plainBytes) return;
    if (category === "pdf") {
      printPdfBytes(plainBytes);
    } else if (editable) {
      printTextDocument(textContent, file.name);
    } else if (docPrintContent?.html) {
      printHtmlDocument(docPrintContent.html, file.name, {
        rawDocument: docPrintContent.rawDocument,
      });
    } else if (docPrintContent?.text !== undefined) {
      printTextDocument(docPrintContent.text, file.name);
    }
  }

  function handleDownload() {
    if (!plainBytes) return;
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
  }

  async function handleSaveText() {
    if (!editable || saving) return;
    setSaving(true);
    try {
      const encoded = new TextEncoder().encode(textContent);
      const newBlobId = crypto.randomUUID();
      const encrypted = await encryptFileOffMainThread(
        masterKey,
        encoded,
        newBlobId
      );

      const encryptedBlob = new Blob([encrypted as Uint8Array<ArrayBuffer>], {
        type: "application/octet-stream",
      });

      const uploadRes = await fetch("/api/hf/blob", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Blob-Id": newBlobId,
        },
        body: encryptedBlob,
      });
      if (!uploadRes.ok) {
        const data = await uploadRes.json().catch(() => ({}));
        throw new Error(data.error ?? m.preview.errUploadUpdated);
      }

      const updatedFile: VaultFile = {
        ...file,
        blobId: newBlobId,
        cipherFormat: "CF02",
        size: encoded.byteLength,
        encryptedSize: encrypted.byteLength,
        updatedAt: new Date().toISOString(),
      };

      previewCache.invalidate(file.blobId);
      await onFileUpdated(updatedFile, file.blobId);
      setOriginalText(textContent);
      setPlainBytes(encoded);
      toast.success(m.preview.toastSavedTitle, {
        description: file.name,
      });
    } catch (err: unknown) {
      toast.error(m.preview.toastSaveErrorTitle, {
        description:
          err instanceof Error ? err.message : m.preview.errSaveChange,
      });
    } finally {
      setSaving(false);
    }
  }

  const isDirty = editable && textContent !== originalText;
  const shiftLeftArrowForPdfSidebar =
    category === "pdf" && pdfThumbnailsOpen && !loading && !error;

  return (
    <>
      {/* Full-Width CloudFace Header Bar */}
      <header
        onClick={(e) => e.stopPropagation()}
        className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-[#23293B]/80 bg-[#10131C]/88 backdrop-blur-xl shrink-0 z-30"
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label={m.preview.closePreviewAria}
            title={m.preview.closeEscTitle}
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4 cf-icon-motion cf-icon-pop" />
          </button>

          <div className="h-5 w-px bg-[#23293B] shrink-0" />

          <FileIcon
            extension={file.extension}
            mimeType={file.mimeType}
            className="w-5 h-5 shrink-0"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-medium text-[#F1F5F9] truncate">
                {file.name}
              </h2>
              {isDirty && (
                <span className="inline-flex items-center rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 shrink-0">
                  Sin guardar
                </span>
              )}
            </div>
            <p className="text-xs text-[#94A3B8] flex items-center gap-2">
              <span>{formatBytes(file.size)}</span>
              {files.length > 1 && currentIndex >= 0 && (
                <>
                  <span>·</span>
                  <span className="font-mono text-[11px] text-[#CBD5E1]">
                    {currentIndex + 1} / {files.length}
                  </span>
                </>
              )}
              <span className="hidden sm:inline">·</span>
              <span className="hidden sm:inline-flex items-center gap-1 text-emerald-400">
                <ShieldCheck className="w-3 h-3" />
                Descifrado en memoria
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {editable && !loading && !error && (
            <button
              type="button"
              onClick={handleSaveText}
              disabled={!isDirty || saving}
              className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 cf-icon-motion cf-icon-pop" />
              <span>{saving ? m.preview.encryptingBtn : m.preview.saveBtn}</span>
            </button>
          )}
          {plainBytes && (
            <>
              {(category === "pdf" ||
                editable ||
                Boolean(docPrintContent)) && (
                <button
                  type="button"
                  onClick={handlePrint}
                  title={m.preview.printDocTitle}
                  aria-label={m.preview.printLabel}
                  className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[#F1F5F9] cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">{m.preview.printLabel}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDownload}
                title={m.preview.downloadDecryptedTitle}
                aria-label={m.preview.downloadLabel}
                className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[#F1F5F9] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 cf-icon-motion cf-icon-down" />
                <span className="hidden md:inline">{m.preview.downloadLabel}</span>
              </button>
              <button
                type="button"
                onClick={handleOpenNewTab}
                title="Abrir en una pestaña nueva"
                aria-label="Abrir en pestaña nueva"
                className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] p-1.5 text-[#CBD5E1] hover:text-[#F1F5F9] cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 cf-icon-motion cf-icon-right" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={
              isFullscreen ? m.preview.exitFullscreen : m.preview.fullscreen
            }
            aria-label={
              isFullscreen ? m.preview.exitFullscreen : m.preview.fullscreen
            }
            className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] p-1.5 text-[#CBD5E1] hover:text-[#F1F5F9] cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4 cf-icon-motion cf-icon-pop" />
            ) : (
              <Maximize2 className="w-4 h-4 cf-icon-motion cf-icon-pop" />
            )}
          </button>
        </div>
      </header>

      {/* Full-Viewport Preview Stage (clicking blurred background closes) */}
      <div
        onClick={onClose}
        className="relative flex-1 min-h-0 overflow-hidden flex items-center justify-center"
      >
        {hasPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrev();
            }}
            aria-label={m.preview.prevFile}
            title={m.preview.prevFileTitle}
            className={`cf-press cf-btn absolute top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full border border-[#23293B] bg-[#10131C]/85 hover:bg-[#1C2233] hover:border-[#334155] backdrop-blur-xl flex items-center justify-center text-[#CBD5E1] hover:text-white shadow-2xl cursor-pointer transition-[left] duration-200 ${
              shiftLeftArrowForPdfSidebar
                ? "left-3 md:left-[12.25rem]"
                : "left-3 sm:left-5"
            }`}
          >
            <ChevronLeft className="w-5 h-5 cf-icon-motion cf-icon-left" />
          </button>
        )}

        {hasNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNext();
            }}
            aria-label={m.preview.nextFile}
            title={m.preview.nextFileTitle}
            className="cf-press cf-btn absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full border border-[#23293B] bg-[#10131C]/85 hover:bg-[#1C2233] hover:border-[#334155] backdrop-blur-xl flex items-center justify-center text-[#CBD5E1] hover:text-white shadow-2xl cursor-pointer"
          >
            <ChevronRight className="w-5 h-5 cf-icon-motion cf-icon-right" />
          </button>
        )}

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={file.id}
            initial={{
              opacity: 0,
              transform: `translateX(${navDirection * 18}px)`,
            }}
            animate={{ opacity: 1, transform: "translateX(0px)" }}
            exit={{
              opacity: 0,
              transform: `translateX(${navDirection * -18}px)`,
            }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="w-full h-full flex items-center justify-center overflow-hidden"
          >
            {previewBlocked ? (
              <div
                onClick={(e) => e.stopPropagation()}
                className="max-w-md w-full rounded-2xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl px-7 py-6 text-center space-y-4 shadow-2xl"
              >
                <FileIcon
                  extension={file.extension}
                  mimeType={file.mimeType}
                  className="w-12 h-12 mx-auto"
                />
                <div className="space-y-1.5">
                  <p className="text-sm font-semibold text-[#F1F5F9]">
                    Vista previa deshabilitada ({formatBytes(file.size)})
                  </p>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    Este archivo supera el límite seguro de memoria del navegador o es multiparte. Descárgalo en streaming directo a disco para descifrarlo sin consumir RAM.
                  </p>
                </div>
                {streamingDownloadPct !== null && (
                  <div className="space-y-1.5">
                    <p className="text-xs text-blue-300 tabular-nums">
                      Descargando y descifrando en streaming... {streamingDownloadPct}%
                    </p>
                    <div className="w-full h-1.5 rounded-full bg-[#090B10] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-500 transition-all duration-200"
                        style={{ width: `${streamingDownloadPct}%` }}
                      />
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={streamingDownloadPct !== null}
                    onClick={async () => {
                      setStreamingDownloadPct(0);
                      try {
                        await downloadFileStreaming(file, masterKey, {
                          onProgress: (info) =>
                            setStreamingDownloadPct(info.percent),
                        });
                        toast.success("Descarga completada", {
                          description: file.name,
                        });
                      } catch (err: unknown) {
                        if (
                          err instanceof DOMException &&
                          err.name === "AbortError"
                        ) {
                          return;
                        }
                        toast.error(m.preview.errDownloadTitle, {
                          description:
                            err instanceof Error
                              ? err.message
                              : m.preview.errStreamDownload,
                        });
                      } finally {
                        setStreamingDownloadPct(null);
                      }
                    }}
                    className="cf-press cf-btn inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>{m.preview.streamDownloadBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="cf-press cf-btn rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-4 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            ) : !largeConfirmed ? (
              <div
                onClick={(e) => e.stopPropagation()}
                className="max-w-md w-full rounded-2xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl px-7 py-6 text-center space-y-4 shadow-2xl"
              >
                <ShieldCheck className="w-8 h-8 text-amber-400 mx-auto" />
                <div className="space-y-1.5">
                  <p className="text-sm font-semibold text-[#F1F5F9]">
                    Archivo grande ({formatBytes(file.size)})
                  </p>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    Para previsualizarlo, el navegador descargará y descifrará el archivo completo en memoria RAM.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setLoading(true);
                      setLargeConfirmed(true);
                    }}
                    className="cf-press cf-btn rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    Descifrar y previsualizar
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="cf-press cf-btn rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-4 py-2 text-xs font-medium text-[#CBD5E1] cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : loading ? (
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex flex-col items-center gap-3 text-center rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
              >
                <div className="w-7 h-7 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
                <p className="text-sm text-[#CBD5E1] tabular-nums">
                  Descargando y descifrando AES-256-GCM... {progress}%
                </p>
                <div className="w-64 h-1.5 rounded-full bg-[#090B10] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-500 cf-shimmer-bar transition-all duration-200"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            ) : error ? (
              <div
                onClick={(e) => e.stopPropagation()}
                className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
              >
                <Lock className="w-8 h-8 text-red-400 mx-auto" />
                <p className="text-sm font-medium text-red-300">{error}</p>
              </div>
            ) : editable ? (
              <div className="w-full max-w-6xl h-full py-4 sm:py-6 px-14 sm:px-20 flex items-center justify-center">
                <textarea
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  spellCheck={false}
                  className="w-full h-full rounded-2xl border border-[#23293B] bg-[#0D1017]/95 backdrop-blur-xl p-5 font-mono text-xs sm:text-sm text-[#E2E8F0] leading-relaxed shadow-2xl focus:border-blue-500 focus:outline-none resize-none"
                />
              </div>
            ) : category === "image" && blobUrl ? (
              <FluidImageViewer
                key={blobUrl}
                src={blobUrl}
                alt={file.name}
                onBackdropClick={onClose}
              />
            ) : category === "video" && blobUrl ? (
              <VideoPlayer
                key={blobUrl}
                src={blobUrl}
                title={file.name}
              />
            ) : category === "audio" && blobUrl ? (
              <AudioPlayer
                key={blobUrl}
                src={blobUrl}
                fileName={file.name}
                extension={file.extension}
                mimeType={file.mimeType}
                fileSize={file.size}
              />
            ) : category === "pdf" && plainBytes ? (
              <PdfViewer
                key={file.blobId}
                data={plainBytes}
                fileName={file.name}
                onBackdropClick={onClose}
                onThumbnailsOpenChange={setPdfThumbnailsOpen}
              />
            ) : (previewKind === "docx" ||
                previewKind === "odt" ||
                previewKind === "rtf") &&
              plainBytes ? (
              <DocumentViewer
                key={file.blobId}
                kind={previewKind}
                data={plainBytes}
                fileName={file.name}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "spreadsheet" && plainBytes ? (
              <SpreadsheetViewer
                key={file.blobId}
                data={plainBytes}
                fileName={file.name}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "presentation" && plainBytes ? (
              <PresentationViewer
                key={file.blobId}
                data={plainBytes}
                fileName={file.name}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "archive" && plainBytes ? (
              <ArchiveViewer
                key={file.blobId}
                data={plainBytes}
                fileName={file.name}
              />
            ) : (
              <div
                onClick={(e) => e.stopPropagation()}
                className="max-w-sm mx-14 text-center space-y-4 p-6 rounded-2xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl shadow-2xl"
              >
                <FileIcon
                  extension={file.extension}
                  mimeType={file.mimeType}
                  className="w-12 h-12 mx-auto"
                />
                <div>
                  <p className="text-sm font-medium text-[#F1F5F9]">
                    Vista previa no disponible para este formato
                  </p>
                  <p className="text-xs text-[#94A3B8] mt-1">
                    Tamaño original: {formatBytes(file.size)} · Cifrado:{" "}
                    {formatBytes(file.encryptedSize)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="cf-press cf-btn inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-sm font-medium text-white cursor-pointer"
                >
                  <Download className="w-4 h-4 cf-icon-motion cf-icon-down" />
                  <span>{m.preview.downloadDecryptedBtn}</span>
                </button>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </>
  );
}

export function FilePreviewModal({
  file,
  files,
  masterKey,
  previewCache,
  onSelectFile,
  onClose,
  onFileUpdated,
  onSavingChange,
}: FilePreviewModalProps) {
  const modalContainerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [navDirection, setNavDirection] = useState<1 | -1>(1);

  const currentIndex = useMemo(
    () => files.findIndex((f) => f.id === file.id),
    [files, file.id]
  );
  const prevFile = currentIndex > 0 ? files[currentIndex - 1] : null;
  const nextFile =
    currentIndex >= 0 && currentIndex < files.length - 1
      ? files[currentIndex + 1]
      : null;

  const goToPrev = useCallback(() => {
    if (!prevFile) return;
    setNavDirection(-1);
    onSelectFile(prevFile);
  }, [prevFile, onSelectFile]);

  const goToNext = useCallback(() => {
    if (!nextFile) return;
    setNavDirection(1);
    onSelectFile(nextFile);
  }, [nextFile, onSelectFile]);

  useEffect(() => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/preview-sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
          setIsFullscreen(false);
          return;
        }
        if (isFullscreen) {
          setIsFullscreen(false);
          return;
        }
        onClose();
        return;
      }

      const activeTag = document.activeElement?.tagName;
      if (activeTag === "TEXTAREA" || activeTag === "INPUT") return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goToPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goToNext();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, isFullscreen, goToPrev, goToNext]);

  async function toggleFullscreen() {
    const next = !isFullscreen;
    setIsFullscreen(next);
    const el = modalContainerRef.current;
    if (!el) return;

    try {
      if (next && !document.fullscreenElement && el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fallback CSS fullscreen already toggled
    }
  }

  return (
    <AccessibleDialog
      onClose={onClose}
      ariaLabel={`Vista previa de ${file.name}`}
      className="fixed inset-0 z-50"
    >
      <motion.div
        ref={modalContainerRef}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        onClick={onClose}
        className="w-full h-full flex flex-col bg-[#090B10]/72 backdrop-blur-md overflow-hidden"
      >
        <FilePreviewSession
          key={file.id}
          file={file}
          files={files}
          masterKey={masterKey}
          previewCache={previewCache}
          isFullscreen={isFullscreen}
          navDirection={navDirection}
          onToggleFullscreen={toggleFullscreen}
          onPrev={goToPrev}
          onNext={goToNext}
          hasPrev={Boolean(prevFile)}
          hasNext={Boolean(nextFile)}
          currentIndex={currentIndex}
          onClose={onClose}
          onFileUpdated={onFileUpdated}
          onSavingChange={onSavingChange}
        />
      </motion.div>
    </AccessibleDialog>
  );
}
