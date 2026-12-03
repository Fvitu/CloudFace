"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { Toaster } from "sonner";
import { useOptionalSettings } from "./SettingsContext";
import { setToastFilterMode } from "@/lib/toast";

const toasterThemeVars = {
  "--normal-bg": "#151926",
  "--normal-bg-hover": "#1C2233",
  "--normal-border": "#2A324B",
  "--normal-border-hover": "#3B4769",
  "--normal-text": "#F1F5F9",
  "--border-radius": "12px",
} as CSSProperties;

export function SonnerToaster() {
  const settingsCtx = useOptionalSettings();
  const toastMode = settingsCtx?.settings.notifications.toastMode ?? "all";
  const toastDurationMs =
    settingsCtx?.settings.notifications.toastDurationMs ?? 4200;
  const [isCompactViewport, setIsCompactViewport] = useState(false);

  useEffect(() => {
    setToastFilterMode(toastMode);
  }, [toastMode]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 1023px)");
    const updateViewport = () => setIsCompactViewport(mediaQuery.matches);
    updateViewport();
    mediaQuery.addEventListener("change", updateViewport);
    return () => mediaQuery.removeEventListener("change", updateViewport);
  }, []);

  return (
    <Toaster
      theme="dark"
      position={isCompactViewport ? "top-right" : "bottom-right"}
      swipeDirections={
        isCompactViewport ? ["right", "top"] : ["right", "bottom"]
      }
      closeButton
      duration={toastDurationMs}
      visibleToasts={4}
      gap={10}
      style={toasterThemeVars}
      toastOptions={{
        style: {
          background: "rgba(21, 25, 38, 0.96)",
          border: "1px solid #2A324B",
          color: "#F1F5F9",
          borderRadius: "12px",
          backdropFilter: "blur(12px)",
          boxShadow:
            "0 18px 40px -12px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(59, 130, 246, 0.08)",
        },
        classNames: {
          toast: "cf-sonner-toast",
          title: "cf-sonner-title",
          description: "cf-sonner-description",
          closeButton: "cf-sonner-close",
          icon: "cf-sonner-icon",
        },
      }}
    />
  );
}
