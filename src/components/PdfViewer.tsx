"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import {
  ChevronDown,
  ChevronUp,
  FileWarning,
  PanelLeft,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useI18n } from "./SettingsContext";

interface PdfViewerProps {
  data: Uint8Array;
  fileName: string;
  onBackdropClick?: () => void;
  onThumbnailsOpenChange?: (open: boolean) => void;
}

interface PageDimensions {
  width: number;
  height: number;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.2;

function clampZoom(val: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(val * 100) / 100));
}

interface PdfThumbnailItemProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  defaultAspect: number;
  rootRef: React.RefObject<HTMLDivElement | null>;
  onSelect: (pageNumber: number) => void;
}

function PdfThumbnailItem({
  pdfDoc,
  pageNumber,
  isActive,
  defaultAspect,
  rootRef,
  onSelect,
}: PdfThumbnailItemProps) {
  const itemRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [inView, setInView] = useState(false);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = itemRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { root: rootRef.current, rootMargin: "240px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [rootRef]);

  useEffect(() => {
    if (!inView || rendered) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    pdfDoc
      .getPage(pageNumber)
      .then((page: PDFPageProxy) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = 112;
        const scale = targetWidth / baseViewport.width;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        renderTask = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });

        return renderTask.promise;
      })
      .then(() => {
        if (!cancelled) setRendered(true);
      })
      .catch(() => {
        // Ignore cancelled render tasks
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [inView, rendered, pdfDoc, pageNumber]);

  return (
    <button
      ref={itemRef}
      type="button"
      data-thumb-page={pageNumber}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(pageNumber);
      }}
      className={`group w-full flex flex-col items-center gap-1.5 rounded-xl p-2 border transition-colors cursor-pointer ${
        isActive
          ? "border-blue-500 bg-blue-950/35 ring-1 ring-blue-500/40"
          : "border-[#23293B]/80 bg-[#10131C]/75 hover:border-[#334155] hover:bg-[#151926]"
      }`}
    >
      <div
        className="relative w-full rounded-md overflow-hidden bg-white shadow-md"
        style={!rendered ? { aspectRatio: `${defaultAspect}` } : undefined}
      >
        <canvas ref={canvasRef} className="block w-full h-auto" />
        {!rendered && (
          <div className="absolute inset-0 bg-[#151926] flex items-center justify-center">
            <div className="w-4 h-4 rounded-full border-2 border-blue-500/50 border-t-transparent animate-spin" />
          </div>
        )}
      </div>
      <span
        className={`text-[11px] font-mono tabular-nums ${
          isActive
            ? "text-blue-300 font-semibold"
            : "text-[#94A3B8] group-hover:text-[#CBD5E1]"
        }`}
      >
        {pageNumber}
      </span>
    </button>
  );
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  baseWidth: number;
  zoom: number;
  defaultDimensions: PageDimensions;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  registerPageRef: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  baseWidth,
  zoom,
  defaultDimensions,
  scrollRootRef,
  registerPageRef,
}: PdfPageCanvasProps) {
  const { m, t } = useI18n();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [inView, setInView] = useState(pageNumber <= 2);
  const [dimensions, setDimensions] = useState<PageDimensions>(defaultDimensions);
  const [rendering, setRendering] = useState(false);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      wrapperRef.current = el;
      registerPageRef(pageNumber, el);
    },
    [pageNumber, registerPageRef]
  );

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInView(entry.isIntersecting);
      },
      { root: scrollRootRef.current, rootMargin: "550px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRootRef]);

  const targetDisplayWidth = Math.max(240, Math.round(baseWidth * zoom));
  const aspectRatio = dimensions.width / Math.max(1, dimensions.height);
  const targetDisplayHeight = Math.round(targetDisplayWidth / aspectRatio);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!inView) {
      // Release off-screen canvas backing memory so long PDFs stay lightweight
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setRendering(true);
        return pdfDoc.getPage(pageNumber);
      })
      .then((page: PDFPageProxy | null) => {
        if (!page || cancelled) return;
        const unscaled = page.getViewport({ scale: 1 });
        setDimensions((prev) =>
          Math.abs(prev.width - unscaled.width) < 0.5 &&
          Math.abs(prev.height - unscaled.height) < 0.5
            ? prev
            : { width: unscaled.width, height: unscaled.height }
        );

        const targetCanvas = canvasRef.current;
        if (!targetCanvas) return;

        const scale = targetDisplayWidth / unscaled.width;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        targetCanvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        targetCanvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        targetCanvas.style.width = `${Math.round(viewport.width)}px`;
        targetCanvas.style.height = `${Math.round(viewport.height)}px`;

        renderTask = page.render({
          canvas: targetCanvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });

        return renderTask.promise;
      })
      .then(() => {
        if (!cancelled) setRendering(false);
      })
      .catch(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [inView, pdfDoc, pageNumber, targetDisplayWidth]);

  return (
    <div
      ref={setRefs}
      data-pdf-page={pageNumber}
      onClick={(e) => e.stopPropagation()}
      style={{
        width: `${targetDisplayWidth}px`,
        height: `${targetDisplayHeight}px`,
      }}
      className="relative shrink-0 rounded-lg bg-white shadow-[0_22px_50px_-14px_rgba(0,0,0,0.85)] ring-1 ring-white/10 overflow-hidden"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
      {rendering && (
        <div className="pointer-events-none absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full bg-[#090B10]/75 backdrop-blur-sm border border-[#23293B] px-2 py-0.5 text-[10px] font-mono text-[#CBD5E1]">
          <span className="w-2.5 h-2.5 rounded-full border border-blue-400 border-t-transparent animate-spin" />
          <span>{t(m.preview.pdf.pageShort, { num: pageNumber })}</span>
        </div>
      )}
    </div>
  );
}

export function PdfViewer({
  data,
  fileName,
  onBackdropClick,
  onThumbnailsOpenChange,
}: PdfViewerProps) {
  const { m } = useI18n();
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [defaultDimensions, setDefaultDimensions] = useState<PageDimensions>({
    width: 595,
    height: 842,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const [showThumbnails, setShowThumbnails] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true
  );
  const [stageWidth, setStageWidth] = useState(760);

  const sidebarRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const registerPageRef = useCallback(
    (pageNumber: number, el: HTMLDivElement | null) => {
      if (el) {
        pageRefs.current.set(pageNumber, el);
      } else {
        pageRefs.current.delete(pageNumber);
      }
    },
    []
  );

  useEffect(() => {
    onThumbnailsOpenChange?.(
      showThumbnails && Boolean(pdfDoc) && !loading && !loadError
    );
  }, [showThumbnails, pdfDoc, loading, loadError, onThumbnailsOpenChange]);

  // Load PDF document in memory via pdfjs-dist (cloning bytes so cache isn't detached)
  useEffect(() => {
    let cancelled = false;
    let loadingTask: { destroy: () => Promise<void>; promise: Promise<PDFDocumentProxy> } | null = null;

    (async () => {
      try {
        await Promise.resolve();
        if (cancelled) return;
        setLoading(true);
        setLoadError(null);
        setPdfDoc(null);
        setCurrentPage(1);
        setPageInput("1");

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

        const firstPage = await doc.getPage(1);
        if (cancelled) {
          await task.destroy().catch(() => {});
          return;
        }
        const firstViewport = firstPage.getViewport({ scale: 1 });

        setDefaultDimensions({
          width: firstViewport.width,
          height: firstViewport.height,
        });
        setNumPages(doc.numPages);
        setPdfDoc(doc);
        setLoading(false);
      } catch (err: unknown) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error
              ? err.message
              : m.preview.pdf.errRender
          );
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      loadingTask?.destroy().catch(() => {});
    };
  }, [data]);

  // Measure available width for responsive default page fit
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const available = el.clientWidth;
      if (available > 0) {
        const horizontalPadding = window.innerWidth >= 640 ? 128 : 56;
        const base = Math.max(280, Math.min(820, available - horizontalPadding));
        setStageWidth(base);
      }
    };

    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pdfDoc, showThumbnails]);

  // Track active page while scrolling
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;

    const containerRect = container.getBoundingClientRect();
    const viewportMid = containerRect.top + containerRect.height * 0.42;

    let closestPage = 1;
    let smallestDist = Infinity;

    for (const [pageNum, el] of pageRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      const elMid = rect.top + rect.height / 2;
      const dist = Math.abs(elMid - viewportMid);
      if (dist < smallestDist) {
        smallestDist = dist;
        closestPage = pageNum;
      }
    }

    setCurrentPage((prev) => {
      if (prev !== closestPage) {
        setPageInput(String(closestPage));
      }
      return closestPage;
    });
  }, [numPages]);

  // Keep active thumbnail visible in sidebar
  useEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    const thumb = sidebar.querySelector<HTMLElement>(
      `[data-thumb-page="${currentPage}"]`
    );
    if (thumb) {
      thumb.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [currentPage]);

  // Ctrl/Cmd + wheel smooth zoom on PDF stage
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    function onWheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      setZoom((prev) => clampZoom(prev + delta));
    }

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const scrollToPage = useCallback(
    (pageNumber: number) => {
      const clamped = Math.min(Math.max(1, pageNumber), Math.max(1, numPages));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const target = pageRefs.current.get(clamped);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [numPages]
  );

  function handlePageInputSubmit() {
    const parsed = parseInt(pageInput, 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(currentPage));
      return;
    }
    scrollToPage(parsed);
  }

  const defaultAspect =
    defaultDimensions.width / Math.max(1, defaultDimensions.height);
  const pages = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div className="w-full h-full flex flex-col min-h-0 select-none">
      {/* CloudFace PDF Sub-Toolbar */}
      <div className="px-3 sm:px-5 pt-2.5 pb-1 shrink-0 flex justify-center pointer-events-none">
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto w-full max-w-4xl flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-3 py-1.5 shadow-xl"
        >
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setShowThumbnails((v) => !v)}
              title={
                showThumbnails
                  ? m.preview.pdf.hidePagesPanel
                  : m.preview.pdf.showPagesPanel
              }
              aria-label={m.preview.pdf.toggleThumbnailsAria}
              className={`cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                showThumbnails
                  ? "border-blue-500/50 bg-blue-600/20 text-blue-300"
                  : "border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
              }`}
            >
              <PanelLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{m.preview.pdf.pagesBtn}</span>
            </button>

            <div className="h-4 w-px bg-[#23293B]" />

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => scrollToPage(currentPage - 1)}
                disabled={loading || currentPage <= 1}
                aria-label={m.preview.pdf.prevPage}
                title={m.preview.pdf.prevPage}
                className="cf-press cf-btn rounded-lg p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-4 h-4" />
              </button>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handlePageInputSubmit();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-mono text-[#CBD5E1]"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={m.preview.pdf.pageNumberAria}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={handlePageInputSubmit}
                  disabled={loading || numPages === 0}
                  className="w-10 rounded-md border border-[#23293B] bg-[#090B10] px-1.5 py-0.5 text-center text-xs text-[#F1F5F9] focus:border-blue-500 focus:outline-none"
                />
                <span className="text-[#94A3B8]">/</span>
                <span className="tabular-nums text-[#94A3B8]">
                  {numPages || "—"}
                </span>
              </form>

              <button
                type="button"
                onClick={() => scrollToPage(currentPage + 1)}
                disabled={loading || currentPage >= numPages}
                aria-label={m.preview.pdf.nextPage}
                title={m.preview.pdf.nextPage}
                className="cf-press cf-btn rounded-lg p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5">
            {Math.abs(zoom - 1) > 0.01 && (
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label={m.preview.resetPdfZoomAria}
                title={m.preview.resetPdfZoomTitle}
                className="cf-press cf-btn mr-0.5 pr-2 border-r border-[#23293B] inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span className="hidden sm:inline">100%</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
              disabled={loading || zoom <= MIN_ZOOM}
              aria-label={m.preview.zoomOutPdfAria}
              title={m.preview.zoomOut}
              className="cf-press cf-btn rounded-lg p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="w-12 text-center font-mono text-xs text-[#CBD5E1] tabular-nums">
              {Math.round(zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
              disabled={loading || zoom >= MAX_ZOOM}
              aria-label={m.preview.zoomInPdfAria}
              title={m.preview.zoomIn}
              className="cf-press cf-btn rounded-lg p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Stage: Thumbnails Sidebar + Vertical Page Stack */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {/* Thumbnails Sidebar */}
        {showThumbnails && pdfDoc && !loading && !loadError && (
          <aside
            ref={sidebarRef}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Miniaturas de ${fileName}`}
            className="absolute md:relative inset-y-0 left-0 z-20 w-40 sm:w-44 shrink-0 border-r border-[#23293B] bg-[#0B0E16]/90 backdrop-blur-xl overflow-y-auto p-2.5 space-y-2.5 shadow-2xl md:shadow-none"
          >
            {pages.map((pageNumber) => (
              <PdfThumbnailItem
                key={pageNumber}
                pdfDoc={pdfDoc}
                pageNumber={pageNumber}
                isActive={currentPage === pageNumber}
                defaultAspect={defaultAspect}
                rootRef={sidebarRef}
                onSelect={scrollToPage}
              />
            ))}
          </aside>
        )}

        {/* Scrollable Pages Area (clicking blurred empty space closes preview) */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          onClick={onBackdropClick}
          className="relative flex-1 min-w-0 h-full overflow-auto"
        >
          {loading ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center">
              <div className="w-7 h-7 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
              <p className="text-sm text-[#CBD5E1]">
                Cargando hojas del PDF en memoria...
              </p>
            </div>
          ) : loadError ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full h-full flex items-center justify-center p-6"
            >
              <div className="max-w-md rounded-2xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl p-6 text-center space-y-2.5">
                <FileWarning className="w-9 h-9 text-amber-400 mx-auto" />
                <p className="text-sm font-medium text-[#F1F5F9]">
                  No se pudo abrir la vista previa del PDF
                </p>
                <p className="text-xs text-[#94A3B8]">{loadError}</p>
              </div>
            </div>
          ) : pdfDoc ? (
            <div className="w-max min-w-full flex flex-col items-center gap-5 py-5 px-12 sm:px-16">
              {pages.map((pageNumber) => (
                <PdfPageCanvas
                  key={pageNumber}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  baseWidth={stageWidth}
                  zoom={zoom}
                  defaultDimensions={defaultDimensions}
                  scrollRootRef={scrollContainerRef}
                  registerPageRef={registerPageRef}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
