import { describe, expect, it } from "vitest";
import { parseRtfToHtml } from "./rtf-parser";

const enc = new TextEncoder();

describe("parseRtfToHtml", () => {
  it("escapes HTML/script payloads inside RTF text and font names", () => {
    const rtf = String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;\"<script>alert(1)</script>;}}\f0\b Hola <script>alert(1)</script> \b0 mundo}`;
    const html = parseRtfToHtml(enc.encode(rtf));

    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Hola");
    expect(html).toContain("mundo");
  });

  it("preserves basic RTF formatting safely", () => {
    const rtf = String.raw`{\rtf1\ansi\deff0{\colortbl;\red255\green0\blue0;}\cf1\b Negrita\b0  normal}`;
    const html = parseRtfToHtml(enc.encode(rtf));

    expect(html).toContain("Negrita");
    expect(html).toContain("normal");
    expect(html).toContain("font-weight:700");
    expect(html).toContain("color:rgb(255,0,0)");
  });
});
