import { it, expect } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry } from "@modera/agent-host";
import type {
  PluginContext,
  PluginPermission,
  ToolContext,
} from "@modera/contracts";

it("exposes revision management only by declared permission and revokes it with scope/lifetime", async () => {
  let allowed = true;
  const contexts = new Map<string, PluginContext>();
  let calls = 0;
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => allowed,
    async () => "unused",
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      execute: async () => {
        calls++;
        return [];
      },
    },
  );
  for (const [id, permissions] of [
    ["test.allowed", ["pal.plugins.manage"]],
    ["test.denied", []],
  ] as [string, PluginPermission[]][]) {
    runtime.add({
      manifest: {
        declarations: {},
        apiVersion: 1,
        id,
        name: id,
        version: "1",
        main: "index.cjs",
        permissions,
      },
      load: async () => ({
        activate: async (context) => {
          contexts.set(id, context);
        },
      }),
    });
  }
  await runtime.reconcile(new Set(["test.allowed", "test.denied"]));
  expect(contexts.get("test.denied")?.revisions).toBeUndefined();
  const api = contexts.get("test.allowed")!.revisions!;
  const context = {
    sessionId: "session",
    projectId: "project",
    signal: new AbortController().signal,
  } as ToolContext;
  await api.execute({ action: "list", pluginId: "test.sample" }, context);
  expect(calls).toBe(1);
  allowed = false;
  await expect(
    api.execute({ action: "list", pluginId: "test.sample" }, context),
  ).rejects.toThrow("unavailable");
  allowed = true;
  await runtime.close();
  await expect(
    api.execute({ action: "list", pluginId: "test.sample" }, context),
  ).rejects.toThrow();
  expect(calls).toBe(1);
});
