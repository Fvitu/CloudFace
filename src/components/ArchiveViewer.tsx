"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Download,
  FileArchive,
  File as FileIconOutline,
  FileWarning,
  Folder,
  Search,
} from "lucide-react";
import {
  extractZipEntryBytes,
  parseZipEntries,
  ZipEntryInfo,
} from "@/lib/vault/document-preview";
import { formatBytes } from "@/lib/vault/formatters";
import { toast } from "@/lib/toast";
import { useI18n } from "./SettingsContext";

interface ArchiveViewerProps {
  data: Uint8Array;
  fileName: string;
}

export function ArchiveViewer({ data, fileName }: ArchiveViewerProps) {
  const { m, t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<ZipEntryInfo[]>([]);
  const [query, setQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(150);
  const [extractingPath, setExtractingPath] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    parseZipEntries(data)
      .then((list) => {
        if (cancelled) return;
        setEntries(list);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : `No se pudo leer el comprimido ${fileName}.`
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data, fileName]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.path.toLowerCase().includes(q));
  }, [entries, query]);

  const stats = useMemo(() => {
    let files = 0;
    let folders = 0;
    let totalSize = 0;
    for (const e of entries) {
      if (e.isDir) folders++;
      else {
        files++;
        totalSize += e.size;
      }
    }
    return { files, folders, totalSize };
  }, [entries]);

  async function handleExtractEntry(entry: ZipEntryInfo) {
    if (entry.isDir || extractingPath) return;
    setExtractingPath(entry.path);
    try {
      const extracted = await extractZipEntryBytes(data, entry.path);
      const copy = new Uint8Array(extracted.byteLength);
      copy.set(extracted);
      const blob = new Blob([copy], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      toast.error(m.preview.archive.errExtractTitle, {
        description:
          err instanceof Error
            ? err.message
            : m.preview.archive.errExtractDesc,
      });
    } finally {
      setExtractingPath(null);
    }
  }

  if (loading) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col items-center gap-3 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <div className="w-7 h-7 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" />
        <p className="text-sm text-[#CBD5E1]">{m.preview.archive.readingArchive}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <FileWarning className="w-8 h-8 text-amber-400 mx-auto" />
        <p className="text-sm font-medium text-[#F1F5F9]">
          No se pudo abrir el comprimido
        </p>
        <p className="text-xs text-[#94A3B8]">{error}</p>
      </div>
    );
  }

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-4xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2.5 min-h-0"
    >
      {/* Header / Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          <FileArchive className="w-4 h-4 text-amber-400" />
          <span>
            {stats.files} archivos · {stats.folders} carpetas ·{" "}
            {formatBytes(stats.totalSize)} descomprimidos
          </span>
        </div>
        <div className="relative w-full sm:w-60">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar dentro del archivo..."
            className="w-full rounded-lg border border-[#23293B] bg-[#0B0E15] pl-8 pr-3 py-1 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Entry List */}
      <div className="flex-1 min-h-0 overflow-auto rounded-2xl border border-[#23293B] bg-[#0D1017]/95 divide-y divide-[#23293B]/60 shadow-2xl">
        {filtered.length === 0 ? (
          <div className="h-full flex items-center justify-center p-8 text-sm text-[#94A3B8]">
            No hay elementos que coincidan.
          </div>
        ) : (
          <>
            {filtered.slice(0, visibleLimit).map((entry) => (
              <div
                key={entry.path}
                className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[#1C2233]/50 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {entry.isDir ? (
                    <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <FileIconOutline className="w-4 h-4 text-[#94A3B8] shrink-0" />
                  )}
                  <span className="text-xs font-mono text-[#E2E8F0] truncate">
                    {entry.path}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {!entry.isDir && (
                    <>
                      <span className="text-[11px] font-mono text-[#94A3B8]">
                        {formatBytes(entry.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleExtractEntry(entry)}
                        disabled={extractingPath === entry.path}
                        title={`Extraer ${entry.name}`}
                        aria-label={`Extraer ${entry.name}`}
                        className="cf-press cf-btn inline-flex items-center gap-1 rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-2 py-1 text-[11px] text-[#CBD5E1] hover:text-white cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span className="hidden sm:inline">{m.preview.archive.extractBtn}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
            {filtered.length > visibleLimit && (
              <div className="p-3 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 250)}
                  className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] px-3 py-1.5 text-xs text-[#CBD5E1] cursor-pointer"
                >
                  {t(m.preview.archive.showMore, {
                    count: filtered.length - visibleLimit,
                  })}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
