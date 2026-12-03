/**
 * Fail-closed HTML, CSS, SVG, and URL sanitization utilities for untrusted
 * document previews (DOCX, ODT, RTF, XLSX, PPTX) and print frames.
 */

type DomPurifyInstance = {
  sanitize: (dirty: string, config?: Record<string, unknown>) => string;
};

let cachedPurifier: DomPurifyInstance | null = null;

async function getDomPurify(): Promise<DomPurifyInstance> {
  if (typeof window === "undefined") {
    throw new Error("DOMPurify requiere un entorno de navegador.");
  }
  if (cachedPurifier) return cachedPurifier;

  const mod = await import("dompurify");
  const factory = (mod.default ?? mod) as unknown as
    | ((win: Window) => DomPurifyInstance)
    | DomPurifyInstance;

  const instance =
    typeof factory === "function" ? factory(window) : factory;

  if (typeof instance?.sanitize !== "function") {
    throw new Error("No se pudo inicializar DOMPurify.");
  }

  cachedPurifier = instance;
  return instance;
}

const ALLOWED_CSS_PROPERTIES = new Set([
  "color",
  "background",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-align",
  "text-decoration",
  "text-indent",
  "text-transform",
  "letter-spacing",
  "line-height",
  "vertical-align",
  "white-space",
  "word-break",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-collapse",
  "border-spacing",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "display",
  "list-style-type",
  "page-break-after",
  "break-after",
  "page-break-inside",
  "break-inside",
]);

/**
 * Strips dangerous CSS constructs (url(), expression(), @import, quotes/braces).
 */
export function sanitizeCssValue(val: string): string {
  const cleaned = val
    .replace(/[<>"`;{}()\\]/g, "")
    .replace(/expression|javascript:|vbscript:|behavior|-moz-binding/gi, "")
    .trim();
  return cleaned;
}

/**
 * Sanitizes a font-family name from untrusted document XML.
 */
export function sanitizeFontFamily(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/["'<>`;{}()\\]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .slice(0, 64);
  return cleaned || undefined;
}

/**
 * Sanitizes an inline style string against an explicit CSS property allowlist,
 * blocking external url(...) references and CSS expressions.
 */
export function sanitizeInlineStyle(styleText: string): string {
  const safeParts: string[] = [];
  for (const decl of styleText.split(";")) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = decl.slice(colonIdx + 1).trim();
    if (!ALLOWED_CSS_PROPERTIES.has(prop) || !rawVal) continue;
    if (/url\s*\(|@import|expression\s*\(|javascript:|vbscript:/i.test(rawVal)) {
      continue;
    }
    const cleanVal = rawVal.replace(/[<>{}\\]/g, "").trim();
    if (cleanVal) {
      safeParts.push(`${prop}:${cleanVal}`);
    }
  }
  return safeParts.join(";");
}

/**
 * Validates that a link URL uses http: or https: (or safe #fragment).
 */
export function sanitizeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Strips dangerous stylesheets/imports/external URLs from generated <style> text
 * (e.g. docx-preview @font-face / theme styles). Allows data: and blob: for embedded fonts.
 */
export function sanitizeStylesheetText(cssText: string): string {
  return cssText
    .replace(/<\/style/gi, "")
    .replace(/@import[^;]*;/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/url\(\s*(?!(?:['"]?\s*(?:data:|blob:)))[^)]*\)/gi, "url()");
}

/**
 * Sanitizes an untrusted SVG byte payload and returns a safe data:image/svg+xml URL
 * with scripts, event handlers, foreignObject, and external links removed.
 */
export async function sanitizeSvgBytesToDataUrl(
  svgBytes: Uint8Array
): Promise<string | undefined> {
  const raw = new TextDecoder().decode(svgBytes);
  let cleaned = raw;

  if (typeof window !== "undefined") {
    const purifier = await getDomPurify();
    cleaned = purifier.sanitize(raw, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed", "a"],
      FORBID_ATTR: ["onload", "onerror", "onclick", "onmouseover", "href", "xlink:href"],
    });
  } else {
    cleaned = raw
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
      .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, "");
  }

  if (!cleaned.trim()) return undefined;
  const encoded = new TextEncoder().encode(cleaned);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < encoded.length; i += chunk) {
    binary += String.fromCharCode(...encoded.subarray(i, i + chunk));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/**
 * Fail-closed HTML sanitizer for document previews and print frames.
 */
export async function sanitizeHtmlStrict(
  html: string,
  options?: { allowTables?: boolean }
): Promise<string> {
  if (typeof window === "undefined") {
    throw new Error("La sanitización HTML requiere un entorno de navegador.");
  }

  const purifier = await getDomPurify();
  const clean = purifier.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target", "rel", "style", "colspan", "rowspan", "class"],
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "textarea",
      "button",
      "meta",
      "base",
      "link",
      "svg",
      "math",
    ],
    ALLOW_DATA_ATTR: false,
  });

  // Post-process links and inline styles via DOMParser in the browser
  const doc = new DOMParser().parseFromString(clean, "text/html");
  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    const styleAttr = el.getAttribute("style");
    if (styleAttr) {
      const safeStyle = sanitizeInlineStyle(styleAttr);
      if (safeStyle) el.setAttribute("style", safeStyle);
      else el.removeAttribute("style");
    }

    if (el.tagName === "A") {
      const safeUrl = sanitizeHref(el.getAttribute("href"));
      if (safeUrl) {
        el.setAttribute("href", safeUrl);
        if (safeUrl.startsWith("http")) {
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener noreferrer");
        }
      } else {
        el.removeAttribute("href");
      }
    }

    if (el.tagName === "IMG") {
      const src = el.getAttribute("src") ?? "";
      if (!src.startsWith("data:image/") && !src.startsWith("blob:")) {
        el.remove();
      }
    }

    if (options?.allowTables === false && el.tagName === "TABLE") {
      el.remove();
    }
  }

  return doc.body.innerHTML;
}

export const SANDBOX_DOCUMENT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;";

/**
 * Wraps already-sanitized HTML + CSS in a complete HTML document with an
 * explicit restrictive CSP meta tag for rendering inside `<iframe sandbox="">`.
 */
export function buildSandboxedDocumentSrcDoc(params: {
  bodyHtml: string;
  cssText: string;
  bodyClass?: string;
  bodyStyle?: string;
}): string {
  const safeCss = sanitizeStylesheetText(params.cssText);
  const safeClass = params.bodyClass?.replace(/[^\w\s-]/g, "").trim();
  const classAttr = safeClass ? ` class="${safeClass}"` : "";
  const styleAttr = params.bodyStyle ? ` style="${params.bodyStyle.replace(/"/g, "")}"` : "";
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${SANDBOX_DOCUMENT_CSP}" />
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        background: transparent;
        color: #111827;
        color-scheme: light;
        font-family: Calibri, "Segoe UI", system-ui, -apple-system, sans-serif;
      }
      ${safeCss}
    </style>
  </head>
  <body${classAttr}${styleAttr}>${params.bodyHtml}</body>
</html>`;
}
