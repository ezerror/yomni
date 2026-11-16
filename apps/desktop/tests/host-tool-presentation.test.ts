import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginService } from "../src/main/plugins/plugin-service";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import type { PluginSource } from "@yomni/plugin-host";

it("mounts an empty tool view through the real catalog when its provider has no renderer", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-tool-presentation-"));
  const definition = {
    id: "plain_preview",
    title: "Plain preview",
    description: "Test",
    requiredPermissions: [],
    inputSchema: { type: "object" },
  };
  const provider: PluginSource = {
    manifest: {
      id: "example.preview",
      name: "Plain tool",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [],
      tools: [definition],
      declarations: {},
      provides: {
        "example.preview.source": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.preview.source": createToolProvider(host, [
            { definition, execute: async () => ({}) },
          ]),
        },
      }),
    }),
  };
  const consumer: PluginSource = {
    manifest: {
      id: "example.tool-client",
      name: "Tool client",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.agent-tools.read"],
      declarations: {},
      consumes: {
        catalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        service.toolsClient = new AgentToolsClient({
          catalog: host.services!.catalog!,
        });
      },
    }),
  };
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [],
    { embeddedSources: [await builtSource("agent-tools"), provider, consumer] },
  );
  try {
    await service.initialize();
    const request = {
      id: "yomni.agent-tools.ui.tool.result",
      sessionId: "session",
      locale: "en",
      tool: { name: "plain_preview", input: {} },
    };
    const context = {
      sessionId: "session",
      runId: "",
      signal: new AbortController().signal,
    };
    const mounted = (await service.toolSlotCall(
      "plain-call",
      {
        operation: "mount",
        slot: request.id,
        context: {
          tool: {
            name: "plain_preview",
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
        "plain-call",
        { operation: "snapshot", mount: mounted.id },
        context,
        request,
        false,
      ),
    ).resolves.toMatchObject({ contributions: [] });
    // A genuine executor-owned call has no plugin registry entry or renderer.
    for (const name of [
      "yomni_tool_search",
      "yomni_tool_call",
      "tool_result_read",
    ]) {
      const fallback = (await service.toolSlotCall(
        `internal:${name}`,
        {
          operation: "mount",
          slot: request.id,
          context: {
            tool: {
              name,
              input: {},
              callId: `internal:${name}`,
              phase: "result",
            },
            locale: "en",
          },
        },
        context,
        { ...request, tool: { name, input: {} } },
        false,
      )) as typeof mounted;
      expect(fallback.snapshot.contributions).toEqual([]);
    }
    await service.setEnabled("example.preview", false);
    await expect(
      service.toolSlotCall(
        "stopped-provider",
        { operation: "mount", slot: request.id, context: {} },
        context,
        request,
        false,
      ),
    ).rejects.toThrow("Tool provider unavailable");
    await expect(
      service.toolSlotCall(
        "removed-provider",
        { operation: "mount", slot: request.id, context: {} },
        context,
        { ...request, tool: { name: "removed_tool", input: {} } },
        false,
        "removed.provider",
      ),
    ).rejects.toThrow("Tool provider unavailable");
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
