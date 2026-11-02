import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { parsePluginManifest, type PluginSource } from "@anypal/plugin-host";
import {
  agentToolsRuntime,
  builtOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
import type { PluginService } from "@anypal/contracts/plugin";

function protocol(
  owner: string,
  permissionIds: string[],
  services: Record<string, PluginService>,
): PluginSource {
  const permissions = permissionIds.map((id) => ({
    id,
    title: id,
    description: id,
    scope: "global" as const,
  }));
  return {
    manifest: parsePluginManifest({
      id: owner,
      name: owner,
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: permissionIds,
      declarations: { provides: { permissions } },
      provides: Object.fromEntries(
        Object.entries(services).map(([id, service]) => [
          id,
          { contract: service.contract, apiVersion: service.apiVersion },
        ]),
      ),
    }),
    load: async () => ({ activate: async () => ({ permissions, services }) }),
  };
}

it("lists available public skills by default and permits explicit management of disabled or shadowed skills", async () => {
  const skills = [
    {
      id: "test.enabled",
      invocationId: "enabled",
      name: "Enabled",
      description: "Active skill",
      owner: "test.skills",
      origin: "plugin",
      revision: "1",
      enabled: true,
      scopeEnabled: true,
      scopeSource: "default",
      scopeOverride: null,
      shadowed: false,
    },
    {
      id: "test.disabled",
      invocationId: "disabled",
      name: "Disabled",
      description: "Disabled skill",
      owner: "test.skills",
      origin: "plugin",
      revision: "1",
      enabled: false,
      scopeEnabled: true,
      scopeSource: "default",
      scopeOverride: null,
      shadowed: false,
    },
    {
      id: "test.shadowed",
      invocationId: "shadowed",
      name: "Shadowed",
      description: "Shadowed skill",
      owner: "test.skills",
      origin: "plugin",
      revision: "1",
      enabled: true,
      scopeEnabled: true,
      scopeSource: "default",
      scopeOverride: null,
      shadowed: true,
    },
  ];
  const servers = vi.fn(async (_input: unknown) => []),
    projectId = "project",
    sessionId = randomUUID();
  const sources = [
    builtOwnerSource("extensions"),
    protocol("pal.skills", ["pal.skills.read", "pal.skills.manage"], {
      "pal.skills.management": {
        contract: "pal.skills.management",
        apiVersion: 1,
        methods: {
          resolve: {
            requiredPermissions: ["pal.skills.manage"],
            call: async () => {
              throw new Error("Not used by list");
            },
          },
        },
      },
      "pal.skills.catalog": {
        contract: "pal.skills.catalog",
        apiVersion: 1,
        methods: {
          list: {
            requiredPermissions: ["pal.skills.read"],
            call: async () => skills,
          },
        },
      },
    }),
    protocol(
      "pal.connectors",
      ["pal.connectors.read", "pal.connectors.write"],
      {
        "pal.connectors.operations": {
          contract: "pal.connectors.operations",
          apiVersion: 1,
          methods: {
            resolveSource: {
              requiredPermissions: ["pal.connectors.write"],
              call: async () => {
                throw new Error("Not used by list");
              },
            },
          },
        },
        "pal.connectors.catalog": {
          contract: "pal.connectors.catalog",
          apiVersion: 1,
          methods: {
            servers: {
              requiredPermissions: ["pal.connectors.read"],
              call: servers,
            },
          },
        },
      },
    ),
    protocol("pal.conversation-workflow", ["pal.conversation-workflow.read"], {
      "pal.conversation-workflow.query": {
        contract: "pal.conversations.workflow.query",
        apiVersion: 1,
        methods: {
          get: {
            requiredPermissions: ["pal.conversation-workflow.read"],
            call: async () => ({ id: sessionId, projectId, messages: [] }),
          },
        },
      },
    }),
  ];
  const f = await agentToolsRuntime({ sources });
  const context = {
    projectId,
    sessionId,
    runId: "run",
    signal: new AbortController().signal,
  };
  const executor = await f.client.openExecutor(context);
  try {
    const run = async (input: unknown) =>
      JSON.parse(
        await executor.execute(
          { id: randomUUID(), name: "extensions_manage", input },
          context,
        ),
      );
    expect(await run({ action: "list" })).toEqual({
      skills: [skills[0]],
      mcp: [],
    });
    expect(await run({ action: "list", includeDisabled: true })).toEqual({
      skills,
      mcp: [],
    });
    expect(servers).toHaveBeenCalledTimes(2);
    expect(servers.mock.calls[0]?.[0]).toEqual({
      scope: { projectId, sessionId },
      managed: true,
    });
  } finally {
    await executor.close();
    await f.close();
  }
});
