import { localeFallbacks, normalizeLocale } from "@anypal/contracts";
import { en } from "./en";
import { zhCN } from "./zh-CN";
export type ReviewKey = keyof typeof en;
export type ReviewMessages = Record<ReviewKey, string>;
export type Translate = (key: ReviewKey) => string;
export const dictionaries: Record<string, Partial<ReviewMessages>> = {
  en,
  "zh-CN": zhCN,
  zh: zhCN,
};
export function reviewTranslator(locale?: string): Translate {
  const chain = localeFallbacks(locale);
  return (key) => {
    for (const language of chain) {
      const value = dictionaries[language]?.[key];
      if (value !== undefined) return value;
    }
    return en[key];
  };
}
export function reviewLocale(locale?: string): string {
  return normalizeLocale(locale) ?? "en";
}
