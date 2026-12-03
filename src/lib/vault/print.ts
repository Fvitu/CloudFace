/**
 * Helpers for printing decrypted documents locally in the browser without
 * sending any plaintext data over the network.
 */

import { sanitizeHtmlStrict, sanitizeStylesheetText } from "./sanitize";

let activePrintCleanup: (() => void) | null = null;

function createHiddenPrintFrame(): {
  iframe: HTMLIFrameElement;
  scheduleCleanup: (revokeUrl?: string) => void;
} {
  if (activePrintCleanup) {
    activePrintCleanup();
    activePrintCleanup = null;
  }

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);

  const scheduleCleanup = (revokeUrl?: string) => {
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener("afterprint", cleanup);
      clearTimeout(timer);
      iframe.remove();
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      if (activePrintCleanup === cleanup) {
        activePrintCleanup = null;
      }
    };
    const timer = window.setTimeout(cleanup, 60_000);
    window.addEventListener("afterprint", cleanup, { once: true });
    activePrintCleanup = cleanup;
  };

  return { iframe, scheduleCleanup };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Prints an in-memory PDF document using a hidden iframe so all pages
 * render through the browser's native PDF print pipeline.
 */
export function printPdfBytes(bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const { iframe, scheduleCleanup } = createHiddenPrintFrame();

  iframe.onload = () => {
    window.setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        // Fallback if browser blocks iframe printing
        window.open(url, "_blank", "noopener,noreferrer");
      }
    }, 150);
  };

  iframe.src = url;
  scheduleCleanup(url);
}

/**
 * Prints a plain-text or code document with clean monospace formatting.
 */
export function printTextDocument(text: string, title: string): void {
  const { iframe, scheduleCleanup } = createHiddenPrintFrame();

  iframe.onload = () => {
    window.setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 50);
  };

  iframe.srcdoc = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      body {
        margin: 24px;
        color: #111827;
        background: #ffffff;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        line-height: 1.55;
      }
      pre {
        margin: 0;
        white-space: pre-wrap;
        word-break: break-word;
      }
    </style>
  </head>
  <body><pre>${escapeHtml(text)}</pre></body>
</html>`;

  scheduleCleanup();
}

/**
 * Prints a sanitized HTML document (e.g. converted DOCX/ODT/RTF/XLSX/PPTX) locally.
 */
export async function printHtmlDocument(
  html: string,
  title: string,
  options?: { extraCss?: string; rawDocument?: boolean }
): Promise<void> {
  const safeHtml = await sanitizeHtmlStrict(html);
  const safeExtraCss = options?.extraCss
    ? sanitizeStylesheetText(options.extraCss)
    : "";
  const { iframe, scheduleCleanup } = createHiddenPrintFrame();
  // Block script execution inside print frame while allowing window.print()
  iframe.setAttribute("sandbox", "allow-modals allow-same-origin");

  iframe.onload = () => {
    window.setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 100);
  };

  const printCsp =
    "default-src 'none'; script-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data: blob:;";

  if (options?.rawDocument) {
    iframe.srcdoc = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${printCsp}" />
    <title>${escapeHtml(title)}</title>
    <style>
      @page { margin: 0; }
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
        color: #000000;
        color-scheme: light;
      }
      ${safeExtraCss}
    </style>
  </head>
  <body>${safeHtml}</body>
</html>`;
  } else {
    iframe.srcdoc = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${printCsp}" />
    <title>${escapeHtml(title)}</title>
    <style>
      body {
        margin: 28px;
        color: #0f172a;
        background: #ffffff;
        color-scheme: light;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Calibri", sans-serif;
        font-size: 13px;
        line-height: 1.6;
      }
      table { width: 100%; border-collapse: collapse; margin: 12px 0; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
      th { background: #f1f5f9; }
      img { max-width: 100%; height: auto; }
      ${safeExtraCss}
    </style>
  </head>
  <body>${safeHtml}</body>
</html>`;
  }

  scheduleCleanup();
}
