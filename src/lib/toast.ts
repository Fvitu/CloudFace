"use client";

import { toast as sonnerToast, type ExternalToast } from "sonner";
import { getFriendlyErrorMessage } from "./errors";
import { getMessages } from "./i18n";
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
    const sanitizedData =
      data && typeof data.description === "string"
        ? {
            ...data,
            description: getFriendlyErrorMessage(
              data.description,
              getMessages().errors.defaultFallback
            ),
          }
        : data;
    return sonnerToast.error(message, sanitizedData);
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
