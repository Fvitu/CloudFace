import type JSZip from "jszip";

const EMU_PER_PX = 9525; // 96 DPI: 914400 EMU/in / 96 px/in = 9525
const PT_TO_PX = 96 / 72;

export interface PptxTextRun {
  text: string;
  fontSizePx: number;
  fontFamily?: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
}

export interface PptxParagraph {
  align: "left" | "center" | "right" | "justify";
  bullet?: string;
  spaceBeforePx: number;
  spaceAfterPx: number;
  runs: PptxTextRun[];
}

export interface PptxShapeElement {
  type: "shape";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  shapeKind: "rect" | "roundRect" | "ellipse";
  fill?: string;
  stroke?: { color: string; width: number };
  verticalAlign: "top" | "middle" | "bottom";
  padding: { top: number; right: number; bottom: number; left: number };
  paragraphs: PptxParagraph[];
}

export interface PptxImageElement {
  type: "image";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  src: string;
}

export interface PptxTableCell {
  text: string;
  fill?: string;
  color?: string;
  bold?: boolean;
  align?: "left" | "center" | "right";
  fontSizePx?: number;
}

export interface PptxTableElement {
  type: "table";
  x: number;
  y: number;
  width: number;
  height: number;
  colWidths: number[];
  rows: PptxTableCell[][];
}

export type PptxElement =
  | PptxShapeElement
  | PptxImageElement
  | PptxTableElement;

export interface PptxSlide {
  number: number;
  background: string;
  backgroundImage?: string;
  elements: PptxElement[];
  notes: string;
}

export interface PptxPresentation {
  width: number;
  height: number;
  slides: PptxSlide[];
}

interface RelEntry {
  type: string;
  target: string;
}

interface ThemeContext {
  colors: Record<string, string>;
  clrMap: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
}

interface BoxTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

function emuToPx(emu: string | null | undefined, fallback = 0): number {
  if (!emu) return fallback;
  const n = Number(emu);
  return Number.isFinite(n) ? n / EMU_PER_PX : fallback;
}

function resolveRelTarget(baseFilePath: string, target: string): string {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const baseParts = baseFilePath.split("/");
  baseParts.pop(); // remove filename
  for (const part of target.split("/")) {
    if (part === "..") baseParts.pop();
    else if (part && part !== ".") baseParts.push(part);
  }
  return baseParts.join("/");
}

async function loadRels(
  zip: JSZip,
  xmlPath: string
): Promise<Map<string, RelEntry>> {
  const parts = xmlPath.split("/");
  const fileName = parts.pop()!;
  const relsPath = [...parts, "_rels", `${fileName}.rels`].join("/");
  const map = new Map<string, RelEntry>();
  const file = zip.file(relsPath);
  if (!file) return map;

  const xml = await file.async("string");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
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
  );
}

function applyColorTransforms(hex: string, colorEl: Element): string {
  let [r, g, b] = hexToRgb(hex);
  let alpha = 1;

  for (const child of Array.from(colorEl.children)) {
    const val = Number(child.getAttribute("val") ?? "0") / 100000;
    const tag = child.localName;
    if (tag === "lumMod") {
      r *= val;
      g *= val;
      b *= val;
    } else if (tag === "lumOff") {
      r += 255 * val;
      g += 255 * val;
      b += 255 * val;
    } else if (tag === "tint") {
      r = r * val + 255 * (1 - val);
      g = g * val + 255 * (1 - val);
      b = b * val + 255 * (1 - val);
    } else if (tag === "shade") {
      r *= val;
      g *= val;
      b *= val;
    } else if (tag === "alpha") {
      alpha = Math.max(0, Math.min(1, val));
    }
  }

  if (alpha < 0.999) {
    return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${alpha.toFixed(2)})`;
  }
  return rgbToHex(r, g, b);
}

function resolveColorEl(
  colorEl: Element | null | undefined,
  theme: ThemeContext
): string | undefined {
  if (!colorEl) return undefined;
  const tag = colorEl.localName;
  let baseHex: string | undefined;

  if (tag === "srgbClr") {
    const val = colorEl.getAttribute("val");
    if (val) baseHex = `#${val}`;
  } else if (tag === "schemeClr") {
    const val = colorEl.getAttribute("val") ?? "";
    const mapped = theme.clrMap[val] ?? val;
    baseHex = theme.colors[mapped] ?? theme.colors[val];
  } else if (tag === "sysClr") {
    baseHex =
      colorEl.getAttribute("lastClr")
        ? `#${colorEl.getAttribute("lastClr")}`
        : undefined;
  }

  if (!baseHex) return undefined;
  return applyColorTransforms(baseHex, colorEl);
}

function firstColorChild(parent: Element | null | undefined): Element | null {
  if (!parent) return null;
  for (const ch of Array.from(parent.children)) {
    if (
      ch.localName === "srgbClr" ||
      ch.localName === "schemeClr" ||
      ch.localName === "sysClr"
    ) {
      return ch;
    }
  }
  return null;
}

function resolveFill(
  container: Element | null | undefined,
  theme: ThemeContext
): string | undefined {
  if (!container) return undefined;
  for (const ch of Array.from(container.children)) {
    if (ch.localName === "noFill") return undefined;
    if (ch.localName === "solidFill") {
      return resolveColorEl(firstColorChild(ch), theme);
    }
    if (ch.localName === "gradFill") {
      const gsLst = Array.from(ch.getElementsByTagName("a:gs"));
      const stops = gsLst
        .map((gs) => {
          const pos = Number(gs.getAttribute("pos") ?? "0") / 1000;
          const col = resolveColorEl(firstColorChild(gs), theme);
          return col ? `${col} ${pos.toFixed(0)}%` : null;
        })
        .filter((s): s is string => Boolean(s));
      if (stops.length >= 2) {
        const lin = ch.getElementsByTagName("a:lin")[0];
        const ang = Number(lin?.getAttribute("ang") ?? "0") / 60000;
        return `linear-gradient(${Math.round(ang + 90)}deg, ${stops.join(", ")})`;
      }
    }
  }
  return undefined;
}

function parseTransform(xfrm: Element | null | undefined): BoxTransform | null {
  if (!xfrm) return null;
  const off = xfrm.getElementsByTagName("a:off")[0];
  const ext = xfrm.getElementsByTagName("a:ext")[0];
  if (!off || !ext) return null;
  const x = emuToPx(off.getAttribute("x"));
  const y = emuToPx(off.getAttribute("y"));
  const width = emuToPx(ext.getAttribute("cx"));
  const height = emuToPx(ext.getAttribute("cy"));
  const rotRaw = Number(xfrm.getAttribute("rot") ?? "0");
  const rotation = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
  return { x, y, width, height, rotation };
}

function findDirectChild(parent: Element, localName: string): Element | null {
  for (const ch of Array.from(parent.children)) {
    if (ch.localName === localName) return ch;
  }
  return null;
}

function getPlaceholderKey(sp: Element): { type: string; idx: string } | null {
  const ph = sp.getElementsByTagName("p:ph")[0];
  if (!ph) return null;
  return {
    type: ph.getAttribute("type") ?? "",
    idx: ph.getAttribute("idx") ?? "",
  };
}

function findMatchingPlaceholder(
  doc: Document | null,
  key: { type: string; idx: string } | null
): Element | null {
  if (!doc || !key) return null;
  const shapes = Array.from(doc.getElementsByTagName("p:sp"));
  if (key.idx) {
    const byIdx = shapes.find(
      (sp) => sp.getElementsByTagName("p:ph")[0]?.getAttribute("idx") === key.idx
    );
    if (byIdx) return byIdx;
  }
  if (key.type) {
    const byType = shapes.find((sp) => {
      const t = sp.getElementsByTagName("p:ph")[0]?.getAttribute("type") ?? "";
      if (t === key.type) return true;
      if (key.type === "ctrTitle" && t === "title") return true;
      if (key.type === "subTitle" && t === "body") return true;
      return false;
    });
    if (byType) return byType;
  }
  return null;
}

function getMasterStyleContainer(
  masterDoc: Document | null,
  phType: string
): Element | null {
  if (!masterDoc) return null;
  const txStyles = masterDoc.getElementsByTagName("p:txStyles")[0];
  if (!txStyles) return null;
  if (phType === "title" || phType === "ctrTitle") {
    return findDirectChild(txStyles, "titleStyle");
  }
  if (phType === "body" || phType === "subTitle" || phType === "obj") {
    return findDirectChild(txStyles, "bodyStyle");
  }
  return findDirectChild(txStyles, "otherStyle");
}

function resolveDefaultRunStyle(
  level: number,
  lstStyle: Element | null,
  layoutLstStyle: Element | null,
  masterStyle: Element | null,
  theme: ThemeContext,
  defaultColor: string
): { fontSizePx: number; bold: boolean; italic: boolean; color: string; fontFamily?: string } {
  const lvlTag = `lvl${Math.min(9, Math.max(1, level + 1))}pPr`;
  const candidates = [
    lstStyle ? findDirectChild(lstStyle, lvlTag) : null,
    layoutLstStyle ? findDirectChild(layoutLstStyle, lvlTag) : null,
    masterStyle ? findDirectChild(masterStyle, lvlTag) : null,
    lstStyle ? findDirectChild(lstStyle, "defPPr") : null,
  ];

  let fontSizePx = 18 * PT_TO_PX;
  let bold = false;
  let italic = false;
  let color = defaultColor;
  let fontFamily: string | undefined = theme.minorFont;

  // Apply from lowest priority (master) to highest (local lstStyle)
  for (const pPr of candidates.reverse()) {
    if (!pPr) continue;
    const defRPr = findDirectChild(pPr, "defRPr");
    if (!defRPr) continue;
    const sz = defRPr.getAttribute("sz");
    if (sz) fontSizePx = (Number(sz) / 100) * PT_TO_PX;
    if (defRPr.hasAttribute("b")) bold = defRPr.getAttribute("b") === "1";
    if (defRPr.hasAttribute("i")) italic = defRPr.getAttribute("i") === "1";
    const c = resolveFill(defRPr, theme);
    if (c) color = c;
    const latin = findDirectChild(defRPr, "latin");
    const tf = latin?.getAttribute("typeface");
    if (tf && !tf.startsWith("+")) fontFamily = tf;
    else if (tf === "+mj-lt" && theme.majorFont) fontFamily = theme.majorFont;
    else if (tf === "+mn-lt" && theme.minorFont) fontFamily = theme.minorFont;
  }

  return { fontSizePx, bold, italic, color, fontFamily };
}

function isDarkHex(bg: string): boolean {
  if (!bg.startsWith("#")) return false;
  const [r, g, b] = hexToRgb(bg);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.45;
}

async function resolveImageDataUrl(
  zip: JSZip,
  rels: Map<string, RelEntry>,
  rId: string | null,
  cache: Map<string, string>
): Promise<string | undefined> {
  if (!rId) return undefined;
  const rel = rels.get(rId);
  if (!rel || !rel.type.endsWith("/image")) return undefined;
  const cached = cache.get(rel.target);
  if (cached) return cached;

  const imgFile = zip.file(rel.target);
  if (!imgFile) return undefined;
  const ext = rel.target.split(".").pop()?.toLowerCase() ?? "png";
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "svg"
        ? "image/svg+xml"
        : ext === "webp"
          ? "image/webp"
          : ext === "gif"
            ? "image/gif"
            : "image/png";
  const base64 = await imgFile.async("base64");
  const url = `data:${mime};base64,${base64}`;
  cache.set(rel.target, url);
  return url;
}

function parseShapeElement(
  sp: Element,
  layoutDoc: Document | null,
  masterDoc: Document | null,
  theme: ThemeContext,
  slideDefaultTextColor: string
): PptxShapeElement | null {
  const phKey = getPlaceholderKey(sp);
  const layoutPh = findMatchingPlaceholder(layoutDoc, phKey);
  const masterPh = findMatchingPlaceholder(masterDoc, phKey);

  const spPr = findDirectChild(sp, "spPr");
  const layoutSpPr = layoutPh ? findDirectChild(layoutPh, "spPr") : null;
  const masterSpPr = masterPh ? findDirectChild(masterPh, "spPr") : null;

  const xfrm =
    parseTransform(spPr ? findDirectChild(spPr, "xfrm") : null) ??
    parseTransform(layoutSpPr ? findDirectChild(layoutSpPr, "xfrm") : null) ??
    parseTransform(masterSpPr ? findDirectChild(masterSpPr, "xfrm") : null);

  if (!xfrm || xfrm.width <= 0 || xfrm.height <= 0) return null;

  const prst =
    spPr?.getElementsByTagName("a:prstGeom")[0]?.getAttribute("prst") ?? "rect";
  const shapeKind: PptxShapeElement["shapeKind"] =
    prst === "ellipse"
      ? "ellipse"
      : prst === "roundRect"
        ? "roundRect"
        : "rect";

  const fill =
    resolveFill(spPr, theme) ??
    (spPr && findDirectChild(spPr, "noFill")
      ? undefined
      : resolveFill(layoutSpPr, theme));

  const ln = spPr ? findDirectChild(spPr, "ln") : null;
  const strokeColor = ln ? resolveFill(ln, theme) : undefined;
  const stroke = strokeColor
    ? { color: strokeColor, width: Math.max(1, emuToPx(ln?.getAttribute("w"), 1)) }
    : undefined;

  const txBody = findDirectChild(sp, "txBody");
  const bodyPr = txBody ? findDirectChild(txBody, "bodyPr") : null;
  const anchor = bodyPr?.getAttribute("anchor") ?? "t";
  const verticalAlign: PptxShapeElement["verticalAlign"] =
    anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";

  const padding = {
    left: emuToPx(bodyPr?.getAttribute("lIns"), 10),
    right: emuToPx(bodyPr?.getAttribute("rIns"), 10),
    top: emuToPx(bodyPr?.getAttribute("tIns"), 5),
    bottom: emuToPx(bodyPr?.getAttribute("bIns"), 5),
  };

  const lstStyle = txBody ? findDirectChild(txBody, "lstStyle") : null;
  const layoutTxBody = layoutPh ? findDirectChild(layoutPh, "txBody") : null;
  const layoutLstStyle = layoutTxBody
    ? findDirectChild(layoutTxBody, "lstStyle")
    : null;
  const masterStyle = getMasterStyleContainer(masterDoc, phKey?.type ?? "");

  const paragraphs: PptxParagraph[] = [];
  if (txBody) {
    for (const p of Array.from(txBody.children)) {
      if (p.localName !== "p") continue;
      const pPr = findDirectChild(p, "pPr");
      const level = Number(pPr?.getAttribute("lvl") ?? "0");
      const algn = pPr?.getAttribute("algn") ?? "";
      const align: PptxParagraph["align"] =
        algn === "ctr"
          ? "center"
          : algn === "r"
            ? "right"
            : algn === "just"
              ? "justify"
              : "left";

      const defStyle = resolveDefaultRunStyle(
        level,
        lstStyle,
        layoutLstStyle,
        masterStyle,
        theme,
        slideDefaultTextColor
      );

      let bullet: string | undefined;
      if (pPr) {
        const buChar = findDirectChild(pPr, "buChar");
        if (buChar) bullet = buChar.getAttribute("char") ?? "•";
        else if (findDirectChild(pPr, "buAutoNum")) bullet = "•";
      }

      const spcBef = pPr ? findDirectChild(pPr, "spcBef") : null;
      const spcAft = pPr ? findDirectChild(pPr, "spcAft") : null;
      const befPts = spcBef?.getElementsByTagName("a:spcPts")[0]?.getAttribute("val");
      const aftPts = spcAft?.getElementsByTagName("a:spcPts")[0]?.getAttribute("val");

      const runs: PptxTextRun[] = [];
      for (const ch of Array.from(p.children)) {
        if (ch.localName !== "r" && ch.localName !== "fld") continue;
        const rPr = findDirectChild(ch, "rPr");
        const t = findDirectChild(ch, "t");
        const text = t?.textContent ?? "";
        if (!text) continue;

        const sz = rPr?.getAttribute("sz");
        const fontSizePx = sz
          ? (Number(sz) / 100) * PT_TO_PX
          : defStyle.fontSizePx;
        const bold = rPr?.hasAttribute("b")
          ? rPr.getAttribute("b") === "1"
          : defStyle.bold;
        const italic = rPr?.hasAttribute("i")
          ? rPr.getAttribute("i") === "1"
          : defStyle.italic;
        const u = rPr?.getAttribute("u");
        const underline = Boolean(u && u !== "none");
        const color = resolveFill(rPr, theme) ?? defStyle.color;
        const latin = rPr ? findDirectChild(rPr, "latin") : null;
        const tf = latin?.getAttribute("typeface");
        const fontFamily =
          tf && !tf.startsWith("+") ? tf : defStyle.fontFamily;

        runs.push({
          text,
          fontSizePx,
          fontFamily,
          bold,
          italic,
          underline,
          color,
        });
      }

      if (runs.length > 0) {
        paragraphs.push({
          align,
          bullet,
          spaceBeforePx: befPts ? (Number(befPts) / 100) * PT_TO_PX : 0,
          spaceAfterPx: aftPts ? (Number(aftPts) / 100) * PT_TO_PX : 4,
          runs,
        });
      }
    }
  }

  if (!fill && !stroke && paragraphs.length === 0) return null;

  return {
    type: "shape",
    ...xfrm,
    shapeKind,
    fill,
    stroke,
    verticalAlign,
    padding,
    paragraphs,
  };
}

function parseTableElement(
  gf: Element,
  theme: ThemeContext,
  defaultColor: string
): PptxTableElement | null {
  const xfrm = parseTransform(findDirectChild(gf, "xfrm"));
  const tbl = gf.getElementsByTagName("a:tbl")[0];
  if (!xfrm || !tbl) return null;

  const colWidths = Array.from(tbl.getElementsByTagName("a:gridCol")).map((c) =>
    emuToPx(c.getAttribute("w"), 80)
  );

  const rows: PptxTableCell[][] = Array.from(
    tbl.getElementsByTagName("a:tr")
  ).map((tr) =>
    Array.from(tr.getElementsByTagName("a:tc")).map((tc) => {
      const tcPr = findDirectChild(tc, "tcPr");
      const fill = resolveFill(tcPr, theme);
      const firstRPr = tc.getElementsByTagName("a:rPr")[0];
      const color = resolveFill(firstRPr, theme) ?? defaultColor;
      const bold = firstRPr?.getAttribute("b") === "1";
      const sz = firstRPr?.getAttribute("sz");
      const fontSizePx = sz ? (Number(sz) / 100) * PT_TO_PX : 14;
      const algn = tc.getElementsByTagName("a:pPr")[0]?.getAttribute("algn");
      const align =
        algn === "ctr" ? "center" : algn === "r" ? "right" : "left";
      const text = Array.from(tc.getElementsByTagName("a:t"))
        .map((t) => t.textContent ?? "")
        .join(" ")
        .trim();
      return { text, fill, color, bold, align, fontSizePx };
    })
  );

  return {
    type: "table",
    ...xfrm,
    colWidths,
    rows,
  };
}

export async function parsePptxPresentation(
  bytes: Uint8Array
): Promise<PptxPresentation> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const parser = new DOMParser();

  // 1. Presentation size
  let width = 1280;
  let height = 720;
  const presFile = zip.file("ppt/presentation.xml");
  if (presFile) {
    const presDoc = parser.parseFromString(
      await presFile.async("string"),
      "application/xml"
    );
    const sldSz = presDoc.getElementsByTagName("p:sldSz")[0];
    if (sldSz) {
      width = Math.max(320, emuToPx(sldSz.getAttribute("cx"), 1280));
      height = Math.max(240, emuToPx(sldSz.getAttribute("cy"), 720));
    }
  }

  // 2. Theme colors & fonts
  const theme: ThemeContext = {
    colors: {
      dk1: "#000000",
      lt1: "#FFFFFF",
      dk2: "#1F2937",
      lt2: "#E5E7EB",
      accent1: "#3B82F6",
      accent2: "#EF4444",
      accent3: "#10B981",
      accent4: "#8B5CF6",
      accent5: "#F59E0B",
      accent6: "#EC4899",
    },
    clrMap: {
      bg1: "lt1",
      tx1: "dk1",
      bg2: "lt2",
      tx2: "dk2",
    },
  };

  const themeFile = zip.file("ppt/theme/theme1.xml");
  if (themeFile) {
    const themeDoc = parser.parseFromString(
      await themeFile.async("string"),
      "application/xml"
    );
    const clrScheme = themeDoc.getElementsByTagName("a:clrScheme")[0];
    if (clrScheme) {
      for (const ch of Array.from(clrScheme.children)) {
        const srgb = ch.getElementsByTagName("a:srgbClr")[0]?.getAttribute("val");
        const sys = ch.getElementsByTagName("a:sysClr")[0]?.getAttribute("lastClr");
        const hex = srgb ? `#${srgb}` : sys ? `#${sys}` : undefined;
        if (hex) theme.colors[ch.localName] = hex;
      }
    }
    const fontScheme = themeDoc.getElementsByTagName("a:fontScheme")[0];
    if (fontScheme) {
      theme.majorFont =
        fontScheme
          .getElementsByTagName("a:majorFont")[0]
          ?.getElementsByTagName("a:latin")[0]
          ?.getAttribute("typeface") ?? undefined;
      theme.minorFont =
        fontScheme
          .getElementsByTagName("a:minorFont")[0]
          ?.getElementsByTagName("a:latin")[0]
          ?.getAttribute("typeface") ?? undefined;
    }
  }

  // 3. Find slides sorted numerically
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      return na - nb;
    });

  if (slidePaths.length === 0) {
    throw new Error("No se encontraron diapositivas válidas en el archivo PPTX.");
  }

  const imageCache = new Map<string, string>();
  const docCache = new Map<string, Document>();
  const relsCache = new Map<string, Map<string, RelEntry>>();

  async function getDoc(path: string): Promise<Document | null> {
    if (docCache.has(path)) return docCache.get(path)!;
    const f = zip.file(path);
    if (!f) return null;
    const d = parser.parseFromString(await f.async("string"), "application/xml");
    docCache.set(path, d);
    return d;
  }

  async function getRels(path: string): Promise<Map<string, RelEntry>> {
    if (relsCache.has(path)) return relsCache.get(path)!;
    const r = await loadRels(zip, path);
    relsCache.set(path, r);
    return r;
  }

  const slides: PptxSlide[] = [];

  for (const slidePath of slidePaths) {
    const slideNum = Number(slidePath.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
    const slideDoc = (await getDoc(slidePath))!;
    const slideRels = await getRels(slidePath);

    const layoutRel = Array.from(slideRels.values()).find((r) =>
      r.type.endsWith("/slideLayout")
    );
    const layoutPath = layoutRel?.target ?? null;
    const layoutDoc = layoutPath ? await getDoc(layoutPath) : null;
    const layoutRels = layoutPath ? await getRels(layoutPath) : new Map();

    const masterRel = Array.from(layoutRels.values()).find((r) =>
      r.type.endsWith("/slideMaster")
    );
    const masterPath = masterRel?.target ?? null;
    const masterDoc = masterPath ? await getDoc(masterPath) : null;
    const masterRels = masterPath ? await getRels(masterPath) : new Map();

    // Update clrMap from master if present
    const clrMapEl = masterDoc?.getElementsByTagName("p:clrMap")[0];
    if (clrMapEl) {
      for (const attr of Array.from(clrMapEl.attributes)) {
        theme.clrMap[attr.name] = attr.value;
      }
    }

    // Background cascade: slide -> layout -> master
    let background = theme.colors[theme.clrMap.bg1 ?? "lt1"] ?? "#FFFFFF";
    let backgroundImage: string | undefined;

    for (const [docItem, relsItem] of [
      [slideDoc, slideRels],
      [layoutDoc, layoutRels],
      [masterDoc, masterRels],
    ] as const) {
      if (!docItem) continue;
      const bg = docItem.getElementsByTagName("p:bg")[0];
      if (!bg) continue;
      const bgPr = findDirectChild(bg, "bgPr");
      if (bgPr) {
        const bgFill = resolveFill(bgPr, theme);
        if (bgFill) {
          background = bgFill;
          break;
        }
        const blip = bgPr.getElementsByTagName("a:blip")[0];
        const rEmbed = blip?.getAttribute("r:embed") ?? null;
        const imgUrl = await resolveImageDataUrl(
          zip,
          relsItem,
          rEmbed,
          imageCache
        );
        if (imgUrl) {
          backgroundImage = imgUrl;
          break;
        }
      }
      const bgRef = findDirectChild(bg, "bgRef");
      if (bgRef) {
        const refColor = resolveColorEl(firstColorChild(bgRef), theme);
        if (refColor) {
          background = refColor;
          break;
        }
      }
    }

    const defaultTextColor = isDarkHex(background)
      ? "#F1F5F9"
      : theme.colors[theme.clrMap.tx1 ?? "dk1"] ?? "#0F172A";

    const elements: PptxElement[] = [];

    // Include non-placeholder decorative shapes/images from master & layout
    const showMasterOnSlide =
      slideDoc.documentElement.getAttribute("showMasterSp") !== "0";
    const bgSources: Array<{ doc: Document | null; rels: Map<string, RelEntry> }> = [];
    if (showMasterOnSlide && masterDoc) {
      bgSources.push({ doc: masterDoc, rels: masterRels });
    }
    if (layoutDoc) {
      bgSources.push({ doc: layoutDoc, rels: layoutRels });
    }

    for (const src of bgSources) {
      const spTree = src.doc?.getElementsByTagName("p:spTree")[0];
      if (!spTree) continue;
      for (const node of Array.from(spTree.children)) {
        if (node.localName === "sp" && !getPlaceholderKey(node)) {
          const el = parseShapeElement(
            node,
            null,
            null,
            theme,
            defaultTextColor
          );
          if (el) elements.push(el);
        } else if (node.localName === "pic") {
          const spPr = findDirectChild(node, "spPr");
          const xfrm = parseTransform(
            spPr ? findDirectChild(spPr, "xfrm") : null
          );
          const blip = node.getElementsByTagName("a:blip")[0];
          const rEmbed = blip?.getAttribute("r:embed") ?? null;
          const imgUrl = await resolveImageDataUrl(
            zip,
            src.rels,
            rEmbed,
            imageCache
          );
          if (xfrm && imgUrl) {
            elements.push({ type: "image", ...xfrm, src: imgUrl });
          }
        }
      }
    }

    // Slide elements in exact z-order
    const slideSpTree = slideDoc.getElementsByTagName("p:spTree")[0];
    if (slideSpTree) {
      for (const node of Array.from(slideSpTree.children)) {
        if (node.localName === "sp") {
          const el = parseShapeElement(
            node,
            layoutDoc,
            masterDoc,
            theme,
            defaultTextColor
          );
          if (el) elements.push(el);
        } else if (node.localName === "pic") {
          const spPr = findDirectChild(node, "spPr");
          const xfrm = parseTransform(
            spPr ? findDirectChild(spPr, "xfrm") : null
          );
          const blip = node.getElementsByTagName("a:blip")[0];
          const rEmbed = blip?.getAttribute("r:embed") ?? null;
          const imgUrl = await resolveImageDataUrl(
            zip,
            slideRels,
            rEmbed,
            imageCache
          );
          if (xfrm && imgUrl) {
            elements.push({ type: "image", ...xfrm, src: imgUrl });
          }
        } else if (node.localName === "graphicFrame") {
          const el = parseTableElement(node, theme, defaultTextColor);
          if (el) elements.push(el);
        }
      }
    }

    // Speaker notes
    let notes = "";
    const notesRel = Array.from(slideRels.values()).find((r) =>
      r.type.endsWith("/notesSlide")
    );
    if (notesRel) {
      const notesDoc = await getDoc(notesRel.target);
      if (notesDoc) {
        notes = Array.from(notesDoc.getElementsByTagName("a:p"))
          .map((p) =>
            Array.from(p.getElementsByTagName("a:t"))
              .map((t) => t.textContent ?? "")
              .join("")
              .trim()
          )
          .filter((line) => line && line !== String(slideNum))
          .join("\n");
      }
    }

    slides.push({
      number: slideNum,
      background,
      backgroundImage,
      elements,
      notes,
    });
  }

  return { width, height, slides };
}
