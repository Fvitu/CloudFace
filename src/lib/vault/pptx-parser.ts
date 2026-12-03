import type JSZip from "jszip";
import { sanitizeFontFamily, sanitizeSvgBytesToDataUrl } from "./sanitize";

const EMU_PER_PX = 9525; // 96 DPI: 914400 EMU/in / 96 px/in = 9525
const PT_TO_PX = 96 / 72;

export interface PptxTextRun {
  text: string;
  fontSizePx: number;
  fontFamily?: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  uppercase?: boolean;
  letterSpacingPx?: number;
  highlight?: string;
  color: string;
  isLineBreak?: boolean;
}

export interface PptxParagraph {
  align: "left" | "center" | "right" | "justify";
  bullet?: string;
  bulletColor?: string;
  marginLeftPx?: number;
  indentPx?: number;
  lineHeight?: number;
  spaceBeforePx: number;
  spaceAfterPx: number;
  runs: PptxTextRun[];
}

export interface PptxStroke {
  color: string;
  width: number;
  dash?: "solid" | "dash" | "dot" | "dashDot";
  headEnd?: string;
  tailEnd?: string;
}

export interface PptxShapeElement {
  type: "shape";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipH?: boolean;
  flipV?: boolean;
  prst: string;
  adj?: number;
  customPath?: { pathData: string; viewW: number; viewH: number };
  fill?: string;
  imageFill?: string;
  stroke?: PptxStroke;
  shadow?: string;
  isConnector?: boolean;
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
  flipH?: boolean;
  flipV?: boolean;
  src: string;
  crop?: { l: number; t: number; r: number; b: number };
}

export interface PptxTableCell {
  paragraphs: PptxParagraph[];
  text: string;
  fill?: string;
  borders?: {
    top?: string;
    right?: string;
    bottom?: string;
    left?: string;
  };
  vAlign?: "top" | "middle" | "bottom";
  padding?: { top: number; right: number; bottom: number; left: number };
  colSpan?: number;
  rowSpan?: number;
  hidden?: boolean;
}

export interface PptxTableElement {
  type: "table";
  x: number;
  y: number;
  width: number;
  height: number;
  colWidths: number[];
  rowHeights: number[];
  rows: PptxTableCell[][];
}

export interface PptxChartSeries {
  name: string;
  color: string;
  values: number[];
}

export interface PptxChartElement {
  type: "chart";
  x: number;
  y: number;
  width: number;
  height: number;
  chartKind: "bar" | "column" | "line" | "pie" | "area";
  title?: string;
  categories: string[];
  series: PptxChartSeries[];
}

export type PptxElement =
  | PptxShapeElement
  | PptxImageElement
  | PptxTableElement
  | PptxChartElement;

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
  fillStyles: Element[];
  lnStyles: Element[];
  bgFillStyles: Element[];
}

interface BoxTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipH?: boolean;
  flipV?: boolean;
}

interface GroupTransform {
  offX: number;
  offY: number;
  extW: number;
  extH: number;
  chOffX: number;
  chOffY: number;
  chExtW: number;
  chExtH: number;
  rotation: number;
  flipH?: boolean;
  flipV?: boolean;
}

function emuToPx(emu: string | null | undefined, fallback = 0): number {
  if (!emu) return fallback;
  const n = Number(emu);
  return Number.isFinite(n) ? n / EMU_PER_PX : fallback;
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

function applyColorTransforms(hex: string, colorEl: Element): string {
  let [r, g, b] = hexToRgb(hex);
  let alpha = 1;

  for (const child of Array.from(colorEl.children)) {
    const val = Number(child.getAttribute("val") ?? "0") / 100000;
    const tag = child.localName;
    if (tag === "lumMod" || tag === "lumOff" || tag === "satMod" || tag === "satOff") {
      const [h, sInit, lInit] = rgbToHsl(r, g, b);
      let s = sInit;
      let l = lInit;
      if (tag === "lumMod") l = Math.max(0, Math.min(1, l * val));
      else if (tag === "lumOff") l = Math.max(0, Math.min(1, l + val));
      else if (tag === "satMod") s = Math.max(0, Math.min(1, s * val));
      else if (tag === "satOff") s = Math.max(0, Math.min(1, s + val));
      [r, g, b] = hslToRgb(h, s, l);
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

const PRESET_COLOR_MAP: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  red: "#FF0000",
  green: "#008000",
  blue: "#0000FF",
  yellow: "#FFFF00",
  gray: "#808080",
  grey: "#808080",
  silver: "#C0C0C0",
  navy: "#000080",
  teal: "#008080",
  orange: "#FFA500",
};

function resolveColorEl(
  colorEl: Element | null | undefined,
  theme: ThemeContext,
  overrideClr?: string
): string | undefined {
  if (!colorEl) return undefined;
  const tag = colorEl.localName;
  let baseHex: string | undefined;

  if (tag === "srgbClr") {
    const val = colorEl.getAttribute("val");
    if (val) baseHex = `#${val}`;
  } else if (tag === "schemeClr") {
    const val = colorEl.getAttribute("val") ?? "";
    if (val === "phClr" && overrideClr) {
      baseHex = overrideClr;
    } else {
      const mapped = theme.clrMap[val] ?? val;
      baseHex = theme.colors[mapped] ?? theme.colors[val];
    }
  } else if (tag === "sysClr") {
    baseHex = colorEl.getAttribute("lastClr")
      ? `#${colorEl.getAttribute("lastClr")}`
      : undefined;
  } else if (tag === "prstClr") {
    const val = colorEl.getAttribute("val") ?? "";
    baseHex = PRESET_COLOR_MAP[val];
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
      ch.localName === "sysClr" ||
      ch.localName === "prstClr"
    ) {
      return ch;
    }
  }
  return null;
}

function resolveFill(
  container: Element | null | undefined,
  theme: ThemeContext,
  phClr?: string
): { fill?: string; explicitNoFill?: boolean } {
  if (!container) return {};
  for (const ch of Array.from(container.children)) {
    if (ch.localName === "noFill") return { explicitNoFill: true };
    if (ch.localName === "solidFill") {
      return { fill: resolveColorEl(firstColorChild(ch), theme, phClr) };
    }
    if (ch.localName === "gradFill") {
      const gsLst = Array.from(ch.getElementsByTagName("a:gs"));
      const stops = gsLst
        .map((gs) => {
          const pos = Number(gs.getAttribute("pos") ?? "0") / 1000;
          const col = resolveColorEl(firstColorChild(gs), theme, phClr);
          return col ? `${col} ${pos.toFixed(0)}%` : null;
        })
        .filter((s): s is string => Boolean(s));
      if (stops.length >= 2) {
        const pathEl = ch.getElementsByTagName("a:path")[0];
        if (pathEl) {
          return { fill: `radial-gradient(circle, ${stops.join(", ")})` };
        }
        const lin = ch.getElementsByTagName("a:lin")[0];
        const ang = Number(lin?.getAttribute("ang") ?? "0") / 60000;
        return {
          fill: `linear-gradient(${Math.round(ang + 90)}deg, ${stops.join(", ")})`,
        };
      }
      if (stops.length === 1) {
        const col = resolveColorEl(firstColorChild(gsLst[0]), theme, phClr);
        return { fill: col };
      }
    }
  }
  return {};
}

function resolveFillFromStyleRef(
  refEl: Element | null | undefined,
  styleList: Element[],
  theme: ThemeContext
): string | undefined {
  if (!refEl) return undefined;
  const idx = Number(refEl.getAttribute("idx") ?? "0");
  const phClr = resolveColorEl(firstColorChild(refEl), theme);
  if (idx === 0) return undefined;
  const listIdx = idx >= 1001 ? idx - 1001 : idx - 1;
  const styleNode = styleList[listIdx];
  if (styleNode) {
    if (styleNode.localName === "solidFill" || styleNode.localName === "gradFill") {
      const wrap = styleNode.ownerDocument.createElement("tmp");
      wrap.appendChild(styleNode.cloneNode(true));
      const res = resolveFill(wrap, theme, phClr);
      if (res.fill) return res.fill;
    }
    const res = resolveFill(styleNode, theme, phClr);
    if (res.fill) return res.fill;
  }
  return phClr;
}

function findDirectChild(parent: Element, localName: string): Element | null {
  for (const ch of Array.from(parent.children)) {
    if (ch.localName === localName) return ch;
  }
  return null;
}

function parseTransform(xfrm: Element | null | undefined): BoxTransform | null {
  if (!xfrm) return null;
  const off = findDirectChild(xfrm, "off") ?? xfrm.getElementsByTagName("a:off")[0];
  const ext = findDirectChild(xfrm, "ext") ?? xfrm.getElementsByTagName("a:ext")[0];
  if (!off || !ext) return null;
  const x = emuToPx(off.getAttribute("x"));
  const y = emuToPx(off.getAttribute("y"));
  const width = emuToPx(ext.getAttribute("cx"));
  const height = emuToPx(ext.getAttribute("cy"));
  const rotRaw = Number(xfrm.getAttribute("rot") ?? "0");
  const rotation = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
  const flipH = xfrm.getAttribute("flipH") === "1";
  const flipV = xfrm.getAttribute("flipV") === "1";
  return { x, y, width, height, rotation, flipH, flipV };
}

function parseGroupTransform(xfrm: Element | null | undefined): GroupTransform | null {
  if (!xfrm) return null;
  const off = findDirectChild(xfrm, "off");
  const ext = findDirectChild(xfrm, "ext");
  const chOff = findDirectChild(xfrm, "chOff");
  const chExt = findDirectChild(xfrm, "chExt");
  if (!off || !ext) return null;
  const offX = emuToPx(off.getAttribute("x"));
  const offY = emuToPx(off.getAttribute("y"));
  const extW = Math.max(1, emuToPx(ext.getAttribute("cx"), 1));
  const extH = Math.max(1, emuToPx(ext.getAttribute("cy"), 1));
  const chOffX = chOff ? emuToPx(chOff.getAttribute("x")) : offX;
  const chOffY = chOff ? emuToPx(chOff.getAttribute("y")) : offY;
  const chExtW = chExt ? Math.max(1, emuToPx(chExt.getAttribute("cx"), extW)) : extW;
  const chExtH = chExt ? Math.max(1, emuToPx(chExt.getAttribute("cy"), extH)) : extH;
  const rotRaw = Number(xfrm.getAttribute("rot") ?? "0");
  const rotation = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
  const flipH = xfrm.getAttribute("flipH") === "1";
  const flipV = xfrm.getAttribute("flipV") === "1";
  return {
    offX,
    offY,
    extW,
    extH,
    chOffX,
    chOffY,
    chExtW,
    chExtH,
    rotation,
    flipH,
    flipV,
  };
}

function applyGroupTransform(box: BoxTransform, grp: GroupTransform | null): BoxTransform {
  if (!grp) return box;
  const sx = grp.extW / grp.chExtW;
  const sy = grp.extH / grp.chExtH;
  return {
    x: grp.offX + (box.x - grp.chOffX) * sx,
    y: grp.offY + (box.y - grp.chOffY) * sy,
    width: box.width * sx,
    height: box.height * sy,
    rotation: box.rotation + grp.rotation,
    flipH: Boolean(box.flipH) !== Boolean(grp.flipH),
    flipV: Boolean(box.flipV) !== Boolean(grp.flipV),
  };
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

function resolveDefaultParaAndRunStyle(
  level: number,
  lstStyle: Element | null,
  layoutLstStyle: Element | null,
  masterStyle: Element | null,
  theme: ThemeContext,
  defaultColor: string,
  fontRefColor?: string
) {
  const lvlTag = `lvl${Math.min(9, Math.max(1, level + 1))}pPr`;
  const candidates = [
    masterStyle ? findDirectChild(masterStyle, lvlTag) : null,
    masterStyle ? findDirectChild(masterStyle, "defPPr") : null,
    layoutLstStyle ? findDirectChild(layoutLstStyle, lvlTag) : null,
    layoutLstStyle ? findDirectChild(layoutLstStyle, "defPPr") : null,
    lstStyle ? findDirectChild(lstStyle, lvlTag) : null,
    lstStyle ? findDirectChild(lstStyle, "defPPr") : null,
  ];

  let fontSizePx = 18 * PT_TO_PX;
  let bold = false;
  let italic = false;
  let color = fontRefColor ?? defaultColor;
  let fontFamily: string | undefined = theme.minorFont;
  let align: PptxParagraph["align"] = "left";
  let marginLeftPx = 0;
  let indentPx = 0;
  let bullet: string | undefined;
  let bulletExplicitNone = false;
  let bulletAutoNumType: string | undefined;

  for (const pPr of candidates) {
    if (!pPr) continue;
    const algn = pPr.getAttribute("algn");
    if (algn === "ctr") align = "center";
    else if (algn === "r") align = "right";
    else if (algn === "just") align = "justify";
    else if (algn === "l") align = "left";

    if (pPr.hasAttribute("marL")) marginLeftPx = emuToPx(pPr.getAttribute("marL"));
    if (pPr.hasAttribute("indent")) indentPx = emuToPx(pPr.getAttribute("indent"));

    if (findDirectChild(pPr, "buNone")) {
      bulletExplicitNone = true;
      bullet = undefined;
      bulletAutoNumType = undefined;
    } else {
      const buChar = findDirectChild(pPr, "buChar");
      const buAuto = findDirectChild(pPr, "buAutoNum");
      if (buChar) {
        bulletExplicitNone = false;
        bullet = buChar.getAttribute("char") ?? "•";
        bulletAutoNumType = undefined;
      } else if (buAuto) {
        bulletExplicitNone = false;
        bulletAutoNumType = buAuto.getAttribute("type") ?? "arabicPeriod";
      }
    }

    const defRPr = findDirectChild(pPr, "defRPr");
    if (!defRPr) continue;
    const sz = defRPr.getAttribute("sz");
    if (sz) fontSizePx = (Number(sz) / 100) * PT_TO_PX;
    if (defRPr.hasAttribute("b")) bold = defRPr.getAttribute("b") === "1";
    if (defRPr.hasAttribute("i")) italic = defRPr.getAttribute("i") === "1";
    const c = resolveFill(defRPr, theme).fill;
    if (c) color = c;
    const latin = findDirectChild(defRPr, "latin");
    const tf = latin?.getAttribute("typeface");
    if (tf && !tf.startsWith("+")) fontFamily = sanitizeFontFamily(tf);
    else if (tf === "+mj-lt" && theme.majorFont) fontFamily = sanitizeFontFamily(theme.majorFont);
    else if (tf === "+mn-lt" && theme.minorFont) fontFamily = sanitizeFontFamily(theme.minorFont);
  }

  return {
    fontSizePx,
    bold,
    italic,
    color,
    fontFamily,
    align,
    marginLeftPx,
    indentPx,
    bullet,
    bulletExplicitNone,
    bulletAutoNumType,
  };
}

function formatAutoNum(type: string, n: number): string {
  if (type.startsWith("alphaLc")) {
    return `${String.fromCharCode(96 + ((n - 1) % 26) + 1)}.`;
  }
  if (type.startsWith("alphaUc")) {
    return `${String.fromCharCode(64 + ((n - 1) % 26) + 1)}.`;
  }
  if (type.startsWith("romanLc")) {
    const romans = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
    return `${romans[n - 1] ?? n}.`;
  }
  if (type.startsWith("romanUc")) {
    const romans = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
    return `${romans[n - 1] ?? n}.`;
  }
  return `${n}.`;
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
  if (ext === "svg") {
    const svgBytes = await imgFile.async("uint8array");
    const safeUrl = await sanitizeSvgBytesToDataUrl(svgBytes);
    if (safeUrl) cache.set(rel.target, safeUrl);
    return safeUrl;
  }
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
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

function parseCustomGeom(
  spPr: Element | null
): { pathData: string; viewW: number; viewH: number } | undefined {
  if (!spPr) return undefined;
  const custGeom = findDirectChild(spPr, "custGeom");
  if (!custGeom) return undefined;
  const pathLst = findDirectChild(custGeom, "pathLst");
  if (!pathLst) return undefined;
  const pathEl = findDirectChild(pathLst, "path");
  if (!pathEl) return undefined;

  const viewW = Math.max(1, Number(pathEl.getAttribute("w") ?? "100"));
  const viewH = Math.max(1, Number(pathEl.getAttribute("h") ?? "100"));
  const cmds: string[] = [];

  const ptNum = (pt: Element, attr: "x" | "y"): number => {
    const n = Number(pt.getAttribute(attr) ?? "0");
    return Number.isFinite(n) ? n : 0;
  };

  for (const ch of Array.from(pathEl.children)) {
    if (ch.localName === "moveTo") {
      const pt = findDirectChild(ch, "pt");
      if (pt) {
        cmds.push(`M ${ptNum(pt, "x")} ${ptNum(pt, "y")}`);
      }
    } else if (ch.localName === "lnTo") {
      const pt = findDirectChild(ch, "pt");
      if (pt) {
        cmds.push(`L ${ptNum(pt, "x")} ${ptNum(pt, "y")}`);
      }
    } else if (ch.localName === "cubicBezTo") {
      const pts = Array.from(ch.children).filter((p) => p.localName === "pt");
      if (pts.length === 3) {
        cmds.push(
          `C ${ptNum(pts[0], "x")} ${ptNum(pts[0], "y")}, ${ptNum(pts[1], "x")} ${ptNum(pts[1], "y")}, ${ptNum(pts[2], "x")} ${ptNum(pts[2], "y")}`
        );
      }
    } else if (ch.localName === "quadBezTo") {
      const pts = Array.from(ch.children).filter((p) => p.localName === "pt");
      if (pts.length === 2) {
        cmds.push(
          `Q ${ptNum(pts[0], "x")} ${ptNum(pts[0], "y")}, ${ptNum(pts[1], "x")} ${ptNum(pts[1], "y")}`
        );
      }
    } else if (ch.localName === "close") {
      cmds.push("Z");
    }
  }

  if (cmds.length === 0) return undefined;
  return { pathData: cmds.join(" "), viewW, viewH };
}

function parseParagraphs(
  txBody: Element | null,
  lstStyle: Element | null,
  layoutLstStyle: Element | null,
  masterStyle: Element | null,
  theme: ThemeContext,
  slideDefaultTextColor: string,
  fontRefColor: string | undefined,
  fontScaleFactor: number,
  slideNum: number
): PptxParagraph[] {
  if (!txBody) return [];
  const paragraphs: PptxParagraph[] = [];
  const levelCounters = new Map<number, number>();

  for (const p of Array.from(txBody.children)) {
    if (p.localName !== "p") continue;
    const pPr = findDirectChild(p, "pPr");
    const level = Number(pPr?.getAttribute("lvl") ?? "0");

    const defStyle = resolveDefaultParaAndRunStyle(
      level,
      lstStyle,
      layoutLstStyle,
      masterStyle,
      theme,
      slideDefaultTextColor,
      fontRefColor
    );

    const algn = pPr?.getAttribute("algn") ?? "";
    const align: PptxParagraph["align"] =
      algn === "ctr"
        ? "center"
        : algn === "r"
          ? "right"
          : algn === "just"
            ? "justify"
            : algn === "l"
              ? "left"
              : defStyle.align;

    const marginLeftPx = pPr?.hasAttribute("marL")
      ? emuToPx(pPr.getAttribute("marL"))
      : defStyle.marginLeftPx;
    const indentPx = pPr?.hasAttribute("indent")
      ? emuToPx(pPr.getAttribute("indent"))
      : defStyle.indentPx;

    let bullet: string | undefined = defStyle.bullet;
    let bulletColor: string | undefined;

    if (pPr && findDirectChild(pPr, "buNone")) {
      bullet = undefined;
      levelCounters.delete(level);
    } else if (pPr) {
      const buChar = findDirectChild(pPr, "buChar");
      const buAuto = findDirectChild(pPr, "buAutoNum");
      const buClr = findDirectChild(pPr, "buClr");
      if (buClr) bulletColor = resolveColorEl(firstColorChild(buClr), theme);

      if (buChar) {
        bullet = buChar.getAttribute("char") ?? "•";
      } else if (buAuto) {
        const startAt = Number(buAuto.getAttribute("startAt") ?? "1");
        const nextNum = (levelCounters.get(level) ?? startAt - 1) + 1;
        levelCounters.set(level, nextNum);
        bullet = formatAutoNum(buAuto.getAttribute("type") ?? "arabicPeriod", nextNum);
      } else if (defStyle.bulletAutoNumType && !defStyle.bulletExplicitNone) {
        const nextNum = (levelCounters.get(level) ?? 0) + 1;
        levelCounters.set(level, nextNum);
        bullet = formatAutoNum(defStyle.bulletAutoNumType, nextNum);
      }
    } else if (defStyle.bulletAutoNumType && !defStyle.bulletExplicitNone) {
      const nextNum = (levelCounters.get(level) ?? 0) + 1;
      levelCounters.set(level, nextNum);
      bullet = formatAutoNum(defStyle.bulletAutoNumType, nextNum);
    }

    const lnSpc = pPr ? findDirectChild(pPr, "lnSpc") : null;
    const spcPct = lnSpc ? findDirectChild(lnSpc, "spcPct") : null;
    const lineHeight = spcPct
      ? Math.max(0.85, Number(spcPct.getAttribute("val") ?? "115000") / 100000)
      : 1.18;

    const spcBef = pPr ? findDirectChild(pPr, "spcBef") : null;
    const spcAft = pPr ? findDirectChild(pPr, "spcAft") : null;
    const befPts = spcBef?.getElementsByTagName("a:spcPts")[0]?.getAttribute("val");
    const aftPts = spcAft?.getElementsByTagName("a:spcPts")[0]?.getAttribute("val");

    const runs: PptxTextRun[] = [];
    for (const ch of Array.from(p.children)) {
      if (ch.localName === "br") {
        runs.push({
          text: "\n",
          fontSizePx: defStyle.fontSizePx * fontScaleFactor,
          bold: defStyle.bold,
          italic: defStyle.italic,
          underline: false,
          color: defStyle.color,
          isLineBreak: true,
        });
        continue;
      }
      if (ch.localName !== "r" && ch.localName !== "fld") continue;
      const rPr = findDirectChild(ch, "rPr");
      const t = findDirectChild(ch, "t");
      let text = t?.textContent ?? "";
      if (ch.localName === "fld" && ch.getAttribute("type") === "slidenum") {
        text = String(slideNum);
      }
      if (!text) continue;

      const sz = rPr?.getAttribute("sz");
      const fontSizePx =
        (sz ? (Number(sz) / 100) * PT_TO_PX : defStyle.fontSizePx) *
        fontScaleFactor;
      const bold = rPr?.hasAttribute("b")
        ? rPr.getAttribute("b") === "1"
        : defStyle.bold;
      const italic = rPr?.hasAttribute("i")
        ? rPr.getAttribute("i") === "1"
        : defStyle.italic;
      const u = rPr?.getAttribute("u");
      const underline = Boolean(u && u !== "none");
      const strikeAttr = rPr?.getAttribute("strike");
      const strike = Boolean(strikeAttr && strikeAttr !== "noStrike");
      const baseline = Number(rPr?.getAttribute("baseline") ?? "0");
      const superscript = baseline > 0;
      const subscript = baseline < 0;
      const cap = rPr?.getAttribute("cap");
      const uppercase = cap === "all";
      const spc = Number(rPr?.getAttribute("spc") ?? "0");
      const letterSpacingPx = spc ? (spc / 100) * PT_TO_PX : undefined;
      const highlightEl = rPr ? findDirectChild(rPr, "highlight") : null;
      const highlight = highlightEl
        ? resolveColorEl(firstColorChild(highlightEl), theme)
        : undefined;
      const color = resolveFill(rPr, theme).fill ?? defStyle.color;
      const latin = rPr ? findDirectChild(rPr, "latin") : null;
      const tf = latin?.getAttribute("typeface");
      const fontFamily =
        tf && !tf.startsWith("+") ? sanitizeFontFamily(tf) : defStyle.fontFamily;

      runs.push({
        text,
        fontSizePx,
        fontFamily,
        bold,
        italic,
        underline,
        strike,
        superscript,
        subscript,
        uppercase,
        letterSpacingPx,
        highlight,
        color,
      });
    }

    if (runs.length > 0) {
      paragraphs.push({
        align,
        bullet,
        bulletColor,
        marginLeftPx: marginLeftPx > 0 ? marginLeftPx : undefined,
        indentPx: indentPx !== 0 ? indentPx : undefined,
        lineHeight,
        spaceBeforePx: befPts ? (Number(befPts) / 100) * PT_TO_PX : 0,
        spaceAfterPx: aftPts ? (Number(aftPts) / 100) * PT_TO_PX : 3,
        runs,
      });
    }
  }

  return paragraphs;
}

async function parseShapeElement(
  sp: Element,
  layoutDoc: Document | null,
  masterDoc: Document | null,
  theme: ThemeContext,
  slideDefaultTextColor: string,
  zip: JSZip,
  rels: Map<string, RelEntry>,
  imageCache: Map<string, string>,
  groupTransform: GroupTransform | null,
  slideNum: number
): Promise<PptxShapeElement | null> {
  const isConnector = sp.localName === "cxnSp";
  const phKey = getPlaceholderKey(sp);
  const layoutPh = findMatchingPlaceholder(layoutDoc, phKey);
  const masterPh = findMatchingPlaceholder(masterDoc, phKey);

  const spPr = findDirectChild(sp, "spPr");
  const layoutSpPr = layoutPh ? findDirectChild(layoutPh, "spPr") : null;
  const masterSpPr = masterPh ? findDirectChild(masterPh, "spPr") : null;

  const localXfrm =
    parseTransform(spPr ? findDirectChild(spPr, "xfrm") : null) ??
    parseTransform(layoutSpPr ? findDirectChild(layoutSpPr, "xfrm") : null) ??
    parseTransform(masterSpPr ? findDirectChild(masterSpPr, "xfrm") : null);

  if (!localXfrm) return null;
  const xfrm = applyGroupTransform(localXfrm, groupTransform);

  if (!isConnector && (xfrm.width <= 0 || xfrm.height <= 0)) return null;
  if (isConnector && xfrm.width <= 0 && xfrm.height <= 0) return null;

  const prstGeomEl =
    (spPr ? findDirectChild(spPr, "prstGeom") : null) ??
    (layoutSpPr ? findDirectChild(layoutSpPr, "prstGeom") : null) ??
    (masterSpPr ? findDirectChild(masterSpPr, "prstGeom") : null);

  const prst =
    prstGeomEl?.getAttribute("prst") ?? (isConnector ? "straightConnector1" : "rect");

  const avLst = prstGeomEl ? findDirectChild(prstGeomEl, "avLst") : null;
  const firstGd = avLst ? findDirectChild(avLst, "gd") : null;
  const fmla = firstGd?.getAttribute("fmla");
  let adj: number | undefined;
  if (fmla && fmla.startsWith("val ")) {
    const v = Number(fmla.slice(4));
    if (Number.isFinite(v)) adj = v / 100000;
  }

  const customPath = parseCustomGeom(spPr);

  const styleEl = findDirectChild(sp, "style");
  const fillRef = styleEl ? findDirectChild(styleEl, "fillRef") : null;
  const lnRef = styleEl ? findDirectChild(styleEl, "lnRef") : null;
  const fontRef = styleEl ? findDirectChild(styleEl, "fontRef") : null;

  // Fill cascade: spPr -> layoutSpPr -> masterSpPr -> p:style/fillRef
  let fill: string | undefined;
  let imageFill: string | undefined;

  const spFillRes = resolveFill(spPr, theme);
  if (spFillRes.fill) {
    fill = spFillRes.fill;
  } else if (!spFillRes.explicitNoFill) {
    const layFillRes = resolveFill(layoutSpPr, theme);
    if (layFillRes.fill) fill = layFillRes.fill;
    else if (!layFillRes.explicitNoFill) {
      const masFillRes = resolveFill(masterSpPr, theme);
      if (masFillRes.fill) fill = masFillRes.fill;
      else if (!masFillRes.explicitNoFill && !isConnector) {
        fill = resolveFillFromStyleRef(fillRef, theme.fillStyles, theme);
      }
    }
  }

  const blipFill = spPr ? findDirectChild(spPr, "blipFill") : null;
  if (blipFill) {
    const blip = blipFill.getElementsByTagName("a:blip")[0];
    const rEmbed =
      blip?.getAttribute("r:embed") ??
      blip?.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "embed"
      ) ??
      null;
    imageFill = await resolveImageDataUrl(zip, rels, rEmbed, imageCache);
  }

  // Stroke
  const ln =
    (spPr ? findDirectChild(spPr, "ln") : null) ??
    (layoutSpPr ? findDirectChild(layoutSpPr, "ln") : null);
  let stroke: PptxStroke | undefined;
  if (ln) {
    const lnFill = resolveFill(ln, theme);
    if (!lnFill.explicitNoFill) {
      const strokeColor =
        lnFill.fill ?? resolveFillFromStyleRef(lnRef, theme.lnStyles, theme);
      if (strokeColor) {
        const dashVal = findDirectChild(ln, "prstDash")?.getAttribute("val");
        const dash: PptxStroke["dash"] =
          dashVal === "dot" || dashVal === "sysDot"
            ? "dot"
            : dashVal?.includes("DashDot")
              ? "dashDot"
              : dashVal && dashVal !== "solid"
                ? "dash"
                : "solid";
        const headEnd = findDirectChild(ln, "headEnd")?.getAttribute("type") ?? undefined;
        const tailEnd = findDirectChild(ln, "tailEnd")?.getAttribute("type") ?? undefined;
        stroke = {
          color: strokeColor,
          width: Math.max(1, emuToPx(ln.getAttribute("w"), 1.25)),
          dash,
          headEnd: headEnd && headEnd !== "none" ? headEnd : undefined,
          tailEnd: tailEnd && tailEnd !== "none" ? tailEnd : undefined,
        };
      }
    }
  } else if (lnRef && Number(lnRef.getAttribute("idx") ?? "0") > 0) {
    const col = resolveFillFromStyleRef(lnRef, theme.lnStyles, theme);
    if (col) stroke = { color: col, width: 1.25, dash: "solid" };
  }

  // Drop shadow from effectLst > outerShdw
  let shadow: string | undefined;
  const effectLst = spPr ? findDirectChild(spPr, "effectLst") : null;
  const outerShdw = effectLst ? findDirectChild(effectLst, "outerShdw") : null;
  if (outerShdw) {
    const dist = emuToPx(outerShdw.getAttribute("dist"), 3);
    const blur = emuToPx(outerShdw.getAttribute("blurRad"), 6);
    const dir = (Number(outerShdw.getAttribute("dir") ?? "2700000") / 60000) * (Math.PI / 180);
    const dx = Math.round(Math.cos(dir) * dist);
    const dy = Math.round(Math.sin(dir) * dist);
    const shdwCol =
      resolveColorEl(firstColorChild(outerShdw), theme) ?? "rgba(0,0,0,0.25)";
    shadow = `${dx}px ${dy}px ${Math.round(blur)}px ${shdwCol}`;
  }

  const txBody = findDirectChild(sp, "txBody");
  const layoutTxBody = layoutPh ? findDirectChild(layoutPh, "txBody") : null;
  const masterTxBody = masterPh ? findDirectChild(masterPh, "txBody") : null;
  const bodyPr =
    (txBody ? findDirectChild(txBody, "bodyPr") : null) ??
    (layoutTxBody ? findDirectChild(layoutTxBody, "bodyPr") : null) ??
    (masterTxBody ? findDirectChild(masterTxBody, "bodyPr") : null);

  const anchor = bodyPr?.getAttribute("anchor") ?? "t";
  const verticalAlign: PptxShapeElement["verticalAlign"] =
    anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";

  const padding = {
    left: emuToPx(bodyPr?.getAttribute("lIns"), 8),
    right: emuToPx(bodyPr?.getAttribute("rIns"), 8),
    top: emuToPx(bodyPr?.getAttribute("tIns"), 4),
    bottom: emuToPx(bodyPr?.getAttribute("bIns"), 4),
  };

  const normAutofit = bodyPr ? findDirectChild(bodyPr, "normAutofit") : null;
  const fontScaleAttr = Number(normAutofit?.getAttribute("fontScale") ?? "100000");
  const fontScaleFactor =
    Number.isFinite(fontScaleAttr) && fontScaleAttr > 10000
      ? fontScaleAttr / 100000
      : 1;

  const lstStyle = txBody ? findDirectChild(txBody, "lstStyle") : null;
  const layoutLstStyle = layoutTxBody
    ? findDirectChild(layoutTxBody, "lstStyle")
    : null;
  const masterStyle = getMasterStyleContainer(masterDoc, phKey?.type ?? "");
  const fontRefColor = fontRef
    ? resolveColorEl(firstColorChild(fontRef), theme)
    : undefined;

  const paragraphs = parseParagraphs(
    txBody,
    lstStyle,
    layoutLstStyle,
    masterStyle,
    theme,
    slideDefaultTextColor,
    fontRefColor,
    fontScaleFactor,
    slideNum
  );

  if (!fill && !imageFill && !stroke && paragraphs.length === 0) return null;

  return {
    type: "shape",
    ...xfrm,
    prst,
    adj,
    customPath,
    fill,
    imageFill,
    stroke,
    shadow,
    isConnector,
    verticalAlign,
    padding,
    paragraphs,
  };
}

function parseTableElement(
  gf: Element,
  theme: ThemeContext,
  defaultColor: string,
  groupTransform: GroupTransform | null,
  slideNum: number
): PptxTableElement | null {
  const localXfrm = parseTransform(findDirectChild(gf, "xfrm"));
  const tbl = gf.getElementsByTagName("a:tbl")[0];
  if (!localXfrm || !tbl) return null;
  const xfrm = applyGroupTransform(localXfrm, groupTransform);

  const tblPr = findDirectChild(tbl, "tblPr");
  const firstRowStyled = tblPr?.getAttribute("firstRow") === "1";
  const bandRowStyled = tblPr?.getAttribute("bandRow") === "1";

  const colWidths = Array.from(tbl.getElementsByTagName("a:gridCol")).map((c) =>
    emuToPx(c.getAttribute("w"), 80)
  );

  const trs = Array.from(tbl.getElementsByTagName("a:tr"));
  const rowHeights = trs.map((tr) => Math.max(24, emuToPx(tr.getAttribute("h"), 32)));

  const accentColor = theme.colors.accent1 ?? "#4472C4";
  const headerTextColor = isDarkHex(accentColor) ? "#FFFFFF" : "#111827";

  const rows: PptxTableCell[][] = trs.map((tr, rIdx) =>
    Array.from(tr.getElementsByTagName("a:tc")).map((tc) => {
      const hMerge = tc.getAttribute("hMerge") === "1";
      const vMerge = tc.getAttribute("vMerge") === "1";
      const gridSpan = Number(tc.getAttribute("gridSpan") ?? "1");
      const rowSpan = Number(tc.getAttribute("rowSpan") ?? "1");

      const tcPr = findDirectChild(tc, "tcPr");
      const tcFillRes = resolveFill(tcPr, theme);
      let fill = tcFillRes.fill;
      let cellDefaultTextColor = defaultColor;

      if (!fill && !tcFillRes.explicitNoFill) {
        if (firstRowStyled && rIdx === 0) {
          fill = accentColor;
          cellDefaultTextColor = headerTextColor;
        } else if (bandRowStyled && rIdx % 2 === 1) {
          fill = "rgba(148, 163, 184, 0.14)";
        }
      }

      const borders: PptxTableCell["borders"] = {};
      for (const [xmlSide, cssSide] of [
        ["lnT", "top"],
        ["lnR", "right"],
        ["lnB", "bottom"],
        ["lnL", "left"],
      ] as const) {
        const lnEl = tcPr ? findDirectChild(tcPr, xmlSide) : null;
        if (lnEl) {
          const lnRes = resolveFill(lnEl, theme);
          if (lnRes.explicitNoFill) {
            borders[cssSide] = "none";
          } else if (lnRes.fill) {
            const w = Math.max(1, Math.round(emuToPx(lnEl.getAttribute("w"), 1)));
            borders[cssSide] = `${w}px solid ${lnRes.fill}`;
          }
        }
      }

      const anchor = tcPr?.getAttribute("anchor") ?? "ctr";
      const vAlign: PptxTableCell["vAlign"] =
        anchor === "t" ? "top" : anchor === "b" ? "bottom" : "middle";

      const padding = {
        left: emuToPx(tcPr?.getAttribute("marL"), 8),
        right: emuToPx(tcPr?.getAttribute("marR"), 8),
        top: emuToPx(tcPr?.getAttribute("marT"), 5),
        bottom: emuToPx(tcPr?.getAttribute("marB"), 5),
      };

      const txBody = findDirectChild(tc, "txBody");
      const paragraphs = parseParagraphs(
        txBody,
        null,
        null,
        null,
        theme,
        cellDefaultTextColor,
        firstRowStyled && rIdx === 0 ? headerTextColor : undefined,
        1,
        slideNum
      );

      // Default font size in tables is 14pt if not specified in runs
      for (const p of paragraphs) {
        for (const r of p.runs) {
          if (firstRowStyled && rIdx === 0 && !r.bold) r.bold = true;
        }
      }

      const text = paragraphs
        .map((p) => p.runs.map((r) => r.text).join(""))
        .join("\n")
        .trim();

      return {
        paragraphs,
        text,
        fill,
        borders: Object.keys(borders).length > 0 ? borders : undefined,
        vAlign,
        padding,
        colSpan: gridSpan > 1 ? gridSpan : undefined,
        rowSpan: rowSpan > 1 ? rowSpan : undefined,
        hidden: hMerge || vMerge,
      };
    })
  );

  return {
    type: "table",
    ...xfrm,
    colWidths,
    rowHeights,
    rows,
  };
}

async function parseChartElement(
  gf: Element,
  zip: JSZip,
  rels: Map<string, RelEntry>,
  theme: ThemeContext,
  groupTransform: GroupTransform | null
): Promise<PptxChartElement | null> {
  const localXfrm = parseTransform(findDirectChild(gf, "xfrm"));
  if (!localXfrm) return null;
  const xfrm = applyGroupTransform(localXfrm, groupTransform);

  const chartRef = gf.getElementsByTagName("c:chart")[0];
  const rId =
    chartRef?.getAttribute("r:id") ??
    chartRef?.getAttributeNS(
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "id"
    );
  if (!rId) return null;
  const rel = rels.get(rId);
  if (!rel) return null;
  const chartFile = zip.file(rel.target);
  if (!chartFile) return null;

  const doc = new DOMParser().parseFromString(
    await chartFile.async("string"),
    "application/xml"
  );

  const titleTexts = Array.from(
    doc.getElementsByTagName("c:title")[0]?.getElementsByTagName("a:t") ?? []
  )
    .map((t) => t.textContent ?? "")
    .join("")
    .trim();

  let chartKind: PptxChartElement["chartKind"] = "column";
  const barChart =
    doc.getElementsByTagName("c:barChart")[0] ??
    doc.getElementsByTagName("c:bar3DChart")[0];
  const lineChart =
    doc.getElementsByTagName("c:lineChart")[0] ??
    doc.getElementsByTagName("c:line3DChart")[0];
  const pieChart =
    doc.getElementsByTagName("c:pieChart")[0] ??
    doc.getElementsByTagName("c:pie3DChart")[0] ??
    doc.getElementsByTagName("c:doughnutChart")[0];
  const areaChart =
    doc.getElementsByTagName("c:areaChart")[0] ??
    doc.getElementsByTagName("c:area3DChart")[0];

  let plotNode: Element | undefined = barChart;
  if (barChart) {
    const barDir = barChart.getElementsByTagName("c:barDir")[0]?.getAttribute("val");
    chartKind = barDir === "bar" ? "bar" : "column";
  } else if (pieChart) {
    chartKind = "pie";
    plotNode = pieChart;
  } else if (lineChart) {
    chartKind = "line";
    plotNode = lineChart;
  } else if (areaChart) {
    chartKind = "area";
    plotNode = areaChart;
  }

  if (!plotNode) return null;

  const accentPalette = [
    theme.colors.accent1 ?? "#4472C4",
    theme.colors.accent2 ?? "#ED7D31",
    theme.colors.accent3 ?? "#A5A5A5",
    theme.colors.accent4 ?? "#FFC000",
    theme.colors.accent5 ?? "#5B9BD5",
    theme.colors.accent6 ?? "#70AD47",
  ];

  const categories: string[] = [];
  const series: PptxChartSeries[] = [];

  const serEls = Array.from(plotNode.getElementsByTagName("c:ser"));
  serEls.forEach((ser, idx) => {
    const txEl = findDirectChild(ser, "tx");
    const name =
      txEl?.getElementsByTagName("c:v")[0]?.textContent?.trim() ??
      `Serie ${idx + 1}`;

    if (categories.length === 0) {
      const catEl = findDirectChild(ser, "cat");
      if (catEl) {
        const pts = Array.from(catEl.getElementsByTagName("c:pt"));
        for (const pt of pts) {
          categories.push(pt.getElementsByTagName("c:v")[0]?.textContent ?? "");
        }
      }
    }

    const valEl = findDirectChild(ser, "val");
    const values: number[] = [];
    if (valEl) {
      for (const pt of Array.from(valEl.getElementsByTagName("c:pt"))) {
        const num = Number(pt.getElementsByTagName("c:v")[0]?.textContent ?? "0");
        values.push(Number.isFinite(num) ? num : 0);
      }
    }

    const spPr = findDirectChild(ser, "spPr");
    const explicitColor = resolveFill(spPr, theme).fill;
    series.push({
      name,
      color: explicitColor ?? accentPalette[idx % accentPalette.length],
      values,
    });
  });

  if (series.length === 0) return null;

  return {
    type: "chart",
    ...xfrm,
    chartKind,
    title: titleTexts || undefined,
    categories,
    series,
  };
}

async function parseNodesRecursive(
  container: Element,
  layoutDoc: Document | null,
  masterDoc: Document | null,
  theme: ThemeContext,
  defaultTextColor: string,
  zip: JSZip,
  rels: Map<string, RelEntry>,
  imageCache: Map<string, string>,
  groupTransform: GroupTransform | null,
  slideNum: number,
  skipPlaceholders: boolean,
  out: PptxElement[]
): Promise<void> {
  for (const node of Array.from(container.children)) {
    const tag = node.localName;

    if (tag === "grpSp") {
      const grpSpPr = findDirectChild(node, "grpSpPr");
      const grpXfrm = parseGroupTransform(
        grpSpPr ? findDirectChild(grpSpPr, "xfrm") : null
      );
      let composed = grpXfrm;
      if (grpXfrm && groupTransform) {
        const sx = groupTransform.extW / groupTransform.chExtW;
        const sy = groupTransform.extH / groupTransform.chExtH;
        composed = {
          ...grpXfrm,
          offX: groupTransform.offX + (grpXfrm.offX - groupTransform.chOffX) * sx,
          offY: groupTransform.offY + (grpXfrm.offY - groupTransform.chOffY) * sy,
          extW: grpXfrm.extW * sx,
          extH: grpXfrm.extH * sy,
          rotation: grpXfrm.rotation + groupTransform.rotation,
          flipH: Boolean(grpXfrm.flipH) !== Boolean(groupTransform.flipH),
          flipV: Boolean(grpXfrm.flipV) !== Boolean(groupTransform.flipV),
        };
      }
      await parseNodesRecursive(
        node,
        layoutDoc,
        masterDoc,
        theme,
        defaultTextColor,
        zip,
        rels,
        imageCache,
        composed,
        slideNum,
        skipPlaceholders,
        out
      );
      continue;
    }

    if (tag === "sp" || tag === "cxnSp") {
      if (skipPlaceholders && getPlaceholderKey(node)) continue;
      const el = await parseShapeElement(
        node,
        skipPlaceholders ? null : layoutDoc,
        skipPlaceholders ? null : masterDoc,
        theme,
        defaultTextColor,
        zip,
        rels,
        imageCache,
        groupTransform,
        slideNum
      );
      if (el) out.push(el);
      continue;
    }

    if (tag === "pic") {
      const spPr = findDirectChild(node, "spPr");
      const localXfrm = parseTransform(spPr ? findDirectChild(spPr, "xfrm") : null);
      if (!localXfrm) continue;
      const xfrm = applyGroupTransform(localXfrm, groupTransform);
      const blip = node.getElementsByTagName("a:blip")[0];
      const rEmbed =
        blip?.getAttribute("r:embed") ??
        blip?.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "embed"
        ) ??
        null;
      const imgUrl = await resolveImageDataUrl(zip, rels, rEmbed, imageCache);
      if (imgUrl) {
        const srcRect = node.getElementsByTagName("a:srcRect")[0];
        const crop = srcRect
          ? {
              l: Number(srcRect.getAttribute("l") ?? "0") / 1000,
              t: Number(srcRect.getAttribute("t") ?? "0") / 1000,
              r: Number(srcRect.getAttribute("r") ?? "0") / 1000,
              b: Number(srcRect.getAttribute("b") ?? "0") / 1000,
            }
          : undefined;
        out.push({ type: "image", ...xfrm, src: imgUrl, crop });
      }
      continue;
    }

    if (tag === "graphicFrame") {
      if (node.getElementsByTagName("a:tbl")[0]) {
        const tblEl = parseTableElement(
          node,
          theme,
          defaultTextColor,
          groupTransform,
          slideNum
        );
        if (tblEl) out.push(tblEl);
        continue;
      }

      if (node.getElementsByTagName("c:chart")[0]) {
        const chartEl = await parseChartElement(
          node,
          zip,
          rels,
          theme,
          groupTransform
        );
        if (chartEl) out.push(chartEl);
        continue;
      }

      // SmartArt diagram pre-rendered drawing fallback (ppt/diagrams/drawing*.xml)
      const relIds = node.getElementsByTagName("dgm:relIds")[0];
      if (relIds) {
        const localXfrm = parseTransform(findDirectChild(node, "xfrm"));
        const dgmDrawingRel = Array.from(rels.values()).find((r) =>
          r.type.endsWith("/diagramDrawing")
        );
        const drawingFile = dgmDrawingRel ? zip.file(dgmDrawingRel.target) : null;
        if (drawingFile && dgmDrawingRel) {
          const dgmDoc = new DOMParser().parseFromString(
            await drawingFile.async("string"),
            "application/xml"
          );
          const dgmRels = await loadRels(zip, dgmDrawingRel.target);
          const dgmSpTree = dgmDoc.getElementsByTagName("dsp:spTree")[0];
          if (dgmSpTree) {
            const dgmXfrm = localXfrm
              ? {
                  offX: localXfrm.x,
                  offY: localXfrm.y,
                  extW: localXfrm.width,
                  extH: localXfrm.height,
                  chOffX: 0,
                  chOffY: 0,
                  chExtW: localXfrm.width,
                  chExtH: localXfrm.height,
                  rotation: 0,
                }
              : groupTransform;
            await parseNodesRecursive(
              dgmSpTree,
              null,
              null,
              theme,
              defaultTextColor,
              zip,
              dgmRels,
              imageCache,
              dgmXfrm,
              slideNum,
              false,
              out
            );
          }
        }
      }
    }
  }
}

export async function parsePptxPresentation(
  bytes: Uint8Array,
  options?: { maxSlides?: number }
): Promise<PptxPresentation> {
  const { safeLoadZip } = await import("./safe-zip");
  const zip = await safeLoadZip(bytes);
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

  // 2. Theme colors, fonts & formatScheme
  const baseTheme: ThemeContext = {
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
      accent1: "accent1",
      accent2: "accent2",
      accent3: "accent3",
      accent4: "accent4",
      accent5: "accent5",
      accent6: "accent6",
      hlink: "hlink",
      folHlink: "folHlink",
    },
    fillStyles: [],
    lnStyles: [],
    bgFillStyles: [],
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
        if (hex) baseTheme.colors[ch.localName] = hex;
      }
    }
    const fontScheme = themeDoc.getElementsByTagName("a:fontScheme")[0];
    if (fontScheme) {
      baseTheme.majorFont =
        fontScheme
          .getElementsByTagName("a:majorFont")[0]
          ?.getElementsByTagName("a:latin")[0]
          ?.getAttribute("typeface") ?? undefined;
      baseTheme.minorFont =
        fontScheme
          .getElementsByTagName("a:minorFont")[0]
          ?.getElementsByTagName("a:latin")[0]
          ?.getAttribute("typeface") ?? undefined;
    }
    const fmtScheme = themeDoc.getElementsByTagName("a:fmtScheme")[0];
    if (fmtScheme) {
      const fillLst = fmtScheme.getElementsByTagName("a:fillStyleLst")[0];
      if (fillLst) baseTheme.fillStyles = Array.from(fillLst.children);
      const lnLst = fmtScheme.getElementsByTagName("a:lnStyleLst")[0];
      if (lnLst) baseTheme.lnStyles = Array.from(lnLst.children);
      const bgFillLst = fmtScheme.getElementsByTagName("a:bgFillStyleLst")[0];
      if (bgFillLst) baseTheme.bgFillStyles = Array.from(bgFillLst.children);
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

  const targetSlidePaths =
    options?.maxSlides && options.maxSlides > 0
      ? slidePaths.slice(0, options.maxSlides)
      : slidePaths;

  const slides: PptxSlide[] = [];

  for (const slidePath of targetSlidePaths) {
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

    // Per-slide isolated theme clrMap (master -> layout override -> slide override)
    const slideTheme: ThemeContext = {
      ...baseTheme,
      clrMap: { ...baseTheme.clrMap },
    };
    const clrMapEl = masterDoc?.getElementsByTagName("p:clrMap")[0];
    if (clrMapEl) {
      for (const attr of Array.from(clrMapEl.attributes)) {
        slideTheme.clrMap[attr.name] = attr.value;
      }
    }
    for (const docItem of [layoutDoc, slideDoc]) {
      const ovr = docItem?.getElementsByTagName("a:overrideClrMapping")[0];
      if (ovr) {
        for (const attr of Array.from(ovr.attributes)) {
          slideTheme.clrMap[attr.name] = attr.value;
        }
      }
    }

    // Background cascade: slide -> layout -> master
    let background =
      slideTheme.colors[slideTheme.clrMap.bg1 ?? "lt1"] ?? "#FFFFFF";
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
        const blip = bgPr.getElementsByTagName("a:blip")[0];
        const rEmbed =
          blip?.getAttribute("r:embed") ??
          blip?.getAttributeNS(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
            "embed"
          ) ??
          null;
        const imgUrl = await resolveImageDataUrl(
          zip,
          relsItem,
          rEmbed,
          imageCache
        );
        if (imgUrl) {
          backgroundImage = imgUrl;
        }
        const bgFill = resolveFill(bgPr, slideTheme).fill;
        if (bgFill) {
          background = bgFill;
        }
        if (imgUrl || bgFill) break;
      }
      const bgRef = findDirectChild(bg, "bgRef");
      if (bgRef) {
        const refFill =
          resolveFillFromStyleRef(bgRef, slideTheme.bgFillStyles, slideTheme) ??
          resolveColorEl(firstColorChild(bgRef), slideTheme);
        if (refFill) {
          background = refFill;
          break;
        }
      }
    }

    const defaultTextColor = isDarkHex(background)
      ? "#F8FAFC"
      : slideTheme.colors[slideTheme.clrMap.tx1 ?? "dk1"] ?? "#111827";

    const elements: PptxElement[] = [];

    // Master & layout decorative non-placeholder shapes/images/groups
    const showMasterOnSlide =
      slideDoc.documentElement.getAttribute("showMasterSp") !== "0";
    const bgSources: Array<{
      doc: Document | null;
      rels: Map<string, RelEntry>;
    }> = [];
    if (showMasterOnSlide && masterDoc) {
      bgSources.push({ doc: masterDoc, rels: masterRels });
    }
    if (layoutDoc) {
      bgSources.push({ doc: layoutDoc, rels: layoutRels });
    }

    for (const src of bgSources) {
      const spTree = src.doc?.getElementsByTagName("p:spTree")[0];
      if (!spTree) continue;
      await parseNodesRecursive(
        spTree,
        null,
        null,
        slideTheme,
        defaultTextColor,
        zip,
        src.rels,
        imageCache,
        null,
        slideNum,
        true,
        elements
      );
    }

    // Slide elements in exact z-order
    const slideSpTree = slideDoc.getElementsByTagName("p:spTree")[0];
    if (slideSpTree) {
      await parseNodesRecursive(
        slideSpTree,
        layoutDoc,
        masterDoc,
        slideTheme,
        defaultTextColor,
        zip,
        slideRels,
        imageCache,
        null,
        slideNum,
        false,
        elements
      );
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
