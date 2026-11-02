import { expect, it } from "vitest";
import {
  isLoadedExtensionUrl,
  extensionPage,
} from "../src/main/web-preview/browser-extensions";
it("exposes only extension-owned popup pages and loaded origins", () => {
  const session = {
    extensions: {
      getExtension: (id: string) =>
        id === "loaded"
          ? { manifest: { action: { default_popup: "popup.html" } } }
          : null,
    },
  } as unknown as Electron.Session;
  expect(
    isLoadedExtensionUrl(session, "chrome-extension://loaded/content.js"),
  ).toBe(true);
  expect(
    isLoadedExtensionUrl(session, "chrome-extension://unknown/content.js"),
  ).toBe(false);
  expect(extensionPage(session, "loaded")).toBe(
    "chrome-extension://loaded/popup.html",
  );
});
