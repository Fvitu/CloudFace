import { getFileCategory, isTextEditable } from "./formatters";
import { parseOdtDocument } from "./odt-parser";

export type PreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "text"
  | "docx"
  | "odt"
  | "rtf"
  | "spreadsheet"
  | "presentation"
  | "archive"
  | "unsupported";

const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xlsm", "xlsb", "xls", "ods"]);
const ZIP_ARCHIVE_EXTENSIONS = new Set(["zip", "jar", "epub"]);

export function getPreviewKind(
  extension: string,
  mimeType: string
): PreviewKind {
  const ext = extension.toLowerCase().replace(/^\./, "");

  if (ext === "docx") return "docx";
  if (ext === "odt") return "odt";
  if (ext === "rtf") return "rtf";
  if (SPREADSHEET_EXTENSIONS.has(ext)) return "spreadsheet";
  if (ext === "pptx") return "presentation";
  if (ZIP_ARCHIVE_EXTENSIONS.has(ext)) return "archive";

  if (isTextEditable(ext, mimeType)) return "text";

  const category = getFileCategory(ext, mimeType);
  if (
    category === "image" ||
    category === "video" ||
    category === "audio" ||
    category === "pdf"
  ) {
    return category;
  }

  return "unsupported";
}

export type { OdtParsedDocument } from "./odt-parser";
export { parseOdtDocument } from "./odt-parser";

export async function parseOdtToHtml(bytes: Uint8Array): Promise<string> {
  const doc = await parseOdtDocument(bytes);
  return doc.html;
}

export { parseRtfToHtml, parseRtfToText } from "./rtf-parser";

export type {
  SpreadsheetBorders,
  SpreadsheetCell,
  SpreadsheetData,
  SpreadsheetImage,
  SpreadsheetRichRun,
  SpreadsheetSheet,
} from "./xlsx-parser";
export { parseSpreadsheet } from "./xlsx-parser";

export type {
  PptxChartElement,
  PptxChartSeries,
  PptxElement,
  PptxImageElement,
  PptxParagraph,
  PptxPresentation,
  PptxShapeElement,
  PptxSlide,
  PptxStroke,
  PptxTableCell,
  PptxTableElement,
  PptxTextRun,
} from "./pptx-parser";
export { parsePptxPresentation } from "./pptx-parser";

export interface ZipEntryInfo {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  date: string | null;
}

export async function parseZipEntries(
  bytes: Uint8Array
): Promise<ZipEntryInfo[]> {
  const { safeLoadZip } = await import("./safe-zip");
  const zip = await safeLoadZip(bytes);

  const entries: ZipEntryInfo[] = [];
  zip.forEach((relativePath, entry) => {
    const cleanPath = relativePath.replace(/\/$/, "");
    if (!cleanPath) return;
    const segments = cleanPath.split("/");
    const name = segments[segments.length - 1] || cleanPath;
    const internal = entry as unknown as {
      _data?: { uncompressedSize?: number; compressedSize?: number };
    };
    entries.push({
      path: relativePath,
      name,
      isDir: entry.dir,
      size: internal._data?.uncompressedSize ?? 0,
      compressedSize: internal._data?.compressedSize ?? 0,
      date: entry.date ? entry.date.toISOString() : null,
    });
  });

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.path.localeCompare(b.path, "es");
  });

  return entries;
}

export async function extractZipEntryBytes(
  bytes: Uint8Array,
  entryPath: string
): Promise<Uint8Array> {
  const { safeLoadZip, safeReadZipEntryBytes } = await import("./safe-zip");
  const zip = await safeLoadZip(bytes);
  const file = zip.file(entryPath);
  if (!file) {
    throw new Error("No se encontró el archivo dentro del comprimido.");
  }
  return safeReadZipEntryBytes(file);
}
