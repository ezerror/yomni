import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/frontend/app/preference-storage", () => ({
  readPreference: () => "zh-CN",
}));

afterEach(() => vi.unstubAllGlobals());

it("publishes the active application language to native host integrations", async () => {
  const document = { documentElement: { lang: "en" } };
  vi.stubGlobal("document", document);
  const { i18n } = await import("../src/frontend/i18n/index");
  expect(document.documentElement.lang).toBe("zh-CN");
  await i18n.changeLanguage("en");
  expect(document.documentElement.lang).toBe("en");
  await i18n.changeLanguage("zh-CN");
  expect(document.documentElement.lang).toBe("zh-CN");
});
