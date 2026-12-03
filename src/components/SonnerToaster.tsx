"use client";

import { useEffect } from "react";
import { Toaster } from "sonner";
import { useOptionalSettings } from "./SettingsContext";
import { setToastFilterMode } from "@/lib/toast";

export function SonnerToaster() {
  const settingsCtx = useOptionalSettings();
  const toastMode = settingsCtx?.settings.notifications.toastMode ?? "all";
  const toastDurationMs =
    settingsCtx?.settings.notifications.toastDurationMs ?? 4200;

  useEffect(() => {
    setToastFilterMode(toastMode);
  }, [toastMode]);

  return (
    <Toaster
      theme="dark"
      position="bottom-right"
      closeButton
      duration={toastDurationMs}
      visibleToasts={4}
      gap={10}
      toastOptions={{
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
