import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@anypal/agent-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { toolPresentationSource } from "../src/main/plugins/embedded/tool-presentation";

it("mounts an empty presentation for registered native tools without inventing a plugin provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-native-presentation-"));
  const registry = new ToolRegistry();
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    registry,
    [],
    { embeddedSources: [toolPresentationSource] },
  );
  const definition = {
    id: "native_preview",
    title: "Native preview",
    description: "Test",
    requiredPermissions: [],
    inputSchema: { type: "object" },
  };
  registry.register("host.visualizations", {
    definition,
    execute: async () => ({}),
  });
  registry.register("missing.plugin", {
    definition: { ...definition, id: "unavailable_tool" },
    execute: async () => ({}),
  });
  try {
    await service.initialize();
    const request = {
      id: "pal.app-tools.ui.tool.result",
      sessionId: "session",
      locale: "en",
      tool: { name: "native_preview", input: {} },
    };
    const context = {
      projectId: "project",
      sessionId: "session",
      runId: "ui",
      signal: new AbortController().signal,
    };
    const mounted = (await service.toolSlotCall(
      "native-call",
      {
        operation: "mount",
        slot: request.id,
        context: {
          tool: {
            name: "native_preview",
            input: {},
            callId: "call",
            phase: "result",
          },
          locale: "en",
        },
      },
      context,
      request,
      false,
    )) as { id: string; snapshot: { contributions: unknown[] } };
    expect(mounted.snapshot.contributions).toEqual([]);
    await expect(
      service.toolSlotCall(
        "native-call",
        { operation: "snapshot", mount: mounted.id },
        context,
        request,
        false,
      ),
    ).resolves.toMatchObject({ contributions: [] });
    expect(() =>
      service.toolSlotCall(
        "missing-call",
        { operation: "mount", slot: request.id, context: {} },
        context,
        { ...request, tool: { name: "unavailable_tool", input: {} } },
        false,
      ),
    ).toThrow("Tool provider unavailable");
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
