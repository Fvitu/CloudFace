"use client";

import React, { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { RenderTask } from "pdfjs-dist";
import { motion } from "motion/react";
import {
  Check,
  Download,
  Film,
  Music,
  Pencil,
} from "lucide-react";
import {
  formatBytes,
  formatRelativeDate,
  getFileCategory,
} from "@/lib/vault/formatters";
import { getPreviewKind } from "@/lib/vault/document-preview";
import {
  CachedDecryptedFile,
  DecryptedPreviewCache,
} from "@/lib/vault/preview-cache";
import { isMultipartFile, VaultFile } from "@/lib/vault/types";
import { FileIcon } from "./FileIcon";
import type { OfficeThumbKind } from "./OfficeFirstPageThumbnail";
import { useI18n } from "./SettingsContext";
import { StarButton } from "./StarButton";

const OfficeFirstPageThumbnail = dynamic(
  () =>
    import("./OfficeFirstPageThumbnail").then(
      (m) => m.OfficeFirstPageThumbnail
    ),
  { ssr: false }
);

interface PdfFirstPageThumbnailProps {
  data: Uint8Array;
  fileName: string;
}

function PdfFirstPageThumbnail({ data, fileName }: PdfFirstPageThumbnailProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let loadingTask: { destroy: () => Promise<void> } | null = null;

    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

        const bytesCopy = new Uint8Array(data.byteLength);
        bytesCopy.set(data);

        const task = pdfjs.getDocument({ data: bytesCopy });
        loadingTask = task;
        const doc = await task.promise;
        if (cancelled) {
          await task.destroy().catch(() => {});
          return;
        }

        const page = await doc.getPage(1);
        if (cancelled) {
          await task.destroy().catch(() => {});
          return;
        }

        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const boxW = Math.max(150, container.clientWidth || 200);
        const boxH = Math.max(95, container.clientHeight || 125);
        const fitScale = Math.min(
          (boxW * 0.86) / baseViewport.width,
          (boxH * 0.9) / baseViewport.height
        );
        const viewport = page.getViewport({ scale: fitScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 1.75);

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.round(viewport.width)}px`;
        canvas.style.height = `${Math.round(viewport.height)}px`;

        renderTask = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });

        await renderTask.promise;
        if (!cancelled) setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      loadingTask?.destroy().catch(() => {});
    };
  }, [data]);

  return (
    <div
      ref={containerRef}
      aria-label={`Miniatura ${fileName}`}
      className="relative w-full h-full bg-[#0E121C] flex items-center justify-center p-2 overflow-hidden"
    >
      {status === "error" ? (
        <FileIcon extension="pdf" mimeType="application/pdf" className="w-9 h-9" />
      ) : (
        <div className="transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04] flex items-center justify-center">
          <canvas
            ref={canvasRef}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            className={`rounded-sm bg-white shadow-lg transition-opacity duration-200 select-none ${
              status === "ready" ? "opacity-100" : "opacity-0"
            }`}
          />
        </div>
      )}
      {status === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="w-5 h-5 rounded-full border-2 border-blue-500/60 border-t-transparent animate-spin" />
        </div>
      )}
      <span className="absolute bottom-2 left-2 rounded-md bg-red-500/85 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white shadow">
        PDF
      </span>
    </div>
  );
}

interface FilePreviewThumbnailCardProps {
  file: VaultFile;
  masterKey: CryptoKey;
  previewCache: DecryptedPreviewCache;
  isSelected: boolean;
  isCut?: boolean;
  isNew?: boolean;
  index: number;
  onSelectClick: (e: React.MouseEvent, file: VaultFile) => void;
  onPreview: (file: VaultFile) => void;
  onContextMenu?: (e: React.MouseEvent, file: VaultFile) => void;
  onToggleSelect: (key: string) => void;
  onToggleStar: (id: string) => void;
  onDownload: (file: VaultFile) => void;
  onRename: (file: VaultFile) => void;
  onDragPointerDown?: (e: React.PointerEvent) => void;
  isDragging?: boolean;
}

export function FilePreviewThumbnailCard({
  file,
  masterKey,
  previewCache,
  isSelected,
  isCut = false,
  isNew = false,
  index,
  onSelectClick,
  onPreview,
  onContextMenu,
  onToggleSelect,
  onToggleStar,
  onDownload,
  onRename,
  onDragPointerDown,
  isDragging = false,
}: FilePreviewThumbnailCardProps) {
  const { m } = useI18n();
  const selKey = `file:${file.id}`;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const category = getFileCategory(file.extension, file.mimeType);
  const previewKind = getPreviewKind(file.extension, file.mimeType);
  const isOfficeThumb =
    previewKind === "docx" ||
    previewKind === "odt" ||
    previewKind === "rtf" ||
    previewKind === "spreadsheet" ||
    previewKind === "presentation";

  const [cached, setCached] = useState<CachedDecryptedFile | null>(() =>
    previewCache.get(file.blobId)
  );
  const [inView, setInView] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const MAX_THUMBNAIL_PRELOAD_BYTES = 16 * 1024 * 1024;
  const shouldPreload =
    !isMultipartFile(file) &&
    file.size <= MAX_THUMBNAIL_PRELOAD_BYTES &&
    (category === "image" ||
      category === "pdf" ||
      category === "code" ||
      isOfficeThumb);

  // Observe visibility so offscreen files do not eagerly download
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !shouldPreload) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "220px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldPreload]);

  // Load & decrypt into shared in-memory cache when visible
  useEffect(() => {
    if (!inView || !shouldPreload || cached) return;

    let active = true;
    const controller = new AbortController();

    Promise.resolve().then(() => {
      if (active) {
        setLoading(true);
        setFailed(false);
      }
    });

    previewCache
      .getOrLoad(file, masterKey, { signal: controller.signal })
      .then((entry) => {
        if (active) {
          setCached(entry);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [inView, shouldPreload, cached, file, masterKey, previewCache]);

  const staggerDelay = Math.min(index, 10) * 0.024;

  return (
    <motion.div
      ref={cardRef}
      layout="position"
      data-sel-key={selKey}
      onPointerDown={onDragPointerDown}
      onClick={(e) => onSelectClick(e, file)}
      onDoubleClick={() => onPreview(file)}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, file) : undefined}
      initial={{ opacity: 0, transform: "translateY(10px) scale(0.97)" }}
      animate={{ opacity: 1, transform: "translateY(0px) scale(1)" }}
      transition={{
        layout: { duration: 0.28, ease: [0.23, 1, 0.32, 1] },
        duration: 0.24,
        delay: staggerDelay,
        ease: [0.23, 1, 0.32, 1],
      }}
      className={`group cf-file-card cf-card-lift relative flex flex-col rounded-xl border overflow-hidden cursor-pointer select-none ${
        isDragging ? "opacity-45 scale-[0.98]" : isCut ? "opacity-55" : ""
      } ${
        isSelected
          ? "border-blue-500 bg-blue-950/25 ring-1 ring-blue-500/40"
          : isNew
            ? "border-blue-400/70 bg-[#151926] ring-2 ring-blue-500/30"
            : "border-[#23293B] bg-[#151926] hover:bg-[#1A2030]"
      }`}
    >
      {/* Preview Surface */}
      <div className="relative aspect-[16/10] w-full bg-[#0B0E16] border-b border-[#23293B]/80 overflow-hidden">
        <div
          aria-label={`Previsualizar ${file.name}`}
          className="w-full h-full flex items-center justify-center text-left"
        >
          {loading && shouldPreload ? (
            <div className="w-full h-full bg-[#0E121C] flex flex-col items-center justify-center gap-2 relative overflow-hidden">
              <div className="absolute inset-0 cf-shimmer-bar opacity-40" />
              <FileIcon
                extension={file.extension}
                mimeType={file.mimeType}
                className="w-7 h-7 opacity-60"
              />
              <span className="text-[10px] font-mono text-[#94A3B8]">
                {m.preview.decrypting}
              </span>
            </div>
          ) : cached && category === "image" && cached.objectUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={cached.objectUrl}
              alt={file.name}
              loading="lazy"
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              className="w-full h-full object-cover select-none transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]"
            />
          ) : cached && category === "video" && cached.objectUrl ? (
            <div className="relative w-full h-full bg-black">
              <video
                src={`${cached.objectUrl}#t=0.5`}
                muted
                playsInline
                preload="metadata"
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                className="w-full h-full object-cover select-none transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]"
              />
              <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/70 backdrop-blur-xs px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                <Film className="w-3 h-3" />
                Video
              </span>
            </div>
          ) : cached && category === "pdf" && cached.plainBytes ? (
            <PdfFirstPageThumbnail
              data={cached.plainBytes}
              fileName={file.name}
            />
          ) : cached && isOfficeThumb && cached.plainBytes ? (
            <OfficeFirstPageThumbnail
              kind={previewKind as OfficeThumbKind}
              data={cached.plainBytes}
              fileName={file.name}
              extension={file.extension}
              mimeType={file.mimeType}
            />
          ) : cached && category === "code" && cached.textSnippet !== undefined ? (
            <div className="w-full h-full p-3 bg-[#0B0E15] overflow-hidden flex flex-col justify-between">
              <pre className="font-mono text-[10px] leading-[1.45] text-[#94A3B8] whitespace-pre-wrap break-all overflow-hidden line-clamp-6 transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]">
                {cached.textSnippet || m.preview.emptyFileSnippet}
              </pre>
            </div>
          ) : category === "audio" ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-pink-500/10 via-[#0D1017] to-violet-500/10 transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]">
              <Music className="w-8 h-8 text-pink-400" />
              <div className="flex items-end gap-1 h-4">
                {[40, 85, 60, 100, 50, 75, 45].map((h, i) => (
                  <span
                    key={i}
                    className="w-1 rounded-full bg-pink-400/60"
                    style={{ height: `${h}%` }}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#0D1017] transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]">
              <FileIcon
                extension={file.extension}
                mimeType={file.mimeType}
                className="w-9 h-9 cf-icon-motion cf-file-icon"
              />
              <span className="text-[10px] font-mono uppercase text-[#94A3B8]">
                {failed
                  ? m.preview.noThumbnail
                  : file.extension.replace(/^\./, "") || "Archivo"}
              </span>
            </div>
          )}
        </div>

        {/* Selection Checkbox */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(selKey);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label={m.preview.selectFileAria}
          className={`cf-press absolute top-2.5 right-2.5 z-10 w-5 h-5 rounded-md border flex items-center justify-center backdrop-blur-sm cursor-pointer ${
            isSelected
              ? "bg-blue-600 border-blue-400 text-white opacity-100"
              : "bg-[#090B10]/70 border-[#334155] text-transparent opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
          }`}
        >
          <Check className="w-3 h-3" />
        </button>
      </div>

      {/* Card Footer */}
      <div className="p-2.5 flex flex-col gap-1.5">
        <div className="flex items-center gap-2 min-w-0 text-left">
          <FileIcon
            extension={file.extension}
            mimeType={file.mimeType}
            className="w-3.5 h-3.5 shrink-0 cf-icon-motion cf-file-icon"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#F1F5F9] truncate">
              {file.name}
            </p>
            <p className="text-[10px] text-[#94A3B8]">
              {formatBytes(file.size)} · {formatRelativeDate(file.updatedAt)}
            </p>
          </div>
        </div>

        <div
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="pt-1.5 border-t border-[#23293B]/60 flex items-center justify-end gap-0.5 text-[#94A3B8]"
        >
          <StarButton
            starred={file.starred}
            onToggle={() => onToggleStar(file.id)}
            ariaLabel={m.dashboard.starAria}
            className={`p-1 rounded-lg transition-opacity opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:bg-[#1C2233] ${
              file.starred
                ? "text-amber-400"
                : "hover:text-[#F1F5F9]"
            }`}
          />
          <button
            type="button"
            onClick={() => onDownload(file)}
            aria-label={m.preview.downloadDecryptedAria}
            className="cf-press cf-btn p-1 rounded-lg opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] hover:bg-[#1C2233] transition-opacity cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 cf-icon-motion cf-icon-down" />
          </button>
          <button
            type="button"
            onClick={() => onRename(file)}
            aria-label={m.common.rename}
            className="cf-press cf-btn p-1 rounded-lg opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-[#F1F5F9] hover:bg-[#1C2233] transition-opacity cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5 cf-icon-motion cf-icon-tilt" />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
