import type JSZip from "jszip";

export interface OdtParsedDocument {
  html: string;
  headerHtml?: string;
  footerHtml?: string;
  pageWidthPx: number;
  pageHeightPx: number;
  marginsPx: { top: number; right: number; bottom: number; left: number };
}

interface OdtStyleDef {
  name: string;
  family: string;
  parent?: string;
  textCss: Record<string, string>;
  paraCss: Record<string, string>;
  tableCss: Record<string, string>;
  colWidth?: string;
  cellCss: Record<string, string>;
  breakBeforePage?: boolean;
}

const DEFAULT_PAGE_WIDTH_PX = 794; // A4 210mm @ 96dpi
const DEFAULT_PAGE_HEIGHT_PX = 1123; // A4 297mm @ 96dpi
const DEFAULT_MARGIN_PX = 76; // ~2cm

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sanitizeCssValue(val: string): string {
  return val.replace(/[<>"`;{}()\\]/g, "").trim();
}

export function lengthToPx(raw: string | null | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const match = /^(-?\d+(?:\.\d+)?)\s*(px|pt|pc|in|cm|mm|em|rem)?$/i.exec(
    raw.trim()
  );
  if (!match) return fallback;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return fallback;
  const unit = (match[2] ?? "px").toLowerCase();
  switch (unit) {
    case "in":
      return num * 96;
    case "cm":
      return (num * 96) / 2.54;
    case "mm":
      return (num * 96) / 25.4;
    case "pt":
      return (num * 96) / 72;
    case "pc":
      return num * 16;
    case "em":
    case "rem":
      return num * 16;
    default:
      return num;
  }
}

function cssObjToString(css: Record<string, string>): string {
  const entries = Object.entries(css).filter(([, v]) => Boolean(v));
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}:${sanitizeCssValue(v)}`).join(";");
}

function mapTextAlign(val: string | null): string | undefined {
  if (!val) return undefined;
  if (val === "start") return "left";
  if (val === "end") return "right";
  if (val === "left" || val === "right" || val === "center" || val === "justify") {
    return val;
  }
  return undefined;
}

function normalizeOdtBorder(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim();
  if (!clean || clean === "none") return "none";
  return clean;
}

function parseStyleElement(el: Element): OdtStyleDef | null {
  const name = el.getAttribute("style:name");
  if (!name) return null;
  const family = el.getAttribute("style:family") ?? "";
  const parent = el.getAttribute("style:parent-style-name") ?? undefined;

  const textCss: Record<string, string> = {};
  const paraCss: Record<string, string> = {};
  const tableCss: Record<string, string> = {};
  const cellCss: Record<string, string> = {};
  let colWidth: string | undefined;
  let breakBeforePage = false;

  for (const child of Array.from(el.children)) {
    const tag = child.tagName;
    if (tag === "style:text-properties") {
      const fw = child.getAttribute("fo:font-weight");
      if (fw) textCss["font-weight"] = fw;
      const fs = child.getAttribute("fo:font-style");
      if (fs) textCss["font-style"] = fs;
      const ul = child.getAttribute("style:text-underline-style");
      if (ul && ul !== "none") textCss["text-decoration"] = "underline";
      const strike = child.getAttribute("style:text-line-through-style");
      if (strike && strike !== "none") {
        textCss["text-decoration"] = textCss["text-decoration"]
          ? "underline line-through"
          : "line-through";
      }
      const color = child.getAttribute("fo:color");
      if (color && color !== "transparent") textCss.color = color;
      const bg = child.getAttribute("fo:background-color");
      if (bg && bg !== "transparent") textCss["background-color"] = bg;
      const fontSize = child.getAttribute("fo:font-size");
      if (fontSize && !fontSize.endsWith("%")) textCss["font-size"] = fontSize;
      const fontFamily =
        child.getAttribute("fo:font-family") ?? child.getAttribute("style:font-name");
      if (fontFamily) {
        const cleanFont = fontFamily.replaceAll("'", "").trim();
        if (cleanFont) textCss["font-family"] = `"${cleanFont}", Calibri, sans-serif`;
      }
      const pos = child.getAttribute("style:text-position");
      if (pos) {
        if (pos.startsWith("super")) {
          textCss["vertical-align"] = "super";
          textCss["font-size"] = "0.75em";
        } else if (pos.startsWith("sub")) {
          textCss["vertical-align"] = "sub";
          textCss["font-size"] = "0.75em";
        }
      }
    } else if (tag === "style:paragraph-properties") {
      const align = mapTextAlign(child.getAttribute("fo:text-align"));
      if (align) paraCss["text-align"] = align;
      for (const prop of [
        "margin-top",
        "margin-bottom",
        "margin-left",
        "margin-right",
        "padding-top",
        "padding-bottom",
        "padding-left",
        "padding-right",
        "line-height",
      ]) {
        const v = child.getAttribute(`fo:${prop}`);
        if (v) paraCss[prop] = v;
      }
      const indent = child.getAttribute("fo:text-indent");
      if (indent) paraCss["text-indent"] = indent;
      const bg = child.getAttribute("fo:background-color");
      if (bg && bg !== "transparent") paraCss["background-color"] = bg;
      for (const b of ["border", "border-top", "border-right", "border-bottom", "border-left"]) {
        const bv = normalizeOdtBorder(child.getAttribute(`fo:${b}`));
        if (bv) paraCss[b] = bv;
      }
      if (child.getAttribute("fo:break-before") === "page") {
        breakBeforePage = true;
      }
    } else if (tag === "style:table-properties") {
      const w = child.getAttribute("style:width");
      if (w) tableCss.width = w;
      const align = child.getAttribute("table:align");
      if (align === "center") {
        tableCss["margin-left"] = "auto";
        tableCss["margin-right"] = "auto";
      } else if (align === "right") {
        tableCss["margin-left"] = "auto";
      }
    } else if (tag === "style:table-column-properties") {
      const cw = child.getAttribute("style:column-width");
      if (cw) colWidth = cw;
    } else if (tag === "style:table-cell-properties") {
      const bg = child.getAttribute("fo:background-color");
      if (bg && bg !== "transparent") cellCss["background-color"] = bg;
      for (const prop of ["padding", "padding-top", "padding-right", "padding-bottom", "padding-left"]) {
        const v = child.getAttribute(`fo:${prop}`);
        if (v) cellCss[prop] = v;
      }
      for (const b of ["border", "border-top", "border-right", "border-bottom", "border-left"]) {
        const bv = normalizeOdtBorder(child.getAttribute(`fo:${b}`));
        if (bv) cellCss[b] = bv;
      }
      const va = child.getAttribute("style:vertical-align");
      if (va === "middle" || va === "top" || va === "bottom") {
        cellCss["vertical-align"] = va;
      }
    }
  }

  return {
    name,
    family,
    parent,
    textCss,
    paraCss,
    tableCss,
    colWidth,
    cellCss,
    breakBeforePage,
  };
}

function resolveStyle(
  styles: Map<string, OdtStyleDef>,
  name: string | null,
  visited = new Set<string>()
): OdtStyleDef | null {
  if (!name || visited.has(name)) return null;
  const def = styles.get(name);
  if (!def) return null;
  visited.add(name);
  const parent = def.parent ? resolveStyle(styles, def.parent, visited) : null;
  if (!parent) return def;
  return {
    name: def.name,
    family: def.family || parent.family,
    parent: def.parent,
    textCss: { ...parent.textCss, ...def.textCss },
    paraCss: { ...parent.paraCss, ...def.paraCss },
    tableCss: { ...parent.tableCss, ...def.tableCss },
    colWidth: def.colWidth ?? parent.colWidth,
    cellCss: { ...parent.cellCss, ...def.cellCss },
    breakBeforePage: def.breakBeforePage || parent.breakBeforePage,
  };
}

async function loadOdtImage(
  zip: JSZip,
  href: string,
  cache: Map<string, string>
): Promise<string | undefined> {
  const cleanPath = href.replace(/^\.\//, "").replace(/^\/+/, "");
  if (cache.has(cleanPath)) return cache.get(cleanPath);
  const file = zip.file(cleanPath);
  if (!file) return undefined;
  const ext = cleanPath.split(".").pop()?.toLowerCase() ?? "png";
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
  const b64 = await file.async("base64");
  const url = `data:${mime};base64,${b64}`;
  cache.set(cleanPath, url);
  return url;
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
      ADD_ATTR: ["target", "rel", "style", "colspan", "rowspan"],
      FORBID_TAGS: ["script", "iframe", "object", "embed"],
    });
  }
  return html;
}

export async function parseOdtDocument(
  bytes: Uint8Array
): Promise<OdtParsedDocument> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const contentFile = zip.file("content.xml");
  if (!contentFile) {
    throw new Error("El archivo ODT no contiene content.xml válido.");
  }

  const parser = new DOMParser();
  const contentDoc = parser.parseFromString(
    await contentFile.async("string"),
    "application/xml"
  );

  const stylesFile = zip.file("styles.xml");
  const stylesDoc = stylesFile
    ? parser.parseFromString(await stylesFile.async("string"), "application/xml")
    : null;

  const styles = new Map<string, OdtStyleDef>();
  const listNumberedMap = new Map<string, boolean>();
  const fontFaceMap = new Map<string, string>();

  for (const doc of [stylesDoc, contentDoc]) {
    if (!doc) continue;
    for (const ff of Array.from(doc.getElementsByTagName("style:font-face"))) {
      const name = ff.getAttribute("style:name");
      const family = ff.getAttribute("svg:font-family")?.replaceAll("'", "");
      if (name && family) fontFaceMap.set(name, family);
    }
    for (const st of Array.from(doc.getElementsByTagName("style:style"))) {
      const parsed = parseStyleElement(st);
      if (parsed) {
        if (parsed.textCss["font-family"]) {
          const clean = parsed.textCss["font-family"].replaceAll('"', "").split(",")[0]?.trim();
          if (clean && fontFaceMap.has(clean)) {
            parsed.textCss["font-family"] = `"${fontFaceMap.get(clean)}", Calibri, sans-serif`;
          }
        }
        styles.set(parsed.name, parsed);
      }
    }
    for (const ls of Array.from(doc.getElementsByTagName("text:list-style"))) {
      const name = ls.getAttribute("style:name");
      if (!name) continue;
      const hasNum = ls.getElementsByTagName("text:list-level-style-number").length > 0;
      listNumberedMap.set(name, hasNum);
    }
  }

  // Page dimensions & margins from styles.xml
  let pageWidthPx = DEFAULT_PAGE_WIDTH_PX;
  let pageHeightPx = DEFAULT_PAGE_HEIGHT_PX;
  const marginsPx = {
    top: DEFAULT_MARGIN_PX,
    right: DEFAULT_MARGIN_PX,
    bottom: DEFAULT_MARGIN_PX,
    left: DEFAULT_MARGIN_PX,
  };

  if (stylesDoc) {
    const pageLayoutProps = stylesDoc.getElementsByTagName(
      "style:page-layout-properties"
    )[0];
    if (pageLayoutProps) {
      pageWidthPx = Math.max(
        360,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:page-width"), DEFAULT_PAGE_WIDTH_PX))
      );
      pageHeightPx = Math.max(
        480,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:page-height"), DEFAULT_PAGE_HEIGHT_PX))
      );
      marginsPx.top = Math.max(
        24,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:margin-top"), DEFAULT_MARGIN_PX))
      );
      marginsPx.right = Math.max(
        24,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:margin-right"), DEFAULT_MARGIN_PX))
      );
      marginsPx.bottom = Math.max(
        24,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:margin-bottom"), DEFAULT_MARGIN_PX))
      );
      marginsPx.left = Math.max(
        24,
        Math.round(lengthToPx(pageLayoutProps.getAttribute("fo:margin-left"), DEFAULT_MARGIN_PX))
      );
    }
  }

  const imageCache = new Map<string, string>();

  async function renderInlineNodes(node: Node): Promise<string> {
    if (node.nodeType === Node.TEXT_NODE) {
      return escapeHtml(node.textContent ?? "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    const tag = el.tagName;

    if (tag === "text:s") {
      const c = Math.max(1, Number(el.getAttribute("text:c") ?? "1"));
      return "&nbsp;".repeat(c);
    }
    if (tag === "text:tab") {
      return '<span style="display:inline-block;width:2.2em"></span>';
    }
    if (tag === "text:line-break") {
      return "<br />";
    }
    if (tag === "text:span") {
      const st = resolveStyle(styles, el.getAttribute("text:style-name"));
      const inner = (
        await Promise.all(Array.from(el.childNodes).map(renderInlineNodes))
      ).join("");
      const css = st ? cssObjToString(st.textCss) : "";
      return css ? `<span style="${css}">${inner}</span>` : inner;
    }
    if (tag === "text:a") {
      const href = el.getAttribute("xlink:href") ?? "";
      const inner = (
        await Promise.all(Array.from(el.childNodes).map(renderInlineNodes))
      ).join("");
      if (/^https?:\/\//i.test(href)) {
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      }
      return inner;
    }
    if (tag === "draw:frame") {
      const imgEl = el.getElementsByTagName("draw:image")[0];
      const href = imgEl?.getAttribute("xlink:href");
      if (href) {
        const src = await loadOdtImage(zip, href, imageCache);
        if (src) {
          const w = el.getAttribute("svg:width");
          const h = el.getAttribute("svg:height");
          const styleParts = ["max-width:100%;height:auto;"];
          if (w) styleParts.push(`width:${sanitizeCssValue(w)};`);
          if (h) styleParts.push(`height:${sanitizeCssValue(h)};`);
          return `<img src="${src}" alt="" style="${styleParts.join("")}" />`;
        }
      }
    }
    return (
      await Promise.all(Array.from(el.childNodes).map(renderInlineNodes))
    ).join("");
  }

  async function renderBlockElements(container: Element): Promise<string[]> {
    const out: string[] = [];
    for (const child of Array.from(container.children)) {
      const tag = child.tagName;
      if (tag === "text:h" || tag === "text:p") {
        const st = resolveStyle(styles, child.getAttribute("text:style-name"));
        if (st?.breakBeforePage && out.length > 0) {
          out.push('<hr class="cf-odt-page-break" />');
        }
        const css = cssObjToString({
          ...(st?.paraCss ?? {}),
          ...(st?.textCss ?? {}),
        });
        const inner = (
          await Promise.all(Array.from(child.childNodes).map(renderInlineNodes))
        ).join("");
        const styleAttr = css ? ` style="${css}"` : "";
        if (tag === "text:h") {
          const level = Math.min(
            6,
            Math.max(1, Number(child.getAttribute("text:outline-level")) || 2)
          );
          if (inner.trim()) {
            out.push(`<h${level}${styleAttr}>${inner}</h${level}>`);
          }
        } else {
          out.push(`<p${styleAttr}>${inner || "<br />"}</p>`);
        }
      } else if (tag === "text:list") {
        const listStyleName = child.getAttribute("text:style-name");
        const isOrdered = listStyleName
          ? Boolean(listNumberedMap.get(listStyleName))
          : false;
        const listTag = isOrdered ? "ol" : "ul";
        const liItems: string[] = [];
        for (const item of Array.from(child.children)) {
          if (item.tagName !== "text:list-item") continue;
          const itemBlocks = await renderBlockElements(item);
          liItems.push(`<li>${itemBlocks.join("")}</li>`);
        }
        if (liItems.length > 0) {
          out.push(`<${listTag}>${liItems.join("")}</${listTag}>`);
        }
      } else if (tag === "table:table") {
        const tableSt = resolveStyle(
          styles,
          child.getAttribute("table:style-name")
        );
        const colDefs: string[] = [];
        for (const tChild of Array.from(child.children)) {
          if (tChild.tagName === "table:table-column") {
            const repeat = Math.max(
              1,
              Number(tChild.getAttribute("table:number-columns-repeated") ?? "1")
            );
            const colSt = resolveStyle(
              styles,
              tChild.getAttribute("table:style-name")
            );
            const w = colSt?.colWidth;
            for (let i = 0; i < Math.min(repeat, 40); i++) {
              colDefs.push(
                w ? `<col style="width:${sanitizeCssValue(w)}" />` : "<col />"
              );
            }
          }
        }
        const rowsHtml: string[] = [];
        for (const row of Array.from(child.getElementsByTagName("table:table-row"))) {
          if (row.parentElement !== child && row.parentElement?.tagName !== "table:table-header-rows") {
            continue;
          }
          const isHeaderRow = row.parentElement?.tagName === "table:table-header-rows";
          const cellsHtml: string[] = [];
          for (const cell of Array.from(row.children)) {
            if (cell.tagName !== "table:table-cell") continue;
            const cellSt = resolveStyle(
              styles,
              cell.getAttribute("table:style-name")
            );
            const css = cssObjToString(cellSt?.cellCss ?? {});
            const colSpan = Number(
              cell.getAttribute("table:number-columns-spanned") ?? "1"
            );
            const rowSpan = Number(
              cell.getAttribute("table:number-rows-spanned") ?? "1"
            );
            const attrs = [
              css ? `style="${css}"` : "",
              colSpan > 1 ? `colspan="${colSpan}"` : "",
              rowSpan > 1 ? `rowspan="${rowSpan}"` : "",
            ]
              .filter(Boolean)
              .join(" ");
            const cellBlocks = await renderBlockElements(cell);
            const cellTag = isHeaderRow ? "th" : "td";
            cellsHtml.push(
              `<${cellTag}${attrs ? ` ${attrs}` : ""}>${cellBlocks.join("")}</${cellTag}>`
            );
          }
          if (cellsHtml.length > 0) rowsHtml.push(`<tr>${cellsHtml.join("")}</tr>`);
        }
        const tableCss = cssObjToString(tableSt?.tableCss ?? {});
        const colgroup = colDefs.length > 0 ? `<colgroup>${colDefs.join("")}</colgroup>` : "";
        if (rowsHtml.length > 0) {
          out.push(
            `<table${tableCss ? ` style="${tableCss}"` : ""}>${colgroup}<tbody>${rowsHtml.join("")}</tbody></table>`
          );
        }
      } else if (tag === "text:section") {
        const nested = await renderBlockElements(child);
        out.push(...nested);
      }
    }
    return out;
  }

  const body =
    contentDoc.getElementsByTagName("office:text")[0] ??
    contentDoc.documentElement;
  const parts = await renderBlockElements(body);

  let headerHtml: string | undefined;
  let footerHtml: string | undefined;
  if (stylesDoc) {
    const masterPage = stylesDoc.getElementsByTagName("style:master-page")[0];
    if (masterPage) {
      const hdr = masterPage.getElementsByTagName("style:header")[0];
      if (hdr) {
        const hdrParts = await renderBlockElements(hdr);
        if (hdrParts.length > 0) headerHtml = sanitizeHtml(hdrParts.join("\n"));
      }
      const ftr = masterPage.getElementsByTagName("style:footer")[0];
      if (ftr) {
        const ftrParts = await renderBlockElements(ftr);
        if (ftrParts.length > 0) footerHtml = sanitizeHtml(ftrParts.join("\n"));
      }
    }
  }

  return {
    html: sanitizeHtml(parts.join("\n") || "<p>(Documento vacío)</p>"),
    headerHtml,
    footerHtml,
    pageWidthPx,
    pageHeightPx,
    marginsPx,
  };
}
