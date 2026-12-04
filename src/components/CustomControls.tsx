"use client";

import React, { useRef, useState } from "react";
import { RotateCcw, RotateCw } from "lucide-react";

interface CustomSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  accent?: "blue" | "emerald" | "amber" | "red";
  ariaLabel?: string;
  disabled?: boolean;
}

const SWITCH_ACCENTS: Record<
  NonNullable<CustomSwitchProps["accent"]>,
  { activeTrack: string; activeBorder: string }
> = {
  blue: {
    activeTrack: "bg-blue-600",
    activeBorder: "border-blue-500/80",
  },
  emerald: {
    activeTrack: "bg-emerald-600",
    activeBorder: "border-emerald-500/80",
  },
  amber: {
    activeTrack: "bg-amber-500",
    activeBorder: "border-amber-400/80",
  },
  red: {
    activeTrack: "bg-red-600",
    activeBorder: "border-red-500/80",
  },
};

export function CustomSwitch({
  id,
  checked,
  onChange,
  accent = "blue",
  ariaLabel,
  disabled = false,
}: CustomSwitchProps) {
  const palette = SWITCH_ACCENTS[accent];

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`cf-press relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-[background-color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
        checked
          ? `${palette.activeTrack} ${palette.activeBorder}`
          : "bg-[#090B10] border-[#334155] hover:border-[#475569]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-[#F1F5F9] shadow-sm transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

interface CustomSliderProps {
  id?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  accent?: "blue" | "amber";
  ariaLabel?: string;
  className?: string;
}

const SLIDER_ACCENTS: Record<
  NonNullable<CustomSliderProps["accent"]>,
  { fill: string; thumbBorder: string; glow: string }
> = {
  blue: {
    fill: "bg-blue-500",
    thumbBorder: "border-blue-400",
    glow: "shadow-[0_0_0_3px_rgba(59,130,246,0.22)]",
  },
  amber: {
    fill: "bg-amber-400",
    thumbBorder: "border-amber-300",
    glow: "shadow-[0_0_0_3px_rgba(245,158,11,0.22)]",
  },
};

function clampAndStep(
  raw: number,
  min: number,
  max: number,
  step: number
): number {
  const clamped = Math.min(max, Math.max(min, raw));
  const stepped = Math.round((clamped - min) / step) * step + min;
  const decimals = step.toString().includes(".")
    ? step.toString().split(".")[1].length
    : 0;
  return Number(Math.min(max, Math.max(min, stepped)).toFixed(decimals));
}

export function CustomSlider({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  accent = "blue",
  ariaLabel,
  className = "w-full",
}: CustomSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const palette = SLIDER_ACCENTS[accent];

  const span = max - min;
  const percent =
    span > 0
      ? Math.min(100, Math.max(0, ((value - min) / span) * 100))
      : 0;

  function updateFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el || span <= 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = clampAndStep(min + ratio * span, min, max, step);
    if (next !== value) {
      onChange(next);
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateFromClientX(e.clientX);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    updateFromClientX(e.clientX);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const bigStep = Math.max(step, span / 10);
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      next = clampAndStep(value + step, min, max, step);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      next = clampAndStep(value - step, min, max, step);
    } else if (e.key === "PageUp") {
      next = clampAndStep(value + bigStep, min, max, step);
    } else if (e.key === "PageDown") {
      next = clampAndStep(value - bigStep, min, max, step);
    } else if (e.key === "Home") {
      next = min;
    } else if (e.key === "End") {
      next = max;
    }
    if (next !== null) {
      e.preventDefault();
      if (next !== value) onChange(next);
    }
  }

  return (
    <div
      id={id}
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={`group relative flex h-5 items-center touch-none select-none cursor-pointer ${className}`}
    >
      {/* Track */}
      <div className="relative h-1.5 w-full rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
        <div
          className={`h-full rounded-full ${palette.fill}`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* Thumb */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full bg-[#F1F5F9] border-2 ${palette.thumbBorder} shadow-md transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
          dragging ? `scale-115 ${palette.glow}` : "group-hover:scale-110"
        }`}
        style={{ left: `${percent}%` }}
      />
    </div>
  );
}

interface SkipSecondsIconProps {
  direction: "backward" | "forward";
  seconds?: number;
  className?: string;
}

export function SkipSecondsIcon({
  direction,
  seconds = 10,
  className = "w-5 h-5",
}: SkipSecondsIconProps) {
  const Icon = direction === "backward" ? RotateCcw : RotateCw;
  return (
    <span className={`relative inline-flex items-center justify-center ${className}`}>
      <Icon className="w-full h-full" strokeWidth={1.75} />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-center text-[7.5px] font-bold leading-none tabular-nums tracking-tighter translate-y-[0.5px]"
      >
        {seconds}
      </span>
    </span>
  );
}
