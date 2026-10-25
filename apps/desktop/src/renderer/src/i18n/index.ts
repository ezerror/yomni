import { normalizeLocale, localeFallbacks } from "@anypal/contracts";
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

void i18n.use(initReactI18next).init({
  lng: normalizeLocale(readPreference("locale") ?? undefined) ?? DEFAULT_LOCALE,
  load: "currentOnly",
  fallbackLng: (locale) =>
    localeFallbacks(locale).filter(
      (value) => value !== normalizeLocale(locale),
    ),
  defaultNS: "core",
  interpolation: { escapeValue: false },
  react: { bindI18nStore: "added removed" },
  resources: {
    "zh-CN": { core: zhCN },
    zh: { core: zhCN },
    en: { core: en },
  },
});

export { i18n };
