import { it, expect } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/tool-runtime";
import type {
  PluginContext,
  PluginPermission,
  ToolContext,
} from "@anypal/contracts";

it("does not inject removed history, revision or observation request ports even with privileged permissions", async () => {
  const allowed = true;
  const contexts = new Map<string, PluginContext>();
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => allowed,
    async () => "unused",
    () => {},
    undefined,
    undefined,
    undefined,
  );
  for (const [id, permissions] of [
    [
      "test.allowed",
      [
        "pal.plugins.manage",
        "pal.history.read",
        "pal.runs.observe",
        "pal.models.generate",
      ],
    ],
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
  for (const context of contexts.values()) {
    expect(context).not.toHaveProperty("scheduling");
    expect(context).not.toHaveProperty("delegation");
    expect(context).not.toHaveProperty("history");
    expect(context).not.toHaveProperty("revisions");
    expect(context).not.toHaveProperty("requestObservation");
  }
  await runtime.close();
});
