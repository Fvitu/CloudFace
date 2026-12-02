"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileWarning,
  Presentation,
  StickyNote,
} from "lucide-react";
import {
  parsePptxPresentation,
  PptxElement,
  PptxPresentation,
} from "@/lib/vault/document-preview";

interface PresentationViewerProps {
  data: Uint8Array;
  fileName: string;
}

function SlideElementView({ el }: { el: PptxElement }) {
  if (el.type === "image") {
    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={el.src}
          alt=""
          className="w-full h-full object-fill select-none pointer-events-none"
        />
      </div>
    );
  }

  if (el.type === "table") {
    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          overflow: "hidden",
        }}
      >
        <table className="w-full h-full border-collapse table-fixed">
          {el.colWidths.length > 0 && (
            <colgroup>
              {el.colWidths.map((w, idx) => (
                <col key={idx} style={{ width: w }} />
              ))}
            </colgroup>
          )}
          <tbody>
            {el.rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {row.map((cell, cIdx) => (
                  <td
                    key={cIdx}
                    style={{
                      background: cell.fill,
                      color: cell.color,
                      fontWeight: cell.bold ? 700 : 400,
                      fontSize: cell.fontSizePx ?? 14,
                      textAlign: cell.align ?? "left",
                      border: "1px solid rgba(148, 163, 184, 0.35)",
                      padding: "6px 10px",
                      verticalAlign: "middle",
                    }}
                  >
                    {cell.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const justifyContent =
    el.verticalAlign === "middle"
      ? "center"
      : el.verticalAlign === "bottom"
        ? "flex-end"
        : "flex-start";

  const borderRadius =
    el.shapeKind === "ellipse"
      ? "9999px"
      : el.shapeKind === "roundRect"
        ? "12px"
        : undefined;

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
        background: el.fill,
        border: el.stroke
          ? `${el.stroke.width}px solid ${el.stroke.color}`
          : undefined,
        borderRadius,
        paddingTop: el.padding.top,
        paddingRight: el.padding.right,
        paddingBottom: el.padding.bottom,
        paddingLeft: el.padding.left,
        display: "flex",
        flexDirection: "column",
        justifyContent,
        overflow: "hidden",
        boxSizing: "border-box",
      }}
    >
      {el.paragraphs.map((p, pIdx) => (
        <div
          key={pIdx}
          style={{
            textAlign: p.align,
            marginTop: p.spaceBeforePx,
            marginBottom: p.spaceAfterPx,
            lineHeight: 1.2,
            wordBreak: "break-word",
          }}
        >
          {p.bullet && (
            <span
              style={{
                marginRight: 8,
                fontSize: p.runs[0]?.fontSizePx ?? 18,
                color: p.runs[0]?.color,
              }}
            >
              {p.bullet}
            </span>
          )}
          {p.runs.map((run, rIdx) => (
            <span
              key={rIdx}
              style={{
                fontSize: run.fontSizePx,
                fontFamily: run.fontFamily
                  ? `"${run.fontFamily}", sans-serif`
                  : undefined,
                fontWeight: run.bold ? 700 : 400,
                fontStyle: run.italic ? "italic" : "normal",
                textDecoration: run.underline ? "underline" : "none",
                color: run.color,
              }}
            >
              {run.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

export function PresentationViewer({ data, fileName }: PresentationViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [presentation, setPresentation] = useState<PptxPresentation | null>(
    null
  );
  const [currentIdx, setCurrentIdx] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const [scale, setScale] = useState(0.65);

  useEffect(() => {
    let cancelled = false;

    parsePptxPresentation(data)
      .then((parsed) => {
        if (cancelled) return;
        setPresentation(parsed);
        setCurrentIdx(0);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : `No se pudo abrir la presentación ${fileName}.`
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data, fileName]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !presentation) return;

    const updateScale = () => {
      const availW = Math.max(240, el.clientWidth - 32);
      const availH = Math.max(180, el.clientHeight - 32);
      const next = Math.min(
        availW / presentation.width,
        availH / presentation.height,
        1.15
      );
      setScale(Math.max(0.2, next));
    };

    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, [presentation]);

  if (loading) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col items-center gap-3 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <div className="w-7 h-7 rounded-full border-2 border-orange-500 border-t-transparent animate-spin" />
        <p className="text-sm text-[#CBD5E1]">Renderizando diapositivas...</p>
      </div>
    );
  }

  if (error || !presentation || presentation.slides.length === 0) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <FileWarning className="w-8 h-8 text-amber-400 mx-auto" />
        <p className="text-sm font-medium text-[#F1F5F9]">
          No se pudo leer la presentación
        </p>
        <p className="text-xs text-[#94A3B8]">
          {error ?? "No se encontraron diapositivas."}
        </p>
      </div>
    );
  }

  const slides = presentation.slides;
  const slide = slides[currentIdx] ?? slides[0];
  const scaledW = Math.round(presentation.width * scale);
  const scaledH = Math.round(presentation.height * scale);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-6xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2.5 min-h-0"
    >
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          <Presentation className="w-4 h-4 text-orange-400" />
          <span className="font-mono text-[#F1F5F9]">
            Diapositiva {currentIdx + 1} / {slides.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {slide.notes && (
            <button
              type="button"
              onClick={() => setShowNotes((s) => !s)}
              className={`cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                showNotes
                  ? "bg-orange-500/20 text-orange-300 border border-orange-500/30"
                  : "border border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
              }`}
            >
              <StickyNote className="w-3.5 h-3.5" />
              <span>Notas</span>
            </button>
          )}
          <button
            type="button"
            disabled={currentIdx === 0}
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            aria-label="Diapositiva anterior"
            className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] disabled:opacity-40 p-1.5 text-[#CBD5E1] cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={currentIdx === slides.length - 1}
            onClick={() =>
              setCurrentIdx((i) => Math.min(slides.length - 1, i + 1))
            }
            aria-label="Diapositiva siguiente"
            className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] disabled:opacity-40 p-1.5 text-[#CBD5E1] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Positioned Slide Stage */}
      <div
        ref={stageRef}
        className="flex-1 min-h-0 overflow-auto rounded-2xl border border-[#23293B] bg-[#0B0E16]/85 p-4 flex flex-col items-center justify-center gap-3"
      >
        <div
          style={{ width: scaledW, height: scaledH }}
          className="relative rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10 shrink-0"
        >
          <div
            style={{
              width: presentation.width,
              height: presentation.height,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
              background: slide.background,
              backgroundImage: slide.backgroundImage
                ? `url(${slide.backgroundImage})`
                : undefined,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
            className="relative overflow-hidden"
          >
            {slide.elements.map((el, idx) => (
              <SlideElementView key={idx} el={el} />
            ))}
          </div>
        </div>

        {showNotes && slide.notes && (
          <div className="w-full max-w-4xl rounded-xl border border-orange-500/25 bg-[#151926]/95 p-4 text-xs text-[#CBD5E1] whitespace-pre-wrap shrink-0">
            <p className="font-medium text-orange-300 mb-1">
              Notas del orador
            </p>
            {slide.notes}
          </div>
        )}
      </div>

      {/* Slide Strip */}
      {slides.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto px-1 py-0.5 shrink-0">
          {slides.map((s, idx) => (
            <button
              key={s.number}
              type="button"
              onClick={() => setCurrentIdx(idx)}
              className={`cf-press rounded-lg px-2.5 py-1 text-xs font-mono whitespace-nowrap cursor-pointer transition-colors ${
                idx === currentIdx
                  ? "bg-orange-600 text-white"
                  : "border border-[#23293B] bg-[#10131C] text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233]"
              }`}
            >
              #{s.number}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
