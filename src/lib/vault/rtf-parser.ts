const RTF_SKIP_DESTINATIONS = new Set([
  "stylesheet",
  "info",
  "pict",
  "object",
  "header",
  "footer",
  "headerl",
  "headerr",
  "headerf",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
  "xe",
  "tc",
  "rxe",
  "bkmkstart",
  "bkmkend",
  "xmlopen",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
  "fldinst",
  "listtable",
  "listoverridetable",
  "revtbl",
  "rsidtbl",
  "pgdsctbl",
  "generator",
]);

const WIN1252_EXTRA: Record<number, string> = {
  0x80: "€",
  0x82: "‚",
  0x83: "ƒ",
  0x84: "„",
  0x85: "…",
  0x86: "†",
  0x87: "‡",
  0x88: "ˆ",
  0x89: "‰",
  0x8a: "Š",
  0x8b: "‹",
  0x8c: "Œ",
  0x8e: "Ž",
  0x91: "‘",
  0x92: "’",
  0x93: "“",
  0x94: "”",
  0x95: "•",
  0x96: "–",
  0x97: "—",
  0x98: "˜",
  0x99: "™",
  0x9a: "š",
  0x9b: "›",
  0x9c: "œ",
  0x9e: "ž",
  0x9f: "Ÿ",
};

function decodeRtfByte(code: number): string {
  if (code >= 0x80 && code <= 0x9f && WIN1252_EXTRA[code]) {
    return WIN1252_EXTRA[code];
  }
  return String.fromCharCode(code);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
      ADD_ATTR: ["style"],
      FORBID_TAGS: ["script", "iframe", "object", "embed"],
    });
  }
  return html;
}

/**
 * Decodes an RTF byte stream into readable plain text in the browser.
 */
export function parseRtfToText(bytes: Uint8Array): string {
  const input = new TextDecoder("latin1").decode(bytes);
  const stack: Array<{ uc: number; skip: boolean }> = [];
  let uc = 1;
  let skip = false;
  let skipChars = 0;
  let out = "";
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === "{") {
      stack.push({ uc, skip });
      i++;
      if (input.slice(i, i + 2) === "\\*") {
        skip = true;
        i += 2;
      }
      continue;
    }

    if (ch === "}") {
      const prev = stack.pop();
      if (prev) {
        uc = prev.uc;
        skip = prev.skip;
      }
      skipChars = 0;
      i++;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      i++;
      continue;
    }

    if (ch === "\\") {
      i++;
      if (i >= input.length) break;
      const next = input[i];

      if (next === "\\" || next === "{" || next === "}") {
        if (!skip) out += next;
        i++;
        continue;
      }
      if (next === "~") {
        if (!skip) out += " ";
        i++;
        continue;
      }
      if (next === "-" || next === "_") {
        if (!skip && next === "_") out += "-";
        i++;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 1, i + 3);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          if (!skip && skipChars === 0) {
            out += decodeRtfByte(code);
          } else if (skipChars > 0) {
            skipChars--;
          }
          i += 3;
          continue;
        }
      }

      const match = /^[a-zA-Z]+(-?\d+)? ?/.exec(input.slice(i));
      if (match) {
        const full = match[0];
        const word = full.replace(/(-?\d+)? ?$/, "");
        const param = match[1] !== undefined ? Number(match[1]) : null;
        i += full.length;

        if (word === "fonttbl" || word === "colortbl" || RTF_SKIP_DESTINATIONS.has(word)) {
          skip = true;
          continue;
        }
        if (word === "uc" && param !== null) {
          uc = Math.max(0, param);
          continue;
        }
        if (word === "u" && param !== null) {
          if (!skip) {
            const codePoint = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codePoint);
          }
          skipChars = uc;
          continue;
        }
        if (word === "par" || word === "line") {
          if (!skip) out += "\n";
          continue;
        }
        if (word === "tab") {
          if (!skip) out += "\t";
          continue;
        }
        if (word === "emdash") {
          if (!skip) out += "—";
          continue;
        }
        if (word === "endash") {
          if (!skip) out += "–";
          continue;
        }
        if (word === "lquote" || word === "rquote") {
          if (!skip) out += "'";
          continue;
        }
        if (word === "ldblquote" || word === "rdblquote") {
          if (!skip) out += '"';
          continue;
        }
        continue;
      }

      i++;
      continue;
    }

    if (skipChars > 0) {
      skipChars--;
      i++;
      continue;
    }

    if (!skip) {
      out += ch;
    }
    i++;
  }

  return out.replace(/\n{3,}/g, "\n\n").trim();
}

interface RtfRunState {
  uc: number;
  skip: boolean;
  dest: "body" | "fonttbl" | "colortbl";
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  superScript: boolean;
  subScript: boolean;
  fontSizePt: number;
  fontId: number;
  colorId: number;
  bgColorId: number;
}

interface RtfParaState {
  align: "left" | "center" | "right" | "justify";
  spaceBeforePt: number;
  spaceAfterPt: number;
  marginLeftPt: number;
  textIndentPt: number;
  inTable: boolean;
}

interface RtfSpan {
  text: string;
  state: RtfRunState;
}

interface RtfParagraph {
  para: RtfParaState;
  spans: RtfSpan[];
}

function cloneRun(s: RtfRunState): RtfRunState {
  return { ...s };
}

function clonePara(p: RtfParaState): RtfParaState {
  return { ...p };
}

/**
 * Parses an RTF byte stream into formatted HTML preserving fonts, colors,
 * sizes, weights, alignment, spacing, and tables.
 */
export function parseRtfToHtml(bytes: Uint8Array): string {
  const input = new TextDecoder("latin1").decode(bytes);
  const fontTable = new Map<number, string>();
  const colorTable: Array<string | null> = [];

  let state: RtfRunState = {
    uc: 1,
    skip: false,
    dest: "body",
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    superScript: false,
    subScript: false,
    fontSizePt: 11,
    fontId: 0,
    colorId: 0,
    bgColorId: 0,
  };

  let paraState: RtfParaState = {
    align: "left",
    spaceBeforePt: 0,
    spaceAfterPt: 6,
    marginLeftPt: 0,
    textIndentPt: 0,
    inTable: false,
  };

  const stack: Array<{ run: RtfRunState; para: RtfParaState }> = [];

  // Font/Color parsing buffers
  let currentFontId = 0;
  let currentFontName = "";
  let inFontEntry = false;
  let cRed = 0;
  let cGreen = 0;
  let cBlue = 0;
  let hasColorVal = false;

  const blocks: Array<
    | { type: "p"; para: RtfParagraph }
    | { type: "table"; rows: Array<RtfParagraph[][]> }
  > = [];

  let currentSpans: RtfSpan[] = [];
  let currentCellParas: RtfParagraph[] = [];
  let currentRowCells: RtfParagraph[][] = [];
  let currentTableRows: RtfParagraph[][][] = [];
  let skipChars = 0;
  let i = 0;

  function pushText(txt: string) {
    if (!txt) return;
    const last = currentSpans[currentSpans.length - 1];
    if (
      last &&
      last.state.bold === state.bold &&
      last.state.italic === state.italic &&
      last.state.underline === state.underline &&
      last.state.strike === state.strike &&
      last.state.superScript === state.superScript &&
      last.state.subScript === state.subScript &&
      last.state.fontSizePt === state.fontSizePt &&
      last.state.fontId === state.fontId &&
      last.state.colorId === state.colorId &&
      last.state.bgColorId === state.bgColorId
    ) {
      last.text += txt;
    } else {
      currentSpans.push({ text: txt, state: cloneRun(state) });
    }
  }

  function flushTableIfAny() {
    if (currentTableRows.length > 0) {
      blocks.push({ type: "table", rows: currentTableRows });
      currentTableRows = [];
    }
  }

  function flushParagraph() {
    const para: RtfParagraph = {
      para: clonePara(paraState),
      spans: currentSpans,
    };
    currentSpans = [];
    if (para.para.inTable) {
      currentCellParas.push(para);
    } else {
      flushTableIfAny();
      blocks.push({ type: "p", para });
    }
  }

  while (i < input.length) {
    const ch = input[i];

    if (ch === "{") {
      stack.push({ run: cloneRun(state), para: clonePara(paraState) });
      if (state.dest === "fonttbl") {
        inFontEntry = true;
        currentFontName = "";
      }
      i++;
      if (input.slice(i, i + 2) === "\\*") {
        state.skip = true;
        i += 2;
      }
      continue;
    }

    if (ch === "}") {
      if (state.dest === "fonttbl" && inFontEntry) {
        const cleanName = currentFontName.replace(/;.*$/, "").trim();
        if (cleanName) fontTable.set(currentFontId, cleanName);
        inFontEntry = false;
        currentFontName = "";
      }
      const prev = stack.pop();
      if (prev) {
        state = prev.run;
        paraState = prev.para;
      }
      skipChars = 0;
      i++;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      i++;
      continue;
    }

    if (ch === "\\") {
      i++;
      if (i >= input.length) break;
      const next = input[i];

      if (next === "\\" || next === "{" || next === "}") {
        if (!state.skip && state.dest === "body") pushText(next);
        i++;
        continue;
      }
      if (next === "~") {
        if (!state.skip && state.dest === "body") pushText("\u00A0");
        i++;
        continue;
      }
      if (next === "-" || next === "_") {
        if (!state.skip && state.dest === "body" && next === "_") pushText("-");
        i++;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 1, i + 3);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          if (!state.skip && skipChars === 0 && state.dest === "body") {
            pushText(decodeRtfByte(code));
          } else if (skipChars > 0) {
            skipChars--;
          }
          i += 3;
          continue;
        }
      }

      const match = /^[a-zA-Z]+(-?\d+)? ?/.exec(input.slice(i));
      if (match) {
        const full = match[0];
        const word = full.replace(/(-?\d+)? ?$/, "");
        const param = match[1] !== undefined ? Number(match[1]) : null;
        i += full.length;

        if (word === "fonttbl") {
          state.dest = "fonttbl";
          continue;
        }
        if (word === "colortbl") {
          state.dest = "colortbl";
          cRed = 0;
          cGreen = 0;
          cBlue = 0;
          hasColorVal = false;
          continue;
        }
        if (RTF_SKIP_DESTINATIONS.has(word)) {
          state.skip = true;
          continue;
        }

        if (state.dest === "fonttbl") {
          if (word === "f" && param !== null) currentFontId = param;
          continue;
        }
        if (state.dest === "colortbl") {
          if (word === "red" && param !== null) {
            cRed = param;
            hasColorVal = true;
          } else if (word === "green" && param !== null) {
            cGreen = param;
            hasColorVal = true;
          } else if (word === "blue" && param !== null) {
            cBlue = param;
            hasColorVal = true;
          }
          continue;
        }

        if (state.skip) continue;

        if (word === "uc" && param !== null) {
          state.uc = Math.max(0, param);
        } else if (word === "u" && param !== null) {
          const codePoint = param < 0 ? param + 65536 : param;
          pushText(String.fromCharCode(codePoint));
          skipChars = state.uc;
        } else if (word === "b") {
          state.bold = param !== 0;
        } else if (word === "i") {
          state.italic = param !== 0;
        } else if (word === "ul") {
          state.underline = param !== 0;
        } else if (word === "ulnone") {
          state.underline = false;
        } else if (word === "strike") {
          state.strike = param !== 0;
        } else if (word === "super") {
          state.superScript = true;
          state.subScript = false;
        } else if (word === "sub") {
          state.subScript = true;
          state.superScript = false;
        } else if (word === "nosupersub") {
          state.superScript = false;
          state.subScript = false;
        } else if (word === "fs" && param !== null) {
          state.fontSizePt = Math.max(6, param / 2);
        } else if (word === "f" && param !== null) {
          state.fontId = param;
        } else if (word === "cf" && param !== null) {
          state.colorId = param;
        } else if ((word === "highlight" || word === "cb") && param !== null) {
          state.bgColorId = param;
        } else if (word === "plain") {
          state.bold = false;
          state.italic = false;
          state.underline = false;
          state.strike = false;
          state.superScript = false;
          state.subScript = false;
          state.fontSizePt = 11;
          state.colorId = 0;
          state.bgColorId = 0;
        } else if (word === "pard") {
          paraState = {
            align: "left",
            spaceBeforePt: 0,
            spaceAfterPt: 6,
            marginLeftPt: 0,
            textIndentPt: 0,
            inTable: false,
          };
        } else if (word === "ql") {
          paraState.align = "left";
        } else if (word === "qc") {
          paraState.align = "center";
        } else if (word === "qr") {
          paraState.align = "right";
        } else if (word === "qj") {
          paraState.align = "justify";
        } else if (word === "sb" && param !== null) {
          paraState.spaceBeforePt = Math.max(0, param / 20);
        } else if (word === "sa" && param !== null) {
          paraState.spaceAfterPt = Math.max(0, param / 20);
        } else if (word === "li" && param !== null) {
          paraState.marginLeftPt = Math.max(0, param / 20);
        } else if (word === "fi" && param !== null) {
          paraState.textIndentPt = param / 20;
        } else if (word === "intbl") {
          paraState.inTable = true;
        } else if (word === "par") {
          flushParagraph();
        } else if (word === "line") {
          pushText("\n");
        } else if (word === "tab") {
          pushText("\t");
        } else if (word === "cell") {
          if (currentSpans.length > 0 || currentCellParas.length === 0) {
            currentCellParas.push({
              para: clonePara(paraState),
              spans: currentSpans,
            });
            currentSpans = [];
          }
          currentRowCells.push(currentCellParas);
          currentCellParas = [];
        } else if (word === "row") {
          if (currentRowCells.length > 0) {
            currentTableRows.push(currentRowCells);
            currentRowCells = [];
          }
        } else if (word === "emdash") {
          pushText("—");
        } else if (word === "endash") {
          pushText("–");
        } else if (word === "bullet") {
          pushText("•");
        } else if (word === "lquote" || word === "rquote") {
          pushText("'");
        } else if (word === "ldblquote" || word === "rdblquote") {
          pushText('"');
        }
        continue;
      }

      i++;
      continue;
    }

    if (skipChars > 0) {
      skipChars--;
      i++;
      continue;
    }

    if (state.dest === "fonttbl") {
      if (ch === ";") {
        const cleanName = currentFontName.trim();
        if (cleanName) fontTable.set(currentFontId, cleanName);
        currentFontName = "";
      } else {
        currentFontName += ch;
      }
      i++;
      continue;
    }

    if (state.dest === "colortbl") {
      if (ch === ";") {
        colorTable.push(hasColorVal ? `rgb(${cRed},${cGreen},${cBlue})` : null);
        cRed = 0;
        cGreen = 0;
        cBlue = 0;
        hasColorVal = false;
      }
      i++;
      continue;
    }

    if (!state.skip) {
      pushText(ch);
    }
    i++;
  }

  if (currentSpans.length > 0) {
    flushParagraph();
  }
  flushTableIfAny();

  function renderParagraph(p: RtfParagraph): string {
    const pCss: string[] = [
      `text-align:${p.para.align}`,
      `margin-top:${p.para.spaceBeforePt.toFixed(1)}pt`,
      `margin-bottom:${p.para.spaceAfterPt.toFixed(1)}pt`,
    ];
    if (p.para.marginLeftPt > 0) {
      pCss.push(`margin-left:${p.para.marginLeftPt.toFixed(1)}pt`);
    }
    if (p.para.textIndentPt !== 0) {
      pCss.push(`text-indent:${p.para.textIndentPt.toFixed(1)}pt`);
    }

    if (p.spans.length === 0) {
      return `<p style="${pCss.join(";")}">&nbsp;</p>`;
    }

    const spansHtml = p.spans
      .map((span) => {
        const s = span.state;
        const css: string[] = [`font-size:${s.fontSizePt}pt`];
        const fontName = fontTable.get(s.fontId);
        if (fontName) {
          css.push(`font-family:"${fontName.replaceAll('"', "")}",serif`);
        }
        if (s.bold) css.push("font-weight:700");
        if (s.italic) css.push("font-style:italic");
        const decos: string[] = [];
        if (s.underline) decos.push("underline");
        if (s.strike) decos.push("line-through");
        if (decos.length > 0) css.push(`text-decoration:${decos.join(" ")}`);
        const fg = s.colorId > 0 ? colorTable[s.colorId] : null;
        if (fg) css.push(`color:${fg}`);
        const bg = s.bgColorId > 0 ? colorTable[s.bgColorId] : null;
        if (bg) css.push(`background-color:${bg}`);
        if (s.superScript) {
          css.push("vertical-align:super;font-size:0.75em");
        } else if (s.subScript) {
          css.push("vertical-align:sub;font-size:0.75em");
        }

        const safeText = escapeHtml(span.text)
          .replaceAll("\t", '<span style="display:inline-block;width:2.2em"></span>')
          .replaceAll("\n", "<br />");
        return `<span style="${css.join(";")}">${safeText}</span>`;
      })
      .join("");

    return `<p style="${pCss.join(";")}">${spansHtml}</p>`;
  }

  const htmlParts = blocks.map((block) => {
    if (block.type === "p") {
      return renderParagraph(block.para);
    }
    const rowsHtml = block.rows
      .map((row) => {
        const cellsHtml = row
          .map(
            (cellParas) =>
              `<td>${cellParas.map(renderParagraph).join("") || "&nbsp;"}</td>`
          )
          .join("");
        return `<tr>${cellsHtml}</tr>`;
      })
      .join("");
    return `<table><tbody>${rowsHtml}</tbody></table>`;
  });

  return sanitizeHtml(htmlParts.join("\n") || "<p>(Documento vacío)</p>");
}
