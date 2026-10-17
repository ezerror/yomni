import { it, expect, vi } from "vitest";
import {
  localeFallbacks,
  resolveLocale,
  localizeMetadata,
} from "../packages/contracts/src/localization";
vi.mock("../apps/desktop/src/renderer/src/app/preference-storage", () => ({
  readPreference: () => "en-AU",
}));
it("uses one exact/base/English fallback chain for metadata and dictionaries", () => {
  expect(localeFallbacks("fr_ca")).toEqual(["fr-CA", "fr", "en"]);
  expect(localeFallbacks("zh-Hant-TW")).toEqual(["zh-Hant-TW", "zh", "en"]);
  expect(localeFallbacks("bad_@tag")).toEqual(["en"]);
  expect(resolveLocale("en-AU", ["en", "zh-CN"])).toBe("en");
  const value = {
    id: "example.review",
    name: "Default",
    locales: {
      en: { name: "English", description: "English details" },
      fr: { name: "Français" },
      "fr-CA": { name: "Québec" },
    },
  };
  expect(localizeMetadata(value, "fr-CA")).toMatchObject({
    id: value.id,
    name: "Québec",
    description: "English details",
  });
  expect(localizeMetadata(value, "fr-FR").name).toBe("Français");
  expect(localizeMetadata(value, "de-DE").name).toBe("English");
});
it("host i18next uses the shared hierarchy and keeps an English region preference", async () => {
  const { i18n } = await import("../apps/desktop/src/renderer/src/i18n");
  await i18n.changeLanguage("en-AU");
  expect(i18n.language).toBe("en-AU");
  expect(i18n.t("review.summary.view")).toBe("View changes");
  expect(i18n.t("review.summary.edited", { count: 1 })).toBe("Edited 1 file");
  expect(i18n.t("review.summary.edited", { count: 2 })).toBe("Edited 2 files");
  await i18n.changeLanguage("zh-Hant-TW");
  expect(i18n.t("review.summary.view")).toBe("查看变更");
  await i18n.changeLanguage("fr-CA");
  expect(i18n.t("review.summary.view")).toBe("View changes");
});
