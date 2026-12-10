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
  getMessages,
  resolveLocale,
  setActiveLocale,
  tFormat,
  type LanguagePreference,
  type SupportedLocale,
  type TranslationMessages,
} from "@/lib/i18n";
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

  const resolvedLocale = useMemo(
    () => resolveLocale(settings.language),
    [settings.language]
  );

  useEffect(() => {
    setActiveLocale(resolvedLocale);
    if (typeof document !== "undefined") {
      document.documentElement.lang = resolvedLocale;
      const m = getMessages(resolvedLocale);
      if (window.location.pathname === "/preview") {
        document.title = m.app.previewTitle;
      } else {
        document.title = m.app.title;
      }
    }
  }, [resolvedLocale]);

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

export function useI18n(): {
  locale: SupportedLocale;
  languagePreference: LanguagePreference;
  setLanguagePreference: (lang: LanguagePreference) => void;
  m: TranslationMessages;
  t: typeof tFormat;
} {
  const ctx = useOptionalSettings();
  const languagePreference: LanguagePreference = ctx?.settings.language ?? "auto";
  const locale = useSyncExternalStore(
    subscribe,
    () => resolveLocale(getClientSnapshot().language),
    (): SupportedLocale => "en"
  );

  const setLanguagePreference = useCallback(
    (lang: LanguagePreference) => {
      if (ctx) {
        ctx.updateSettings((prev) => ({ ...prev, language: lang }));
      } else {
        const current = getClientSnapshot();
        const parsed = AppSettingsSchema.safeParse({ ...current, language: lang });
        if (!parsed.success) return;
        cachedSnapshot = parsed.data;
        saveAppSettings(parsed.data);
        setActiveLocale(resolveLocale(parsed.data.language));
        emitChange();
      }
    },
    [ctx]
  );

  const m = useMemo(() => getMessages(locale), [locale]);

  return {
    locale,
    languagePreference,
    setLanguagePreference,
    m,
    t: tFormat,
  };
}
