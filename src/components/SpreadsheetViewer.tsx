"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FileWarning,
  Search,
  Table2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { sanitizeCssValue } from "@/lib/vault/sanitize";
import {
  parseSpreadsheet,
  SpreadsheetCell,
  SpreadsheetData,
} from "@/lib/vault/xlsx-parser";
import { useI18n } from "./SettingsContext";

interface SpreadsheetViewerProps {
  data: Uint8Array;
  fileName: string;
  onContentReady?: (content: { html?: string }) => void;
}

function columnLabel(index: number): string {
  let label = "";
  let n = index;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

function isDarkHex(hex: string): boolean {
  const clean = hex.replace(/^#/, "");
  if (clean.length < 6) return false;
  const num = Number.parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(num)) return false;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.45;
}

function escapeHtml(val: string): string {
  return val
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildPrintableSheetHtml(
  sheetName: string,
  rows: SpreadsheetCell[][]
): string {
  const trs = rows
    .map((row) => {
      const tds = row
        .map((cell) => {
          if (cell.hidden) return "";
          const styles: string[] = [];
          if (cell.bg) styles.push(`background:${sanitizeCssValue(cell.bg)}`);
          if (cell.color) styles.push(`color:${sanitizeCssValue(cell.color)}`);
          if (cell.bold) styles.push("font-weight:700");
          if (cell.italic) styles.push("font-style:italic");
          if (cell.align) styles.push(`text-align:${sanitizeCssValue(cell.align)}`);
          if (cell.borders?.top) styles.push(`border-top:${sanitizeCssValue(cell.borders.top)}`);
          if (cell.borders?.right) styles.push(`border-right:${sanitizeCssValue(cell.borders.right)}`);
          if (cell.borders?.bottom) styles.push(`border-bottom:${sanitizeCssValue(cell.borders.bottom)}`);
          if (cell.borders?.left) styles.push(`border-left:${sanitizeCssValue(cell.borders.left)}`);
          const rs = cell.rowSpan && cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : "";
          const cs = cell.colSpan && cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : "";
          const st = styles.length > 0 ? ` style="${styles.join(";")}"` : "";
          return `<td${rs}${cs}${st}>${escapeHtml(cell.value)}</td>`;
        })
        .join("");
      return `<tr>${tds}</tr>`;
    })
    .join("");
  return `<h2 style="font-size:14px;margin:0 0 10px;color:#111827">${escapeHtml(sheetName)}</h2><table style="font-size:11px">${trs}</table>`;
}

export function SpreadsheetViewer({
  data,
  fileName,
  onContentReady,
}: SpreadsheetViewerProps) {
  const { m, t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workbook, setWorkbook] = useState<SpreadsheetData | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(100);
  const [selectedCell, setSelectedCell] = useState<{ r: number; c: number }>({
    r: 0,
    c: 0,
  });

  useEffect(() => {
    let cancelled = false;

    Promise.resolve()
      .then(() => {
        if (cancelled) return;
        setLoading(true);
        setError(null);
        return parseSpreadsheet(data);
      })
      .then((parsed) => {
        if (cancelled || !parsed) return;
        setWorkbook(parsed);
        setActiveSheet(0);
        setSelectedCell({ r: 0, c: 0 });
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : t(m.preview.spreadsheet.errRead, { fileName })
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data, fileName]);

  const currentSheet = workbook?.sheets[activeSheet] ?? null;

  useEffect(() => {
    if (!currentSheet || !onContentReady) return;
    onContentReady({
      html: buildPrintableSheetHtml(currentSheet.name, currentSheet.rows),
    });
  }, [currentSheet, onContentReady]);

  const filteredRows = useMemo(() => {
    if (!currentSheet) return [];
    const q = query.trim().toLowerCase();
    const list = currentSheet.rows
      .map((cells, idx) => ({ idx, cells }))
      .filter(({ idx }) => !currentSheet.hiddenRows?.[idx]);
    if (!q) return list;
    return list.filter(({ cells }) =>
      cells.some((cell) => cell.value.toLowerCase().includes(q))
    );
  }, [currentSheet, query]);

  // Precompute sticky offsets for frozen rows/cols
  const freezeTopOffsets = useMemo(() => {
    if (!currentSheet || currentSheet.freezeRows <= 0 || query.trim()) return [];
    const offsets: number[] = [];
    let acc = 24; // column header height
    for (let r = 0; r < currentSheet.freezeRows; r++) {
      offsets[r] = acc;
      if (!currentSheet.hiddenRows?.[r]) {
        acc += currentSheet.rowHeights[r] ?? 21;
      }
    }
    return offsets;
  }, [currentSheet, query]);

  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  useEffect(() => {
    const el = gridScrollRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 600);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight || 600);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeSheet, workbook]);

  const freezeLeftOffsets = useMemo(() => {
    if (!currentSheet || currentSheet.freezeCols <= 0) return [];
    const offsets: number[] = [];
    let acc = 46; // row number column width
    for (let c = 0; c < currentSheet.freezeCols; c++) {
      offsets[c] = acc;
      if (!currentSheet.hiddenCols?.[c]) {
        acc += currentSheet.colWidths[c] ?? 96;
      }
    }
    return offsets;
  }, [currentSheet]);

  const scale = zoom / 100;
  const freezeRowsCount = query.trim() ? 0 : currentSheet?.freezeRows ?? 0;

  const { visibleRows, topSpacerPx, bottomSpacerPx } = useMemo(() => {
    if (filteredRows.length <= 100) {
      return { visibleRows: filteredRows, topSpacerPx: 0, bottomSpacerPx: 0 };
    }
    const frozenPart: typeof filteredRows = [];
    const bodyPart: typeof filteredRows = [];
    for (const row of filteredRows) {
      if (row.idx < freezeRowsCount) frozenPart.push(row);
      else bodyPart.push(row);
    }

    const effectiveScrollTop = Math.max(0, scrollTop / Math.max(0.25, scale) - 24);
    const effectiveViewH = viewportHeight / Math.max(0.25, scale);
    const overscan = 25;

    let acc = 0;
    let startIdx = 0;
    let endIdx = bodyPart.length;
    let foundStart = false;
    const cumHeights: number[] = new Array(bodyPart.length + 1);
    cumHeights[0] = 0;

    for (let i = 0; i < bodyPart.length; i++) {
      const h = currentSheet?.rowHeights[bodyPart[i].idx] ?? 21;
      if (!foundStart && acc + h >= effectiveScrollTop) {
        startIdx = Math.max(0, i - overscan);
        foundStart = true;
      }
      acc += h;
      cumHeights[i + 1] = acc;
      if (foundStart && acc >= effectiveScrollTop + effectiveViewH) {
        endIdx = Math.min(bodyPart.length, i + 1 + overscan);
        for (let j = i + 1; j < bodyPart.length; j++) {
          cumHeights[j + 1] =
            cumHeights[j] + (currentSheet?.rowHeights[bodyPart[j].idx] ?? 21);
        }
        break;
      }
    }

    const totalBodyHeight = cumHeights[bodyPart.length] ?? 0;
    const topPx = cumHeights[startIdx] ?? 0;
    const bottomPx = Math.max(0, totalBodyHeight - (cumHeights[endIdx] ?? totalBodyHeight));

    return {
      visibleRows: [...frozenPart, ...bodyPart.slice(startIdx, endIdx)],
      topSpacerPx: topPx,
      bottomSpacerPx: bottomPx,
    };
  }, [filteredRows, freezeRowsCount, scrollTop, viewportHeight, scale, currentSheet]);

  if (loading) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col items-center gap-3 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <div className="w-7 h-7 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <p className="text-sm text-[#CBD5E1]">{m.preview.spreadsheet.loading}</p>
      </div>
    );
  }

  if (error || !workbook || workbook.sheets.length === 0) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <FileWarning className="w-8 h-8 text-amber-400 mx-auto" />
        <p className="text-sm font-medium text-[#F1F5F9]">
          {m.preview.spreadsheet.errOpenTitle}
        </p>
        <p className="text-xs text-[#94A3B8]">
          {error ?? m.preview.spreadsheet.errNoValidSheets}
        </p>
      </div>
    );
  }

  const colCount = currentSheet?.colWidths.length ?? 0;
  const activeCellObj =
    currentSheet?.rows[selectedCell.r]?.[selectedCell.c] ?? null;
  const activeCellRef = `${columnLabel(selectedCell.c)}${selectedCell.r + 1}`;
  const formulaBarText =
    activeCellObj?.formula ?? activeCellObj?.value ?? "";

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-6xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2 min-h-0"
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          <Table2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            {t(m.preview.spreadsheet.dimensions, {
              rows: currentSheet?.totalRows ?? 0,
              cols: currentSheet?.totalCols ?? 0,
            })}
          </span>
          {currentSheet?.truncated && (
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
              {m.preview.spreadsheet.truncatedBadge}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(70, z - 10))}
              title={m.preview.spreadsheet.zoomOut}
              aria-label={m.preview.spreadsheet.zoomOut}
              className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs font-mono text-[#CBD5E1] w-10 text-center tabular-nums">
              {zoom}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(150, z + 10))}
              title={m.preview.spreadsheet.zoomIn}
              aria-label={m.preview.spreadsheet.zoomIn}
              className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233] cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="relative w-44 sm:w-56">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={m.preview.spreadsheet.searchPlaceholder}
              className="w-full rounded-lg border border-[#23293B] bg-[#0B0E15] pl-8 pr-3 py-1 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Authentic Light Excel Window Frame */}
      <div className="flex-1 min-h-0 flex flex-col rounded-2xl border border-slate-300/60 bg-white text-slate-900 shadow-2xl overflow-hidden">
        {/* Excel Formula Bar */}
        <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#F8FAFC] border-b border-slate-200 text-xs shrink-0">
          <div className="w-16 shrink-0 rounded border border-slate-300 bg-white px-2 py-0.5 text-center font-mono text-[11px] font-semibold text-slate-700">
            {activeCellRef}
          </div>
          <span className="font-serif italic text-slate-400 text-sm select-none px-1">
            fx
          </span>
          <div className="flex-1 min-w-0 rounded border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-[11px] text-slate-800 truncate">
            {formulaBarText || <span className="text-slate-300">—</span>}
          </div>
        </div>

        {/* Light-mode Spreadsheet Grid */}
        <div
          ref={gridScrollRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="cf-excel-grid-scroll flex-1 min-h-0 overflow-auto bg-white"
        >
          {colCount === 0 ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-500">
              {m.preview.spreadsheet.emptySheet}
            </div>
          ) : (
            <div
              style={{
                transform: scale === 1 ? undefined : `scale(${scale})`,
                transformOrigin: "top left",
              }}
              className="relative inline-block min-w-full"
            >
              {/* Embedded Drawing Images */}
              {currentSheet?.images?.map((img, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={i}
                  src={img.src}
                  alt=""
                  style={{
                    position: "absolute",
                    left: 46 + img.leftPx,
                    top: 24 + img.topPx,
                    width: img.widthPx,
                    height: img.heightPx,
                    zIndex: 15,
                    pointerEvents: "none",
                  }}
                />
              ))}

              <table
                style={{
                  fontFamily:
                    'Calibri, "Segoe UI", system-ui, -apple-system, sans-serif',
                }}
                className="border-collapse table-fixed text-left bg-white text-slate-900"
              >
                <colgroup>
                  <col style={{ width: 46 }} />
                  {currentSheet?.colWidths.map((w, idx) =>
                    currentSheet.hiddenCols?.[idx] ? null : (
                      <col key={idx} style={{ width: w }} />
                    )
                  )}
                </colgroup>
                <thead>
                  <tr style={{ height: 24 }}>
                    <th className="sticky top-0 left-0 z-30 border-b border-r border-slate-300 bg-[#F1F3F5] px-1 text-center font-mono text-[11px] text-slate-500 select-none">
                      {/* Corner cell */}
                    </th>
                    {Array.from({ length: colCount }, (_, c) => {
                      if (currentSheet?.hiddenCols?.[c]) return null;
                      const isColActive = selectedCell.c === c;
                      const isFrozenCol =
                        currentSheet &&
                        c < currentSheet.freezeCols &&
                        freezeLeftOffsets[c] !== undefined;
                      return (
                        <th
                          key={c}
                          style={
                            isFrozenCol
                              ? { left: freezeLeftOffsets[c] }
                              : undefined
                          }
                          className={`sticky top-0 ${
                            isFrozenCol ? "z-30" : "z-20"
                          } border-b border-r border-slate-300 px-2 py-0.5 text-[11px] font-semibold text-center select-none ${
                            isColActive
                              ? "bg-[#E2F0E8] text-[#107C41] border-b-2 border-b-[#107C41]"
                              : "bg-[#F1F3F5] text-slate-600"
                          }`}
                        >
                          {columnLabel(c)}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {topSpacerPx > 0 && (
                    <tr aria-hidden="true" style={{ height: topSpacerPx }}>
                      <td colSpan={colCount + 1} />
                    </tr>
                  )}
                  {visibleRows.map(({ idx, cells }) => {
                    const rowHeight = currentSheet?.rowHeights[idx] ?? 21;
                    const isRowActive = selectedCell.r === idx;
                    const isFrozenRow =
                      currentSheet &&
                      idx < currentSheet.freezeRows &&
                      freezeTopOffsets[idx] !== undefined;

                    return (
                      <tr key={idx} style={{ height: rowHeight }}>
                        <td
                          style={
                            isFrozenRow
                              ? { top: freezeTopOffsets[idx] }
                              : undefined
                          }
                          className={`sticky left-0 ${
                            isFrozenRow ? "z-25" : "z-10"
                          } border-b border-r border-slate-300 px-1.5 text-center font-mono text-[11px] select-none ${
                            isRowActive
                              ? "bg-[#E2F0E8] text-[#107C41] font-semibold border-r-2 border-r-[#107C41]"
                              : "bg-[#F8FAFC] text-slate-500"
                          }`}
                        >
                          {idx + 1}
                        </td>
                        {cells.map((cell, cIdx) => {
                          if (cell.hidden && !query) return null;
                          if (currentSheet?.hiddenCols?.[cIdx]) return null;

                          const isSelected =
                            selectedCell.r === idx && selectedCell.c === cIdx;
                          const isFrozenCell =
                            isFrozenRow ||
                            (currentSheet &&
                              cIdx < currentSheet.freezeCols &&
                              freezeLeftOffsets[cIdx] !== undefined);

                          const defaultGridBorder = currentSheet?.showGridLines
                            ? "1px solid #E2E8F0"
                            : "1px solid transparent";

                          const resolvedColor =
                            cell.color ??
                            (cell.bg && isDarkHex(cell.bg)
                              ? "#FFFFFF"
                              : "#111827");

                          const textDecorations: string[] = [];
                          if (cell.underline) textDecorations.push("underline");
                          if (cell.strike) textDecorations.push("line-through");

                          const stickyStyle: React.CSSProperties = {};
                          if (isFrozenRow) {
                            stickyStyle.position = "sticky";
                            stickyStyle.top = freezeTopOffsets[idx];
                          }
                          if (
                            currentSheet &&
                            cIdx < currentSheet.freezeCols &&
                            freezeLeftOffsets[cIdx] !== undefined
                          ) {
                            stickyStyle.position = "sticky";
                            stickyStyle.left = freezeLeftOffsets[cIdx];
                          }

                          return (
                            <td
                              key={cIdx}
                              onClick={() =>
                                setSelectedCell({ r: idx, c: cIdx })
                              }
                              rowSpan={!query ? cell.rowSpan : undefined}
                              colSpan={!query ? cell.colSpan : undefined}
                              style={{
                                ...stickyStyle,
                                zIndex: isFrozenCell ? 18 : undefined,
                                backgroundColor:
                                  cell.bg ??
                                  (isFrozenCell ? "#FFFFFF" : "#FFFFFF"),
                                color: resolvedColor,
                                fontWeight: cell.bold ? 700 : 400,
                                fontStyle: cell.italic ? "italic" : "normal",
                                textDecoration:
                                  textDecorations.length > 0
                                    ? textDecorations.join(" ")
                                    : undefined,
                                fontSize: cell.fontSize
                                  ? `${cell.fontSize}pt`
                                  : "10.5pt",
                                fontFamily: cell.fontFamily
                                  ? `"${cell.fontFamily}", Calibri, sans-serif`
                                  : undefined,
                                textAlign: cell.align,
                                verticalAlign: cell.vAlign ?? "bottom",
                                paddingLeft: cell.indent
                                  ? `${6 + cell.indent * 10}px`
                                  : "6px",
                                paddingRight: "6px",
                                paddingTop: "2px",
                                paddingBottom: "2px",
                                borderTop:
                                  cell.borders?.top ?? defaultGridBorder,
                                borderRight:
                                  cell.borders?.right ?? defaultGridBorder,
                                borderBottom:
                                  cell.borders?.bottom ?? defaultGridBorder,
                                borderLeft:
                                  cell.borders?.left ?? defaultGridBorder,
                                outline: isSelected
                                  ? "2px solid #107C41"
                                  : undefined,
                                outlineOffset: isSelected ? "-2px" : undefined,
                              }}
                              className={`${
                                cell.wrapText
                                  ? "whitespace-pre-wrap break-words"
                                  : "whitespace-nowrap overflow-hidden text-ellipsis"
                              } cursor-cell select-text`}
                            >
                              {cell.runs && cell.runs.length > 0
                                ? cell.runs.map((run, rIdx) => {
                                    const rDec: string[] = [];
                                    if (run.underline) rDec.push("underline");
                                    if (run.strike) rDec.push("line-through");
                                    return (
                                      <span
                                        key={rIdx}
                                        style={{
                                          fontWeight: run.bold ? 700 : undefined,
                                          fontStyle: run.italic
                                            ? "italic"
                                            : undefined,
                                          textDecoration:
                                            rDec.length > 0
                                              ? rDec.join(" ")
                                              : undefined,
                                          color: run.color,
                                          fontSize: run.fontSize
                                            ? `${run.fontSize}pt`
                                            : undefined,
                                          fontFamily: run.fontFamily
                                            ? `"${run.fontFamily}", Calibri, sans-serif`
                                            : undefined,
                                        }}
                                      >
                                        {run.text}
                                      </span>
                                    );
                                  })
                                : cell.value}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  {bottomSpacerPx > 0 && (
                    <tr aria-hidden="true" style={{ height: bottomSpacerPx }}>
                      <td colSpan={colCount + 1} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Excel Bottom Sheet Tabs Bar */}
        <div className="flex items-center gap-1 overflow-x-auto px-3 py-1.5 bg-[#F1F3F5] border-t border-slate-300 shrink-0">
          {workbook.sheets.map((sheet, idx) => {
            const isActive = idx === activeSheet;
            return (
              <button
                key={`${sheet.name}-${idx}`}
                type="button"
                onClick={() => {
                  setActiveSheet(idx);
                  setSelectedCell({ r: 0, c: 0 });
                }}
                style={{
                  borderBottomColor: isActive
                    ? sheet.tabColor ?? "#107C41"
                    : sheet.tabColor ?? "transparent",
                }}
                className={`cf-press px-3 py-1 text-xs font-medium whitespace-nowrap cursor-pointer rounded-t-md border-b-2 transition-colors ${
                  isActive
                    ? "bg-white text-[#107C41] font-semibold shadow-xs border-x border-t border-slate-300"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/60"
                }`}
              >
                {sheet.name}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
