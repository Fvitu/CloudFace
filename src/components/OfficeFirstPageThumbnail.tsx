"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { parseOdtDocument } from "@/lib/vault/odt-parser";
import { parsePptxPresentation, PptxPresentation } from "@/lib/vault/pptx-parser";
import { parseRtfToHtml } from "@/lib/vault/rtf-parser";
import {
  buildSandboxedDocumentSrcDoc,
  sanitizeHtmlStrict,
  sanitizeStylesheetText,
} from "@/lib/vault/sanitize";
import { parseSpreadsheet, SpreadsheetSheet } from "@/lib/vault/xlsx-parser";
import { FileIcon } from "./FileIcon";
import { SlideCanvas } from "./PresentationViewer";

export type OfficeThumbKind =
  | "docx"
  | "odt"
  | "rtf"
  | "spreadsheet"
  | "presentation";

interface OfficeFirstPageThumbnailProps {
  kind: OfficeThumbKind;
  data: Uint8Array;
  fileName: string;
  extension: string;
  mimeType: string;
}

const BADGE_STYLE: Record<OfficeThumbKind, { label: string; bg: string }> = {
  docx: { label: "WORD", bg: "bg-blue-600/90" },
  odt: { label: "ODT", bg: "bg-sky-600/90" },
  rtf: { label: "RTF", bg: "bg-indigo-600/90" },
  spreadsheet: { label: "EXCEL", bg: "bg-emerald-600/90" },
  presentation: { label: "PPT", bg: "bg-orange-600/90" },
};

function colLabel(index: number): string {
  let label = "";
  let n = index;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

const THUMB_PROSE_CSS = `
  .cf-thumb-wrap {
    display: flex;
    justify-content: center;
    padding-top: 8px;
    background: #e8eaed;
    min-height: 100vh;
    overflow: hidden;
  }
  .cf-doc-prose {
    font-family: Calibri, "Segoe UI", system-ui, -apple-system, sans-serif;
    color: #111827;
    font-size: 11pt;
    line-height: 1.5;
    word-break: break-word;
  }
  .cf-doc-prose img { max-width: 100%; height: auto; }
  .cf-doc-prose table { width: 100%; border-collapse: collapse; }
  .cf-doc-prose th, .cf-doc-prose td { border: 1px solid #cbd5e1; padding: 4px 6px; }
  .cf-docx-thumb { background: #ffffff !important; color: #000000 !important; box-shadow: 0 4px 12px rgba(15,23,42,0.18); }
`;

export function OfficeFirstPageThumbnail({
  kind,
  data,
  fileName,
  extension,
  mimeType,
}: OfficeFirstPageThumbnailProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({
    w: 220,
    h: 138,
  });
  const [docxPayload, setDocxPayload] = useState<{
    html: string;
    css: string;
    width: number;
  } | null>(null);
  const [htmlPage, setHtmlPage] = useState<{ html: string; width: number } | null>(
    null
  );
  const [sheet, setSheet] = useState<SpreadsheetSheet | null>(null);
  const [pptx, setPptx] = useState<PptxPresentation | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setBoxSize({ w: el.clientWidth, h: el.clientHeight });
      }
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        if (kind === "docx") {
          const { parseAsync, renderDocument } = await import("docx-preview");
          if (cancelled) return;
          const opts = {
            inWrapper: false,
            ignoreWidth: false,
            ignoreHeight: false,
            ignoreFonts: false,
            breakPages: true,
            ignoreLastRenderedPageBreak: false,
            experimental: false,
            renderHeaders: true,
            renderFooters: false,
            renderFootnotes: false,
            renderEndnotes: false,
            renderAltChunks: false,
            useBase64URL: true,
            className: "cf-docx-thumb",
          };
          const arrayBuffer = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer;
          const doc = await parseAsync(arrayBuffer, opts);
          if (cancelled) return;

          const bodyChildren = doc?.documentPart?.body?.children;
          if (Array.isArray(bodyChildren) && bodyChildren.length > 42) {
            const lastSectProps =
              bodyChildren[bodyChildren.length - 1]?.sectionProps;
            const trimmed = bodyChildren.slice(0, 42);
            if (lastSectProps && trimmed[trimmed.length - 1]) {
              trimmed[trimmed.length - 1].sectionProps = lastSectProps;
            }
            doc.documentPart.body.children = trimmed;
          }

          const nodes = await renderDocument(doc, opts);
          if (cancelled) return;
          const detachedBody = document.createElement("div");
          const detachedStyle = document.createElement("div");

          let appendedFirstSection = false;
          for (const n of nodes) {
            if (n.nodeName === "STYLE") {
              detachedStyle.appendChild(n);
            } else if (
              !appendedFirstSection &&
              n instanceof HTMLElement &&
              n.tagName === "SECTION"
            ) {
              detachedBody.appendChild(n);
              appendedFirstSection = true;
            }
          }
          if (!appendedFirstSection) {
            for (const n of nodes) {
              if (n.nodeName !== "STYLE") {
                detachedBody.appendChild(n);
                break;
              }
            }
          }

          const firstSec = detachedBody.querySelector("section") as HTMLElement | null;
          const rawW = firstSec?.style?.width;
          const widthPx = rawW?.endsWith("pt")
            ? Math.round(Number.parseFloat(rawW) * (96 / 72))
            : rawW?.endsWith("px")
              ? Math.round(Number.parseFloat(rawW))
              : 794;

          const safeCss = sanitizeStylesheetText(
            Array.from(detachedStyle.querySelectorAll("style"))
              .map((s) => s.textContent ?? "")
              .join("\n")
          );
          const safeHtml = await sanitizeHtmlStrict(detachedBody.innerHTML);
          if (cancelled) return;

          setDocxPayload({
            html: safeHtml,
            css: safeCss,
            width: Number.isFinite(widthPx) && widthPx > 200 ? widthPx : 794,
          });
          setStatus("ready");
          return;
        }

        if (kind === "odt") {
          const parsed = await parseOdtDocument(data);
          if (cancelled) return;
          setHtmlPage({ html: parsed.html, width: parsed.pageWidthPx });
          setStatus("ready");
          return;
        }

        if (kind === "rtf") {
          const html = await sanitizeHtmlStrict(parseRtfToHtml(data));
          if (cancelled) return;
          setHtmlPage({ html, width: 794 });
          setStatus("ready");
          return;
        }

        if (kind === "spreadsheet") {
          const parsed = await parseSpreadsheet(data, {
            firstSheetOnly: true,
            maxRows: 14,
            maxCols: 8,
          });
          if (cancelled) return;
          if (!parsed.sheets[0]) {
            setStatus("error");
            return;
          }
          setSheet(parsed.sheets[0]);
          setStatus("ready");
          return;
        }

        if (kind === "presentation") {
          const parsed = await parsePptxPresentation(data, { maxSlides: 1 });
          if (cancelled) return;
          if (!parsed.slides[0]) {
            setStatus("error");
            return;
          }
          setPptx(parsed);
          setStatus("ready");
        }
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [kind, data]);

  const badge = BADGE_STYLE[kind];
  const docScale = docxPayload
    ? Math.max(0.15, (boxSize.w * 0.86) / docxPayload.width)
    : 0.24;
  const htmlScale = htmlPage
    ? Math.max(0.15, (boxSize.w * 0.86) / htmlPage.width)
    : 0.24;
  const pptScale = pptx
    ? Math.min(
        (boxSize.w * 0.9) / pptx.width,
        (boxSize.h * 0.9) / pptx.height
      )
    : 0.16;

  const sandboxThumbSrcDoc = useMemo(() => {
    if (status !== "ready") return null;
    if (kind === "docx" && docxPayload) {
      return buildSandboxedDocumentSrcDoc({
        cssText: `${docxPayload.css}\n${THUMB_PROSE_CSS}\n.cf-docx-thumb-box { width:${Math.round(docxPayload.width * docScale)}px; overflow:hidden; }\n.cf-docx-thumb-scale { transform:scale(${docScale.toFixed(4)}); transform-origin:top left; }`,
        bodyHtml: `<div class="cf-thumb-wrap"><div class="cf-docx-thumb-box"><div class="cf-docx-thumb-scale">${docxPayload.html}</div></div></div>`,
      });
    }
    if ((kind === "odt" || kind === "rtf") && htmlPage) {
      return buildSandboxedDocumentSrcDoc({
        cssText: `${THUMB_PROSE_CSS}\n.cf-doc-thumb-box { width:${Math.round(htmlPage.width * htmlScale)}px; overflow:hidden; }\n.cf-doc-thumb-sheet { width:${htmlPage.width}px; min-height:1056px; padding:64px; background:#fff; color:#0f172a; box-shadow:0 4px 12px rgba(15,23,42,0.16); transform:scale(${htmlScale.toFixed(4)}); transform-origin:top left; }`,
        bodyHtml: `<div class="cf-thumb-wrap"><div class="cf-doc-thumb-box"><div class="cf-doc-thumb-sheet"><div class="cf-doc-prose">${htmlPage.html}</div></div></div></div>`,
      });
    }
    return null;
  }, [status, kind, docxPayload, htmlPage, docScale, htmlScale]);

  return (
    <div
      ref={containerRef}
      aria-label={`Vista previa de ${fileName}`}
      className={`relative w-full h-full overflow-hidden flex items-center justify-center select-none pointer-events-none ${
        kind === "spreadsheet" ? "bg-white" : "bg-[#E8EAED]"
      }`}
    >
      {status === "error" ? (
        <div className="w-full h-full bg-[#0D1017] flex items-center justify-center">
          <FileIcon extension={extension} mimeType={mimeType} className="w-9 h-9" />
        </div>
      ) : (
        <>
          <div className="w-full h-full flex items-center justify-center transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]">
            {(kind === "docx" || kind === "odt" || kind === "rtf") &&
              sandboxThumbSrcDoc && (
                <iframe
                  title={`Miniatura de ${fileName}`}
                  sandbox=""
                  tabIndex={-1}
                  srcDoc={sandboxThumbSrcDoc}
                  className="w-full h-full border-0 pointer-events-none"
                />
              )}

            {kind === "spreadsheet" && sheet && (
              <div className="w-full h-full overflow-hidden bg-white p-0">
                <table className="w-full border-collapse table-fixed text-[9px] leading-tight text-slate-900">
                  <thead>
                    <tr className="bg-[#F1F3F5] text-slate-500">
                      <th className="w-5 border-b border-r border-slate-300 py-0.5 text-center font-mono">
                        #
                      </th>
                      {sheet.colWidths.slice(0, 6).map((_, cIdx) => (
                        <th
                          key={cIdx}
                          className="border-b border-r border-slate-300 px-1 py-0.5 text-center font-mono font-medium"
                        >
                          {colLabel(cIdx)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.slice(0, 9).map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td className="border-b border-r border-slate-300 bg-[#F8FAFC] py-0.5 text-center font-mono text-slate-400">
                          {rIdx + 1}
                        </td>
                        {row.slice(0, 6).map((cell, cIdx) => {
                          if (cell.hidden) return null;
                          return (
                            <td
                              key={cIdx}
                              style={{
                                backgroundColor: cell.bg ?? "#FFFFFF",
                                color: cell.color ?? "#111827",
                                fontWeight: cell.bold ? 700 : 400,
                                textAlign: cell.align,
                              }}
                              className="border-b border-r border-slate-200 px-1 py-0.5 truncate"
                            >
                              {cell.value}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {kind === "presentation" && pptx && pptx.slides[0] && (
              <div
                style={{
                  width: Math.round(pptx.width * pptScale),
                  height: Math.round(pptx.height * pptScale),
                }}
                className="relative rounded-sm overflow-hidden shadow-md ring-1 ring-slate-900/10 bg-white"
              >
                <SlideCanvas
                  slide={pptx.slides[0]}
                  width={pptx.width}
                  height={pptx.height}
                  scale={pptScale}
                />
              </div>
            )}
          </div>

          {status === "loading" && (
            <div className="absolute inset-0 bg-[#0E121C] flex items-center justify-center">
              <div className="w-5 h-5 rounded-full border-2 border-blue-500/60 border-t-transparent animate-spin" />
            </div>
          )}
        </>
      )}

      <span
        className={`absolute bottom-2 left-2 rounded-md ${badge.bg} px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white shadow`}
      >
        {badge.label}
      </span>
    </div>
  );
}
