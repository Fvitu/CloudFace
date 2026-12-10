import { en, type TranslationMessages } from "./en";
import { es } from "./es";
import {
  detectDeviceLocale,
  formatTemplate,
  getActiveLocale,
  resolveLocale,
  setActiveLocale,
  type LanguagePreference,
  type SupportedLocale,
} from "./locale";

export {
  detectDeviceLocale,
  formatTemplate,
  getActiveLocale,
  resolveLocale,
  setActiveLocale,
  type LanguagePreference,
  type SupportedLocale,
};
export type { TranslationMessages };

const DICTIONARIES: Record<SupportedLocale, TranslationMessages> = {
  en,
  es,
};

export function getMessages(
  locale: SupportedLocale = getActiveLocale()
): TranslationMessages {
  return DICTIONARIES[locale] ?? en;
}

export function tFormat(
  template: string,
  vars?: Record<string, string | number>
): string {
  return formatTemplate(template, vars);
}
