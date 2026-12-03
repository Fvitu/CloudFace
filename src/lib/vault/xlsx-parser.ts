import type JSZip from "jszip";

const EMU_PER_PX = 9525;
const PT_TO_PX = 96 / 72;
const MAX_PREVIEW_ROWS = 1000;
const MAX_PREVIEW_COLS = 50;

export interface SpreadsheetRichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  fontSize?: number;
  fontFamily?: string;
}

export interface SpreadsheetBorders {
  top?: string;
  right?: string;
  bottom?: string;
  left?: string;
}

export interface SpreadsheetCell {
  value: string;
  isNumeric: boolean;
  formula?: string;
  bg?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  fontSize?: number;
  fontFamily?: string;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
  wrapText?: boolean;
  indent?: number;
  borders?: SpreadsheetBorders;
  runs?: SpreadsheetRichRun[];
  rowSpan?: number;
  colSpan?: number;
  hidden?: boolean;
}

export interface SpreadsheetImage {
  src: string;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

export interface SpreadsheetSheet {
  name: string;
  rows: SpreadsheetCell[][];
  colWidths: number[];
  rowHeights: number[];
  hiddenRows?: boolean[];
  hiddenCols?: boolean[];
  showGridLines: boolean;
  freezeRows: number;
  freezeCols: number;
  tabColor?: string;
  images?: SpreadsheetImage[];
  totalRows: number;
  totalCols: number;
  truncated: boolean;
}

export interface SpreadsheetData {
  sheets: SpreadsheetSheet[];
}

// Standard ECMA-376 / Excel 64-color indexed palette
const INDEXED_PALETTE: string[] = [
  "#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF",
  "#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF",
  "#800000", "#008000", "#000080", "#808000", "#800080", "#008080", "#C0C0C0", "#808080",
  "#9999FF", "#993366", "#FFFFCC", "#CCFFFF", "#660066", "#FF8080", "#0066CC", "#CCCCFF",
  "#000080", "#FF00FF", "#FFFF00", "#00FFFF", "#800080", "#800000", "#008080", "#0000FF",
  "#00CCFF", "#CCFFFF", "#CCFFCC", "#FFFF99", "#99CCFF", "#FF99CC", "#CC99FF", "#FFCC99",
  "#3366FF", "#33CCCC", "#99CC00", "#FFCC00", "#FF9900", "#FF6600", "#666699", "#969696",
  "#003366", "#339966", "#003300", "#333300", "#993300", "#993366", "#333399", "#333333",
];

// Default Office theme colors in clrScheme order: dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink
const DEFAULT_THEME_SCHEME = [
  "#000000", // 0: dk1
  "#FFFFFF", // 1: lt1
  "#44546A", // 2: dk2
  "#E7E6E6", // 3: lt2
  "#4472C4", // 4: accent1
  "#ED7D31", // 5: accent2
  "#A5A5A5", // 6: accent3
  "#FFC000", // 7: accent4
  "#5B9BD5", // 8: accent5
  "#70AD47", // 9: accent6
  "#0563C1", // 10: hlink
  "#954F72", // 11: folHlink
];

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const num = Number.parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(num)) return [0, 0, 0];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((c) => c.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, h) * 255),
    clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function applyExcelTint(hex: string, tint: number): string {
  if (!Number.isFinite(tint) || tint === 0) return hex;
  const [r, g, b] = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(r, g, b);
  const newL =
    tint < 0
      ? Math.max(0, l * (1 + tint))
      : Math.min(1, l * (1 - tint) + tint);
  const [nr, ng, nb] = hslToRgb(h, s, newL);
  return rgbToHex(nr, ng, nb);
}

function normalizeArgb(rgb: unknown): string | undefined {
  if (typeof rgb !== "string") return undefined;
  const clean = rgb.replace(/^#/, "").trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toUpperCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(clean)) {
    if (clean.startsWith("00")) return undefined;
    return `#${clean.slice(2).toUpperCase()}`;
  }
  return undefined;
}

function resolveColorElement(
  el: Element | null | undefined,
  themeColors: string[],
  indexedColors: string[]
): string | undefined {
  if (!el) return undefined;
  let base: string | undefined;

  const rgbAttr = el.getAttribute("rgb");
  if (rgbAttr) {
    base = normalizeArgb(rgbAttr);
  } else if (el.hasAttribute("theme")) {
    const rawIdx = Number(el.getAttribute("theme"));
    // Excel swaps 0<->1 (lt1/dk1) and 2<->3 (lt2/dk2) relative to clrScheme order
    const mappedIdx =
      rawIdx === 0 ? 1 : rawIdx === 1 ? 0 : rawIdx === 2 ? 3 : rawIdx === 3 ? 2 : rawIdx;
    base = themeColors[mappedIdx];
  } else if (el.hasAttribute("indexed")) {
    const idx = Number(el.getAttribute("indexed"));
    if (idx === 64) base = "#000000";
    else if (idx === 65) base = undefined;
    else base = indexedColors[idx];
  }

  if (!base) return undefined;
  const tintAttr = el.getAttribute("tint");
  if (tintAttr) {
    const tint = Number(tintAttr);
    if (Number.isFinite(tint)) {
      return applyExcelTint(base, tint);
    }
  }
  return base;
}

function mapBorderStyle(styleAttr: string | null): { width: string; style: string } | null {
  if (!styleAttr || styleAttr === "none") return null;
  switch (styleAttr) {
    case "hair":
    case "dotted":
      return { width: "1px", style: "dotted" };
    case "dashed":
    case "dashDot":
    case "dashDotDot":
      return { width: "1px", style: "dashed" };
    case "mediumDashed":
    case "mediumDashDot":
    case "mediumDashDotDot":
    case "slantDashDot":
      return { width: "2px", style: "dashed" };
    case "medium":
      return { width: "2px", style: "solid" };
    case "thick":
      return { width: "3px", style: "solid" };
    case "double":
      return { width: "3px", style: "double" };
    case "thin":
    default:
      return { width: "1px", style: "solid" };
  }
}

function findDirectChild(parent: Element, localName: string): Element | null {
  for (const ch of Array.from(parent.children)) {
    if (ch.localName === localName) return ch;
  }
  return null;
}

function resolveRelTarget(baseFilePath: string, target: string): string {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const baseParts = baseFilePath.split("/");
  baseParts.pop();
  for (const part of target.split("/")) {
    if (part === "..") baseParts.pop();
    else if (part && part !== ".") baseParts.push(part);
  }
  return baseParts.join("/");
}

async function loadRels(
  zip: JSZip,
  xmlPath: string
): Promise<Map<string, { type: string; target: string }>> {
  const parts = xmlPath.split("/");
  const fileName = parts.pop()!;
  const relsPath = [...parts, "_rels", `${fileName}.rels`].join("/");
  const map = new Map<string, { type: string; target: string }>();
  const file = zip.file(relsPath);
  if (!file) return map;

  const doc = new DOMParser().parseFromString(
    await file.async("string"),
    "application/xml"
  );
  for (const rel of Array.from(doc.getElementsByTagName("Relationship"))) {
    const id = rel.getAttribute("Id");
    const type = rel.getAttribute("Type") ?? "";
    const target = rel.getAttribute("Target") ?? "";
    if (id && target) {
      map.set(id, { type, target: resolveRelTarget(xmlPath, target) });
    }
  }
  return map;
}

function decodeColLetters(colStr: string): number {
  let c = 0;
  for (let i = 0; i < colStr.length; i++) {
    c = c * 26 + (colStr.charCodeAt(i) - 64);
  }
  return c - 1;
}

function parseCellRef(ref: string): { r: number; c: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref);
  if (!m) return null;
  return {
    c: decodeColLetters(m[1].toUpperCase()),
    r: Number(m[2]) - 1,
  };
}

function parseRangeRef(
  ref: string
): { s: { r: number; c: number }; e: { r: number; c: number } } | null {
  const parts = ref.split(":");
  const start = parseCellRef(parts[0]);
  if (!start) return null;
  const end = parts[1] ? parseCellRef(parts[1]) : start;
  if (!end) return null;
  return { s: start, e: end };
}

interface ParsedFont {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  fontSize?: number;
  fontFamily?: string;
}

interface ParsedStyle {
  font?: ParsedFont;
  bg?: string;
  borders?: SpreadsheetBorders;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
  wrapText?: boolean;
  indent?: number;
}

interface ParsedTableRegion {
  s: { r: number; c: number };
  e: { r: number; c: number };
  headerRowCount: number;
  showRowStripes: boolean;
  headerBg: string;
  headerColor: string;
  stripeBg: string;
  borderColor: string;
}

function resolveTablePalette(styleName: string): {
  headerBg: string;
  headerColor: string;
  stripeBg: string;
  borderColor: string;
} {
  const lower = styleName.toLowerCase();
  if (lower.includes("dark")) {
    return {
      headerBg: "#1F2937",
      headerColor: "#FFFFFF",
      stripeBg: "#F3F4F6",
      borderColor: "#D1D5DB",
    };
  }
  if (lower.includes("light")) {
    return {
      headerBg: "#F1F5F9",
      headerColor: "#0F172A",
      stripeBg: "#F8FAFC",
      borderColor: "#CBD5E1",
    };
  }
  // Medium styles by index color family
  const numMatch = /(\d+)$/.exec(styleName);
  const idx = numMatch ? Number(numMatch[1]) : 2;
  const mod = ((idx - 1) % 7) + 1;
  const palettes: Record<number, { headerBg: string; stripeBg: string; borderColor: string }> = {
    1: { headerBg: "#334155", stripeBg: "#F1F5F9", borderColor: "#CBD5E1" },
    2: { headerBg: "#4472C4", stripeBg: "#D9E1F2", borderColor: "#8EA9DB" },
    3: { headerBg: "#ED7D31", stripeBg: "#FCE4D6", borderColor: "#F4B084" },
    4: { headerBg: "#7F7F7F", stripeBg: "#EDEDED", borderColor: "#BFBFBF" },
    5: { headerBg: "#FFC000", stripeBg: "#FFF2CC", borderColor: "#FFD966" },
    6: { headerBg: "#5B9BD5", stripeBg: "#DDEBF7", borderColor: "#9BC2E6" },
    7: { headerBg: "#70AD47", stripeBg: "#E2EFDA", borderColor: "#A9D08E" },
  };
  const p = palettes[mod] ?? palettes[2];
  return {
    ...p,
    headerColor: mod === 5 ? "#1F2937" : "#FFFFFF",
  };
}

interface OoxmlWorkbookExtras {
  sheetsByName: Map<
    string,
    {
      styles: ParsedStyle[];
      cellStyleIdx: Map<string, number>;
      rowStyleIdx: Map<number, number>;
      colStyleIdx: Map<number, number>;
      rowHeights: Map<number, number>;
      hiddenRows: Set<number>;
      colWidthsPx: Map<number, number>;
      hiddenCols: Set<number>;
      defaultRowHeightPx: number;
      defaultColWidthPx: number;
      showGridLines: boolean;
      freezeRows: number;
      freezeCols: number;
      tabColor?: string;
      richTextCells: Map<string, SpreadsheetRichRun[]>;
      tables: ParsedTableRegion[];
      images: SpreadsheetImage[];
    }
  >;
}

async function parseOoxmlWorkbookExtras(
  bytes: Uint8Array,
  onlySheetName?: string
): Promise<OoxmlWorkbookExtras | null> {
  if (typeof DOMParser === "undefined") return null;
  let zip: JSZip;
  try {
    const JSZip = (await import("jszip")).default;
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return null;
  }

  const workbookFile = zip.file("xl/workbook.xml");
  if (!workbookFile) return null;

  const parser = new DOMParser();

  // 1. Theme colors
  const themeColors = [...DEFAULT_THEME_SCHEME];
  const themeFile = zip.file("xl/theme/theme1.xml");
  if (themeFile) {
    const themeDoc = parser.parseFromString(
      await themeFile.async("string"),
      "application/xml"
    );
    const clrScheme = themeDoc.getElementsByTagName("a:clrScheme")[0];
    if (clrScheme) {
      const order = [
        "dk1", "lt1", "dk2", "lt2",
        "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
        "hlink", "folHlink",
      ];
      for (const ch of Array.from(clrScheme.children)) {
        const idx = order.indexOf(ch.localName);
        if (idx < 0) continue;
        const srgb = ch.getElementsByTagName("a:srgbClr")[0]?.getAttribute("val");
        const sys = ch.getElementsByTagName("a:sysClr")[0]?.getAttribute("lastClr");
        const hex = srgb ? `#${srgb.toUpperCase()}` : sys ? `#${sys.toUpperCase()}` : undefined;
        if (hex) themeColors[idx] = hex;
      }
    }
  }

  // 2. Styles (xl/styles.xml)
  const indexedColors = [...INDEXED_PALETTE];
  const parsedFonts: ParsedFont[] = [];
  const parsedFills: Array<string | undefined> = [];
  const parsedBorders: SpreadsheetBorders[] = [];
  const cellStyles: ParsedStyle[] = [];

  const stylesFile = zip.file("xl/styles.xml");
  if (stylesFile) {
    const stylesDoc = parser.parseFromString(
      await stylesFile.async("string"),
      "application/xml"
    );

    const customIndexed = stylesDoc.getElementsByTagName("indexedColors")[0];
    if (customIndexed) {
      Array.from(customIndexed.getElementsByTagName("rgbColor")).forEach(
        (el, idx) => {
          const hex = normalizeArgb(el.getAttribute("rgb"));
          if (hex) indexedColors[idx] = hex;
        }
      );
    }

    const fontsEl = stylesDoc.getElementsByTagName("fonts")[0];
    if (fontsEl) {
      for (const f of Array.from(fontsEl.children)) {
        if (f.localName !== "font") continue;
        const bEl = findDirectChild(f, "b");
        const iEl = findDirectChild(f, "i");
        const uEl = findDirectChild(f, "u");
        const strikeEl = findDirectChild(f, "strike");
        const szEl = findDirectChild(f, "sz");
        const nameEl = findDirectChild(f, "name");
        const colorEl = findDirectChild(f, "color");
        const bold = bEl ? bEl.getAttribute("val") !== "0" : false;
        const italic = iEl ? iEl.getAttribute("val") !== "0" : false;
        const underline = uEl ? uEl.getAttribute("val") !== "none" : false;
        const strike = strikeEl ? strikeEl.getAttribute("val") !== "0" : false;
        const sz = Number(szEl?.getAttribute("val"));
        const fontSize = Number.isFinite(sz) && sz > 0 ? sz : undefined;
        const fontFamily = nameEl?.getAttribute("val") ?? undefined;
        const color = resolveColorElement(colorEl, themeColors, indexedColors);
        parsedFonts.push({
          bold,
          italic,
          underline,
          strike,
          color,
          fontSize,
          fontFamily,
        });
      }
    }

    const fillsEl = stylesDoc.getElementsByTagName("fills")[0];
    if (fillsEl) {
      for (const fill of Array.from(fillsEl.children)) {
        if (fill.localName !== "fill") continue;
        const pattern = findDirectChild(fill, "patternFill");
        if (pattern) {
          const pt = pattern.getAttribute("patternType") ?? "none";
          if (pt === "none") {
            parsedFills.push(undefined);
            continue;
          }
          const fg = resolveColorElement(
            findDirectChild(pattern, "fgColor"),
            themeColors,
            indexedColors
          );
          const bg = resolveColorElement(
            findDirectChild(pattern, "bgColor"),
            themeColors,
            indexedColors
          );
          parsedFills.push(fg ?? bg);
          continue;
        }
        const grad = findDirectChild(fill, "gradientFill");
        if (grad) {
          const firstStop = grad.getElementsByTagName("stop")[0];
          const c = firstStop
            ? resolveColorElement(
                findDirectChild(firstStop, "color"),
                themeColors,
                indexedColors
              )
            : undefined;
          parsedFills.push(c);
          continue;
        }
        parsedFills.push(undefined);
      }
    }

    const bordersEl = stylesDoc.getElementsByTagName("borders")[0];
    if (bordersEl) {
      for (const b of Array.from(bordersEl.children)) {
        if (b.localName !== "border") continue;
        const out: SpreadsheetBorders = {};
        for (const side of ["top", "right", "bottom", "left"] as const) {
          const sideEl = findDirectChild(b, side);
          if (!sideEl) continue;
          const mapped = mapBorderStyle(sideEl.getAttribute("style"));
          if (!mapped) continue;
          const col =
            resolveColorElement(
              findDirectChild(sideEl, "color"),
              themeColors,
              indexedColors
            ) ?? "#000000";
          out[side] = `${mapped.width} ${mapped.style} ${col}`;
        }
        parsedBorders.push(out);
      }
    }

    const cellStyleXfsEl = stylesDoc.getElementsByTagName("cellStyleXfs")[0];
    const baseStyleXfs: Element[] = cellStyleXfsEl
      ? Array.from(cellStyleXfsEl.children).filter((e) => e.localName === "xf")
      : [];

    const cellXfsEl = stylesDoc.getElementsByTagName("cellXfs")[0];
    if (cellXfsEl) {
      for (const xf of Array.from(cellXfsEl.children)) {
        if (xf.localName !== "xf") continue;
        const xfId = Number(xf.getAttribute("xfId") ?? "-1");
        const baseXf = xfId >= 0 ? baseStyleXfs[xfId] : undefined;

        const applyFont = xf.getAttribute("applyFont") !== "0";
        const fontId = Number(
          xf.getAttribute("fontId") ?? baseXf?.getAttribute("fontId") ?? "0"
        );
        const font = applyFont ? parsedFonts[fontId] : undefined;

        const applyFill = xf.getAttribute("applyFill") !== "0";
        const fillId = Number(
          xf.getAttribute("fillId") ?? baseXf?.getAttribute("fillId") ?? "0"
        );
        const bg = applyFill ? parsedFills[fillId] : undefined;

        const applyBorder = xf.getAttribute("applyBorder") !== "0";
        const borderId = Number(
          xf.getAttribute("borderId") ?? baseXf?.getAttribute("borderId") ?? "0"
        );
        const borders = applyBorder ? parsedBorders[borderId] : undefined;

        const alignEl =
          findDirectChild(xf, "alignment") ??
          (baseXf ? findDirectChild(baseXf, "alignment") : null);
        const hAttr = alignEl?.getAttribute("horizontal");
        const align: ParsedStyle["align"] =
          hAttr === "center" || hAttr === "centerContinuous"
            ? "center"
            : hAttr === "right"
              ? "right"
              : hAttr === "left"
                ? "left"
                : undefined;
        const vAttr = alignEl?.getAttribute("vertical");
        const vAlign: ParsedStyle["vAlign"] =
          vAttr === "top"
            ? "top"
            : vAttr === "bottom"
              ? "bottom"
              : vAttr === "center"
                ? "middle"
                : undefined;
        const wrapText = alignEl?.getAttribute("wrapText") === "1";
        const indentRaw = Number(alignEl?.getAttribute("indent") ?? "0");
        const indent = Number.isFinite(indentRaw) && indentRaw > 0 ? indentRaw : undefined;

        cellStyles.push({
          font,
          bg,
          borders,
          align,
          vAlign,
          wrapText,
          indent,
        });
      }
    }
  }

  // 3. Shared Strings (rich text runs)
  const sharedRichRuns = new Map<number, SpreadsheetRichRun[]>();
  const sstFile = zip.file("xl/sharedStrings.xml");
  if (sstFile) {
    const sstDoc = parser.parseFromString(
      await sstFile.async("string"),
      "application/xml"
    );
    const sis = Array.from(sstDoc.getElementsByTagName("si"));
    sis.forEach((si, idx) => {
      const rEls = Array.from(si.children).filter((c) => c.localName === "r");
      if (rEls.length <= 1) return; // Plain or single-run handled normally
      const runs: SpreadsheetRichRun[] = [];
      for (const rEl of rEls) {
        const tEl = findDirectChild(rEl, "t");
        const text = tEl?.textContent ?? "";
        if (!text) continue;
        const rPr = findDirectChild(rEl, "rPr");
        const bEl = rPr ? findDirectChild(rPr, "b") : null;
        const iEl = rPr ? findDirectChild(rPr, "i") : null;
        const uEl = rPr ? findDirectChild(rPr, "u") : null;
        const strikeEl = rPr ? findDirectChild(rPr, "strike") : null;
        const szEl = rPr ? findDirectChild(rPr, "sz") : null;
        const fontEl = rPr ? findDirectChild(rPr, "rFont") : null;
        const colorEl = rPr ? findDirectChild(rPr, "color") : null;
        const sz = Number(szEl?.getAttribute("val"));
        runs.push({
          text,
          bold: bEl ? bEl.getAttribute("val") !== "0" : undefined,
          italic: iEl ? iEl.getAttribute("val") !== "0" : undefined,
          underline: uEl ? uEl.getAttribute("val") !== "none" : undefined,
          strike: strikeEl ? strikeEl.getAttribute("val") !== "0" : undefined,
          fontSize: Number.isFinite(sz) && sz > 0 ? sz : undefined,
          fontFamily: fontEl?.getAttribute("val") ?? undefined,
          color: resolveColorElement(colorEl, themeColors, indexedColors),
        });
      }
      if (runs.length > 0) {
        sharedRichRuns.set(idx, runs);
      }
    });
  }

  // 4. Map sheets from xl/workbook.xml + xl/_rels/workbook.xml.rels
  const wbDoc = parser.parseFromString(
    await workbookFile.async("string"),
    "application/xml"
  );
  const wbRels = await loadRels(zip, "xl/workbook.xml");
  const imageCache = new Map<string, string>();

  const sheetsByName: OoxmlWorkbookExtras["sheetsByName"] = new Map();

  for (const sheetEl of Array.from(wbDoc.getElementsByTagName("sheet"))) {
    const name = sheetEl.getAttribute("name");
    if (onlySheetName && name !== onlySheetName) continue;
    const rId =
      sheetEl.getAttribute("r:id") ??
      sheetEl.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id"
      );
    if (!name || !rId) continue;
    const rel = wbRels.get(rId);
    if (!rel) continue;
    const sheetFile = zip.file(rel.target);
    if (!sheetFile) continue;

    const sheetDoc = parser.parseFromString(
      await sheetFile.async("string"),
      "application/xml"
    );
    const sheetRels = await loadRels(zip, rel.target);

    const sheetPr = sheetDoc.getElementsByTagName("sheetPr")[0];
    const tabColorEl = sheetPr ? findDirectChild(sheetPr, "tabColor") : null;
    const tabColor = resolveColorElement(tabColorEl, themeColors, indexedColors);

    const sheetView = sheetDoc.getElementsByTagName("sheetView")[0];
    const showGridLines = sheetView?.getAttribute("showGridLines") !== "0";

    let freezeRows = 0;
    let freezeCols = 0;
    const paneEl = sheetView ? findDirectChild(sheetView, "pane") : null;
    if (paneEl && (paneEl.getAttribute("state") === "frozen" || paneEl.getAttribute("state") === "frozenSplit")) {
      freezeCols = Math.max(0, Math.round(Number(paneEl.getAttribute("xSplit") ?? "0")));
      freezeRows = Math.max(0, Math.round(Number(paneEl.getAttribute("ySplit") ?? "0")));
    }

    const fmtPr = sheetDoc.getElementsByTagName("sheetFormatPr")[0];
    const defRowHtPt = Number(fmtPr?.getAttribute("defaultRowHeight") ?? "15");
    const defaultRowHeightPx = Math.max(
      18,
      Math.round((Number.isFinite(defRowHtPt) ? defRowHtPt : 15) * PT_TO_PX)
    );
    const defColW = Number(fmtPr?.getAttribute("defaultColWidth") ?? "10");
    const defaultColWidthPx = Math.max(
      48,
      Math.round((Number.isFinite(defColW) ? defColW : 10) * 7 + 5)
    );

    const colWidthsPx = new Map<number, number>();
    const colStyleIdx = new Map<number, number>();
    const hiddenCols = new Set<number>();
    for (const colEl of Array.from(sheetDoc.getElementsByTagName("col"))) {
      const min = Math.max(1, Number(colEl.getAttribute("min") ?? "1")) - 1;
      const max = Math.min(MAX_PREVIEW_COLS, Number(colEl.getAttribute("max") ?? min + 1)) - 1;
      const w = Number(colEl.getAttribute("width"));
      const styleAttr = colEl.getAttribute("style");
      const hidden = colEl.getAttribute("hidden") === "1";
      const px =
        Number.isFinite(w) && w > 0
          ? Math.min(480, Math.max(28, Math.round(w * 7 + 5)))
          : undefined;
      for (let c = min; c <= max; c++) {
        if (px !== undefined) colWidthsPx.set(c, px);
        if (styleAttr !== null) colStyleIdx.set(c, Number(styleAttr));
        if (hidden) hiddenCols.add(c);
      }
    }

    const cellStyleIdx = new Map<string, number>();
    const rowStyleIdx = new Map<number, number>();
    const rowHeights = new Map<number, number>();
    const hiddenRows = new Set<number>();
    const richTextCells = new Map<string, SpreadsheetRichRun[]>();

    for (const rowEl of Array.from(sheetDoc.getElementsByTagName("row"))) {
      const rNum = Number(rowEl.getAttribute("r"));
      const rIdx = Number.isFinite(rNum) && rNum > 0 ? rNum - 1 : -1;
      if (rIdx >= 0) {
        const ht = Number(rowEl.getAttribute("ht"));
        if (Number.isFinite(ht) && ht > 0) {
          rowHeights.set(rIdx, Math.max(16, Math.round(ht * PT_TO_PX)));
        }
        if (rowEl.getAttribute("hidden") === "1") {
          hiddenRows.add(rIdx);
        }
        const rs = rowEl.getAttribute("s");
        if (rs !== null && rowEl.getAttribute("customFormat") === "1") {
          rowStyleIdx.set(rIdx, Number(rs));
        }
      }

      for (const cEl of Array.from(rowEl.children)) {
        if (cEl.localName !== "c") continue;
        const ref = cEl.getAttribute("r");
        if (!ref) continue;
        const sAttr = cEl.getAttribute("s");
        if (sAttr !== null) {
          cellStyleIdx.set(ref, Number(sAttr));
        }
        if (cEl.getAttribute("t") === "s") {
          const vEl = findDirectChild(cEl, "v");
          const sstIdx = Number(vEl?.textContent ?? "-1");
          const runs = sharedRichRuns.get(sstIdx);
          if (runs) {
            richTextCells.set(ref, runs);
          }
        }
      }
    }

    // Excel Tables (tableParts)
    const tables: ParsedTableRegion[] = [];
    for (const tp of Array.from(sheetDoc.getElementsByTagName("tablePart"))) {
      const tpRid =
        tp.getAttribute("r:id") ??
        tp.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "id"
        );
      if (!tpRid) continue;
      const tblRel = sheetRels.get(tpRid);
      if (!tblRel) continue;
      const tblFile = zip.file(tblRel.target);
      if (!tblFile) continue;
      const tblDoc = parser.parseFromString(
        await tblFile.async("string"),
        "application/xml"
      );
      const tblEl = tblDoc.documentElement;
      const refStr = tblEl.getAttribute("ref");
      const parsedRef = refStr ? parseRangeRef(refStr) : null;
      if (!parsedRef) continue;
      const headerRowCount = Number(tblEl.getAttribute("headerRowCount") ?? "1");
      const styleInfo = tblEl.getElementsByTagName("tableStyleInfo")[0];
      const styleName = styleInfo?.getAttribute("name") ?? "TableStyleMedium2";
      const showRowStripes = styleInfo?.getAttribute("showRowStripes") !== "0";
      const palette = resolveTablePalette(styleName);
      tables.push({
        ...parsedRef,
        headerRowCount,
        showRowStripes,
        ...palette,
      });
    }

    // Embedded Drawings / Images
    const images: SpreadsheetImage[] = [];
    const drawingEl = sheetDoc.getElementsByTagName("drawing")[0];
    const drawingRid =
      drawingEl?.getAttribute("r:id") ??
      drawingEl?.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id"
      );
    if (drawingRid) {
      const drawRel = sheetRels.get(drawingRid);
      const drawFile = drawRel ? zip.file(drawRel.target) : null;
      if (drawRel && drawFile) {
        const drawDoc = parser.parseFromString(
          await drawFile.async("string"),
          "application/xml"
        );
        const drawRels = await loadRels(zip, drawRel.target);

        const colOffsetPx = (col: number, offEmu: number): number => {
          let sum = 0;
          for (let c = 0; c < col; c++) {
            sum += hiddenCols.has(c)
              ? 0
              : colWidthsPx.get(c) ?? defaultColWidthPx;
          }
          return sum + offEmu / EMU_PER_PX;
        };
        const rowOffsetPx = (row: number, offEmu: number): number => {
          let sum = 0;
          for (let r = 0; r < row; r++) {
            sum += hiddenRows.has(r)
              ? 0
              : rowHeights.get(r) ?? defaultRowHeightPx;
          }
          return sum + offEmu / EMU_PER_PX;
        };

        for (const anchorTag of ["xdr:twoCellAnchor", "xdr:oneCellAnchor"] as const) {
          for (const anchor of Array.from(drawDoc.getElementsByTagName(anchorTag))) {
            const fromEl = findDirectChild(anchor, "from");
            const picEl = findDirectChild(anchor, "pic");
            if (!fromEl || !picEl) continue;

            const blip = picEl.getElementsByTagName("a:blip")[0];
            const imgRid =
              blip?.getAttribute("r:embed") ??
              blip?.getAttributeNS(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
                "embed"
              );
            if (!imgRid) continue;
            const imgRel = drawRels.get(imgRid);
            if (!imgRel) continue;
            let src = imageCache.get(imgRel.target);
            if (!src) {
              const imgFile = zip.file(imgRel.target);
              if (!imgFile) continue;
              const ext = imgRel.target.split(".").pop()?.toLowerCase() ?? "png";
              const mime =
                ext === "jpg" || ext === "jpeg"
                  ? "image/jpeg"
                  : ext === "svg"
                    ? "image/svg+xml"
                    : ext === "gif"
                      ? "image/gif"
                      : ext === "webp"
                        ? "image/webp"
                        : "image/png";
              src = `data:${mime};base64,${await imgFile.async("base64")}`;
              imageCache.set(imgRel.target, src);
            }

            const fCol = Number(findDirectChild(fromEl, "col")?.textContent ?? "0");
            const fColOff = Number(findDirectChild(fromEl, "colOff")?.textContent ?? "0");
            const fRow = Number(findDirectChild(fromEl, "row")?.textContent ?? "0");
            const fRowOff = Number(findDirectChild(fromEl, "rowOff")?.textContent ?? "0");

            const leftPx = colOffsetPx(fCol, fColOff);
            const topPx = rowOffsetPx(fRow, fRowOff);

            let widthPx = 180;
            let heightPx = 120;
            const toEl = findDirectChild(anchor, "to");
            const extEl = findDirectChild(anchor, "ext");
            if (toEl) {
              const tCol = Number(findDirectChild(toEl, "col")?.textContent ?? fCol);
              const tColOff = Number(findDirectChild(toEl, "colOff")?.textContent ?? "0");
              const tRow = Number(findDirectChild(toEl, "row")?.textContent ?? fRow);
              const tRowOff = Number(findDirectChild(toEl, "rowOff")?.textContent ?? "0");
              widthPx = Math.max(16, colOffsetPx(tCol, tColOff) - leftPx);
              heightPx = Math.max(16, rowOffsetPx(tRow, tRowOff) - topPx);
            } else if (extEl) {
              widthPx = Math.max(16, Number(extEl.getAttribute("cx") ?? "0") / EMU_PER_PX);
              heightPx = Math.max(16, Number(extEl.getAttribute("cy") ?? "0") / EMU_PER_PX);
            }

            images.push({ src, leftPx, topPx, widthPx, heightPx });
          }
        }
      }
    }

    sheetsByName.set(name, {
      styles: cellStyles,
      cellStyleIdx,
      rowStyleIdx,
      colStyleIdx,
      rowHeights,
      hiddenRows,
      colWidthsPx,
      hiddenCols,
      defaultRowHeightPx,
      defaultColWidthPx,
      showGridLines,
      freezeRows,
      freezeCols,
      tabColor,
      richTextCells,
      tables,
      images,
    });
  }

  return { sheetsByName };
}

function hasNegativeRedFormat(z: unknown, val: unknown): boolean {
  if (typeof z !== "string" || typeof val !== "number" || val >= 0) return false;
  const sections = z.split(";");
  const negSection = sections[1] ?? sections[0] ?? "";
  return /\[Red\]/i.test(negSection);
}

export async function parseSpreadsheet(
  bytes: Uint8Array,
  options?: { firstSheetOnly?: boolean; maxRows?: number; maxCols?: number }
): Promise<SpreadsheetData> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(bytes, {
    type: "array",
    cellStyles: true,
    cellFormula: !options?.firstSheetOnly,
    cellNF: true,
    sheetRows: options?.maxRows,
    sheets: options?.firstSheetOnly ? 0 : undefined,
  });
  const firstSheetName = options?.firstSheetOnly ? workbook.SheetNames[0] : undefined;
  const extras = await parseOoxmlWorkbookExtras(bytes, firstSheetName);

  const maxRows = options?.maxRows ?? MAX_PREVIEW_ROWS;
  const maxCols = options?.maxCols ?? MAX_PREVIEW_COLS;
  const targetNames = options?.firstSheetOnly
    ? workbook.SheetNames.slice(0, 1)
    : workbook.SheetNames;

  const sheets: SpreadsheetSheet[] = targetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const sheetExtras = extras?.sheetsByName.get(name);
    const ref = sheet["!ref"];
    const range = ref
      ? XLSX.utils.decode_range(ref)
      : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };

    const totalRows = Math.max(0, range.e.r - range.s.r + 1);
    const totalCols = Math.max(0, range.e.c - range.s.c + 1);
    const cappedRows = Math.min(totalRows, maxRows);
    const cappedCols = Math.min(totalCols, maxCols);

    const colMeta = sheet["!cols"] ?? [];
    const colWidths: number[] = Array.from({ length: cappedCols }, (_, c) => {
      const absCol = range.s.c + c;
      const ooxmlWidth = sheetExtras?.colWidthsPx.get(absCol);
      if (ooxmlWidth !== undefined) return ooxmlWidth;
      const meta = colMeta[absCol];
      if (meta?.wpx) return Math.min(480, Math.max(36, Math.round(meta.wpx)));
      if (meta?.wch) {
        return Math.min(480, Math.max(36, Math.round(meta.wch * 7 + 5)));
      }
      return sheetExtras?.defaultColWidthPx ?? 96;
    });

    const rowMeta = sheet["!rows"] ?? [];
    const rowHeights: number[] = Array.from({ length: cappedRows }, (_, r) => {
      const absRow = range.s.r + r;
      const ooxmlHt = sheetExtras?.rowHeights.get(absRow);
      if (ooxmlHt !== undefined) return ooxmlHt;
      const meta = rowMeta[absRow];
      if (meta?.hpx) return Math.max(18, Math.round(meta.hpx));
      if (meta?.hpt) return Math.max(18, Math.round(meta.hpt * PT_TO_PX));
      return sheetExtras?.defaultRowHeightPx ?? 21;
    });

    const hiddenRows = Array.from({ length: cappedRows }, (_, r) => {
      const absRow = range.s.r + r;
      return Boolean(
        sheetExtras?.hiddenRows.has(absRow) || rowMeta[absRow]?.hidden
      );
    });
    const hiddenCols = Array.from({ length: cappedCols }, (_, c) => {
      const absCol = range.s.c + c;
      return Boolean(
        sheetExtras?.hiddenCols.has(absCol) || colMeta[absCol]?.hidden
      );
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
      const absRow = range.s.r + r;
      const rowCells: SpreadsheetCell[] = [];
      for (let c = 0; c < cappedCols; c++) {
        const absCol = range.s.c + c;
        const key = `${r}:${c}`;
        if (mergeHiddenSet.has(key)) {
          rowCells.push({ value: "", isNumeric: false, hidden: true });
          continue;
        }
        const addr = XLSX.utils.encode_cell({ r: absRow, c: absCol });
        const cell = sheet[addr] as
          | {
              v?: unknown;
              w?: string;
              t?: string;
              f?: string;
              z?: string;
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
        const isBool = cell?.t === "b";
        const formula = cell?.f ? `=${cell.f}` : undefined;

        const xfIndex =
          sheetExtras?.cellStyleIdx.get(addr) ??
          sheetExtras?.rowStyleIdx.get(absRow) ??
          sheetExtras?.colStyleIdx.get(absCol);
        const ooxmlStyle =
          xfIndex !== undefined ? sheetExtras?.styles[xfIndex] : undefined;

        let bg = ooxmlStyle?.bg ?? normalizeArgb(cell?.s?.fill?.fgColor?.rgb);
        let color =
          ooxmlStyle?.font?.color ?? normalizeArgb(cell?.s?.font?.color?.rgb);
        let bold =
          ooxmlStyle?.font?.bold ?? Boolean(cell?.s?.font?.bold);
        const italic =
          ooxmlStyle?.font?.italic ?? Boolean(cell?.s?.font?.italic);
        const underline = ooxmlStyle?.font?.underline ?? false;
        const strike = ooxmlStyle?.font?.strike ?? false;
        const fontSize = ooxmlStyle?.font?.fontSize;
        const fontFamily = ooxmlStyle?.font?.fontFamily;
        let borders = ooxmlStyle?.borders;

        // Apply Excel Table styling if cell falls inside a tablePart and lacks explicit fill
        if (sheetExtras?.tables.length) {
          for (const tbl of sheetExtras.tables) {
            if (
              absRow >= tbl.s.r &&
              absRow <= tbl.e.r &&
              absCol >= tbl.s.c &&
              absCol <= tbl.e.c
            ) {
              const relR = absRow - tbl.s.r;
              if (tbl.headerRowCount > 0 && relR < tbl.headerRowCount) {
                if (!bg) bg = tbl.headerBg;
                if (!color) color = tbl.headerColor;
                bold = true;
              } else if (tbl.showRowStripes && (relR - tbl.headerRowCount) % 2 === 1) {
                if (!bg) bg = tbl.stripeBg;
              }
              if (!borders) {
                borders = {
                  top: `1px solid ${tbl.borderColor}`,
                  bottom: `1px solid ${tbl.borderColor}`,
                };
              }
            }
          }
        }

        if (!color && hasNegativeRedFormat(cell?.z, cell?.v)) {
          color = "#DC2626";
        }

        const hAlign =
          ooxmlStyle?.align ??
          (cell?.s?.alignment?.horizontal as string | undefined);
        const align: SpreadsheetCell["align"] =
          hAlign === "center" || hAlign === "right" || hAlign === "left"
            ? hAlign
            : isNumeric
              ? "right"
              : isBool
                ? "center"
                : "left";

        const merge = mergeStartMap.get(key);
        rowCells.push({
          value,
          isNumeric,
          formula,
          bg,
          color,
          bold,
          italic,
          underline,
          strike,
          fontSize,
          fontFamily,
          align,
          vAlign: ooxmlStyle?.vAlign ?? "bottom",
          wrapText: ooxmlStyle?.wrapText,
          indent: ooxmlStyle?.indent,
          borders,
          runs: sheetExtras?.richTextCells.get(addr),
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
      rowHeights,
      hiddenRows,
      hiddenCols,
      showGridLines: sheetExtras?.showGridLines ?? true,
      freezeRows: Math.min(cappedRows, sheetExtras?.freezeRows ?? 0),
      freezeCols: Math.min(cappedCols, sheetExtras?.freezeCols ?? 0),
      tabColor: sheetExtras?.tabColor,
      images: sheetExtras?.images,
      totalRows,
      totalCols,
      truncated: totalRows > MAX_PREVIEW_ROWS || totalCols > MAX_PREVIEW_COLS,
    };
  });

  return { sheets };
}
