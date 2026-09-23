import { readPreference } from "../app/preference-storage";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export const DEFAULT_LOCALE = "zh-CN";
export const FALLBACK_LOCALE = "en";

void i18n.use(initReactI18next).init({
  lng:
    readPreference("locale") === "en" ? "en" : DEFAULT_LOCALE,
  fallbackLng: FALLBACK_LOCALE,
  defaultNS: "core",
  interpolation: { escapeValue: false },
  react: { bindI18nStore: "added removed" },
  resources: {
    "zh-CN": { core: zhCN },
    en: { core: en },
  },
});

export { i18n };
