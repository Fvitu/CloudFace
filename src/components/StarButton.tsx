"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Star } from "lucide-react";

interface StarButtonProps {
  starred: boolean;
  onToggle: () => void;
  ariaLabel?: string;
  iconClassName?: string;
  className?: string;
}

const SPARKLE_ANGLES = [0, 72, 144, 216, 288];

/**
 * Animated favorite star button with a spring pop and sparkle burst on activation.
 */
export function StarButton({
  starred,
  onToggle,
  ariaLabel = "Favorito",
  iconClassName = "w-3.5 h-3.5",
  className = "",
}: StarButtonProps) {
  const prevStarredRef = useRef(starred);
  const [burstKey, setBurstKey] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (starred && !prevStarredRef.current) {
      Promise.resolve().then(() => {
        setBurstKey((k) => k + 1);
      });
      timer = setTimeout(() => setBurstKey(0), 380);
    }
    prevStarredRef.current = starred;
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [starred]);

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={ariaLabel}
      aria-pressed={starred}
      className={`cf-press cf-btn relative inline-flex items-center justify-center cursor-pointer ${className}`}
    >
      <AnimatePresence>
        {burstKey > 0 && (
          <motion.span
            key={burstKey}
            aria-hidden="true"
            initial={{ opacity: 0.9, transform: "scale(0.4)" }}
            animate={{ opacity: 0, transform: "scale(1.9)" }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.34, ease: [0.23, 1, 0.32, 1] }}
            className="pointer-events-none absolute inset-0 rounded-full border border-amber-400/80"
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {burstKey > 0 &&
          SPARKLE_ANGLES.map((deg) => {
            const rad = (deg * Math.PI) / 180;
            const tx = Math.cos(rad) * 12;
            const ty = Math.sin(rad) * 12;
            return (
              <motion.span
                key={`${burstKey}-${deg}`}
                aria-hidden="true"
                initial={{
                  opacity: 1,
                  transform: "translate(0px, 0px) scale(0.9)",
                }}
                animate={{
                  opacity: 0,
                  transform: `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(0.2)`,
                }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.34, ease: [0.23, 1, 0.32, 1] }}
                className="pointer-events-none absolute w-1 h-1 rounded-full bg-amber-300"
              />
            );
          })}
      </AnimatePresence>

      <motion.span
        animate={
          starred
            ? {
                scale: [1, 1.38, 0.92, 1],
                rotate: [0, -14, 10, 0],
              }
            : {
                scale: [1, 0.85, 1],
                rotate: 0,
              }
        }
        transition={{ duration: 0.32, ease: [0.23, 1, 0.32, 1] }}
        className="inline-flex items-center justify-center"
      >
        <Star
          className={iconClassName}
          fill={starred ? "currentColor" : "none"}
        />
      </motion.span>
    </button>
  );
}
