import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import {
  extractZipEntryBytes,
  getPreviewKind,
  parseRtfToHtml,
  parseRtfToText,
  parseSpreadsheet,
  parseZipEntries,
} from "./document-preview";
import { lengthToPx } from "./odt-parser";

describe("getPreviewKind", () => {
  it("classifies office, archive, and text extensions accurately", () => {
    expect(getPreviewKind("docx", "")).toBe("docx");
    expect(getPreviewKind("odt", "")).toBe("odt");
    expect(getPreviewKind("rtf", "text/rtf")).toBe("rtf");
    expect(getPreviewKind("xlsx", "")).toBe("spreadsheet");
    expect(getPreviewKind("xls", "")).toBe("spreadsheet");
    expect(getPreviewKind("ods", "")).toBe("spreadsheet");
    expect(getPreviewKind("pptx", "")).toBe("presentation");
    expect(getPreviewKind("zip", "application/zip")).toBe("archive");
    expect(getPreviewKind("tsx", "")).toBe("text");
    expect(getPreviewKind("yaml", "application/x-yaml")).toBe("text");
    expect(getPreviewKind("pdf", "application/pdf")).toBe("pdf");
    expect(getPreviewKind("png", "image/png")).toBe("image");
    expect(getPreviewKind("bin", "application/octet-stream")).toBe(
      "unsupported"
    );
  });
});

describe("parseRtfToText", () => {
  it("extracts readable text and skips metadata groups", () => {
    const rtf =
      "{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\pard Hola\\par Mundo\\tab 100}";
    const bytes = new TextEncoder().encode(rtf);
    expect(parseRtfToText(bytes)).toBe("Hola\nMundo\t100");
  });

  it("decodes unicode escapes", () => {
    const rtf = "{\\rtf1\\uc1\\u243?la}";
    const bytes = new TextEncoder().encode(rtf);
    expect(parseRtfToText(bytes)).toBe("óla");
  });
});

describe("parseRtfToHtml", () => {
  it("preserves bold, italic, font size, colors, alignment, and tables", () => {
    const rtf =
      "{\\rtf1\\ansi{\\fonttbl{\\f0 Calibri;}}{\\colortbl;\\red255\\green0\\blue0;}\\pard\\qc\\f0\\fs28\\b Título\\b0 \\cf1\\i Rojo\\i0\\par\\trowd\\intbl Celda 1\\cell Celda 2\\cell\\row}";
    const bytes = new TextEncoder().encode(rtf);
    const html = parseRtfToHtml(bytes);
    expect(html).toContain("text-align:center");
    expect(html).toContain("font-weight:700");
    expect(html).toContain("font-style:italic");
    expect(html).toContain("font-size:14pt");
    expect(html).toContain("color:rgb(255,0,0)");
    expect(html).toContain("<table>");
    expect(html).toContain("<td>");
    expect(html).toContain("Celda 1");
    expect(html).toContain("Celda 2");
  });

  it("decodes Windows-1252 smart punctuation", () => {
    const rtf = "{\\rtf1\\ansi \\'93Hola\\'94 \\'97 Mundo}";
    const bytes = new TextEncoder().encode(rtf);
    const html = parseRtfToHtml(bytes);
    expect(html).toContain("“Hola” — Mundo");
  });
});

describe("lengthToPx", () => {
  it("converts ODF CSS lengths to 96dpi pixels", () => {
    expect(Math.round(lengthToPx("1in"))).toBe(96);
    expect(Math.round(lengthToPx("210mm"))).toBe(794);
    expect(Math.round(lengthToPx("72pt"))).toBe(96);
  });
});

describe("parseSpreadsheet", () => {
  it("reads sheets and cell values from an xlsx buffer", async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Nombre", "Monto"],
      ["CloudFace", 42],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Resumen");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const result = await parseSpreadsheet(new Uint8Array(buf));
    expect(result.sheets).toHaveLength(1);
    expect(result.sheets[0].name).toBe("Resumen");
    expect(result.sheets[0].rows.map((r) => r.map((c) => c.value))).toEqual([
      ["Nombre", "Monto"],
      ["CloudFace", "42"],
    ]);
    expect(result.sheets[0].rows[1][1].isNumeric).toBe(true);

    const fastThumb = await parseSpreadsheet(new Uint8Array(buf), {
      firstSheetOnly: true,
      maxRows: 1,
      maxCols: 1,
    });
    expect(fastThumb.sheets).toHaveLength(1);
    expect(fastThumb.sheets[0].rows).toHaveLength(1);
    expect(fastThumb.sheets[0].rows[0]).toHaveLength(1);
    expect(fastThumb.sheets[0].rows[0][0].value).toBe("Nombre");
  });
});

describe("parseZipEntries & extractZipEntryBytes", () => {
  it("lists entries and extracts a file from a zip archive", async () => {
    const zip = new JSZip();
    zip.folder("docs");
    zip.file("docs/hola.txt", "Contenido cifrado en E2EE");
    const bytes = await zip.generateAsync({ type: "uint8array" });

    const entries = await parseZipEntries(bytes);
    expect(entries.some((e) => e.isDir && e.name === "docs")).toBe(true);
    const fileEntry = entries.find((e) => e.path === "docs/hola.txt");
    expect(fileEntry).toBeDefined();

    const extracted = await extractZipEntryBytes(bytes, "docs/hola.txt");
    expect(new TextDecoder().decode(extracted)).toBe(
      "Contenido cifrado en E2EE"
    );
  });
});
