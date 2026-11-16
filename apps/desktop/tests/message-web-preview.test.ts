import { expect, it } from "vitest";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  type PluginManifest,
  type PluginUiContribution,
} from "@yomni/contracts";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

const signal = new AbortController().signal;
const contribution: PluginUiContribution = {
  id: "example.media.player",
  slot: "yomni.ui.panel",
  hostRenderer: "player",
  messagePresentation: true,
  contentDirective: "example-media",
  nativeCapabilities: ["web-preview"],
  requiredPermissions: ["yomni.network.fetch"],
  render: async () => ({ title: "Media", children: [], data: { ready: true } }),
};

it("admits a declared web preview in a message and keeps ordinary scope/lifetime checks", async () => {
  let enabled = true;
  const registry = new UiRegistry(() => enabled);
  const dispose = registry.register("example.media", contribution, signal);
  expect(registry.list("project")[0]).toMatchObject({
    messagePresentation: true,
    contentDirective: "example-media",
    nativeCapabilities: ["web-preview"],
  });
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "ui",
    signal,
  };
  const request = {
    id: contribution.id,
    sessionId: "session",
    locale: "en",
    presentation: "message" as const,
  };
  expect(await registry.request(request, context)).toMatchObject({
    data: { ready: true },
  });
  enabled = false;
  await expect(registry.request(request, context)).rejects.toThrow();
  enabled = true;
  dispose();
  expect(registry.list("project")).toEqual([]);
});

it("still requires web preview permission and a trusted host renderer", () => {
  expect(() =>
    new UiRegistry(() => true).register(
      "example.media",
      { ...contribution, requiredPermissions: [] },
      signal,
    ),
  ).toThrow();
  const { hostRenderer: _renderer, ...untrusted } = contribution;
  expect(() =>
    new UiRegistry(() => true).register("example.media", untrusted, signal),
  ).toThrow();
});

it("does not enable unrelated native capabilities in message content", () => {
  expect(() =>
    new UiRegistry(() => true).register(
      "example.media",
      {
        ...contribution,
        nativeCapabilities: ["terminal"],
        requiredPermissions: ["yomni.process.spawn"],
      },
      signal,
    ),
  ).toThrow("Message presentation requires a trusted panel renderer");
});

it("reports message web preview as a newer capability to older hosts", () => {
  const manifest: PluginManifest = {
    id: "example.media",
    name: "Media",
    version: "1.0.0",
    apiVersion: 1,
    main: "dist/index.js",
    permissions: [],
    requiresHost: { "yomni.plugin.hostPanel.message": 3 },
  };
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "yomni.plugin.hostPanel.message": 2,
    }),
  ).toContain("Unsupported host capability: yomni.plugin.hostPanel.message@3");
});
