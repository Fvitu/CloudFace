"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  FileText,
  FileWarning,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { OdtParsedDocument, parseOdtDocument } from "@/lib/vault/odt-parser";
import { parseRtfToHtml } from "@/lib/vault/rtf-parser";

export interface DocumentPrintContent {
  html?: string;
  text?: string;
  rawDocument?: boolean;
}

interface DocumentViewerProps {
  kind: "docx" | "odt" | "rtf";
  data: Uint8Array;
  fileName: string;
  onContentReady?: (content: DocumentPrintContent) => void;
}

export function DocumentViewer({
  kind,
  data,
  fileName,
  onContentReady,
}: DocumentViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const docxStyleRef = useRef<HTMLDivElement>(null);
  const docxHostRef = useRef<HTMLDivElement>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [odtDoc, setOdtDoc] = useState<OdtParsedDocument | null>(null);
  const [rtfHtml, setRtfHtml] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);

  const [fitWidth, setFitWidth] = useState(true);
  const [manualZoom, setManualZoom] = useState(100);
  const [autoScale, setAutoScale] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({
    w: 816,
    h: 1056,
  });

  useEffect(() => {
    let cancelled = false;

    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setError(null);
      setPageCount(0);
      try {
        if (kind === "docx") {
          const { renderAsync } = await import("docx-preview");
          if (cancelled) return;
          const bodyHost = docxHostRef.current;
          const styleHost = docxStyleRef.current;
          if (!bodyHost || !styleHost) return;
          bodyHost.innerHTML = "";
          styleHost.innerHTML = "";
          const arrayBuffer = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer;

          await renderAsync(arrayBuffer, bodyHost, styleHost, {
            inWrapper: true,
            ignoreWidth: false,
            ignoreHeight: false,
            ignoreFonts: false,
            breakPages: true,
            ignoreLastRenderedPageBreak: false,
            experimental: true,
            renderHeaders: true,
            renderFooters: true,
            renderFootnotes: true,
            renderEndnotes: true,
            useBase64URL: true,
            className: "cf-docx",
          });
          if (cancelled) return;

          const sections = bodyHost.querySelectorAll("section.cf-docx");
          setPageCount(sections.length);
          setOdtDoc(null);
          setRtfHtml(null);
          setLoading(false);

          requestAnimationFrame(() => {
            if (cancelled || !docxHostRef.current) return;
            const w = docxHostRef.current.scrollWidth || 816;
            const h = docxHostRef.current.scrollHeight || 1056;
            setNaturalSize({ w, h });
          });

          const printStyles = `
            ${styleHost.innerHTML}
            <style>
              .cf-docx-wrapper { background: #ffffff !important; padding: 0 !important; display: block !important; }
              .cf-docx-wrapper > section.cf-docx {
                box-shadow: none !important;
                margin: 0 auto !important;
                page-break-after: always;
                break-after: page;
              }
              .cf-docx-wrapper > section.cf-docx:last-child {
                page-break-after: auto;
                break-after: auto;
              }
            </style>
          `;
          onContentReady?.({
            html: `${printStyles}\n${bodyHost.innerHTML}`,
            rawDocument: true,
          });
          return;
        }

        if (kind === "odt") {
          const parsed = await parseOdtDocument(data);
          if (cancelled) return;
          setOdtDoc(parsed);
          setRtfHtml(null);
          setNaturalSize({
            w: parsed.pageWidthPx + 32,
            h: parsed.pageHeightPx + 48,
          });
          setLoading(false);
          onContentReady?.({ html: parsed.html });
          return;
        }

        const formattedHtml = parseRtfToHtml(data);
        if (cancelled) return;
        setOdtDoc(null);
        setRtfHtml(formattedHtml);
        setNaturalSize({ w: 848, h: 1056 });
        setLoading(false);
        onContentReady?.({ html: formattedHtml });
      } catch (err: unknown) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : `No se pudo previsualizar ${fileName}.`
        );
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [kind, data, fileName, onContentReady]);

  // Measure available stage width and natural page width for clean Fit-to-Width scaling
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || loading) return;

    const recompute = () => {
      const availW = Math.max(260, stage.clientWidth - 24);
      let docW = naturalSize.w;
      let docH = naturalSize.h;
      if (kind === "docx" && docxHostRef.current) {
        docW = Math.max(320, docxHostRef.current.scrollWidth);
        docH = Math.max(320, docxHostRef.current.scrollHeight);
        if (docW !== naturalSize.w || docH !== naturalSize.h) {
          setNaturalSize({ w: docW, h: docH });
        }
      }
      const fit = Math.min(1.05, Math.max(0.32, availW / docW));
      setAutoScale(fit);
    };

    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(stage);
    if (docxHostRef.current) {
      observer.observe(docxHostRef.current);
    }
    return () => observer.disconnect();
  }, [kind, loading, naturalSize.w, naturalSize.h]);

  if (error) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <FileWarning className="w-8 h-8 text-amber-400 mx-auto" />
        <p className="text-sm font-medium text-[#F1F5F9]">
          No se pudo renderizar el documento
        </p>
        <p className="text-xs text-[#94A3B8]">{error}</p>
      </div>
    );
  }

  const effectiveScale = fitWidth ? autoScale : manualZoom / 100;
  const displayPct = Math.round(effectiveScale * 100);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-6xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2.5 min-h-0"
    >
      {/* Document Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          <FileText className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="font-medium text-[#E2E8F0]">
            {kind === "docx"
              ? "Microsoft Word (.docx)"
              : kind === "odt"
                ? "OpenDocument (.odt)"
                : "Texto enriquecido (.rtf)"}
          </span>
          {pageCount > 0 && (
            <span className="rounded-md bg-[#151926] border border-[#23293B] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]">
              {pageCount} {pageCount === 1 ? "página" : "páginas"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setManualZoom(Math.max(50, displayPct - 10));
            }}
            title="Alejar"
            aria-label="Alejar"
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-mono text-[#CBD5E1] w-11 text-center tabular-nums">
            {displayPct}%
          </span>
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setManualZoom(Math.min(180, displayPct + 10));
            }}
            title="Acercar"
            aria-label="Acercar"
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <div className="h-4 w-px bg-[#23293B] mx-0.5" />
          <button
            type="button"
            onClick={() => setFitWidth((f) => !f)}
            title="Ajustar al ancho"
            className={`cf-press cf-btn inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
              fitWidth
                ? "bg-blue-600/25 text-blue-300 border border-blue-500/40"
                : "border border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
            }`}
          >
            <Maximize2 className="w-3 h-3" />
            <span>Ajustar</span>
          </button>
        </div>
      </div>

      {/* Authentic Light-Mode Word Paper Desk Surface */}
      <div
        ref={stageRef}
        className="cf-paper-stage relative flex-1 min-h-0 overflow-auto rounded-2xl border border-[#CBD5E1]/30 shadow-2xl"
      >
        {loading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#E8EAED]/90 backdrop-blur-sm">
            <div className="w-7 h-7 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
            <p className="text-sm font-medium text-slate-700">
              Renderizando documento...
            </p>
          </div>
        )}

        {/* Style container kept outside scaled host */}
        <div ref={docxStyleRef} className="hidden" aria-hidden="true" />

        {kind === "docx" ? (
          <div className="min-w-full flex justify-center">
            <div
              style={{
                width: Math.max(1, Math.round(naturalSize.w * effectiveScale)),
                height: Math.max(1, Math.round(naturalSize.h * effectiveScale)),
              }}
              className="relative shrink-0"
            >
              <div
                ref={docxHostRef}
                style={{
                  transform:
                    effectiveScale === 1
                      ? undefined
                      : `scale(${effectiveScale})`,
                  transformOrigin: "top left",
                }}
                className="cf-docx-host"
              />
            </div>
          </div>
        ) : (
          <div className="min-w-full flex justify-center py-6 px-3 sm:px-6">
            <div
              style={{
                width: Math.round(
                  (odtDoc?.pageWidthPx ?? 816) * effectiveScale
                ),
              }}
              className="shrink-0"
            >
              <div
                style={{
                  width: odtDoc?.pageWidthPx ?? 816,
                  minHeight: odtDoc?.pageHeightPx ?? 1056,
                  paddingTop: odtDoc?.marginsPx.top ?? 72,
                  paddingRight: odtDoc?.marginsPx.right ?? 72,
                  paddingBottom: odtDoc?.marginsPx.bottom ?? 72,
                  paddingLeft: odtDoc?.marginsPx.left ?? 72,
                  transform:
                    effectiveScale === 1
                      ? undefined
                      : `scale(${effectiveScale})`,
                  transformOrigin: "top left",
                }}
                className="bg-white text-slate-900 shadow-[0_1px_3px_rgba(15,23,42,0.12),0_10px_28px_-4px_rgba(15,23,42,0.14)] ring-1 ring-slate-900/10 flex flex-col justify-between"
              >
                <div>
                  {odtDoc?.headerHtml && (
                    <div
                      className="cf-doc-prose text-xs text-slate-500 pb-3 mb-4 border-b border-slate-200"
                      dangerouslySetInnerHTML={{ __html: odtDoc.headerHtml }}
                    />
                  )}
                  <div
                    className="cf-doc-prose text-[11pt]"
                    // Sanitized via DOMPurify in parser
                    dangerouslySetInnerHTML={{
                      __html: odtDoc?.html ?? rtfHtml ?? "<p>(Documento vacío)</p>",
                    }}
                  />
                </div>
                {odtDoc?.footerHtml && (
                  <div
                    className="cf-doc-prose text-xs text-slate-500 pt-3 mt-6 border-t border-slate-200"
                    dangerouslySetInnerHTML={{ __html: odtDoc.footerHtml }}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
