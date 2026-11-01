import { expect, it, vi } from "vitest";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  requiredHostCapabilities,
} from "@anypal/contracts";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";

const consumer = () =>
  parsePluginManifest({
    id: "example.consumer",
    name: "Consumer",
    version: "1",
    apiVersion: 1,
    main: "index.js",
    permissions: ["example.records.write", "pal.fs.read"],
    declarations: {},
  });

it("admits plugin-defined authority without baking its namespace into the host", () => {
  const requirements = requiredHostCapabilities(consumer());
  expect(requirements["pal.permissions.providers"]).toBe(1);
  expect(requirements["pal.permission.fs.read"]).toBe(1);
  expect(
    Object.keys(requirements).some((key) => key.includes("records.write")),
  ).toBe(false);
  expect(hostCompatibilityIssues(consumer())).toEqual([]);
  const { ["pal.permissions.providers"]: _unsupported, ...older } =
    HOST_CAPABILITIES;
  expect(hostCompatibilityIssues(consumer(), older)).toEqual([
    "Unsupported host capability: pal.permissions.providers@1",
  ]);
});

it("still refuses a missing permission provider before executing consumer code", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  const load = vi.fn(async () => ({ activate: async () => ({}) }));
  runtime.add({ manifest: consumer(), load });
  await runtime.reconcile(new Set(["example.consumer"]));
  expect(load).not.toHaveBeenCalled();
  expect(runtime.list()[0]).toMatchObject({
    state: "error",
    error: expect.stringContaining("example.records.write"),
  });
  await runtime.close();
});

it("keeps explicit future host capability requirements authoritative", () => {
  const manifest = {
    ...consumer(),
    requiresHost: { "pal.permission.future": 1 },
  };
  expect(hostCompatibilityIssues(manifest)).toEqual([
    "Unsupported host capability: pal.permission.future@1",
  ]);
});
