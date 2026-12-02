import { getFileCategory, isTextEditable } from "./formatters";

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

function sanitizeHtml(html: string): string {
  if (typeof window === "undefined") return html;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const createDOMPurify = require("dompurify");
  const purifier =
    typeof createDOMPurify === "function"
      ? createDOMPurify(window)
      : createDOMPurify.default?.(window) ?? createDOMPurify;
  if (typeof purifier?.sanitize === "function") {
    return purifier.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ["target", "rel"],
    });
  }
  return html;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export type {
  PptxElement,
  PptxImageElement,
  PptxParagraph,
  PptxPresentation,
  PptxShapeElement,
  PptxSlide,
  PptxTableCell,
  PptxTableElement,
  PptxTextRun,
} from "./pptx-parser";
export { parsePptxPresentation } from "./pptx-parser";

export async function parseOdtToHtml(bytes: Uint8Array): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const contentFile = zip.file("content.xml");
  if (!contentFile) {
    throw new Error("El archivo ODT no contiene content.xml válido.");
  }
  const xml = await contentFile.async("string");
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");

  const body =
    doc.getElementsByTagName("office:text")[0] ?? doc.documentElement;
  const parts: string[] = [];

  for (const child of Array.from(body.children)) {
    const tag = child.tagName;
    if (tag === "text:h") {
      const level = Math.min(
        6,
        Math.max(1, Number(child.getAttribute("text:outline-level")) || 2)
      );
      const text = (child.textContent ?? "").trim();
      if (text) {
        parts.push(`<h${level}>${escapeHtml(text)}</h${level}>`);
      }
    } else if (tag === "text:p") {
      const text = (child.textContent ?? "").trim();
      parts.push(text ? `<p>${escapeHtml(text)}</p>` : "<p><br /></p>");
    } else if (tag === "text:list") {
      const items = Array.from(child.getElementsByTagName("text:p"))
        .map((p) => (p.textContent ?? "").trim())
        .filter(Boolean)
        .map((t) => `<li>${escapeHtml(t)}</li>`)
        .join("");
      if (items) parts.push(`<ul>${items}</ul>`);
    } else if (tag === "table:table") {
      const rows = Array.from(child.getElementsByTagName("table:table-row"))
        .map((row) => {
          const cells = Array.from(
            row.getElementsByTagName("table:table-cell")
          )
            .map((c) => `<td>${escapeHtml((c.textContent ?? "").trim())}</td>`)
            .join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      if (rows) parts.push(`<table><tbody>${rows}</tbody></table>`);
    }
  }

  return sanitizeHtml(parts.join("\n") || "<p>(Documento vacío)</p>");
}

const RTF_SKIP_DESTINATIONS = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "header",
  "footer",
  "headerl",
  "headerr",
  "headerf",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
  "xe",
  "tc",
  "rxe",
  "bkmkstart",
  "bkmkend",
  "xmlopen",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
]);

/**
 * Decodes an RTF byte stream into readable plain text in the browser.
 */
export function parseRtfToText(bytes: Uint8Array): string {
  const input = new TextDecoder("latin1").decode(bytes);
  const stack: Array<{ uc: number; skip: boolean }> = [];
  let uc = 1;
  let skip = false;
  let skipChars = 0;
  let out = "";
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === "{") {
      stack.push({ uc, skip });
      i++;
      if (input.slice(i, i + 2) === "\\*") {
        skip = true;
        i += 2;
      }
      continue;
    }

    if (ch === "}") {
      const prev = stack.pop();
      if (prev) {
        uc = prev.uc;
        skip = prev.skip;
      }
      skipChars = 0;
      i++;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      i++;
      continue;
    }

    if (ch === "\\") {
      i++;
      if (i >= input.length) break;
      const next = input[i];

      if (next === "\\" || next === "{" || next === "}") {
        if (!skip) out += next;
        i++;
        continue;
      }
      if (next === "~") {
        if (!skip) out += " ";
        i++;
        continue;
      }
      if (next === "-" || next === "_") {
        if (!skip && next === "_") out += "-";
        i++;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 1, i + 3);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          if (!skip && skipChars === 0) {
            out += String.fromCharCode(code);
          } else if (skipChars > 0) {
            skipChars--;
          }
          i += 3;
          continue;
        }
      }

      const match = /^[a-zA-Z]+(-?\d+)? ?/.exec(input.slice(i));
      if (match) {
        const full = match[0];
        const word = full.replace(/(-?\d+)? ?$/, "");
        const param = match[1] !== undefined ? Number(match[1]) : null;
        i += full.length;

        if (RTF_SKIP_DESTINATIONS.has(word)) {
          skip = true;
          continue;
        }
        if (word === "uc" && param !== null) {
          uc = Math.max(0, param);
          continue;
        }
        if (word === "u" && param !== null) {
          if (!skip) {
            const codePoint = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codePoint);
          }
          skipChars = uc;
          continue;
        }
        if (word === "par" || word === "line") {
          if (!skip) out += "\n";
          continue;
        }
        if (word === "tab") {
          if (!skip) out += "\t";
          continue;
        }
        if (word === "emdash") {
          if (!skip) out += "—";
          continue;
        }
        if (word === "endash") {
          if (!skip) out += "–";
          continue;
        }
        if (word === "lquote" || word === "rquote") {
          if (!skip) out += "'";
          continue;
        }
        if (word === "ldblquote" || word === "rdblquote") {
          if (!skip) out += '"';
          continue;
        }
        continue;
      }

      i++;
      continue;
    }

    if (skipChars > 0) {
      skipChars--;
      i++;
      continue;
    }

    if (!skip) {
      out += ch;
    }
    i++;
  }

  return out.replace(/\n{3,}/g, "\n\n").trim();
}

export interface SpreadsheetCell {
  value: string;
  isNumeric: boolean;
  bg?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  rowSpan?: number;
  colSpan?: number;
  hidden?: boolean;
}

export interface SpreadsheetSheet {
  name: string;
  rows: SpreadsheetCell[][];
  colWidths: number[];
  totalRows: number;
  totalCols: number;
  truncated: boolean;
}

export interface SpreadsheetData {
  sheets: SpreadsheetSheet[];
}

const MAX_PREVIEW_ROWS = 1000;
const MAX_PREVIEW_COLS = 50;

function normalizeArgb(rgb: unknown): string | undefined {
  if (typeof rgb !== "string") return undefined;
  const clean = rgb.replace(/^#/, "").trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean}`;
  if (/^[0-9a-fA-F]{8}$/.test(clean)) {
    // ARGB -> #RRGGBB (ignore fully transparent 00)
    if (clean.startsWith("00")) return undefined;
    return `#${clean.slice(2)}`;
  }
  return undefined;
}

export async function parseSpreadsheet(
  bytes: Uint8Array
): Promise<SpreadsheetData> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(bytes, { type: "array", cellStyles: true });

  const sheets: SpreadsheetSheet[] = workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const ref = sheet["!ref"];
    const range = ref
      ? XLSX.utils.decode_range(ref)
      : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };

    const totalRows = Math.max(0, range.e.r - range.s.r + 1);
    const totalCols = Math.max(0, range.e.c - range.s.c + 1);
    const cappedRows = Math.min(totalRows, MAX_PREVIEW_ROWS);
    const cappedCols = Math.min(totalCols, MAX_PREVIEW_COLS);

    const colMeta = sheet["!cols"] ?? [];
    const colWidths: number[] = Array.from({ length: cappedCols }, (_, c) => {
      const meta = colMeta[range.s.c + c];
      if (meta?.wpx) return Math.min(360, Math.max(64, Math.round(meta.wpx)));
      if (meta?.wch) return Math.min(360, Math.max(64, Math.round(meta.wch * 8.5)));
      return 120;
    });

    const mergeStartMap = new Map<string, { rowSpan: number; colSpan: number }>();
    const mergeHiddenSet = new Set<string>();
    for (const m of sheet["!merges"] ?? []) {
      const r0 = m.s.r - range.s.r;
      const c0 = m.s.c - range.s.c;
      const r1 = Math.min(cappedRows - 1, m.e.r - range.s.r);
      const c1 = Math.min(cappedCols - 1, m.e.c - range.s.c);
      if (r0 < 0 || c0 < 0 || r0 >= cappedRows || c0 >= cappedCols) continue;
      mergeStartMap.set(`${r0}:${c0}`, {
        rowSpan: Math.max(1, r1 - r0 + 1),
        colSpan: Math.max(1, c1 - c0 + 1),
      });
      for (let rr = r0; rr <= r1; rr++) {
        for (let cc = c0; cc <= c1; cc++) {
          if (rr !== r0 || cc !== c0) mergeHiddenSet.add(`${rr}:${cc}`);
        }
      }
    }

    const rows: SpreadsheetCell[][] = [];
    for (let r = 0; r < cappedRows; r++) {
      const rowCells: SpreadsheetCell[] = [];
      for (let c = 0; c < cappedCols; c++) {
        const key = `${r}:${c}`;
        if (mergeHiddenSet.has(key)) {
          rowCells.push({ value: "", isNumeric: false, hidden: true });
          continue;
        }
        const addr = XLSX.utils.encode_cell({
          r: range.s.r + r,
          c: range.s.c + c,
        });
        const cell = sheet[addr] as
          | {
              v?: unknown;
              w?: string;
              t?: string;
              s?: {
                fill?: { fgColor?: { rgb?: string } };
                font?: {
                  bold?: boolean;
                  italic?: boolean;
                  color?: { rgb?: string };
                };
                alignment?: { horizontal?: string };
              };
            }
          | undefined;

        const value =
          cell?.w !== undefined
            ? cell.w
            : cell?.v !== undefined && cell?.v !== null
              ? String(cell.v)
              : "";
        const isNumeric = cell?.t === "n";
        const bg = normalizeArgb(cell?.s?.fill?.fgColor?.rgb);
        const color = normalizeArgb(cell?.s?.font?.color?.rgb);
        const bold = Boolean(cell?.s?.font?.bold);
        const italic = Boolean(cell?.s?.font?.italic);
        const hAlign = cell?.s?.alignment?.horizontal;
        const align: SpreadsheetCell["align"] =
          hAlign === "center" || hAlign === "right" || hAlign === "left"
            ? hAlign
            : isNumeric
              ? "right"
              : "left";

        const merge = mergeStartMap.get(key);
        rowCells.push({
          value,
          isNumeric,
          bg,
          color,
          bold,
          italic,
          align,
          rowSpan: merge?.rowSpan,
          colSpan: merge?.colSpan,
        });
      }
      rows.push(rowCells);
    }

    return {
      name,
      rows,
      colWidths,
      totalRows,
      totalCols,
      truncated: totalRows > MAX_PREVIEW_ROWS || totalCols > MAX_PREVIEW_COLS,
    };
  });

  return { sheets };
}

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
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);

  const entries: ZipEntryInfo[] = [];
  zip.forEach((relativePath, entry) => {
    const cleanPath = relativePath.replace(/\/$/, "");
    if (!cleanPath) return;
    const segments = cleanPath.split("/");
    const name = segments[segments.length - 1] || cleanPath;
    // JSZip stores internal _data with uncompressedSize / compressedSize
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
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const file = zip.file(entryPath);
  if (!file) {
    throw new Error("No se encontró el archivo dentro del comprimido.");
  }
  return file.async("uint8array");
}
