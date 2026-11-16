import { expect, it } from "vitest";
import {
  webUrl,
  contained,
  commandSchema,
  rectangleSchema,
} from "../src/main/web-preview/policy";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import type { PluginUiContribution } from "../../../packages/contracts/src/plugin-ui";
it("host-rendered web panels retain the native permission requirement", () => {
  const registry = new UiRegistry(() => true);
  const contribution: PluginUiContribution = {
    id: "example.browser.panel",
    slot: "yomni.ui.panel",
    hostRenderer: "browser",
    nativeCapabilities: ["web-preview"],
    requiredPermissions: ["yomni.network.fetch"],
    render: async () => ({ title: "Browser", children: [] }),
  };
  expect(() =>
    registry.register(
      "example.browser",
      { ...contribution, requiredPermissions: [] },
      new AbortController().signal,
    ),
  ).toThrow("Invalid native UI capability");
  registry.register(
    "example.browser",
    contribution,
    new AbortController().signal,
  );
  expect(registry.list("project")[0]?.hostRenderer).toBe("browser");
});
it("preview navigation only accepts credential-free HTTP(S), including explicit local previews", () => {
  expect(webUrl("https://example.com/a")).toBe("https://example.com/a");
  expect(webUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080/");
  for (const value of [
    "file:///C:/secret",
    "javascript:alert(1)",
    "yomni-plugin-ui://x",
    "data:text/html,hi",
    "https://user:password@example.com",
    "not a url",
  ])
    expect(() => webUrl(value)).toThrow();
  expect(
    commandSchema.safeParse({
      type: "navigate",
      url: "https://example.com",
      sessionId: "other",
    }).success,
  ).toBe(false);
});
it("remote geometry cannot extend beyond its owning plugin frontend", () => {
  const parent = { width: 400, height: 300 };
  expect(contained({ x: 0, y: 60, width: 400, height: 240 }, parent)).toBe(
    true,
  );
  for (const rect of [
    { x: -1, y: 0, width: 10, height: 10 },
    { x: 0, y: 60, width: 400, height: 241 },
    { x: 0, y: 0, width: 0, height: 10 },
  ])
    expect(contained(rect, parent)).toBe(false);
  expect(
    rectangleSchema.safeParse({
      x: 0,
      y: 0,
      width: Infinity,
      height: 20,
      visible: true,
    }).success,
  ).toBe(false);
});
it("native previews require a custom panel and declared network permission", () => {
  const registry = new UiRegistry(() => true);
  const contribution: PluginUiContribution = {
    id: "example.preview.panel",
    slot: "yomni.ui.panel",
    frontend: "web",
    nativeCapabilities: ["web-preview"],
    requiredPermissions: ["yomni.network.fetch"],
    render: async () => ({ title: "Preview", children: [] }),
  };
  for (const override of [
    { slot: "yomni.tool.approval" },
    { frontend: undefined },
    { requiredPermissions: [] },
    { nativeCapabilities: ["shell"] },
  ])
    expect(() =>
      registry.register(
        "example.preview",
        { ...contribution, ...override } as PluginUiContribution,
        new AbortController().signal,
      ),
    ).toThrow("Invalid native UI capability");
  registry.register(
    "example.preview",
    contribution,
    new AbortController().signal,
  );
  expect(registry.list("project")[0]?.nativeCapabilities).toEqual([
    "web-preview",
  ]);
});

it("validates interactive browser menu commands", () => {
  expect(commandSchema.safeParse({ type: "zoom", factor: 1.25 }).success).toBe(
    true,
  );
  expect(commandSchema.safeParse({ type: "zoom", factor: 10 }).success).toBe(
    false,
  );
  expect(
    commandSchema.safeParse({ type: "find", text: "example" }).success,
  ).toBe(true);
  expect(
    commandSchema.safeParse({ type: "clear-cookies", owner: "other" }).success,
  ).toBe(false);
  for (const type of [
    "clear-cache",
    "clear-cookies",
    "hard-reload",
    "devtools",
    "screenshot",
  ])
    expect(commandSchema.safeParse({ type }).success).toBe(true);
});
