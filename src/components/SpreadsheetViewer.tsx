"use client";

import React, { useEffect, useMemo, useState } from "react";
import { FileWarning, Search, Table2 } from "lucide-react";
import {
  parseSpreadsheet,
  SpreadsheetData,
} from "@/lib/vault/document-preview";

interface SpreadsheetViewerProps {
  data: Uint8Array;
  fileName: string;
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

function isLightColor(hex: string): boolean {
  const clean = hex.replace(/^#/, "");
  if (clean.length < 6) return false;
  const num = Number.parseInt(clean.slice(0, 6), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
}

export function SpreadsheetViewer({ data, fileName }: SpreadsheetViewerProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workbook, setWorkbook] = useState<SpreadsheetData | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;

    parseSpreadsheet(data)
      .then((parsed) => {
        if (cancelled) return;
        setWorkbook(parsed);
        setActiveSheet(0);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : `No se pudo leer la hoja de cálculo ${fileName}.`
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data, fileName]);

  const currentSheet = workbook?.sheets[activeSheet] ?? null;

  const filteredRows = useMemo(() => {
    if (!currentSheet) return [];
    const q = query.trim().toLowerCase();
    if (!q) {
      return currentSheet.rows.map((cells, idx) => ({ idx, cells }));
    }
    return currentSheet.rows
      .map((cells, idx) => ({ idx, cells }))
      .filter(({ cells }) =>
        cells.some((cell) => cell.value.toLowerCase().includes(q))
      );
  }, [currentSheet, query]);

  if (loading) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col items-center gap-3 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <div className="w-7 h-7 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <p className="text-sm text-[#CBD5E1]">Cargando hoja de cálculo...</p>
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
          No se pudo abrir la hoja de cálculo
        </p>
        <p className="text-xs text-[#94A3B8]">
          {error ?? "El archivo no contiene hojas válidas."}
        </p>
      </div>
    );
  }

  const colCount = currentSheet?.colWidths.length ?? 0;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-6xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2.5 min-h-0"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          <Table2 className="w-4 h-4 text-emerald-400" />
          <span>
            {currentSheet?.totalRows ?? 0} filas × {currentSheet?.totalCols ?? 0}{" "}
            columnas
          </span>
          {currentSheet?.truncated && (
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
              Vista previa limitada a 1,000 × 50
            </span>
          )}
        </div>

        <div className="relative w-full sm:w-60">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filtrar filas..."
            className="w-full rounded-lg border border-[#23293B] bg-[#0B0E15] pl-8 pr-3 py-1 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Grid Table */}
      <div className="flex-1 min-h-0 overflow-auto rounded-2xl border border-[#23293B] bg-[#0D1017]/95 shadow-2xl">
        {colCount === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-[#94A3B8]">
            Esta hoja está vacía.
          </div>
        ) : (
          <table className="border-collapse text-xs text-left table-fixed">
            <colgroup>
              <col style={{ width: 48 }} />
              {currentSheet?.colWidths.map((w, idx) => (
                <col key={idx} style={{ width: w }} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-[#151926] text-[#94A3B8]">
              <tr>
                <th className="sticky left-0 z-20 w-12 border-b border-r border-[#23293B] bg-[#151926] px-2 py-1.5 text-center font-mono text-[11px]">
                  #
                </th>
                {Array.from({ length: colCount }, (_, c) => (
                  <th
                    key={c}
                    className="border-b border-r border-[#23293B] px-3 py-1.5 font-mono text-[11px] font-medium text-center"
                  >
                    {columnLabel(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map(({ idx, cells }) => (
                <tr
                  key={idx}
                  className={
                    idx === 0 && !query
                      ? "bg-[#151926]/70 font-medium text-[#F1F5F9]"
                      : "hover:bg-[#1C2233]/50 text-[#CBD5E1]"
                  }
                >
                  <td className="sticky left-0 border-b border-r border-[#23293B] bg-[#10131C] px-2 py-1.5 text-center font-mono text-[11px] text-[#64748B]">
                    {idx + 1}
                  </td>
                  {cells.map((cell, cIdx) => {
                    if (cell.hidden && !query) return null;
                    const resolvedColor =
                      cell.color ??
                      (cell.bg && isLightColor(cell.bg)
                        ? "#0F172A"
                        : undefined);
                    return (
                      <td
                        key={cIdx}
                        rowSpan={!query ? cell.rowSpan : undefined}
                        colSpan={!query ? cell.colSpan : undefined}
                        style={{
                          backgroundColor: cell.bg,
                          color: resolvedColor,
                          fontWeight: cell.bold ? 600 : undefined,
                          fontStyle: cell.italic ? "italic" : undefined,
                          textAlign: cell.align,
                        }}
                        className="border-b border-r border-[#23293B]/70 px-3 py-1.5 whitespace-pre-wrap break-words align-middle"
                      >
                        {cell.value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Sheet Tabs */}
      {workbook.sheets.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto px-1 py-0.5 shrink-0">
          {workbook.sheets.map((sheet, idx) => (
            <button
              key={sheet.name}
              type="button"
              onClick={() => setActiveSheet(idx)}
              className={`cf-press rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                idx === activeSheet
                  ? "bg-blue-600 text-white"
                  : "border border-[#23293B] bg-[#10131C] text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233]"
              }`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
