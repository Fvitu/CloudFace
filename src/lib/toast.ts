"use client";

import { toast as sonnerToast, type ExternalToast } from "sonner";
import type { ToastFilterMode } from "./vault/settings";

let activeToastMode: ToastFilterMode = "all";

/**
 * Syncs the active notification filter mode from SettingsContext.
 */
export function setToastFilterMode(mode: ToastFilterMode): void {
  activeToastMode = mode;
}

/**
 * Thin wrapper around Sonner's `toast` that respects the user's
 * notification level preference (`all`, `important`, `errors`).
 */
export const toast = {
  success(message: string, data?: ExternalToast) {
    if (activeToastMode === "errors") return;
    return sonnerToast.success(message, data);
  },
  error(message: string, data?: ExternalToast) {
    return sonnerToast.error(message, data);
  },
  info(message: string, data?: ExternalToast) {
    if (activeToastMode !== "all") return;
    return sonnerToast.info(message, data);
  },
  warning(message: string, data?: ExternalToast) {
    if (activeToastMode === "errors") return;
    return sonnerToast.warning(message, data);
  },
  dismiss: sonnerToast.dismiss,
};
