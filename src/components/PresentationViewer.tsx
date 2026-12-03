"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileWarning,
  PanelLeft,
  Presentation,
  StickyNote,
} from "lucide-react";
import {
  parsePptxPresentation,
  PptxChartElement,
  PptxElement,
  PptxParagraph,
  PptxPresentation,
  PptxShapeElement,
  PptxSlide,
} from "@/lib/vault/pptx-parser";

interface PresentationViewerProps {
  data: Uint8Array;
  fileName: string;
  onContentReady?: (content: { html?: string; rawDocument?: boolean }) => void;
}

function escapeHtml(val: string): string {
  return val
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildPolygonPath(points: Array<[number, number]>, w: number, h: number): string {
  return (
    points
      .map(
        ([px, py], idx) =>
          `${idx === 0 ? "M" : "L"} ${(px * w).toFixed(2)} ${(py * h).toFixed(2)}`
      )
      .join(" ") + " Z"
  );
}

function getPresetSvgPath(
  prst: string,
  w: number,
  h: number,
  adj?: number
): string | null {
  switch (prst) {
    case "triangle":
    case "isoscelesTriangle": {
      const apex = adj !== undefined ? Math.max(0.05, Math.min(0.95, adj)) : 0.5;
      return buildPolygonPath(
        [
          [apex, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h
      );
    }
    case "rtTriangle":
      return buildPolygonPath(
        [
          [0, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h
      );
    case "diamond":
    case "flowChartDecision":
      return buildPolygonPath(
        [
          [0.5, 0],
          [1, 0.5],
          [0.5, 1],
          [0, 0.5],
        ],
        w,
        h
      );
    case "pentagon":
      return buildPolygonPath(
        [
          [0.5, 0],
          [1, 0.38],
          [0.81, 1],
          [0.19, 1],
          [0, 0.38],
        ],
        w,
        h
      );
    case "hexagon":
    case "flowChartPreparation":
      return buildPolygonPath(
        [
          [0.25, 0],
          [0.75, 0],
          [1, 0.5],
          [0.75, 1],
          [0.25, 1],
          [0, 0.5],
        ],
        w,
        h
      );
    case "octagon":
      return buildPolygonPath(
        [
          [0.3, 0],
          [0.7, 0],
          [1, 0.3],
          [1, 0.7],
          [0.7, 1],
          [0.3, 1],
          [0, 0.7],
          [0, 0.3],
        ],
        w,
        h
      );
    case "parallelogram":
    case "flowChartInputOutput":
      return buildPolygonPath(
        [
          [0.2, 0],
          [1, 0],
          [0.8, 1],
          [0, 1],
        ],
        w,
        h
      );
    case "trapezoid":
      return buildPolygonPath(
        [
          [0.2, 0],
          [0.8, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h
      );
    case "rightArrow":
      return buildPolygonPath(
        [
          [0, 0.25],
          [0.65, 0.25],
          [0.65, 0],
          [1, 0.5],
          [0.65, 1],
          [0.65, 0.75],
          [0, 0.75],
        ],
        w,
        h
      );
    case "leftArrow":
      return buildPolygonPath(
        [
          [0.35, 0],
          [0.35, 0.25],
          [1, 0.25],
          [1, 0.75],
          [0.35, 0.75],
          [0.35, 1],
          [0, 0.5],
        ],
        w,
        h
      );
    case "upArrow":
      return buildPolygonPath(
        [
          [0.5, 0],
          [1, 0.35],
          [0.75, 0.35],
          [0.75, 1],
          [0.25, 1],
          [0.25, 0.35],
          [0, 0.35],
        ],
        w,
        h
      );
    case "downArrow":
      return buildPolygonPath(
        [
          [0.25, 0],
          [0.75, 0],
          [0.75, 0.65],
          [1, 0.65],
          [0.5, 1],
          [0, 0.65],
          [0.25, 0.65],
        ],
        w,
        h
      );
    case "chevron":
      return buildPolygonPath(
        [
          [0, 0],
          [0.78, 0],
          [1, 0.5],
          [0.78, 1],
          [0, 1],
          [0.22, 0.5],
        ],
        w,
        h
      );
    case "homePlate":
      return buildPolygonPath(
        [
          [0, 0],
          [0.78, 0],
          [1, 0.5],
          [0.78, 1],
          [0, 1],
        ],
        w,
        h
      );
    case "plus":
      return buildPolygonPath(
        [
          [0.33, 0],
          [0.67, 0],
          [0.67, 0.33],
          [1, 0.33],
          [1, 0.67],
          [0.67, 0.67],
          [0.67, 1],
          [0.33, 1],
          [0.33, 0.67],
          [0, 0.67],
          [0, 0.33],
          [0.33, 0.33],
        ],
        w,
        h
      );
    case "star4":
      return buildPolygonPath(
        [
          [0.5, 0],
          [0.62, 0.38],
          [1, 0.5],
          [0.62, 0.62],
          [0.5, 1],
          [0.38, 0.62],
          [0, 0.5],
          [0.38, 0.38],
        ],
        w,
        h
      );
    case "star5": {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < 10; i++) {
        const angle = (i * Math.PI) / 5 - Math.PI / 2;
        const r = i % 2 === 0 ? 0.5 : 0.2;
        pts.push([0.5 + r * Math.cos(angle), 0.5 + r * Math.sin(angle)]);
      }
      return buildPolygonPath(pts, w, h);
    }
    default:
      return null;
  }
}

function parseCssGradientForSvg(
  fill: string
): { angleDeg: number; stops: Array<{ color: string; offset: string }> } | null {
  if (!fill.startsWith("linear-gradient(")) return null;
  const inner = fill.slice("linear-gradient(".length, -1);
  const parts = inner.split(",").map((p) => p.trim());
  const angleMatch = /^(-?\d+)deg$/.exec(parts[0] ?? "");
  const angleDeg = angleMatch ? Number(angleMatch[1]) : 180;
  const stopParts = angleMatch ? parts.slice(1) : parts;
  const stops = stopParts.map((sp) => {
    const m = /^(.+?)\s+(\d+%)$/.exec(sp);
    return m
      ? { color: m[1].trim(), offset: m[2] }
      : { color: sp, offset: "0%" };
  });
  return stops.length >= 2 ? { angleDeg, stops } : null;
}

function ParagraphsView({ paragraphs }: { paragraphs: PptxParagraph[] }) {
  return (
    <>
      {paragraphs.map((p, pIdx) => (
        <div
          key={pIdx}
          style={{
            textAlign: p.align,
            marginTop: p.spaceBeforePx,
            marginBottom: p.spaceAfterPx,
            marginLeft: p.marginLeftPx,
            textIndent: p.indentPx,
            lineHeight: p.lineHeight ?? 1.18,
            wordBreak: "break-word",
          }}
        >
          {p.bullet && (
            <span
              style={{
                marginRight: 7,
                fontSize: p.runs[0]?.fontSizePx ?? 16,
                color: p.bulletColor ?? p.runs[0]?.color,
              }}
            >
              {p.bullet}
            </span>
          )}
          {p.runs.map((run, rIdx) => {
            if (run.isLineBreak) return <br key={rIdx} />;
            const decorations: string[] = [];
            if (run.underline) decorations.push("underline");
            if (run.strike) decorations.push("line-through");
            return (
              <span
                key={rIdx}
                style={{
                  fontSize: run.fontSizePx,
                  fontFamily: run.fontFamily
                    ? `"${run.fontFamily}", Calibri, sans-serif`
                    : undefined,
                  fontWeight: run.bold ? 700 : 400,
                  fontStyle: run.italic ? "italic" : "normal",
                  textDecoration:
                    decorations.length > 0 ? decorations.join(" ") : "none",
                  textTransform: run.uppercase ? "uppercase" : undefined,
                  letterSpacing: run.letterSpacingPx
                    ? `${run.letterSpacingPx}px`
                    : undefined,
                  backgroundColor: run.highlight,
                  verticalAlign: run.superscript
                    ? "super"
                    : run.subscript
                      ? "sub"
                      : undefined,
                  color: run.color,
                  whiteSpace: "pre-wrap",
                }}
              >
                {run.text}
              </span>
            );
          })}
        </div>
      ))}
    </>
  );
}

function ChartElementView({ el }: { el: PptxChartElement }) {
  const padL = 44;
  const padR = 16;
  const padT = el.title ? 34 : 18;
  const padB = 38;
  const plotW = Math.max(60, el.width - padL - padR);
  const plotH = Math.max(50, el.height - padT - padB);

  const allVals = el.series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals);
  const catCount = Math.max(
    1,
    el.categories.length,
    ...el.series.map((s) => s.values.length)
  );

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        background: "rgba(255,255,255,0.92)",
        borderRadius: 6,
        border: "1px solid rgba(148,163,184,0.3)",
        overflow: "hidden",
      }}
    >
      <svg
        width={el.width}
        height={el.height}
        viewBox={`0 0 ${el.width} ${el.height}`}
      >
        {el.title && (
          <text
            x={el.width / 2}
            y={20}
            textAnchor="middle"
            fontSize={13}
            fontWeight={600}
            fill="#1E293B"
          >
            {el.title}
          </text>
        )}

        {el.chartKind === "pie" ? (
          (() => {
            const vals = el.series[0]?.values ?? [];
            const total = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
            const cx = el.width / 2;
            const cy = padT + plotH / 2;
            const r = Math.max(20, Math.min(plotW, plotH) * 0.42);
            const palette = [
              "#4472C4",
              "#ED7D31",
              "#A5A5A5",
              "#FFC000",
              "#5B9BD5",
              "#70AD47",
            ];
            let angle = -Math.PI / 2;
            return vals.map((v, i) => {
              const slice = (Math.max(0, v) / total) * Math.PI * 2;
              const x1 = cx + r * Math.cos(angle);
              const y1 = cy + r * Math.sin(angle);
              const x2 = cx + r * Math.cos(angle + slice);
              const y2 = cy + r * Math.sin(angle + slice);
              const largeArc = slice > Math.PI ? 1 : 0;
              const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
              angle += slice;
              return (
                <path
                  key={i}
                  d={d}
                  fill={palette[i % palette.length]}
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              );
            });
          })()
        ) : (
          <>
            {/* Gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
              const y = padT + plotH * (1 - t);
              return (
                <g key={i}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={padL + plotW}
                    y2={y}
                    stroke="#E2E8F0"
                    strokeWidth={1}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fontSize={9.5}
                    fill="#64748B"
                  >
                    {Math.round(maxVal * t)}
                  </text>
                </g>
              );
            })}

            {/* Series */}
            {el.chartKind === "line" || el.chartKind === "area"
              ? el.series.map((s, sIdx) => {
                  const pts = s.values.map((v, idx) => {
                    const x =
                      padL +
                      (catCount === 1
                        ? plotW / 2
                        : (idx / (catCount - 1)) * plotW);
                    const y = padT + plotH * (1 - Math.max(0, v) / maxVal);
                    return `${x},${y}`;
                  });
                  return (
                    <polyline
                      key={sIdx}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2.5}
                      points={pts.join(" ")}
                    />
                  );
                })
              : Array.from({ length: catCount }, (_, cIdx) => {
                  const groupW = plotW / catCount;
                  const barW = Math.max(
                    4,
                    (groupW * 0.72) / Math.max(1, el.series.length)
                  );
                  const groupStart = padL + cIdx * groupW + groupW * 0.14;
                  return el.series.map((s, sIdx) => {
                    const v = Math.max(0, s.values[cIdx] ?? 0);
                    const bh = (v / maxVal) * plotH;
                    const x = groupStart + sIdx * barW;
                    const y = padT + plotH - bh;
                    return (
                      <rect
                        key={`${cIdx}-${sIdx}`}
                        x={x}
                        y={y}
                        width={Math.max(2, barW - 2)}
                        height={Math.max(1, bh)}
                        fill={s.color}
                        rx={2}
                      />
                    );
                  });
                })}

            {/* Category Labels */}
            {el.categories.slice(0, catCount).map((cat, idx) => {
              const x = padL + ((idx + 0.5) / catCount) * plotW;
              return (
                <text
                  key={idx}
                  x={x}
                  y={padT + plotH + 14}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#475569"
                >
                  {cat.slice(0, 12)}
                </text>
              );
            })}
          </>
        )}
      </svg>
    </div>
  );
}

function SlideElementView({ el }: { el: PptxElement }) {
  const uid = useId().replace(/:/g, "");

  if (el.type === "image") {
    const transforms: string[] = [];
    if (el.rotation) transforms.push(`rotate(${el.rotation}deg)`);
    if (el.flipH) transforms.push("scaleX(-1)");
    if (el.flipV) transforms.push("scaleY(-1)");

    const clipPath = el.crop
      ? `inset(${Math.max(0, el.crop.t)}% ${Math.max(0, el.crop.r)}% ${Math.max(0, el.crop.b)}% ${Math.max(0, el.crop.l)}%)`
      : undefined;

    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          transform: transforms.length > 0 ? transforms.join(" ") : undefined,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={el.src}
          alt=""
          style={{ clipPath }}
          className="w-full h-full object-fill select-none pointer-events-none"
        />
      </div>
    );
  }

  if (el.type === "chart") {
    return <ChartElementView el={el} />;
  }

  if (el.type === "table") {
    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          overflow: "hidden",
        }}
      >
        <table className="w-full h-full border-collapse table-fixed">
          {el.colWidths.length > 0 && (
            <colgroup>
              {el.colWidths.map((w, idx) => (
                <col key={idx} style={{ width: w }} />
              ))}
            </colgroup>
          )}
          <tbody>
            {el.rows.map((row, rIdx) => (
              <tr key={rIdx} style={{ height: el.rowHeights[rIdx] }}>
                {row.map((cell, cIdx) => {
                  if (cell.hidden) return null;
                  const defaultBorder = "1px solid rgba(148, 163, 184, 0.45)";
                  return (
                    <td
                      key={cIdx}
                      colSpan={cell.colSpan}
                      rowSpan={cell.rowSpan}
                      style={{
                        background: cell.fill,
                        borderTop: cell.borders?.top ?? defaultBorder,
                        borderRight: cell.borders?.right ?? defaultBorder,
                        borderBottom: cell.borders?.bottom ?? defaultBorder,
                        borderLeft: cell.borders?.left ?? defaultBorder,
                        paddingTop: cell.padding?.top ?? 5,
                        paddingRight: cell.padding?.right ?? 8,
                        paddingBottom: cell.padding?.bottom ?? 5,
                        paddingLeft: cell.padding?.left ?? 8,
                        verticalAlign: cell.vAlign ?? "middle",
                      }}
                    >
                      <ParagraphsView paragraphs={cell.paragraphs} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // Connector / Line element
  if (
    el.isConnector ||
    el.prst === "line" ||
    el.prst === "straightConnector1" ||
    el.prst === "bentConnector3" ||
    el.prst === "curvedConnector3"
  ) {
    const pad = 10;
    const svgW = Math.max(4, el.width) + pad * 2;
    const svgH = Math.max(4, el.height) + pad * 2;
    const x1 = el.flipH ? el.width + pad : pad;
    const x2 = el.flipH ? pad : el.width + pad;
    const y1 = el.flipV ? el.height + pad : pad;
    const y2 = el.flipV ? pad : el.height + pad;
    const strokeCol = el.stroke?.color ?? "#475569";
    const strokeW = el.stroke?.width ?? 1.5;
    const dashArray =
      el.stroke?.dash === "dot"
        ? "2,4"
        : el.stroke?.dash === "dash"
          ? "7,4"
          : el.stroke?.dash === "dashDot"
            ? "7,3,2,3"
            : undefined;

    return (
      <svg
        width={svgW}
        height={svgH}
        viewBox={`0 0 ${svgW} ${svgH}`}
        style={{
          position: "absolute",
          left: el.x - pad,
          top: el.y - pad,
          transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
          overflow: "visible",
          pointerEvents: "none",
        }}
      >
        <defs>
          {(el.stroke?.headEnd || el.stroke?.tailEnd) && (
            <marker
              id={`arr-${uid}`}
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L0,6 L7,3 z" fill={strokeCol} />
            </marker>
          )}
        </defs>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={strokeCol}
          strokeWidth={strokeW}
          strokeDasharray={dashArray}
          markerStart={el.stroke?.headEnd ? `url(#arr-${uid})` : undefined}
          markerEnd={el.stroke?.tailEnd ? `url(#arr-${uid})` : undefined}
        />
      </svg>
    );
  }

  const justifyContent =
    el.verticalAlign === "middle"
      ? "center"
      : el.verticalAlign === "bottom"
        ? "flex-end"
        : "flex-start";

  const transforms: string[] = [];
  if (el.rotation) transforms.push(`rotate(${el.rotation}deg)`);
  if (el.flipH) transforms.push("scaleX(-1)");
  if (el.flipV) transforms.push("scaleY(-1)");

  const customOrPresetPath = el.customPath
    ? el.customPath.pathData
    : getPresetSvgPath(el.prst, el.width, el.height, el.adj);

  const isSvgShape = Boolean(customOrPresetPath);

  if (isSvgShape && customOrPresetPath) {
    const viewW = el.customPath ? el.customPath.viewW : el.width;
    const viewH = el.customPath ? el.customPath.viewH : el.height;
    const gradDef = el.fill ? parseCssGradientForSvg(el.fill) : null;
    const svgFill = el.imageFill
      ? `url(#pat-${uid})`
      : gradDef
        ? `url(#grad-${uid})`
        : el.fill ?? "none";

    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          transform: transforms.length > 0 ? transforms.join(" ") : undefined,
          filter: el.shadow ? `drop-shadow(${el.shadow})` : undefined,
        }}
      >
        <svg
          width={el.width}
          height={el.height}
          viewBox={`0 0 ${viewW} ${viewH}`}
          preserveAspectRatio="none"
          style={{ position: "absolute", inset: 0 }}
        >
          <defs>
            {gradDef && (
              <linearGradient
                id={`grad-${uid}`}
                gradientTransform={`rotate(${gradDef.angleDeg - 90} 0.5 0.5)`}
              >
                {gradDef.stops.map((st, idx) => (
                  <stop key={idx} offset={st.offset} stopColor={st.color} />
                ))}
              </linearGradient>
            )}
            {el.imageFill && (
              <pattern
                id={`pat-${uid}`}
                patternUnits="objectBoundingBox"
                width="1"
                height="1"
              >
                <image
                  href={el.imageFill}
                  width={viewW}
                  height={viewH}
                  preserveAspectRatio="xMidYMid slice"
                />
              </pattern>
            )}
          </defs>
          <path
            d={customOrPresetPath}
            fill={svgFill}
            stroke={el.stroke?.color ?? "none"}
            strokeWidth={el.stroke?.width ?? 0}
          />
        </svg>
        {el.paragraphs.length > 0 && (
          <div
            style={{
              position: "relative",
              zIndex: 1,
              width: "100%",
              height: "100%",
              paddingTop: el.padding.top,
              paddingRight: el.padding.right,
              paddingBottom: el.padding.bottom,
              paddingLeft: el.padding.left,
              display: "flex",
              flexDirection: "column",
              justifyContent,
              overflow: "hidden",
              boxSizing: "border-box",
            }}
          >
            <ParagraphsView paragraphs={el.paragraphs} />
          </div>
        )}
      </div>
    );
  }

  const borderRadius =
    el.prst === "ellipse"
      ? "9999px"
      : el.prst === "roundRect"
        ? `${Math.round(Math.min(el.width, el.height) * (el.adj ?? 0.1667))}px`
        : undefined;

  const borderStyle =
    el.stroke?.dash === "dot"
      ? "dotted"
      : el.stroke?.dash === "dash" || el.stroke?.dash === "dashDot"
        ? "dashed"
        : "solid";

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        transform: transforms.length > 0 ? transforms.join(" ") : undefined,
        background: el.fill,
        backgroundImage: el.imageFill ? `url(${el.imageFill})` : undefined,
        backgroundSize: el.imageFill ? "cover" : undefined,
        backgroundPosition: el.imageFill ? "center" : undefined,
        border: el.stroke
          ? `${el.stroke.width}px ${borderStyle} ${el.stroke.color}`
          : undefined,
        borderRadius,
        boxShadow: el.shadow,
        paddingTop: el.padding.top,
        paddingRight: el.padding.right,
        paddingBottom: el.padding.bottom,
        paddingLeft: el.padding.left,
        display: "flex",
        flexDirection: "column",
        justifyContent,
        overflow: "hidden",
        boxSizing: "border-box",
      }}
    >
      <ParagraphsView paragraphs={el.paragraphs} />
    </div>
  );
}

function SlideCanvas({
  slide,
  width,
  height,
  scale,
}: {
  slide: PptxSlide;
  width: number;
  height: number;
  scale: number;
}) {
  return (
    <div
      style={{
        width,
        height,
        transform: `scale(${scale})`,
        transformOrigin: "top left",
        background: slide.background,
        backgroundImage: slide.backgroundImage
          ? `url(${slide.backgroundImage})`
          : undefined,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }}
      className="relative overflow-hidden"
    >
      {slide.elements.map((el, idx) => (
        <SlideElementView key={idx} el={el} />
      ))}
    </div>
  );
}

export function PresentationViewer({
  data,
  fileName,
  onContentReady,
}: PresentationViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [presentation, setPresentation] = useState<PptxPresentation | null>(
    null
  );
  const [currentIdx, setCurrentIdx] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const [showSidebar, setShowSidebar] = useState(true);
  const [scale, setScale] = useState(0.65);

  useEffect(() => {
    let cancelled = false;

    Promise.resolve()
      .then(() => {
        if (cancelled) return;
        setLoading(true);
        setError(null);
        return parsePptxPresentation(data);
      })
      .then((parsed) => {
        if (cancelled || !parsed) return;
        setPresentation(parsed);
        setCurrentIdx(0);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : `No se pudo abrir la presentación ${fileName}.`
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data, fileName]);

  useEffect(() => {
    if (!presentation || !onContentReady) return;
    const summaryHtml = presentation.slides
      .map((s) => {
        const textBlocks = s.elements
          .filter((e): e is PptxShapeElement => e.type === "shape")
          .flatMap((e) =>
            e.paragraphs.map((p) => p.runs.map((r) => r.text).join(""))
          )
          .filter(Boolean)
          .map((t) => `<p>${escapeHtml(t)}</p>`)
          .join("");
        return `<section style="border:1px solid #cbd5e1;padding:18px 22px;margin-bottom:18px;border-radius:8px;page-break-inside:avoid;">
          <h3 style="margin:0 0 8px;color:#ea580c;font-size:13px;">Diapositiva ${s.number}</h3>
          ${textBlocks || "<p style='color:#64748b'>(Sin texto)</p>"}
          ${s.notes ? `<p style="margin-top:10px;font-size:11px;color:#475569;border-top:1px solid #e2e8f0;padding-top:6px;"><strong>Notas:</strong> ${escapeHtml(s.notes)}</p>` : ""}
        </section>`;
      })
      .join("\n");
    onContentReady({ html: summaryHtml });
  }, [presentation, onContentReady]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !presentation) return;

    const updateScale = () => {
      const availW = Math.max(240, el.clientWidth - 40);
      const availH = Math.max(180, el.clientHeight - 40);
      const next = Math.min(
        availW / presentation.width,
        availH / presentation.height,
        1.15
      );
      setScale(Math.max(0.2, next));
    };

    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, [presentation, showSidebar, showNotes]);

  useEffect(() => {
    if (!presentation) return;
    const total = presentation.slides.length;
    function onKeyDown(e: KeyboardEvent) {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowDown" || e.key === "PageDown") {
        e.preventDefault();
        setCurrentIdx((i) => Math.min(total - 1, i + 1));
      } else if (e.key === "ArrowUp" || e.key === "PageUp") {
        e.preventDefault();
        setCurrentIdx((i) => Math.max(0, i - 1));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [presentation]);

  if (loading) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col items-center gap-3 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <div className="w-7 h-7 rounded-full border-2 border-orange-500 border-t-transparent animate-spin" />
        <p className="text-sm text-[#CBD5E1]">Renderizando diapositivas...</p>
      </div>
    );
  }

  if (error || !presentation || presentation.slides.length === 0) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md text-center space-y-2 rounded-2xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-7 py-6 shadow-2xl"
      >
        <FileWarning className="w-8 h-8 text-amber-400 mx-auto" />
        <p className="text-sm font-medium text-[#F1F5F9]">
          No se pudo leer la presentación
        </p>
        <p className="text-xs text-[#94A3B8]">
          {error ?? "No se encontraron diapositivas."}
        </p>
      </div>
    );
  }

  const slides = presentation.slides;
  const slide = slides[currentIdx] ?? slides[0];
  const scaledW = Math.round(presentation.width * scale);
  const scaledH = Math.round(presentation.height * scale);

  const thumbScale = 148 / presentation.width;
  const thumbH = Math.round(presentation.height * thumbScale);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-6xl h-full py-3 sm:py-5 px-4 sm:px-14 flex flex-col gap-2 min-h-0"
    >
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
          {slides.length > 1 && (
            <button
              type="button"
              onClick={() => setShowSidebar((s) => !s)}
              title="Mostrar/ocultar miniaturas"
              className={`cf-press cf-btn rounded-lg p-1.5 cursor-pointer ${
                showSidebar
                  ? "bg-orange-500/20 text-orange-300 border border-orange-500/30"
                  : "border border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
              }`}
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          )}
          <Presentation className="w-4 h-4 text-orange-400 shrink-0" />
          <span className="font-mono text-[#F1F5F9]">
            Diapositiva {currentIdx + 1} / {slides.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {slide.notes && (
            <button
              type="button"
              onClick={() => setShowNotes((s) => !s)}
              className={`cf-press cf-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                showNotes
                  ? "bg-orange-500/20 text-orange-300 border border-orange-500/30"
                  : "border border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:bg-[#1C2233]"
              }`}
            >
              <StickyNote className="w-3.5 h-3.5" />
              <span>Notas</span>
            </button>
          )}
          <button
            type="button"
            disabled={currentIdx === 0}
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            aria-label="Diapositiva anterior"
            className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] disabled:opacity-40 p-1.5 text-[#CBD5E1] cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={currentIdx === slides.length - 1}
            onClick={() =>
              setCurrentIdx((i) => Math.min(slides.length - 1, i + 1))
            }
            aria-label="Diapositiva siguiente"
            className="cf-press cf-btn rounded-lg border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] disabled:opacity-40 p-1.5 text-[#CBD5E1] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main PowerPoint Stage (Normal View: Left Thumbnails + Center Slide) */}
      <div className="flex-1 min-h-0 flex rounded-2xl border border-slate-300/40 bg-[#E8EAED] overflow-hidden shadow-2xl">
        {slides.length > 1 && showSidebar && (
          <aside className="hidden md:flex w-48 shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-slate-300/80 bg-[#F3F4F6] p-3 cf-paper-stage">
            {slides.map((s, idx) => {
              const active = idx === currentIdx;
              return (
                <button
                  key={s.number}
                  type="button"
                  onClick={() => setCurrentIdx(idx)}
                  className={`group flex items-start gap-2 rounded-lg p-1.5 text-left transition-all cursor-pointer ${
                    active
                      ? "bg-orange-50 ring-2 ring-[#D24726]"
                      : "hover:bg-slate-200/70"
                  }`}
                >
                  <span
                    className={`w-4 text-right font-mono text-[10px] pt-0.5 shrink-0 ${
                      active ? "text-[#D24726] font-bold" : "text-slate-500"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div
                    style={{ width: 148, height: thumbH }}
                    className="relative rounded overflow-hidden shadow-sm ring-1 ring-slate-900/15 bg-white shrink-0 pointer-events-none"
                  >
                    <SlideCanvas
                      slide={s}
                      width={presentation.width}
                      height={presentation.height}
                      scale={thumbScale}
                    />
                  </div>
                </button>
              );
            })}
          </aside>
        )}

        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div
            ref={stageRef}
            className="cf-paper-stage flex-1 min-h-0 overflow-auto p-4 sm:p-6 flex items-center justify-center"
          >
            <div
              style={{ width: scaledW, height: scaledH }}
              className="relative rounded-md overflow-hidden shadow-[0_4px_20px_rgba(15,23,42,0.18),0_1px_3px_rgba(15,23,42,0.12)] ring-1 ring-slate-900/10 shrink-0 bg-white"
            >
              <SlideCanvas
                slide={slide}
                width={presentation.width}
                height={presentation.height}
                scale={scale}
              />
            </div>
          </div>

          {showNotes && slide.notes && (
            <div className="border-t border-slate-300 bg-[#F8FAFC] px-5 py-3 text-xs text-slate-700 whitespace-pre-wrap max-h-36 overflow-y-auto shrink-0">
              <p className="font-semibold text-[#D24726] mb-1">
                Notas del orador
              </p>
              {slide.notes}
            </div>
          )}
        </div>
      </div>

      {/* Mobile Slide Strip */}
      {slides.length > 1 && (
        <div className="flex md:hidden items-center gap-1.5 overflow-x-auto px-1 py-0.5 shrink-0">
          {slides.map((s, idx) => (
            <button
              key={s.number}
              type="button"
              onClick={() => setCurrentIdx(idx)}
              className={`cf-press rounded-lg px-2.5 py-1 text-xs font-mono whitespace-nowrap cursor-pointer transition-colors ${
                idx === currentIdx
                  ? "bg-orange-600 text-white"
                  : "border border-[#23293B] bg-[#10131C] text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233]"
              }`}
            >
              #{s.number}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
