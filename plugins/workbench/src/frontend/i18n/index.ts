import { normalizeLocale, localeFallbacks } from "@yomni/contracts";
import { readPreference } from "../app/preference-storage";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export const DEFAULT_LOCALE = "zh-CN";
export const FALLBACK_LOCALE = "en";
export const LANGUAGE_OPTIONS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
];

const fallbacks = new Map<string | undefined, string[]>();
function fallbackLanguages(locale: string | undefined): string[] {
  const cached = fallbacks.get(locale);
  if (cached) return cached;
  const normalized = normalizeLocale(locale);
  const result = localeFallbacks(normalized).filter((value) => value !== normalized);
  if (fallbacks.size >= 16) fallbacks.delete(fallbacks.keys().next().value);
  fallbacks.set(locale, result);
  return result;
}

void i18n.use(initReactI18next).init({
  lng: normalizeLocale(readPreference("locale") ?? undefined) ?? DEFAULT_LOCALE,
  load: "currentOnly",
  fallbackLng: fallbackLanguages,
  defaultNS: "core",
  interpolation: { escapeValue: false },
  react: { bindI18nStore: "added removed" },
  resources: {
    "zh-CN": { core: zhCN },
    zh: { core: zhCN },
    en: { core: en },
  },
});

// Native host integrations read the document language as ordinary web content.
// Keep it aligned with the same locale that drives the application UI.
const syncDocumentLanguage = (locale: string) => {
  if (typeof document === "undefined") return;
  document.documentElement.lang = normalizeLocale(locale) ?? DEFAULT_LOCALE;
};
syncDocumentLanguage(i18n.resolvedLanguage ?? i18n.language);
i18n.on("languageChanged", syncDocumentLanguage);

export { i18n };
