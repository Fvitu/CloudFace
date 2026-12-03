import { describe, expect, it } from "vitest";
import {
  buildSandboxedDocumentSrcDoc,
  sanitizeCssValue,
  sanitizeFontFamily,
  sanitizeHref,
  sanitizeInlineStyle,
  sanitizeStylesheetText,
} from "./sanitize";

describe("sanitizeCssValue", () => {
  it("strips dangerous CSS tokens and quotes", () => {
    expect(sanitizeCssValue('red; background: url(https://evil.com/x)')).not.toContain("(");
    expect(sanitizeCssValue("expression(alert(1))")).not.toMatch(/expression/i);
    expect(sanitizeCssValue("javascript:alert(1)")).not.toMatch(/javascript:/i);
    expect(sanitizeCssValue("#3B82F6")).toBe("#3B82F6");
  });
});

describe("sanitizeFontFamily", () => {
  it("strips quotes and injection characters", () => {
    expect(sanitizeFontFamily('Calibri"; background: url(https://evil.com)')).toBe(
      "Calibri background urlhttpsevilcom"
    );
    expect(sanitizeFontFamily("Inter")).toBe("Inter");
    expect(sanitizeFontFamily("")).toBeUndefined();
    expect(sanitizeFontFamily(null)).toBeUndefined();
  });
});

describe("sanitizeInlineStyle", () => {
  it("keeps allowlisted properties and drops unknown or dangerous ones", () => {
    const out = sanitizeInlineStyle(
      "color: #fff; position: fixed; background-image: url(https://evil.com); font-size: 14px"
    );
    expect(out).toContain("color:#fff");
    expect(out).toContain("font-size:14px");
    expect(out).not.toContain("position");
    expect(out).not.toContain("background-image");
    expect(out).not.toContain("evil.com");
  });
});

describe("sanitizeHref", () => {
  it("blocks javascript, data, and vbscript protocols", () => {
    expect(sanitizeHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeHref("  JaVaScRiPt:alert(1)")).toBeNull();
    expect(sanitizeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeHref("vbscript:msgbox(1)")).toBeNull();
  });

  it("allows https, http, mailto, and hash anchors", () => {
    expect(sanitizeHref("https://example.com/docs")).toBe("https://example.com/docs");
    expect(sanitizeHref("mailto:user@example.com")).toBe("mailto:user@example.com");
    expect(sanitizeHref("#section-1")).toBe("#section-1");
  });
});

describe("sanitizeStylesheetText", () => {
  it("removes @import and external url() references while preserving safe data: fonts", () => {
    const css = `
      @import url("https://evil.com/leak.css");
      .a { background: url("https://evil.com/pixel.png"); color: #111; }
      @font-face { font-family: "DocFont"; src: url("data:font/woff2;base64,AAAA"); }
    `;
    const cleaned = sanitizeStylesheetText(css);
    expect(cleaned).not.toContain("@import");
    expect(cleaned).not.toContain("evil.com");
    expect(cleaned).toContain("color: #111");
    expect(cleaned).toContain("data:font/woff2;base64,AAAA");
  });
});

describe("buildSandboxedDocumentSrcDoc", () => {
  it("includes strict CSP meta tag and sanitized styles", () => {
    const html = buildSandboxedDocumentSrcDoc({
      bodyHtml: "<p>Hola</p>",
      cssText: '@import "https://evil.com/x.css"; p { color: black; }',
      bodyClass: 'safe-class" onclick="alert(1)',
      bodyStyle: "zoom: 1.25;",
    });
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;");
    expect(html).not.toContain("evil.com");
    expect(html).not.toContain('onclick="');
    expect(html).toContain("<p>Hola</p>");
  });
});
