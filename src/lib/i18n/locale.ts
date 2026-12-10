export type SupportedLocale = "en" | "es";
export type LanguagePreference = "auto" | SupportedLocale;

export function detectDeviceLocale(): SupportedLocale {
  if (typeof navigator === "undefined") {
    return "en";
  }
  const primary =
    (Array.isArray(navigator.languages) && navigator.languages[0]) ||
    navigator.language ||
    "";
  return primary.trim().toLowerCase().startsWith("es") ? "es" : "en";
}

export function resolveLocale(pref?: LanguagePreference | null): SupportedLocale {
  if (pref === "en" || pref === "es") {
    return pref;
  }
  return detectDeviceLocale();
}

let activeLocaleOverride: SupportedLocale | null = null;

export function setActiveLocale(locale: SupportedLocale): void {
  activeLocaleOverride = locale;
}

export function getActiveLocale(): SupportedLocale {
  if (activeLocaleOverride) {
    return activeLocaleOverride;
  }
  if (typeof window === "undefined") {
    return detectDeviceLocale();
  }
  try {
    const raw = window.localStorage.getItem("cloudface_app_settings_v1");
    if (raw) {
      const parsed = JSON.parse(raw) as { language?: unknown };
      if (parsed?.language === "en" || parsed?.language === "es") {
        return parsed.language;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return detectDeviceLocale();
}

export function formatTemplate(
  template: string,
  vars?: Record<string, string | number>
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match
  );
}
