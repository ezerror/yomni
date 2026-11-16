import manifest from "../yomni-manifest.json";
import pkg from "../package.json";
import { expect, it } from "vitest";
import { reviewTranslator, dictionaries } from "../src/i18n";
import { en } from "../src/i18n/en";
import { zhCN } from "../src/i18n/zh-CN";
import { reviewError } from "../src/i18n/errors";
it("keeps the supported dictionaries complete with stable keys", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zhCN).sort());
  expect(reviewTranslator("zh_cn")("review.scope.lastTurn")).toBe("最近一轮");
  expect(reviewTranslator("en-AU")("review.options.copy")).toBe(
    "Copy git apply command",
  );
  expect(reviewTranslator("fr-CA")("review.state.empty")).toBe("No changes");
  expect(reviewTranslator("invalid_@")("review.state.empty")).toBe(
    "No changes",
  );
});
it("uses exact then base then English, including missing entries in a partial new language", () => {
  dictionaries.fr = { "review.title": "Aperçu" };
  dictionaries["fr-CA"] = { "review.title": "Aperçu CA" };
  try {
    expect(reviewTranslator("fr-CA")("review.title")).toBe("Aperçu CA");
    expect(reviewTranslator("fr-FR")("review.title")).toBe("Aperçu");
    expect(reviewTranslator("fr-CA")("review.state.empty")).toBe("No changes");
  } finally {
    delete dictionaries.fr;
    delete dictionaries["fr-CA"];
  }
});
it("keeps IPC details separate from the short localized error", () => {
  const cause = new Error(
    "Error invoking remote method 'plugins:host-panel-call': internal detail",
  );
  const result = reviewError(
    cause,
    "review.error.copy",
    reviewTranslator("zh-CN"),
  );
  expect(result.message).toBe("无法复制命令");
  expect(result.details).toBe(String(cause));
  expect(
    reviewError(
      new Error("Patch is too large to copy"),
      "review.error.copy",
      reviewTranslator("en"),
    ).message,
  ).toBe("Patch too large to copy");
});

it("keeps the installation description aligned with the dictionaries", () => {
  expect(pkg.description).toBe(en["review.description"]);
  expect(manifest.locales["zh-CN"].description).toBe(
    zhCN["review.description"],
  );
});
