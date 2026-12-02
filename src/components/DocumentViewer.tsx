"use client";

import React, { useEffect, useRef, useState } from "react";
import { FileWarning, Moon, Sun, ZoomIn, ZoomOut } from "lucide-react";
import { parseOdtToHtml, parseRtfToText } from "@/lib/vault/document-preview";

interface DocumentViewerProps {
  kind: "docx" | "odt" | "rtf";
  data: Uint8Array;
  fileName: string;
  onContentReady?: (content: { html?: string; text?: string }) => void;
}

export function DocumentViewer({
  kind,
  data,
  fileName,
  onContentReady,
}: DocumentViewerProps) {
  const docxHostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [plainText, setPlainText] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [darkPaper, setDarkPaper] = useState(false);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        if (kind === "docx") {
          const { renderAsync } = await import("docx-preview");
          if (cancelled) return;
          const host = docxHostRef.current;
          if (!host) return;
          host.innerHTML = "";
          const arrayBuffer = data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer;
          await renderAsync(arrayBuffer, host, undefined, {
            inWrapper: false,
            ignoreWidth: false,
            ignoreHeight: false,
            breakPages: true,
            useBase64URL: true,
            className: "cf-docx",
          });
          if (cancelled) return;
          setHtml(null);
          setPlainText(null);
          setError(null);
          setLoading(false);
          onContentReady?.({ html: host.innerHTML });
          return;
        }

        if (kind === "odt") {
          const resultHtml = await parseOdtToHtml(data);
          if (cancelled) return;
          setHtml(resultHtml);
          setPlainText(null);
          setError(null);
          setLoading(false);
          onContentReady?.({ html: resultHtml });
        } else {
          const text = await Promise.resolve(parseRtfToText(data));
          if (cancelled) return;
          setHtml(null);
          setPlainText(text || "(Documento vacío)");
          setError(null);
          setLoading(false);
          onContentReady?.({ text: text || "" });
        }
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
      <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <span className="text-xs font-medium text-[#94A3B8] uppercase tracking-wider">
          {kind === "docx"
            ? "Documento Word (.docx)"
            : kind === "odt"
              ? "OpenDocument (.odt)"
              : "Rich Text (.rtf)"}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(60, z - 10))}
            title="Alejar"
            aria-label="Alejar"
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-mono text-[#CBD5E1] w-11 text-center">
            {zoom}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(160, z + 10))}
            title="Acercar"
            aria-label="Acercar"
            className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          {kind !== "docx" && (
            <>
              <div className="h-4 w-px bg-[#23293B] mx-1" />
              <button
                type="button"
                onClick={() => setDarkPaper((d) => !d)}
                title={darkPaper ? "Fondo claro" : "Fondo oscuro"}
                aria-label={darkPaper ? "Fondo claro" : "Fondo oscuro"}
                className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
              >
                {darkPaper ? (
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5" />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Document Page Surface */}
      <div className="relative flex-1 min-h-0 overflow-auto rounded-2xl border border-[#23293B] bg-[#0B0E16]/85 p-4 sm:p-8 shadow-2xl">
        {loading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0B0E16]/80 backdrop-blur-sm">
            <div className="w-7 h-7 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
            <p className="text-sm text-[#CBD5E1]">Renderizando documento...</p>
          </div>
        )}

        {kind === "docx" ? (
          <div className="flex justify-center">
            <div
              ref={docxHostRef}
              style={{
                zoom: `${zoom}%`,
              }}
              className="cf-docx-host flex flex-col items-center gap-6 text-slate-900"
            />
          </div>
        ) : (
          <div
            style={{ fontSize: `${zoom}%` }}
            className={`mx-auto max-w-3xl rounded-xl p-6 sm:p-10 shadow-xl transition-colors ${
              darkPaper
                ? "bg-[#151926] text-[#E2E8F0] border border-[#23293B]"
                : "bg-white text-slate-900"
            }`}
          >
            {html !== null ? (
              <div
                className={`cf-doc-prose ${darkPaper ? "cf-doc-prose-dark" : ""}`}
                // Sanitized via DOMPurify in parseOdtToHtml
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <pre className="whitespace-pre-wrap break-words font-sans text-[0.95em] leading-relaxed">
                {plainText}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
