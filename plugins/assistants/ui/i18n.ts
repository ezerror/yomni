import { createInstance } from "i18next";
import { initReactI18next } from "react-i18next";
export const i18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: {},
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});
