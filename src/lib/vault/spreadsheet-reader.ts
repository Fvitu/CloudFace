import { safeLoadZip, safeReadZipEntryText } from "./safe-zip";

export interface RawCellAddress {
  r: number;
  c: number;
}

export interface RawMergeRange {
  s: RawCellAddress;
  e: RawCellAddress;
}

export interface RawColMeta {
  wch?: number;
  wpx?: number;
  hidden?: boolean;
}

export interface RawRowMeta {
  hpt?: number;
  hpx?: number;
  hidden?: boolean;
}

export interface RawCellData {
  v?: string | number | boolean;
  w?: string;
  t?: "n" | "s" | "b" | "e";
  f?: string;
  z?: string;
}

export interface RawSheetData {
  name: string;
  totalRows: number;
  totalCols: number;
  cols: Map<number, RawColMeta>;
  rowsMeta: Map<number, RawRowMeta>;
  merges: RawMergeRange[];
  cells: Map<string, RawCellData>;
}

export interface RawWorkbookData {
  sheets: RawSheetData[];
}

export function encodeCellAddress(r: number, c: number): string {
  let col = "";
  let n = c + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return `${col}${r + 1}`;
}

export function decodeCellAddress(ref: string): RawCellAddress | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const colStr = match[1].toUpperCase();
  const rowNum = parseInt(match[2], 10);
  if (!Number.isFinite(rowNum) || rowNum < 1) return null;
  let col = 0;
  for (let i = 0; i < colStr.length; i++) {
    col = col * 26 + (colStr.charCodeAt(i) - 64);
  }
  return { r: rowNum - 1, c: col - 1 };
}

export function decodeRangeRef(ref: string): RawMergeRange | null {
  const parts = ref.split(":");
  const s = decodeCellAddress(parts[0] ?? "");
  if (!s) return null;
  const e = parts[1] ? decodeCellAddress(parts[1]) : s;
  if (!e) return null;
  return { s, e };
}

const BUILTIN_NUM_FMTS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  45: "mm:ss",
  49: "@",
};

function isDateFormatCode(fmt: string | undefined): boolean {
  if (!fmt) return false;
  const stripped = fmt.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  return /[ymdhsa]/i.test(stripped) && !/^[0#.,%E+-]+$/i.test(stripped);
}

function formatExcelSerialDate(serial: number, date1904: boolean, fmt?: string): string {
  const epochOffset = date1904 ? 24107 : 25569;
  const utcMs = Math.round((serial - epochOffset) * 86400 * 1000);
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return String(serial);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  if (fmt && /[hs]/i.test(fmt) && !/[yd]/i.test(fmt)) {
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const min = String(d.getUTCMinutes()).padStart(2, "0");
    return `${hh}:${min}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

function formatNumericValue(num: number, fmt?: string, date1904 = false): string {
  if (!Number.isFinite(num)) return String(num);
  if (!fmt || fmt === "General" || fmt === "@") return String(num);
  if (isDateFormatCode(fmt) && num >= 0 && num < 2958466) {
    return formatExcelSerialDate(num, date1904, fmt);
  }
  if (fmt.includes("%")) {
    const decimalsMatch = /\.([0#]+)/.exec(fmt);
    const decimals = decimalsMatch ? decimalsMatch[1].length : 0;
    return `${(num * 100).toFixed(decimals)}%`;
  }
  const decimalsMatch = /\.([0#]+)/.exec(fmt);
  const decimals = decimalsMatch ? decimalsMatch[1].length : 0;
  if (fmt.includes(",") || decimals > 0) {
    return num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  return String(num);
}

function isZipHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

function isLegacyCfbHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function parseDelimitedText(
  bytes: Uint8Array,
  maxRows: number,
  maxCols: number
): RawWorkbookData {
  const text = new TextDecoder().decode(bytes);
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const delimiter =
    tabCount >= semiCount && tabCount >= commaCount && tabCount > 0
      ? "\t"
      : semiCount > commaCount
        ? ";"
        : ",";

  const cells = new Map<string, RawCellData>();
  let row = 0;
  let col = 0;
  let maxColSeen = 0;
  let field = "";
  let inQuotes = false;

  const pushCell = () => {
    if (row < maxRows && col < maxCols) {
      const trimmed = field.trim();
      const num = trimmed !== "" ? Number(trimmed) : NaN;
      const isNum = trimmed !== "" && Number.isFinite(num);
      const addr = encodeCellAddress(row, col);
      cells.set(addr, {
        v: isNum ? num : field,
        w: field,
        t: isNum ? "n" : "s",
      });
    }
    if (col + 1 > maxColSeen) maxColSeen = col + 1;
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
      col++;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      pushCell();
      row++;
      col = 0;
      if (row >= maxRows) break;
    } else {
      field += ch;
    }
  }

  if (row < maxRows && (field.length > 0 || col > 0)) {
    pushCell();
    row++;
  }

  return {
    sheets: [
      {
        name: "Hoja 1",
        totalRows: row,
        totalCols: Math.min(maxCols, maxColSeen),
        cols: new Map(),
        rowsMeta: new Map(),
        merges: [],
        cells,
      },
    ],
  };
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const res: Element[] = [];
  const all = root.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === localName || el.tagName === localName) {
      res.push(el);
    }
  }
  return res;
}

async function parseOdsSpreadsheet(
  zip: Awaited<ReturnType<typeof safeLoadZip>>,
  options: { firstSheetOnly?: boolean; maxRows: number; maxCols: number }
): Promise<RawWorkbookData> {
  const contentFile = zip.file("content.xml");
  if (!contentFile) {
    throw new Error("El archivo ODS no contiene content.xml válido.");
  }
  if (typeof DOMParser === "undefined") {
    throw new Error("DOMParser no disponible para leer ODS.");
  }

  const xmlText = await safeReadZipEntryText(contentFile);
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const tables = getElementsByLocalName(doc, "table");
  const targetTables = options.firstSheetOnly ? tables.slice(0, 1) : tables;

  const sheets: RawSheetData[] = targetTables.map((table, idx) => {
    const name = table.getAttribute("table:name") || `Hoja ${idx + 1}`;
    const cells = new Map<string, RawCellData>();
    const merges: RawMergeRange[] = [];
    const cols = new Map<number, RawColMeta>();
    const rowsMeta = new Map<number, RawRowMeta>();

    let r = 0;
    let maxColSeen = 0;
    for (const child of Array.from(table.children)) {
      if (child.localName !== "table-row") continue;
      if (r >= options.maxRows) break;

      const repeatRows = Math.min(
        options.maxRows - r,
        Math.max(1, parseInt(child.getAttribute("table:number-rows-repeated") ?? "1", 10) || 1)
      );

      let c = 0;
      const rowValues: Array<{
        colSpan: number;
        rowSpan: number;
        cellData: RawCellData | null;
      }> = [];

      for (const cellEl of Array.from(child.children)) {
        if (
          cellEl.localName !== "table-cell" &&
          cellEl.localName !== "covered-table-cell"
        ) {
          continue;
        }
        if (c >= options.maxCols) break;

        const repeatCols = Math.min(
          options.maxCols - c,
          Math.max(
            1,
            parseInt(cellEl.getAttribute("table:number-columns-repeated") ?? "1", 10) || 1
          )
        );

        const colSpan = Math.max(
          1,
          parseInt(cellEl.getAttribute("table:number-columns-spanned") ?? "1", 10) || 1
        );
        const rowSpan = Math.max(
          1,
          parseInt(cellEl.getAttribute("table:number-rows-spanned") ?? "1", 10) || 1
        );

        const valType = cellEl.getAttribute("office:value-type");
        const rawNum = cellEl.getAttribute("office:value");
        const rawBool = cellEl.getAttribute("office:boolean-value");
        const textParts = Array.from(cellEl.children)
          .filter((p) => p.localName === "p")
          .map((p) => p.textContent ?? "");
        const textVal = textParts.join("\n");

        let cellData: RawCellData | null = null;
        if (valType === "float" || valType === "currency" || valType === "percentage") {
          const num = rawNum !== null ? Number(rawNum) : Number(textVal);
          if (Number.isFinite(num)) {
            cellData = { v: num, w: textVal || String(num), t: "n" };
          }
        } else if (valType === "boolean") {
          const b = rawBool === "true" || textVal.toUpperCase() === "TRUE";
          cellData = { v: b, w: b ? "TRUE" : "FALSE", t: "b" };
        } else if (textVal) {
          cellData = { v: textVal, w: textVal, t: "s" };
        }

        // Skip trailing empty repeated cells
        const isEmpty = !cellData && colSpan === 1 && rowSpan === 1;
        if (isEmpty && repeatCols > 32) {
          c += repeatCols;
          continue;
        }

        for (let k = 0; k < repeatCols; k++) {
          rowValues.push({ colSpan, rowSpan, cellData });
          c++;
        }
      }

      // Skip huge trailing empty row repeats
      if (rowValues.every((v) => !v.cellData) && repeatRows > 8) {
        r += repeatRows;
        continue;
      }

      for (let rr = 0; rr < repeatRows; rr++) {
        let cc = 0;
        for (const item of rowValues) {
          if (cc >= options.maxCols) break;
          if (item.cellData) {
            cells.set(encodeCellAddress(r, cc), item.cellData);
            if (cc + 1 > maxColSeen) maxColSeen = cc + 1;
          }
          if (item.colSpan > 1 || item.rowSpan > 1) {
            merges.push({
              s: { r, c: cc },
              e: {
                r: r + item.rowSpan - 1,
                c: cc + item.colSpan - 1,
              },
            });
            if (cc + item.colSpan > maxColSeen) maxColSeen = cc + item.colSpan;
          }
          cc++;
        }
        r++;
      }
    }

    return {
      name,
      totalRows: r,
      totalCols: Math.min(options.maxCols, maxColSeen),
      cols,
      rowsMeta,
      merges,
      cells,
    };
  });

  return { sheets };
}

export async function readWorkbookNative(
  bytes: Uint8Array,
  options?: { firstSheetOnly?: boolean; maxRows?: number; maxCols?: number }
): Promise<RawWorkbookData> {
  const maxRows = options?.maxRows ?? 500;
  const maxCols = options?.maxCols ?? 50;

  if (isLegacyCfbHeader(bytes)) {
    throw new Error(
      "El formato binario heredado (.xls) no está soportado en la vista previa segura. Descargá el archivo para abrirlo."
    );
  }

  if (!isZipHeader(bytes)) {
    return parseDelimitedText(bytes, maxRows, maxCols);
  }

  const zip = await safeLoadZip(bytes);

  if (zip.file("xl/workbook.bin")) {
    throw new Error(
      "El formato binario (.xlsb) no está soportado en la vista previa segura. Descargá el archivo para abrirlo."
    );
  }

  if (zip.file("mimetype")) {
    const mime = (await safeReadZipEntryText(zip.file("mimetype")!)).trim();
    if (mime.includes("opendocument.spreadsheet")) {
      return parseOdsSpreadsheet(zip, {
        firstSheetOnly: options?.firstSheetOnly,
        maxRows,
        maxCols,
      });
    }
  }

  const workbookFile = zip.file("xl/workbook.xml");
  if (!workbookFile) {
    if (zip.file("content.xml")) {
      return parseOdsSpreadsheet(zip, {
        firstSheetOnly: options?.firstSheetOnly,
        maxRows,
        maxCols,
      });
    }
    throw new Error("No se encontró un libro de cálculo válido.");
  }

  if (typeof DOMParser === "undefined") {
    throw new Error("DOMParser no disponible en este entorno.");
  }

  const parser = new DOMParser();
  const wbDoc = parser.parseFromString(
    await safeReadZipEntryText(workbookFile),
    "application/xml"
  );

  const wbPr = getElementsByLocalName(wbDoc, "workbookPr")[0];
  const date1904 = wbPr?.getAttribute("date1904") === "1" || wbPr?.getAttribute("date1904") === "true";

  // Rels
  const relMap = new Map<string, string>();
  const wbRelsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (wbRelsFile) {
    const relDoc = parser.parseFromString(
      await safeReadZipEntryText(wbRelsFile),
      "application/xml"
    );
    for (const rel of getElementsByLocalName(relDoc, "Relationship")) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      if (id && target) {
        relMap.set(
          id,
          target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`
        );
      }
    }
  }

  // Shared strings
  const sharedStrings: string[] = [];
  const sstFile = zip.file("xl/sharedStrings.xml");
  if (sstFile) {
    const sstDoc = parser.parseFromString(
      await safeReadZipEntryText(sstFile),
      "application/xml"
    );
    for (const si of getElementsByLocalName(sstDoc, "si")) {
      const tNodes = getElementsByLocalName(si, "t");
      sharedStrings.push(tNodes.map((t) => t.textContent ?? "").join(""));
    }
  }

  // Number formats from styles.xml
  const customNumFmts = new Map<number, string>();
  const xfNumFmtIds: number[] = [];
  const stylesFile = zip.file("xl/styles.xml");
  if (stylesFile) {
    const stylesDoc = parser.parseFromString(
      await safeReadZipEntryText(stylesFile),
      "application/xml"
    );
    for (const nf of getElementsByLocalName(stylesDoc, "numFmt")) {
      const id = parseInt(nf.getAttribute("numFmtId") ?? "", 10);
      const code = nf.getAttribute("formatCode");
      if (Number.isFinite(id) && code) {
        customNumFmts.set(id, code);
      }
    }
    const cellXfsEl = getElementsByLocalName(stylesDoc, "cellXfs")[0];
    if (cellXfsEl) {
      for (const xf of Array.from(cellXfsEl.children)) {
        const nfId = parseInt(xf.getAttribute("numFmtId") ?? "0", 10);
        xfNumFmtIds.push(Number.isFinite(nfId) ? nfId : 0);
      }
    }
  }

  const sheetEls = getElementsByLocalName(wbDoc, "sheet");
  const targetSheetEls = options?.firstSheetOnly
    ? sheetEls.slice(0, 1)
    : sheetEls;

  const sheets: RawSheetData[] = [];
  for (let idx = 0; idx < targetSheetEls.length; idx++) {
    const sheetEl = targetSheetEls[idx];
    const name = sheetEl.getAttribute("name") || `Hoja ${idx + 1}`;
    const rId =
      sheetEl.getAttribute("r:id") ??
      sheetEl.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id"
      ) ??
      "";
    const sheetPath = relMap.get(rId) ?? `xl/worksheets/sheet${idx + 1}.xml`;
    const sheetFile = zip.file(sheetPath);

    const cols = new Map<number, RawColMeta>();
    const rowsMeta = new Map<number, RawRowMeta>();
    const merges: RawMergeRange[] = [];
    const cells = new Map<string, RawCellData>();
    let totalRows = 0;
    let totalCols = 0;

    if (sheetFile) {
      const sheetDoc = parser.parseFromString(
        await safeReadZipEntryText(sheetFile),
        "application/xml"
      );

      const dimEl = getElementsByLocalName(sheetDoc, "dimension")[0];
      const dimRef = dimEl?.getAttribute("ref");
      if (dimRef) {
        const dimRange = decodeRangeRef(dimRef);
        if (dimRange) {
          totalRows = Math.max(totalRows, dimRange.e.r + 1);
          totalCols = Math.max(totalCols, dimRange.e.c + 1);
        }
      }

      for (const colEl of getElementsByLocalName(sheetDoc, "col")) {
        const min = parseInt(colEl.getAttribute("min") ?? "1", 10) - 1;
        const max = parseInt(colEl.getAttribute("max") ?? String(min + 1), 10) - 1;
        const widthAttr = colEl.getAttribute("width");
        const wch = widthAttr ? parseFloat(widthAttr) : undefined;
        const hidden = colEl.getAttribute("hidden") === "1" || colEl.getAttribute("hidden") === "true";
        for (let c = Math.max(0, min); c <= Math.min(maxCols - 1, max); c++) {
          cols.set(c, {
            wch: Number.isFinite(wch) ? wch : undefined,
            hidden,
          });
        }
      }

      for (const mergeEl of getElementsByLocalName(sheetDoc, "mergeCell")) {
        const ref = mergeEl.getAttribute("ref");
        if (!ref) continue;
        const range = decodeRangeRef(ref);
        if (range) merges.push(range);
      }

      for (const rowEl of getElementsByLocalName(sheetDoc, "row")) {
        const rowNum = parseInt(rowEl.getAttribute("r") ?? "0", 10);
        const r = rowNum > 0 ? rowNum - 1 : totalRows;
        totalRows = Math.max(totalRows, r + 1);

        const htAttr = rowEl.getAttribute("ht");
        const hpt = htAttr ? parseFloat(htAttr) : undefined;
        const hidden = rowEl.getAttribute("hidden") === "1" || rowEl.getAttribute("hidden") === "true";
        if (r < maxRows && (Number.isFinite(hpt) || hidden)) {
          rowsMeta.set(r, {
            hpt: Number.isFinite(hpt) ? hpt : undefined,
            hidden,
          });
        }

        if (r >= maxRows) continue;

        let fallbackCol = 0;
        for (const cEl of Array.from(rowEl.children)) {
          if (cEl.localName !== "c") continue;
          const ref = cEl.getAttribute("r");
          const decoded = ref ? decodeCellAddress(ref) : null;
          const cellR = decoded?.r ?? r;
          const cellC = decoded?.c ?? fallbackCol;
          fallbackCol = cellC + 1;
          totalCols = Math.max(totalCols, cellC + 1);
          totalRows = Math.max(totalRows, cellR + 1);

          if (cellR >= maxRows || cellC >= maxCols) continue;

          const typeAttr = cEl.getAttribute("t") ?? "n";
          const sAttr = cEl.getAttribute("s");
          const xfIdx = sAttr !== null ? parseInt(sAttr, 10) : -1;
          const nfId = xfIdx >= 0 ? xfNumFmtIds[xfIdx] : undefined;
          const fmt =
            nfId !== undefined
              ? customNumFmts.get(nfId) ?? BUILTIN_NUM_FMTS[nfId]
              : undefined;

          let vText: string | undefined;
          let fText: string | undefined;
          let isText: string | undefined;
          for (const child of Array.from(cEl.children)) {
            if (child.localName === "v") vText = child.textContent ?? "";
            else if (child.localName === "f") fText = child.textContent ?? undefined;
            else if (child.localName === "is") {
              isText = getElementsByLocalName(child, "t")
                .map((t) => t.textContent ?? "")
                .join("");
            }
          }

          let cellData: RawCellData | null = null;
          if (typeAttr === "s" && vText !== undefined) {
            const sstIdx = parseInt(vText, 10);
            const str = sharedStrings[sstIdx] ?? "";
            cellData = { v: str, w: str, t: "s", f: fText, z: fmt };
          } else if (typeAttr === "inlineStr") {
            const str = isText ?? "";
            cellData = { v: str, w: str, t: "s", f: fText, z: fmt };
          } else if (typeAttr === "str") {
            const str = vText ?? "";
            cellData = { v: str, w: str, t: "s", f: fText, z: fmt };
          } else if (typeAttr === "b") {
            const b = vText === "1" || vText?.toLowerCase() === "true";
            cellData = { v: b, w: b ? "TRUE" : "FALSE", t: "b", f: fText, z: fmt };
          } else if (typeAttr === "e") {
            const err = vText ?? "#ERROR!";
            cellData = { v: err, w: err, t: "e", f: fText, z: fmt };
          } else if (vText !== undefined && vText !== "") {
            const num = Number(vText);
            if (Number.isFinite(num)) {
              cellData = {
                v: num,
                w: formatNumericValue(num, fmt, date1904),
                t: "n",
                f: fText,
                z: fmt,
              };
            } else {
              cellData = { v: vText, w: vText, t: "s", f: fText, z: fmt };
            }
          } else if (fText !== undefined) {
            cellData = { v: "", w: "", t: "s", f: fText, z: fmt };
          }

          if (cellData) {
            cells.set(encodeCellAddress(cellR, cellC), cellData);
          }
        }
      }
    }

    sheets.push({
      name,
      totalRows,
      totalCols,
      cols,
      rowsMeta,
      merges,
      cells,
    });
  }

  return { sheets };
}
