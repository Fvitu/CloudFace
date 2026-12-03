"use client";

import React, { useEffect, useRef, useState } from "react";
import { parseOdtDocument } from "@/lib/vault/odt-parser";
import { parsePptxPresentation, PptxPresentation } from "@/lib/vault/pptx-parser";
import { parseRtfToHtml } from "@/lib/vault/rtf-parser";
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

export function OfficeFirstPageThumbnail({
  kind,
  data,
  fileName,
  extension,
  mimeType,
}: OfficeFirstPageThumbnailProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const docxStyleRef = useRef<HTMLDivElement>(null);
  const docxBodyRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({
    w: 220,
    h: 138,
  });
  const [docxPageW, setDocxPageW] = useState(794);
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
            useBase64URL: true,
            className: "cf-docx-thumb",
          };
          const arrayBuffer = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer;
          const doc = await parseAsync(arrayBuffer, opts);
          if (cancelled) return;

          // Trim body children to only the first page worth of blocks for fast thumbnails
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
          const bodyHost = docxBodyRef.current;
          const styleHost = docxStyleRef.current;
          if (!bodyHost || !styleHost) return;
          bodyHost.innerHTML = "";
          styleHost.innerHTML = "";

          let appendedFirstSection = false;
          for (const n of nodes) {
            if (n.nodeName === "STYLE") {
              styleHost.appendChild(n);
            } else if (
              !appendedFirstSection &&
              n instanceof HTMLElement &&
              n.tagName === "SECTION"
            ) {
              n.style.background = "#ffffff";
              n.style.color = "#000000";
              n.style.boxShadow = "0 4px 12px rgba(15,23,42,0.18)";
              bodyHost.appendChild(n);
              appendedFirstSection = true;
            }
          }
          if (!appendedFirstSection) {
            for (const n of nodes) {
              if (n.nodeName !== "STYLE") {
                bodyHost.appendChild(n);
                break;
              }
            }
          }

          requestAnimationFrame(() => {
            if (cancelled || !docxBodyRef.current) return;
            const sec = docxBodyRef.current.querySelector("section");
            const w = sec?.offsetWidth || docxBodyRef.current.scrollWidth || 794;
            setDocxPageW(w);
            setStatus("ready");
          });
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
          const html = parseRtfToHtml(data);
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
  const docScale = Math.max(0.15, (boxSize.w * 0.86) / docxPageW);
  const htmlScale = htmlPage
    ? Math.max(0.15, (boxSize.w * 0.86) / htmlPage.width)
    : 0.24;
  const pptScale = pptx
    ? Math.min(
        (boxSize.w * 0.9) / pptx.width,
        (boxSize.h * 0.9) / pptx.height
      )
    : 0.16;

  return (
    <div
      ref={containerRef}
      aria-label={`Vista previa de ${fileName}`}
      className={`relative w-full h-full overflow-hidden flex items-center justify-center select-none pointer-events-none ${
        kind === "spreadsheet" ? "bg-white" : "bg-[#E8EAED]"
      }`}
    >
      <div ref={docxStyleRef} className="hidden" aria-hidden="true" />

      {status === "error" ? (
        <div className="w-full h-full bg-[#0D1017] flex items-center justify-center">
          <FileIcon extension={extension} mimeType={mimeType} className="w-9 h-9" />
        </div>
      ) : (
        <>
          <div className="w-full h-full flex items-center justify-center transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.04]">
          {kind === "docx" && (
            <div
              className={`w-full h-full flex justify-center pt-2 overflow-hidden transition-opacity duration-200 ${
                status === "ready" ? "opacity-100" : "opacity-0"
              }`}
            >
              <div
                style={{
                  width: Math.round(docxPageW * docScale),
                  height: boxSize.h,
                  overflow: "hidden",
                }}
              >
                <div
                  ref={docxBodyRef}
                  style={{
                    transform: `scale(${docScale})`,
                    transformOrigin: "top left",
                  }}
                  className="cf-docx-host"
                />
              </div>
            </div>
          )}

          {(kind === "odt" || kind === "rtf") && htmlPage && (
            <div className="w-full h-full flex justify-center pt-2 overflow-hidden">
              <div
                style={{
                  width: Math.round(htmlPage.width * htmlScale),
                  height: boxSize.h,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: htmlPage.width,
                    minHeight: 1056,
                    padding: 64,
                    transform: `scale(${htmlScale})`,
                    transformOrigin: "top left",
                  }}
                  className="bg-white text-slate-900 shadow-md"
                >
                  <div
                    className="cf-doc-prose text-[11pt]"
                    dangerouslySetInnerHTML={{ __html: htmlPage.html }}
                  />
                </div>
              </div>
            </div>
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
