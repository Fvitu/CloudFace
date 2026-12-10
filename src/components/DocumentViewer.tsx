"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  FileWarning,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { OdtParsedDocument, parseOdtDocument } from "@/lib/vault/odt-parser";
import { parseRtfToHtml } from "@/lib/vault/rtf-parser";
import {
  buildSandboxedDocumentSrcDoc,
  sanitizeHtmlStrict,
  sanitizeStylesheetText,
} from "@/lib/vault/sanitize";
import { useI18n } from "./SettingsContext";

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

const DOCX_HOST_CSS = `
  .cf-paper-bg {
    background: #e8eaed;
    min-height: 100vh;
    padding: 24px 16px 32px;
    display: flex;
    justify-content: center;
  }
  .cf-docx-wrapper {
    background: transparent !important;
    padding: 0 !important;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
    color-scheme: light;
  }
  .cf-docx-wrapper > section.cf-docx {
    background: #ffffff !important;
    color: #000000 !important;
    box-shadow:
      0 1px 3px rgba(15, 23, 42, 0.12),
      0 10px 28px -4px rgba(15, 23, 42, 0.14) !important;
    outline: 1px solid rgba(15, 23, 42, 0.08);
    margin-bottom: 0 !important;
    color-scheme: light;
  }
  .cf-docx img,
  .cf-docx svg {
    display: inline-block;
    vertical-align: baseline;
  }
  .cf-docx table {
    border-collapse: collapse;
  }
`;

const PROSE_DOC_CSS = `
  .cf-paper-bg {
    background: #e8eaed;
    min-height: 100vh;
    padding: 24px 16px 32px;
    display: flex;
    justify-content: center;
  }
  .cf-doc-sheet {
    background: #ffffff;
    color: #0f172a;
    box-shadow: 0 1px 3px rgba(15,23,42,0.12), 0 10px 28px -4px rgba(15,23,42,0.14);
    border: 1px solid rgba(15,23,42,0.08);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    transform-origin: top center;
  }
  .cf-doc-prose {
    font-family: Calibri, "Segoe UI", system-ui, -apple-system, sans-serif;
    color: #111827;
    font-size: 11pt;
    line-height: 1.5;
    word-break: break-word;
    color-scheme: light;
  }
  .cf-doc-prose h1 { font-size: 1.85em; font-weight: 700; color: #1e3a8a; margin: 0.75em 0 0.4em; line-height: 1.25; }
  .cf-doc-prose h2 { font-size: 1.4em; font-weight: 600; color: #1e40af; margin: 0.85em 0 0.35em; line-height: 1.3; }
  .cf-doc-prose h3, .cf-doc-prose h4 { font-size: 1.15em; font-weight: 600; color: #1f2937; margin: 0.7em 0 0.3em; }
  .cf-doc-prose p { margin: 0.35em 0; }
  .cf-doc-prose ul, .cf-doc-prose ol { margin: 0.5em 0; padding-left: 1.6em; }
  .cf-doc-prose ul { list-style-type: disc; }
  .cf-doc-prose ol { list-style-type: decimal; }
  .cf-doc-prose li { margin: 0.2em 0; }
  .cf-doc-prose table { width: 100%; border-collapse: collapse; margin: 0.85em 0; font-size: 0.92em; }
  .cf-doc-prose th, .cf-doc-prose td { border: 1px solid #cbd5e1; padding: 0.45em 0.65em; text-align: left; vertical-align: top; }
  .cf-doc-prose th { background-color: #f1f5f9; font-weight: 600; }
  .cf-doc-prose a { color: #2563eb; text-decoration: underline; }
  .cf-doc-prose img { display: inline-block; max-width: 100%; height: auto; margin: 0.5em 0; }
  .cf-doc-prose blockquote { border-left: 3px solid #2563eb; padding-left: 0.9em; margin: 0.75em 0; color: #374151; }
  .cf-doc-prose hr.cf-odt-page-break { border: 0; border-top: 2px dashed #cbd5e1; margin: 2em -24px; }
  .cf-doc-header { font-size: 12px; color: #64748b; padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid #e2e8f0; }
  .cf-doc-footer { font-size: 12px; color: #64748b; padding-top: 12px; margin-top: 24px; border-top: 1px solid #e2e8f0; }
`;

export function DocumentViewer({
  kind,
  data,
  fileName,
  onContentReady,
}: DocumentViewerProps) {
  const { m } = useI18n();
  const stageRef = useRef<HTMLDivElement>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [docxPayload, setDocxPayload] = useState<{
    bodyHtml: string;
    cssText: string;
  } | null>(null);
  const [odtDoc, setOdtDoc] = useState<OdtParsedDocument | null>(null);
  const [rtfHtml, setRtfHtml] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);

  const [fitWidth, setFitWidth] = useState(true);
  const [manualZoom, setManualZoom] = useState(100);
  const [autoScale, setAutoScale] = useState(1);
  const [naturalWidth, setNaturalWidth] = useState<number>(816);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setError(null);
      setPageCount(0);
      setDocxPayload(null);

      try {
        if (kind === "docx") {
          const { renderAsync } = await import("docx-preview");
          if (cancelled) return;

          // Render in a detached off-DOM container so untrusted HTML never touches app DOM
          const detachedBody = document.createElement("div");
          const detachedStyle = document.createElement("div");
          const arrayBuffer = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer;

          await renderAsync(arrayBuffer, detachedBody, detachedStyle, {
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
            renderAltChunks: false,
            useBase64URL: true,
            className: "cf-docx",
          });
          if (cancelled) return;

          const sections = detachedBody.querySelectorAll("section.cf-docx");
          setPageCount(sections.length);
          const firstSectionStyleW = (sections[0] as HTMLElement | undefined)?.style?.width;
          const parsedWidthPt = firstSectionStyleW?.endsWith("pt")
            ? Number.parseFloat(firstSectionStyleW) * (96 / 72)
            : firstSectionStyleW?.endsWith("px")
              ? Number.parseFloat(firstSectionStyleW)
              : 816;
          setNaturalWidth(
            Number.isFinite(parsedWidthPt) && parsedWidthPt > 200
              ? Math.round(parsedWidthPt)
              : 816
          );

          const rawCss = Array.from(detachedStyle.querySelectorAll("style"))
            .map((s) => s.textContent ?? "")
            .join("\n");
          const safeCss = sanitizeStylesheetText(rawCss);
          const safeBodyHtml = await sanitizeHtmlStrict(detachedBody.innerHTML);
          if (cancelled) return;

          setDocxPayload({ bodyHtml: safeBodyHtml, cssText: safeCss });
          setOdtDoc(null);
          setRtfHtml(null);
          setLoading(false);

          const printStyles = `
            <style>
              ${safeCss}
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
            html: `${printStyles}\n${safeBodyHtml}`,
            rawDocument: true,
          });
          return;
        }

        if (kind === "odt") {
          const parsed = await parseOdtDocument(data);
          if (cancelled) return;
          setOdtDoc(parsed);
          setRtfHtml(null);
          setNaturalWidth(parsed.pageWidthPx + 32);
          setLoading(false);
          onContentReady?.({ html: parsed.html });
          return;
        }

        const formattedHtml = await sanitizeHtmlStrict(parseRtfToHtml(data));
        if (cancelled) return;
        setOdtDoc(null);
        setRtfHtml(formattedHtml);
        setNaturalWidth(848);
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

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || loading) return;

    const recompute = () => {
      const availW = Math.max(260, stage.clientWidth - 48);
      const fit = Math.min(1.05, Math.max(0.32, availW / naturalWidth));
      setAutoScale(fit);
    };

    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [loading, naturalWidth]);

  const effectiveScale = fitWidth ? autoScale : manualZoom / 100;
  const displayPct = Math.round(effectiveScale * 100);

  const sandboxSrcDoc = useMemo(() => {
    if (loading || error) return null;

    if (kind === "docx" && docxPayload) {
      return buildSandboxedDocumentSrcDoc({
        cssText: `${docxPayload.cssText}\n${DOCX_HOST_CSS}\n.cf-docx-scale { zoom: ${effectiveScale.toFixed(3)}; }`,
        bodyHtml: `<div class="cf-paper-bg"><div class="cf-docx-scale">${docxPayload.bodyHtml}</div></div>`,
      });
    }

    const pageW = odtDoc?.pageWidthPx ?? 816;
    const pageH = odtDoc?.pageHeightPx ?? 1056;
    const margins = odtDoc?.marginsPx ?? { top: 72, right: 72, bottom: 72, left: 72 };
    const headerBlock = odtDoc?.headerHtml
      ? `<div class="cf-doc-prose cf-doc-header">${odtDoc.headerHtml}</div>`
      : "";
    const footerBlock = odtDoc?.footerHtml
      ? `<div class="cf-doc-prose cf-doc-footer">${odtDoc.footerHtml}</div>`
      : "";
    const bodyContent = odtDoc?.html ?? rtfHtml ?? m.preview.document.emptyDocHtml;

    return buildSandboxedDocumentSrcDoc({
      cssText: `${PROSE_DOC_CSS}\n.cf-doc-sheet { width:${pageW}px; min-height:${pageH}px; padding:${margins.top}px ${margins.right}px ${margins.bottom}px ${margins.left}px; zoom:${effectiveScale.toFixed(3)}; }`,
      bodyHtml: `<div class="cf-paper-bg"><div class="cf-doc-sheet"><div>${headerBlock}<div class="cf-doc-prose">${bodyContent}</div></div>${footerBlock}</div></div>`,
    });
  }, [loading, error, kind, docxPayload, odtDoc, rtfHtml, effectiveScale, m.preview.document.emptyDocHtml]);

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
              {pageCount} {pageCount === 1 ? m.preview.document.pageSingular : m.preview.document.pagePlural}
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
            title={m.preview.zoomOut}
            aria-label={m.preview.zoomOut}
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
            title={m.preview.zoomIn}
            aria-label={m.preview.zoomIn}
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <div className="h-4 w-px bg-[#23293B] mx-0.5" />
          <button
            type="button"
            onClick={() => setFitWidth((f) => !f)}
            title={m.preview.fitToWidth}
            className={`cf-press cf-btn inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
              fitWidth
                ? "bg-blue-600/25 text-blue-300 border border-blue-500/40"
                : "border border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
            }`}
          >
            <Maximize2 className="w-3 h-3" />
            <span>{m.preview.document.fitBtn}</span>
          </button>
        </div>
      </div>

      {/* Sandboxed Isolated Document Stage (no scripts, no same-origin) */}
      <div
        ref={stageRef}
        className="cf-paper-stage relative flex-1 min-h-0 overflow-hidden rounded-2xl border border-[#CBD5E1]/30 shadow-2xl"
      >
        {loading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#E8EAED]/90 backdrop-blur-sm">
            <div className="w-7 h-7 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
            <p className="text-sm font-medium text-slate-700">
              Renderizando documento...
            </p>
          </div>
        )}

        {sandboxSrcDoc && (
          <iframe
            title={`Vista previa aislada de ${fileName}`}
            sandbox=""
            srcDoc={sandboxSrcDoc}
            className="w-full h-full border-0 bg-[#E8EAED]"
          />
        )}
      </div>
    </div>
  );
}
