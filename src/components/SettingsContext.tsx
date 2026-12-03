"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { setUiSoundEnabled } from "@/lib/audio/ui-sounds";
import {
  AppSettings,
  AppSettingsSchema,
  DEFAULT_APP_SETTINGS,
  loadAppSettings,
  saveAppSettings,
  SETTINGS_STORAGE_KEY,
} from "@/lib/vault/settings";

interface SettingsContextValue {
  settings: AppSettings;
  updateSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  resetSettings: () => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

const listeners = new Set<() => void>();
let cachedSnapshot: AppSettings | null = null;

function getClientSnapshot(): AppSettings {
  if (!cachedSnapshot) {
    cachedSnapshot = loadAppSettings();
  }
  return cachedSnapshot;
}

function getServerSnapshot(): AppSettings {
  return DEFAULT_APP_SETTINGS;
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === SETTINGS_STORAGE_KEY) {
      cachedSnapshot = loadAppSettings();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettings debe usarse dentro de SettingsProvider");
  }
  return ctx;
}

export function useOptionalSettings(): SettingsContextValue | null {
  return useContext(SettingsContext);
}

export function SettingsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const settings = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  useEffect(() => {
    setUiSoundEnabled(settings.notifications.soundEnabled);
  }, [settings.notifications.soundEnabled]);

  const updateSettings = useCallback(
    (updater: (prev: AppSettings) => AppSettings) => {
      const current = getClientSnapshot();
      const nextRaw = updater(current);
      const parsed = AppSettingsSchema.safeParse(nextRaw);
      if (!parsed.success) return;
      cachedSnapshot = parsed.data;
      saveAppSettings(parsed.data);
      setUiSoundEnabled(parsed.data.notifications.soundEnabled);
      emitChange();
    },
    []
  );

  const resetSettings = useCallback(() => {
    cachedSnapshot = DEFAULT_APP_SETTINGS;
    saveAppSettings(DEFAULT_APP_SETTINGS);
    setUiSoundEnabled(DEFAULT_APP_SETTINGS.notifications.soundEnabled);
    emitChange();
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, updateSettings, resetSettings }),
    [settings, updateSettings, resetSettings]
  );

  return (
    <SettingsContext.Provider value={value}>
      {children}
    </SettingsContext.Provider>
  );
}
