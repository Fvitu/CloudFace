"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Download,
  FileWarning,
  Loader2,
  Printer,
  ShieldCheck,
} from "lucide-react";
import { getPreviewKind } from "@/lib/vault/document-preview";
import {
  formatBytes,
  getFileCategory,
  isTextEditable,
} from "@/lib/vault/formatters";
import {
  printHtmlDocument,
  printPdfBytes,
  printTextDocument,
} from "@/lib/vault/print";
import { FileIcon } from "./FileIcon";
import { SettingsProvider, useI18n } from "./SettingsContext";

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

function getExtensionFromName(fileName: string): string {
  const dotIdx = fileName.lastIndexOf(".");
  return dotIdx > 0 ? fileName.slice(dotIdx) : "";
}

function PreviewTabInner() {
  const { m } = useI18n();
  const [fileName, setFileName] = useState<string>(m.preview.defaultFileName);
  const [mimeType, setMimeType] = useState<string>("application/octet-stream");
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [docPrintContent, setDocPrintContent] = useState<{
    html?: string;
    text?: string;
    rawDocument?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;

    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const name = params.get("name") || "Archivo";
    const mimeParam = params.get("mime") || "";

    const loadPreview = async () => {
      if (!id) {
        if (!cancelled) {
          setError("Falta el identificador de vista previa.");
          setLoading(false);
        }
        return;
      }

      document.title = `${name} — CloudFace`;
      setFileName(name);

      try {
        if ("serviceWorker" in navigator) {
          await navigator.serviceWorker.ready;
        }
        const res = await fetch(
          `/__cloudface_preview/${encodeURIComponent(id)}/${encodeURIComponent(name)}`,
          { cache: "no-store" }
        );
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? m.preview.errLoadPreview
              : m.preview.errLoadDecrypted
          );
        }

        const resolvedMime =
          mimeParam ||
          res.headers.get("Content-Type") ||
          "application/octet-stream";
        const buffer = await res.arrayBuffer();
        const data = new Uint8Array(buffer);
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        createdUrl = URL.createObjectURL(
          new Blob([copy], { type: resolvedMime })
        );

        if (!cancelled) {
          setMimeType(resolvedMime);
          setBytes(data);
          setBlobUrl(createdUrl);
          setLoading(false);
        } else {
          URL.revokeObjectURL(createdUrl);
          createdUrl = null;
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : m.preview.errLoadPreview
          );
          setLoading(false);
        }
      }
    };

    void loadPreview();
    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, []);

  const extension = useMemo(() => getExtensionFromName(fileName), [fileName]);
  const category = useMemo(
    () => getFileCategory(extension, mimeType),
    [extension, mimeType]
  );
  const previewKind = useMemo(
    () => getPreviewKind(extension, mimeType),
    [extension, mimeType]
  );
  const editable = useMemo(
    () => isTextEditable(extension, mimeType),
    [extension, mimeType]
  );
  const textContent = useMemo(
    () => (bytes && editable ? new TextDecoder().decode(bytes) : ""),
    [bytes, editable]
  );

  const handleDocContentReady = useCallback(
    (content: { html?: string; text?: string; rawDocument?: boolean }) => {
      setDocPrintContent(content);
    },
    []
  );

  const canPrint =
    Boolean(bytes) &&
    (category === "pdf" || editable || Boolean(docPrintContent));

  const handleDownload = useCallback(() => {
    if (!bytes) return;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], {
      type: mimeType || "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [bytes, fileName, mimeType]);

  const handlePrint = useCallback(() => {
    if (!bytes) return;
    if (category === "pdf") {
      printPdfBytes(bytes);
    } else if (editable) {
      printTextDocument(textContent, fileName);
    } else if (docPrintContent?.html) {
      printHtmlDocument(docPrintContent.html, fileName, {
        rawDocument: docPrintContent.rawDocument,
      });
    } else if (docPrintContent?.text !== undefined) {
      printTextDocument(docPrintContent.text, fileName);
    }
  }, [bytes, category, docPrintContent, editable, fileName, textContent]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleDownload();
      } else if (
        canPrint &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "p"
      ) {
        e.preventDefault();
        handlePrint();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canPrint, handleDownload, handlePrint]);

  return (
    <div className="h-dvh flex flex-col bg-[#090B10] text-[#F1F5F9] overflow-hidden">
      <header className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[#23293B] bg-[#10131C]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#151926] border border-[#23293B] flex items-center justify-center shrink-0">
            <FileIcon
              extension={extension}
              mimeType={mimeType}
              className="w-4 h-4"
            />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-medium text-[#F1F5F9] truncate">
              {fileName}
            </h1>
            <p className="text-[11px] text-[#94A3B8] flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>{m.preview.decryptedLocallyBanner}</span>
            </p>
          </div>
        </div>

        {bytes && (
          <div className="flex items-center gap-2 shrink-0">
            {canPrint && (
              <button
                type="button"
                onClick={handlePrint}
                title={`${m.preview.printLabel} ${fileName}`}
                aria-label={m.preview.printLabel}
                className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{m.preview.printLabel}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleDownload}
              title={`${m.preview.downloadLabel} ${fileName}`}
              aria-label={m.preview.downloadLabel}
              className="cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{m.preview.downloadLabel}</span>
            </button>
          </div>
        )}
      </header>

      <main className="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
        {loading && (
          <div className="flex flex-col items-center gap-3 text-[#94A3B8]">
            <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
            <p className="text-sm">{m.preview.loadingFile}</p>
          </div>
        )}

        {!loading && error && (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            <div className="w-12 h-12 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center">
              <FileWarning className="w-6 h-6 text-red-400" />
            </div>
            <p className="text-sm text-[#F1F5F9] max-w-md">{error}</p>
          </div>
        )}

        {!loading && !error && bytes && (
          <>
            {editable ? (
              <div className="w-full max-w-6xl h-full p-4 sm:p-6 flex items-center justify-center">
                <textarea
                  value={textContent}
                  readOnly
                  spellCheck={false}
                  className="w-full h-full rounded-2xl border border-[#23293B] bg-[#0D1017] p-5 font-mono text-xs sm:text-sm text-[#E2E8F0] leading-relaxed shadow-2xl focus:outline-none resize-none"
                />
              </div>
            ) : category === "image" && blobUrl ? (
              <FluidImageViewer key={blobUrl} src={blobUrl} alt={fileName} />
            ) : category === "video" && blobUrl ? (
              <VideoPlayer
                key={blobUrl}
                src={blobUrl}
                title={fileName}
              />
            ) : category === "audio" && blobUrl ? (
              <AudioPlayer
                key={blobUrl}
                src={blobUrl}
                fileName={fileName}
                extension={extension}
                mimeType={mimeType}
                fileSize={bytes.byteLength}
              />
            ) : category === "pdf" ? (
              <PdfViewer data={bytes} fileName={fileName} />
            ) : previewKind === "docx" ||
              previewKind === "odt" ||
              previewKind === "rtf" ? (
              <DocumentViewer
                kind={previewKind}
                data={bytes}
                fileName={fileName}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "spreadsheet" ? (
              <SpreadsheetViewer
                data={bytes}
                fileName={fileName}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "presentation" ? (
              <PresentationViewer
                data={bytes}
                fileName={fileName}
                onContentReady={handleDocContentReady}
              />
            ) : previewKind === "archive" ? (
              <ArchiveViewer data={bytes} fileName={fileName} />
            ) : (
              <div className="max-w-sm mx-6 text-center space-y-4 p-6 rounded-2xl border border-[#23293B] bg-[#10131C] shadow-2xl">
                <FileIcon
                  extension={extension}
                  mimeType={mimeType}
                  className="w-12 h-12 mx-auto"
                />
                <div>
                  <p className="text-sm font-medium text-[#F1F5F9]">
                    {m.preview.previewUnavailableTitle}
                  </p>
                  <p className="text-xs text-[#94A3B8] mt-1">
                    {m.preview.previewSizeOnly.replace("{size}", formatBytes(bytes.byteLength))}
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
          </>
        )}
      </main>
    </div>
  );
}

export function PreviewTabClient() {
  return (
    <SettingsProvider>
      <PreviewTabInner />
    </SettingsProvider>
  );
}
