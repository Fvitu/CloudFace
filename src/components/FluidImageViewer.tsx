"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  motion,
  useMotionTemplate,
  useMotionValue,
  useSpring,
} from "motion/react";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { CustomSlider } from "./CustomControls";
import { useI18n } from "./SettingsContext";

interface FluidImageViewerProps {
  src: string;
  alt: string;
  onBackdropClick?: () => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function FluidImageViewer({
  src,
  alt,
  onBackdropClick,
}: FluidImageViewerProps) {
  const { m } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const targetZoomRef = useRef(1);
  const targetPanRef = useRef({ x: 0, y: 0 });
  const didDragRef = useRef(false);
  const pointerDownOnBackdropRef = useRef(false);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
  }>({ active: false, startX: 0, startY: 0, originPanX: 0, originPanY: 0 });

  const [zoomPercent, setZoomPercent] = useState(100);
  const [sliderValue, setSliderValue] = useState(1);
  const [isPanning, setIsPanning] = useState(false);

  const zoomMV = useMotionValue(1);
  const panXMV = useMotionValue(0);
  const panYMV = useMotionValue(0);

  const smoothZoom = useSpring(zoomMV, {
    stiffness: 320,
    damping: 32,
    mass: 0.45,
  });
  const smoothPanX = useSpring(panXMV, {
    stiffness: 380,
    damping: 36,
    mass: 0.4,
  });
  const smoothPanY = useSpring(panYMV, {
    stiffness: 380,
    damping: 36,
    mass: 0.4,
  });

  const transform = useMotionTemplate`translate3d(${smoothPanX}px, ${smoothPanY}px, 0px) scale(${smoothZoom})`;

  const applyTransform = useCallback(
    (nextZoom: number, nextX: number, nextY: number, instant = false) => {
      const clampedZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
      targetZoomRef.current = clampedZoom;
      targetPanRef.current = { x: nextX, y: nextY };

      if (instant) {
        zoomMV.jump(clampedZoom);
        panXMV.jump(nextX);
        panYMV.jump(nextY);
      } else {
        zoomMV.set(clampedZoom);
        panXMV.set(nextX);
        panYMV.set(nextY);
      }
      setZoomPercent(Math.round(clampedZoom * 100));
      setSliderValue(clamp(clampedZoom, 0.5, 6));
    },
    [panXMV, panYMV, zoomMV]
  );

  const resetZoom = useCallback(() => {
    applyTransform(1, 0, 0);
  }, [applyTransform]);

  // Continuous wheel & trackpad-pinch zoom centered on cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function handleWheel(e: WheelEvent) {
      e.preventDefault();
      const rect = el!.getBoundingClientRect();
      const pointerX = e.clientX - (rect.left + rect.width / 2);
      const pointerY = e.clientY - (rect.top + rect.height / 2);

      const prevZoom = targetZoomRef.current;
      // Exponential scaling gives smooth, continuous zoom on both mouse wheels and trackpad pinches
      const sensitivity = e.ctrlKey ? 0.008 : 0.0024;
      const nextZoom = clamp(
        prevZoom * Math.exp(-e.deltaY * sensitivity),
        MIN_ZOOM,
        MAX_ZOOM
      );

      if (Math.abs(nextZoom - prevZoom) < 0.0005) return;

      if (nextZoom <= 1.01 && prevZoom > 1.01 && nextZoom < prevZoom) {
        // Gently recenter as user zooms back to 100% or below
        const ratio = nextZoom / prevZoom;
        applyTransform(
          nextZoom,
          targetPanRef.current.x * ratio * 0.7,
          targetPanRef.current.y * ratio * 0.7
        );
        return;
      }

      const scaleFactor = nextZoom / prevZoom;
      const nextX =
        pointerX - (pointerX - targetPanRef.current.x) * scaleFactor;
      const nextY =
        pointerY - (pointerY - targetPanRef.current.y) * scaleFactor;

      applyTransform(nextZoom, nextX, nextY);
    }

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [applyTransform]);

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    didDragRef.current = false;
    pointerDownOnBackdropRef.current = e.target === e.currentTarget;
    if (targetZoomRef.current <= 1.01) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originPanX: targetPanRef.current.x,
      originPanY: targetPanRef.current.y,
    };
    setIsPanning(true);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.active) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    if (dx * dx + dy * dy > 9) {
      didDragRef.current = true;
    }
    const nextX = dragStateRef.current.originPanX + dx;
    const nextY = dragStateRef.current.originPanY + dy;
    targetPanRef.current = { x: nextX, y: nextY };
    panXMV.set(nextX);
    panYMV.set(nextY);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleContainerClick(e: React.MouseEvent<HTMLDivElement>) {
    e.stopPropagation();
    const wasDrag = didDragRef.current;
    const startedOnBackdrop = pointerDownOnBackdropRef.current;
    didDragRef.current = false;
    pointerDownOnBackdropRef.current = false;

    if (wasDrag) return;
    if (startedOnBackdrop && e.target === e.currentTarget) {
      onBackdropClick?.();
    }
  }

  function handleImageDoubleClick(e: React.MouseEvent<HTMLImageElement>) {
    e.stopPropagation();
    if (targetZoomRef.current > 1.05) {
      resetZoom();
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pointerX = e.clientX - (rect.left + rect.width / 2);
    const pointerY = e.clientY - (rect.top + rect.height / 2);
    const nextZoom = 2.4;
    const nextX = pointerX - pointerX * nextZoom;
    const nextY = pointerY - pointerY * nextZoom;
    applyTransform(nextZoom, nextX, nextY);
  }

  function stepZoom(multiplier: number) {
    const nextZoom = clamp(
      targetZoomRef.current * multiplier,
      MIN_ZOOM,
      MAX_ZOOM
    );
    if (nextZoom <= 1.02) {
      applyTransform(nextZoom, 0, 0);
    } else {
      const ratio = nextZoom / targetZoomRef.current;
      applyTransform(
        nextZoom,
        targetPanRef.current.x * ratio,
        targetPanRef.current.y * ratio
      );
    }
  }

  return (
    <div className="relative w-full h-full min-h-[360px] flex items-center justify-center overflow-hidden select-none">
      <div
        ref={containerRef}
        onClick={handleContainerClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`w-full h-full flex items-center justify-center touch-none ${
          zoomPercent > 102
            ? isPanning
              ? "cursor-grabbing"
              : "cursor-grab"
            : "cursor-default"
        }`}
      >
        <motion.img
          src={src}
          alt={alt}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={handleImageDoubleClick}
          style={{ transform }}
          className={`max-h-[calc(100vh-9.5rem)] max-w-[calc(100vw-6rem)] sm:max-w-[calc(100vw-9.5rem)] rounded-lg object-contain shadow-[0_24px_60px_-15px_rgba(0,0,0,0.85)] ring-1 ring-white/10 will-change-transform ${
            zoomPercent > 102
              ? isPanning
                ? "cursor-grabbing"
                : "cursor-grab"
              : "cursor-zoom-in"
          }`}
        />
      </div>

      {/* Floating Glass Zoom Toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full border border-[#23293B] bg-[#10131C]/90 backdrop-blur-xl px-3.5 py-1.5 shadow-2xl"
      >
        {zoomPercent !== 100 && (
          <button
            type="button"
            onClick={resetZoom}
            aria-label={m.preview.resetZoom}
            title={m.preview.fitToScreen}
            className="cf-press cf-btn mr-0.5 pr-2 border-r border-[#23293B] inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3 cf-icon-motion cf-icon-spin" />
            <span className="hidden sm:inline">Ajustar</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => stepZoom(0.8)}
          aria-label={m.preview.zoomOutImageAria}
          title={m.preview.zoomOut}
          className="cf-press cf-btn p-1 rounded-full text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5 cf-icon-motion cf-icon-pop" />
        </button>

        <CustomSlider
          min={0.5}
          max={6}
          step={0.01}
          value={sliderValue}
          onChange={(val) => {
            const ratio = val / targetZoomRef.current;
            applyTransform(
              val,
              val <= 1.01 ? 0 : targetPanRef.current.x * ratio,
              val <= 1.01 ? 0 : targetPanRef.current.y * ratio
            );
          }}
          ariaLabel="Nivel de zoom"
          className="w-24 sm:w-32"
        />

        <span className="w-11 text-center font-mono text-[11px] text-[#CBD5E1] tabular-nums">
          {zoomPercent}%
        </span>

        <button
          type="button"
          onClick={() => stepZoom(1.25)}
          aria-label={m.preview.zoomInImageAria}
          title={m.preview.zoomIn}
          className="cf-press cf-btn p-1 rounded-full text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1C2233] cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5 cf-icon-motion cf-icon-pop" />
        </button>
      </div>
    </div>
  );
}
